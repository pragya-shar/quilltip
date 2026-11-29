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
 * A reader has one setup at a time across open pages: the page that
 * reserves a key also holds the reader's setup lock (`setupLock`) until
 * that key is bound, fails or is let go, so another open page is refused a
 * new key, whatever its storage shows yet. A request this page timed out
 * on, or one a closed page left, does not block this page: its note keeps
 * that key from being sent again, and a retry uses a new key.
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
  clearSentKey,
  noteSentKey,
  sentKeyRequests,
  sentPublicKeys,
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
 * - `in-progress`: another open page is setting up quick tips for the
 *   reader.
 * - `busy`: the reader's lock was not had in time, was lost, or a lock
 *   request failed in a browser that has locks. Trying again may work.
 * - `cannot-keep`: no Web Locks, or no note can be kept here.
 */
export type Reservation =
  | 'reserved'
  | 'sent-elsewhere'
  | 'in-progress'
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

/** Keys this page reserved, per setup lock it holds, per lock manager. */
const setups = new WeakMap<LockManagerLike, Map<string, Set<string>>>()

function reservedHere(locks: LockManagerLike, name: string): Set<string> {
  let names = setups.get(locks)
  if (!names) setups.set(locks, (names = new Map()))
  let keys = names.get(name)
  if (!keys) names.set(name, (keys = new Set()))
  return keys
}

/** One key of this page's setup is over: the setup lock goes with the
 * last one. */
function setupKeyDone(
  locks: LockManagerLike,
  tab: string,
  reader: string,
  publicKey: string
): void {
  const name = setupLock(tab, reader)
  const keys = reservedHere(locks, name)
  keys.delete(publicKey.toLowerCase())
  if (keys.size === 0) releaseCrossTabLock(name, locks)
}

/**
 * Before a key is chosen: `in-progress` while another open page is setting
 * up quick tips for this reader, `busy` when the reader's lock was not had,
 * `cannot-keep` without Web Locks, else `free`.
 */
export async function setupCheck(
  deps: ReservationDeps,
  tab: string,
  reader: string
): Promise<'free' | 'in-progress' | 'busy' | 'cannot-keep'> {
  const locks = deps.locks()
  if (!locks) return 'cannot-keep'
  const outcome = await withCrossTabLock(
    readerKeysLock(tab, reader),
    async () => {
      // A free setup lock is taken and given back at once: under the
      // reader's lock, no page reserves meanwhile.
      const name = setupLock(tab, reader)
      const hold = await holdCrossTabLock(name, locks)
      if (hold === 'taken') releaseCrossTabLock(name, locks)
      if (hold === 'held') return 'in-progress' as const
      return hold === 'unsupported' ? ('busy' as const) : ('free' as const)
    },
    { locks, signal: deps.lockWait() }
  )
  if (outcome.ran) return outcome.value
  return outcome.reason === 'unsupported' ? 'cannot-keep' : 'busy'
}

/**
 * Reserves `request.publicKey` for this request, before the wallet is
 * asked. Releases only what this call took. If the reader's lock is lost
 * mid-way, waits for the step to end and undoes what it did.
 */
export async function reserveKey(
  deps: ReservationDeps,
  input: { tab: string; reader: string; request: SentKeyRequest }
): Promise<Reservation> {
  const { tab, reader, request } = input
  const locks = deps.locks()
  if (!locks) return 'cannot-keep'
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
    // Noted before the wallet is asked: a request that may register this
    // key counts from now, even if this page closes.
    if (!noteSentKey(tab, reader, request, storage)) return 'cannot-keep'
    wrote = true
    return 'reserved'
  }
  const outcome = await withCrossTabLock(
    readerKeysLock(tab, reader),
    () => (step = run()),
    { locks, signal: deps.lockWait() }
  )
  if (outcome.ran) {
    if (outcome.value === 'reserved') reservedHere(locks, setupName).add(key)
    else undo()
    return outcome.value
  }
  if (outcome.reason === 'lost' && step) {
    // The step may still be writing: undo once it ends. Nothing is sent.
    await (step as Promise<Reservation>).catch(() => 'busy')
    undo()
  }
  return outcome.reason === 'unsupported' ? 'cannot-keep' : 'busy'
}

/** The request will not be sent, or failed: its note and holds go. */
export function cancelReservation(
  deps: Pick<ReservationDeps, 'locks' | 'storage'>,
  tab: string,
  reader: string,
  publicKey: string
): void {
  clearSentKey(tab, reader, publicKey, deps.storage())
  releaseKeyHold(deps, tab, reader, publicKey)
}

/** The key is bound, or its request failed: its holds go. The note is the
 * bind's (or the failure's) to clear. */
export function releaseKeyHold(
  deps: Pick<ReservationDeps, 'locks'>,
  tab: string,
  reader: string,
  publicKey: string
): void {
  const locks = deps.locks()
  if (!locks) return
  releaseCrossTabLock(sentKeyLock(tab, publicKey), locks)
  setupKeyDone(locks, tab, reader, publicKey)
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
