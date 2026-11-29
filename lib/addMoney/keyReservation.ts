/**
 * One device key, one request: the reservation every path that sends a
 * quick-tips key goes through (Add money, the quick tips sheet, and the
 * older tab screens), so a key noted as sent is never sent again from any
 * path, and a key any path sent is never reused by another.
 *
 * Two records agree on one sender of a key:
 * - the key's lock (`sentKeyLock`), which the browser grants to one open
 *   page and keeps while that page lives;
 * - the note in storage (`keyRequests.ts`), which outlives the page.
 * Both are taken under the reader's lock (`readerKeysLock`), so reading
 * and writing the notes is one step for every page. Pages share storage
 * with a delay in some browsers; the locks do not depend on it.
 *
 * A reader has one setup at a time:
 * - While a noted request may still register its key (confirming, its key
 *   not bound here), no new key is offered, in any tab (`confirming`).
 * - The page that reserves a key also holds the reader's setup lock
 *   (`setupLock`) until that request is confirmed, fails, is let go, or can
 *   no longer be confirmed, so another open tab is refused a new key even
 *   before its storage shows the note (`in-progress`).
 * A crashed page leaves only its note, which counts until its request can
 * no longer be confirmed.
 *
 * This page's reservations are kept in one registry here, and every place
 * that binds keys (Balance's device read, the older screens' key read)
 * calls `releaseBound`, so a bound key's holds always go.
 *
 * A note is written as `approving` before the wallet signs, and promoted
 * at the send. An approving note counts only while a page holds its key,
 * so a reader who leaves while the wallet is open blocks nothing.
 *
 * Known limits:
 * - A page restored from the back-forward cache may trust a registry
 *   whose locks the browser freed; the note still keeps the key from being
 *   sent again.
 * - A one-off storage failure reads as no storage until the next reading.
 * - A tab whose storage still shows a note as approving, after the sending
 *   tab promoted it and closed, may reserve a second key: storage that
 *   lags between tabs is not the locks' to settle.
 */
import {
  crossTabLockName,
  crossTabLocks,
  holdCrossTabLock,
  releaseCrossTabLock,
  withCrossTabLock,
  type LockManagerLike,
} from '@/lib/browser/crossTabLock'
import {
  CONFIRM_GRACE_MS,
  clearSentKey,
  noteSentKey,
  promoteSentKey,
  sentKeyRequests,
  sentPublicKeys,
  stillConfirming,
  type SentKeyRequest,
} from './keyRequests'

export type ReservationDeps = {
  /** This browser's lock manager; null without Web Locks. */
  locks(): LockManagerLike | null
  storage(): Storage | null
  /** Ends the wait for the reader's lock. */
  lockWait(): AbortSignal
  now(): number
}

/**
 * - `reserved`: this request may send the key.
 * - `sent-elsewhere`: another page holds the key, or it is noted under
 *   another request.
 * - `in-progress`: another open tab is setting up quick tips for the
 *   reader.
 * - `confirming`: a request of this reader's may still register its key.
 * - `busy`: a lock was not had in time, was lost, or a lock request failed;
 *   or the note could not be written this time. Trying again may work.
 * - `cannot-keep`: no Web Locks, or no storage for the notes.
 */
export type Reservation =
  | 'reserved'
  | 'sent-elsewhere'
  | 'in-progress'
  | 'confirming'
  | 'busy'
  | 'cannot-keep'

/** Held by the page that sent a key's request, while that page is open. */
export const sentKeyLock = (tab: string, publicKey: string) =>
  crossTabLockName('tab-key-sent', tab, publicKey.toLowerCase())

/** Serializes the reader's notes of sent keys across pages. */
export const readerKeysLock = (tab: string, reader: string) =>
  crossTabLockName('tab-key', tab, reader)

/** Held by the page setting up quick tips for a reader. */
export const setupLock = (tab: string, reader: string) =>
  crossTabLockName('tab-key-setup', tab, reader)

/** The reader's lock is held for a few reads and writes: a longer wait is a
 * frozen page, and the request is refused rather than kept waiting. */
export const READER_LOCK_WAIT_MS = 5_000

/** Keys a request was sent for, from any path: never chosen again. */
export function keysNotToReuse(
  deps: Pick<ReservationDeps, 'storage'>,
  tab: string,
  reader: string
): Set<string> {
  return sentPublicKeys(sentKeyRequests(tab, reader, deps.storage()))
}

/**
 * A request of this reader's that may still register a key other than
 * `except` (lower case), its key not bound here. A request still being
 * approved counts only while a page holds its key: a page that left while
 * the wallet was open sent nothing. Run it under the reader's lock: a free
 * key lock is taken and given back at once.
 */
async function stillSettingUp(
  deps: Pick<ReservationDeps, 'storage' | 'now'>,
  locks: LockManagerLike,
  tab: string,
  reader: string,
  bound: ReadonlySet<string>,
  except: string | null
): Promise<boolean> {
  const now = deps.now()
  const open = sentKeyRequests(tab, reader, deps.storage()).filter(
    (r) =>
      r.publicKey !== except &&
      !bound.has(r.publicKey) &&
      stillConfirming(r, now)
  )
  for (const r of open) {
    if (!r.approving) return true
    const name = sentKeyLock(tab, r.publicKey)
    const hold = await holdCrossTabLock(name, locks)
    if (hold === 'taken') releaseCrossTabLock(name, locks)
    else if (hold === 'held' || hold === 'mine') return true
  }
  return false
}

// ---------------------------------------------------------------------------
// This page's reservations.

type Entry = {
  tab: string
  reader: string
  maxTime: number
  /** This entry keeps the reader's setup lock held. */
  setup: boolean
  timer?: ReturnType<typeof setTimeout>
}

/** Per lock manager (one per page): reserved key (lower case) to entry. */
const registry = new WeakMap<LockManagerLike, Map<string, Entry>>()

function entries(locks: LockManagerLike): Map<string, Entry> {
  let map = registry.get(locks)
  if (!map) registry.set(locks, (map = new Map()))
  return map
}

/** The entry's setup is over: the setup lock goes with the last one. */
function endSetup(locks: LockManagerLike, entry: Entry): void {
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = undefined
  if (!entry.setup) return
  entry.setup = false
  const still = [...entries(locks).values()].some(
    (e) => e.setup && e.tab === entry.tab && e.reader === entry.reader
  )
  if (!still) releaseCrossTabLock(setupLock(entry.tab, entry.reader), locks)
}

/** Every hold of one reserved key goes. */
function release(locks: LockManagerLike, key: string): void {
  const map = entries(locks)
  const entry = map.get(key)
  if (!entry) return
  endSetup(locks, entry)
  map.delete(key)
  releaseCrossTabLock(sentKeyLock(entry.tab, key), locks)
}

/**
 * Before a key is chosen:
 * - `cannot-keep` without Web Locks or storage;
 * - `in-progress` while another open tab holds the reader's setup lock;
 * - `confirming` while a noted request may still register its key;
 * - `busy` when the reader's lock was not had;
 * - else `free`.
 * `bound`: the public keys (lower case) this browser holds bound to an id.
 */
export async function setupCheck(
  deps: ReservationDeps,
  tab: string,
  reader: string,
  bound: () => Promise<ReadonlySet<string>>
): Promise<'free' | Exclude<Reservation, 'reserved' | 'sent-elsewhere'>> {
  const locks = deps.locks()
  if (!locks || !deps.storage()) return 'cannot-keep'
  const outcome = await withCrossTabLock(
    readerKeysLock(tab, reader),
    async () => {
      // A free setup lock is taken and given back at once: under the
      // reader's lock, no page reserves meanwhile.
      const name = setupLock(tab, reader)
      const hold = await holdCrossTabLock(name, locks)
      if (hold === 'taken') releaseCrossTabLock(name, locks)
      if (hold === 'held') return 'in-progress' as const
      if (hold === 'unsupported') return 'busy' as const
      if (await stillSettingUp(deps, locks, tab, reader, await bound(), null))
        return 'confirming' as const
      return 'free' as const
    },
    { locks, signal: deps.lockWait() }
  )
  // A lock manager exists: a failed request is this time only.
  return outcome.ran ? outcome.value : 'busy'
}

/** The envelope's source is not the reader whose key is reserved. */
export class ScopeMismatch extends Error {
  constructor() {
    super('The key scope does not match the envelope source')
    this.name = 'ScopeMismatch'
  }
}

/**
 * Reserves `request.publicKey` for this request, before the wallet is
 * asked; note it with `approving: true`, and promote it at the send
 * (`promoteReservation`). `source` is the envelope's source account: it
 * must be the reader whose key this is, or nothing is reserved
 * (`ScopeMismatch`). Releases only what this call
 * took. If the reader's lock is lost mid-way, waits for the step to end and
 * undoes what it did.
 */
export async function reserveKey(
  deps: ReservationDeps,
  input: {
    tab: string
    reader: string
    source: string
    request: SentKeyRequest
    bound: () => Promise<ReadonlySet<string>>
  }
): Promise<Reservation> {
  const { tab, reader, request } = input
  // A key is registered for the envelope's source: a scope for another
  // reader would note it, and lock it, under the wrong name.
  if (input.source !== reader) throw new ScopeMismatch()
  const locks = deps.locks()
  if (!locks || !deps.storage()) return 'cannot-keep'
  const keyName = sentKeyLock(tab, request.publicKey)
  const setupName = setupLock(tab, reader)
  const key = request.publicKey.toLowerCase()
  let tookKey = false
  let tookSetup = false
  let wrote = false
  const undo = () => {
    if (wrote) clearSentKey(tab, reader, key, deps.storage())
    if (tookKey) releaseCrossTabLock(keyName, locks)
    if (tookSetup) releaseCrossTabLock(setupName, locks)
  }
  let step: Promise<Reservation> | null = null
  const run = async (): Promise<Reservation> => {
    const setup = await holdCrossTabLock(setupName, locks)
    // A lock manager exists: its request failed this once.
    if (setup === 'unsupported') return 'busy'
    if (setup === 'held') return 'in-progress'
    tookSetup = setup === 'taken'
    const hold = await holdCrossTabLock(keyName, locks)
    if (hold === 'unsupported') return 'busy'
    if (hold === 'held') return 'sent-elsewhere'
    tookKey = hold === 'taken'
    const storage = deps.storage()
    if (
      sentKeyRequests(tab, reader, storage).some(
        (r) => r.publicKey === key && r.hash !== request.hash
      )
    )
      return 'sent-elsewhere'
    if (
      await stillSettingUp(deps, locks, tab, reader, await input.bound(), key)
    )
      return 'confirming'
    // Noted before the wallet is asked: a request that may register this
    // key counts from now, even if this page closes.
    if (!noteSentKey(tab, reader, request, storage))
      return storage ? 'busy' : 'cannot-keep'
    wrote = true
    return 'reserved'
  }
  const outcome = await withCrossTabLock(
    readerKeysLock(tab, reader),
    () => (step = run()),
    { locks, signal: deps.lockWait() }
  )
  if (outcome.ran) {
    if (outcome.value === 'reserved')
      entries(locks).set(key, {
        tab,
        reader,
        maxTime: request.maxTime,
        setup: true,
      })
    else undo()
    return outcome.value
  }
  if (outcome.reason === 'lost' && step) {
    // The step may still be writing: undo once it ends. Nothing is sent.
    await (step as Promise<Reservation>).catch(() => 'busy')
    undo()
  }
  // A lock manager exists: a failed request is this time only.
  return 'busy'
}

/** The request is being sent now: its note counts from here on, even if
 * this page closes. False when the note could not be written. */
export function promoteReservation(
  deps: Pick<ReservationDeps, 'storage'>,
  tab: string,
  reader: string,
  publicKey: string
): boolean {
  return promoteSentKey(tab, reader, publicKey, deps.storage())
}

/** The request will not be sent, or failed: its note and holds go. */
export function cancelReservation(
  deps: Pick<ReservationDeps, 'locks' | 'storage'>,
  tab: string,
  reader: string,
  publicKey: string
): void {
  clearSentKey(tab, reader, publicKey, deps.storage())
  const locks = deps.locks()
  if (locks) release(locks, publicKey.toLowerCase())
}

/**
 * How the request that registers `publicKey` ended on the network. The
 * setup is over once it is confirmed; after a time-out, once it can no
 * longer be confirmed. The key's own hold stays until it is bound.
 */
export function requestSettled(
  deps: Pick<ReservationDeps, 'locks' | 'now'>,
  publicKey: string,
  result: 'SUCCESS' | 'TIMEOUT'
): void {
  const locks = deps.locks()
  if (!locks) return
  const entry = entries(locks).get(publicKey.toLowerCase())
  if (!entry || !entry.setup) return
  if (result === 'SUCCESS') return endSetup(locks, entry)
  const wait = entry.maxTime * 1000 + CONFIRM_GRACE_MS - deps.now()
  if (wait <= 0) return endSetup(locks, entry)
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = setTimeout(() => endSetup(locks, entry), wait)
}

/** Keys of this reader that are bound here now: their holds go. Called
 * wherever keys are bound to their ids. */
export function releaseBound(
  deps: Pick<ReservationDeps, 'locks'>,
  tab: string,
  reader: string,
  bound: ReadonlySet<string>
): void {
  const locks = deps.locks()
  if (!locks) return
  for (const [key, entry] of [...entries(locks)])
    if (entry.tab === tab && entry.reader === reader && bound.has(key))
      release(locks, key)
}

/** This page's reserved keys (lower case), for tests and checks. */
export function reservedHere(locks: LockManagerLike): string[] {
  return [...entries(locks).keys()]
}

/** This browser's locks, storage and clock, with the bounded wait. */
export function browserReservationDeps(): ReservationDeps {
  return {
    locks: crossTabLocks,
    storage: () => {
      try {
        return globalThis.localStorage ?? null
      } catch {
        return null
      }
    },
    lockWait: () => AbortSignal.timeout(READER_LOCK_WAIT_MS),
    now: () => Date.now(),
  }
}

/** A reservation refused: nothing was asked of the wallet or sent. */
export class KeyReservationRefused extends Error {
  constructor(readonly result: Exclude<Reservation, 'reserved'>) {
    super(`The device key was not reserved: ${result}`)
    this.name = 'KeyReservationRefused'
  }
}
