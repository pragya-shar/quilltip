/**
 * One key setup at a time per reader, in one scope. Every path that sends a
 * quick-tips key (Add money, the quick tips sheet, the older tab screens)
 * opens the scope at the approve press, before the wallet, and the scope
 * ends in one place: its holder ends it, its page closes, or its deadline
 * passes.
 *
 * State, in three places:
 * - The scope lock (`setupLock`), a Web Lock per reader, held by the page
 *   whose scope is open. A page keeps its own handle to the lock it holds,
 *   so a second attempt in the same page joins the open scope.
 * - The scope record, in storage, per reader: the open scope's deadline
 *   only. Another page may take the lock over once that deadline has
 *   passed (a frozen page, or one kept in the back-forward cache, runs no
 *   timers); the page that loses it aborts, and its `sent()` refuses.
 * - The sent-key note (`keyRequests.ts`), written once, by `sent()`,
 *   immediately before the network send. It outlives the page: a request
 *   that may land counts until its time bound plus the grace.
 *
 * Deadlines follow the ledger, through the offset read at prepare: before
 * the send, the request's time bound (`maxTime`); after it, the time bound
 * plus the grace (`CONFIRM_GRACE_MS`). The scope is held until the sent key
 * is bound here, or until that deadline.
 *
 * Known limits:
 * - A page that closes between `sent()` and the send leaves its note: the
 *   reader's setup reads as being confirmed for at most the time bound plus
 *   the grace (about 15 minutes).
 * - A tab whose storage lags may not see a note written in the last
 *   moments; the scope lock still keeps two tabs from setting up at once.
 */
import {
  crossTabLockName,
  crossTabLocks,
  withCrossTabLock,
  type LockManagerLike,
} from '@/lib/browser/crossTabLock'
import {
  CONFIRM_GRACE_MS,
  clearSentHash,
  clearSentKey,
  noteSentKey,
  sentKeyRequests,
  sentPublicKeys,
  stillConfirming,
} from './keyRequests'

export type ReservationDeps = {
  /** This browser's lock manager; null without Web Locks. */
  locks(): LockManagerLike | null
  storage(): Storage | null
  /** Ends the wait for the reader's lock. */
  lockWait(): AbortSignal
  /** The device clock, ms. */
  now(): number
}

/**
 * - `in-progress`: another open tab is setting up quick tips for the reader.
 * - `confirming`: a request of this reader's may still register its key.
 * - `this-page`: this page's open setup already sent a key that may land.
 * - `not-noted`: the scope record could not be saved.
 * - `busy`: a lock was not had this time. Trying again may work.
 * - `cannot-keep`: no Web Locks, or no storage for the notes.
 */
export type ScopeRefusal =
  | 'in-progress'
  | 'confirming'
  | 'this-page'
  | 'busy'
  | 'cannot-keep'
  | 'not-noted'

/**
 * `sent()`'s answer: `sent` (the note is written; send now), or why
 * nothing may be sent: the scope ended (`ended`), the key was sent by
 * another request (`sent-elsewhere`), or the note could not be written
 * (`not-noted`).
 */
export type SendAnswer = 'sent' | 'ended' | 'sent-elsewhere' | 'not-noted'

/** Serializes the reader's notes of sent keys across pages. */
export const readerKeysLock = (tab: string, reader: string) =>
  crossTabLockName('tab-key', tab, reader)

/** Held by the page setting up quick tips for a reader. */
export const setupLock = (tab: string, reader: string) =>
  crossTabLockName('tab-key-setup', tab, reader)

/** The scope record's storage key prefix. */
export const SETUP_RECORD_PREFIX = 'quilltip-tab-key-setup:'
const recordKey = (tab: string, reader: string) =>
  `${SETUP_RECORD_PREFIX}${tab}|${reader}`

/** The reader's lock is held for a few reads and writes: a longer wait is a
 * frozen page, and the step is refused rather than kept waiting. */
export const READER_LOCK_WAIT_MS = 5_000

/** Keys a request was sent for, from any path: never chosen again. */
export function keysNotToReuse(
  deps: Pick<ReservationDeps, 'storage'>,
  tab: string,
  reader: string
): Set<string> {
  return sentPublicKeys(sentKeyRequests(tab, reader, deps.storage()))
}

/** A sent request of the reader's that may still register a key, its key
 * not bound here. Notes still being approved (written by an earlier
 * version) count as nothing. */
function stillSettingUp(
  deps: Pick<ReservationDeps, 'storage' | 'now'>,
  tab: string,
  reader: string,
  bound: ReadonlySet<string>
): boolean {
  const now = deps.now()
  return sentKeyRequests(tab, reader, deps.storage()).some(
    (r) => !r.approving && !bound.has(r.publicKey) && stillConfirming(r, now)
  )
}

/**
 * The scope record: the open scope's deadline (ledger ms) and its holder's
 * token, written right after the lock is taken. `seenHeldUntil` is written
 * by a page that found the lock held with no live record: a holder it
 * cannot see (an earlier version, or a page whose record went stale). That
 * lock is never taken over before this time.
 */
type SetupRecord = {
  deadline: number | null
  holder: string | null
  seenHeldUntil?: number
}

function readRecord(
  storage: Storage,
  tab: string,
  reader: string
): SetupRecord | null {
  try {
    const raw = storage.getItem(recordKey(tab, reader))
    const value = raw ? (JSON.parse(raw) as Record<string, unknown>) : null
    if (!value || typeof value !== 'object') return null
    return {
      deadline: typeof value.deadline === 'number' ? value.deadline : null,
      holder: typeof value.holder === 'string' ? value.holder : null,
      ...(typeof value.seenHeldUntil === 'number'
        ? { seenHeldUntil: value.seenHeldUntil }
        : {}),
    }
  } catch {
    return null
  }
}

function writeRecord(
  storage: Storage,
  tab: string,
  reader: string,
  record: SetupRecord | null
): boolean {
  try {
    if (record === null) storage.removeItem(recordKey(tab, reader))
    else storage.setItem(recordKey(tab, reader), JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

/** The longest a setup can last: the request's time bound (about five
 * minutes from prepare) plus the grace. A lock held by a holder this page
 * cannot see is never taken over sooner. */
export const SETUP_LONGEST_MS = 5 * 60_000 + CONFIRM_GRACE_MS

const newToken = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

/** A scope this page holds, as one attempt sees it. */
export type KeySetup = {
  /** Aborted when the scope ends: its deadline, a lost lock, or `end()`. */
  readonly signal: AbortSignal
  /** This attempt joined a scope another attempt of this page opened. */
  readonly joined: boolean
  /**
   * One step under the reader's lock, immediately before the send: checks
   * the scope is still open, writes the note, and moves the deadline to the
   * request's time bound plus the grace. Send only on `sent`.
   */
  sent(request: {
    publicKey: string
    hash: string
    maxTime: number
  }): Promise<SendAnswer>
  /** A definite non-send after `sent()` (a throw before anything left, or
   * a refusal before the network took it): the note goes. */
  notSent(publicKey: string): void
  /** This attempt is over. The scope ends with its last attempt, unless a
   * request it sent may still land: then it waits for the bind or the
   * deadline. */
  leave(): void
  /** The request it sent failed, or its key is bound: the scope ends. */
  end(): void
}

type Scope = {
  tab: string
  reader: string
  locks: LockManagerLike
  storage: Storage
  now: () => number
  /** Ledger time minus device time, ms, read at prepare. */
  offset: number
  controller: AbortController
  release: () => void
  timer?: ReturnType<typeof setTimeout>
  attempts: number
  /** The key this scope sent, lower case. */
  sentKey: string | null
  /** Taken over by another page: the record is no longer this scope's. */
  lost: boolean
  /** This scope's token in the record. */
  token: string
}

/** This page's open scopes, by lock name: its handles to the locks it
 * holds. */
const open = new Set<Scope>()

/** A closed scope's lock, until the browser has released it: a new setup
 * of this page waits for it, so it never reads its own lock as another
 * tab's. */
const releasing = new Map<
  string,
  { locks: LockManagerLike; done: Promise<void> }
>()

/** This page's open scope for the reader, under this lock manager. */
function openFor(
  locks: LockManagerLike,
  tab: string,
  reader: string
): Scope | undefined {
  return [...open].find(
    (s) =>
      s.locks === locks &&
      s.tab === tab &&
      s.reader === reader &&
      !s.controller.signal.aborted
  )
}

function close(scope: Scope): void {
  open.delete(scope)
  if (scope.timer) clearTimeout(scope.timer)
  scope.timer = undefined
  // Only this scope's own record: never a record another page wrote after
  // taking the lock over, even when this page's overdue timer runs first.
  if (!scope.lost && ownsRecord(scope))
    writeRecord(scope.storage, scope.tab, scope.reader, null)
  scope.controller.abort()
  scope.release()
}

/** The record still carries this scope's token. */
function ownsRecord(scope: Scope): boolean {
  return (
    readRecord(scope.storage, scope.tab, scope.reader)?.holder === scope.token
  )
}

/** The deadline, in ledger ms, becomes this page's timer, then is recorded
 * for other pages with this scope's token. The timer is set whether or not
 * the record is written; the answer says whether it was. */
function arm(scope: Scope, ledgerDeadline: number): boolean {
  if (scope.timer) clearTimeout(scope.timer)
  const wait = ledgerDeadline - (scope.now() + scope.offset)
  scope.timer = setTimeout(() => close(scope), Math.max(0, wait))
  return writeRecord(scope.storage, scope.tab, scope.reader, {
    deadline: ledgerDeadline,
    holder: scope.token,
  })
}

function handle(scope: Scope, joined: boolean): KeySetup {
  let left = false
  scope.attempts++
  return {
    signal: scope.controller.signal,
    joined,
    async sent(request) {
      const key = request.publicKey.toLowerCase()
      if (scope.controller.signal.aborted) return 'ended'
      const outcome = await withCrossTabLock(
        readerKeysLock(scope.tab, scope.reader),
        async (): Promise<SendAnswer> => {
          // Checked again under the lock: the deadline may have passed, or
          // another page taken the scope over, while this one waited.
          if (scope.controller.signal.aborted) return 'ended'
          // Taken over while this page was frozen: the record is another's.
          if (!ownsRecord(scope)) return 'ended'
          if (scope.now() + scope.offset >= request.maxTime * 1000)
            return 'ended'
          // One key per setup: once it sent one, no other.
          if (scope.sentKey !== null && scope.sentKey !== key)
            return 'sent-elsewhere'
          const elsewhere = sentKeyRequests(
            scope.tab,
            scope.reader,
            scope.storage
          ).some((r) => r.publicKey === key && r.hash !== request.hash)
          if (elsewhere) return 'sent-elsewhere'
          const noted = noteSentKey(
            scope.tab,
            scope.reader,
            { publicKey: key, hash: request.hash, maxTime: request.maxTime },
            scope.storage
          )
          if (!noted) return 'not-noted'
          // From here the request may land: the scope stays until its key
          // is bound, or until it can no longer be confirmed.
          scope.sentKey = key
          arm(scope, request.maxTime * 1000 + CONFIRM_GRACE_MS)
          return 'sent'
        },
        {
          locks: scope.locks,
          signal: AbortSignal.timeout(READER_LOCK_WAIT_MS),
        }
      )
      return outcome.ran ? outcome.value : 'ended'
    },
    notSent(publicKey) {
      const key = publicKey.toLowerCase()
      clearSentKey(scope.tab, scope.reader, key, scope.storage)
      if (scope.sentKey === key) scope.sentKey = null
    },
    leave() {
      if (left) return
      left = true
      scope.attempts--
      if (scope.attempts <= 0 && scope.sentKey === null) close(scope)
    },
    end() {
      close(scope)
    },
  }
}

/**
 * Opens the reader's scope at the approve press, joins this page's open
 * one, or says why not. `maxTime` is the prepared request's time bound and
 * `ledgerOffset` the ledger time minus device time read at prepare: they
 * set the scope's deadline before the send. `bound` reads this browser's
 * bound keys for the reader (lower case).
 */
export async function openKeySetup(
  deps: ReservationDeps,
  input: {
    tab: string
    reader: string
    maxTime: number
    ledgerOffset: number
    bound: () => Promise<ReadonlySet<string>>
  }
): Promise<KeySetup | ScopeRefusal> {
  const { tab, reader } = input
  const locks = deps.locks()
  const storage = deps.storage()
  if (!locks || !storage) return 'cannot-keep'
  const name = setupLock(tab, reader)
  const mine = openFor(locks, tab, reader)
  if (mine && !mine.controller.signal.aborted) {
    // This page already sent a key that may still land: no second one.
    if (mine.sentKey !== null) return 'this-page'
    return handle(mine, true)
  }

  // This page's own lock, released a moment ago, is not another tab's.
  const ours = releasing.get(name)
  if (ours?.locks === locks) await ours.done

  // Take the scope lock and keep it until the scope closes. A holder is
  // taken over only past its recorded deadline, and a holder this page
  // cannot see only past `SETUP_LONGEST_MS` from when it was first seen.
  const take = (steal: boolean) =>
    new Promise<Scope | 'held' | 'failed'>((resolve) => {
      const controller = new AbortController()
      let release = () => {}
      const held = new Promise<void>((done) => (release = done))
      let scope: Scope | null = null
      const asked = locks
        .request(
          name,
          steal ? { mode: 'exclusive', steal: true } : { ifAvailable: true },
          (lock) => {
            if (lock === null) {
              resolve('held')
              return undefined
            }
            scope = {
              tab,
              reader,
              locks,
              storage,
              now: deps.now,
              offset: input.ledgerOffset,
              controller,
              release,
              attempts: 0,
              sentKey: null,
              lost: false,
              token: newToken(),
            }
            resolve(scope)
            return held
          }
        )
        .catch(() => {
          // Refused before it was granted, or taken over by another page:
          // this scope ends, and its `sent()` refuses.
          if (!scope) return resolve('failed')
          const lost = scope as Scope
          lost.lost = true
          close(lost)
        })
      const done = asked.then(() => {})
      releasing.set(name, { locks, done })
      void done.then(() => {
        if (releasing.get(name)?.done === done) releasing.delete(name)
      })
    })
  let got = await take(false)
  if (got === 'held') {
    const record = readRecord(storage, tab, reader)
    const ledgerNow = deps.now() + input.ledgerOffset
    // A holder with a live record: it is setting up.
    if (
      record?.holder &&
      record.deadline !== null &&
      ledgerNow < record.deadline
    )
      return 'in-progress'
    // No live record: a holder this page cannot see. The first page to see
    // it held notes when it may be taken over. A take-over is allowed only
    // from that time until `SETUP_LONGEST_MS` after it: a sighting older
    // than that may be about a holder that has gone, and another may hold
    // the lock now, so a new sighting starts (the refusal says when).
    const until = record?.seenHeldUntil
    if (until === undefined || ledgerNow >= until + SETUP_LONGEST_MS) {
      writeRecord(storage, tab, reader, {
        deadline: record?.deadline ?? null,
        holder: record?.holder ?? null,
        seenHeldUntil: ledgerNow + SETUP_LONGEST_MS,
      })
      return 'in-progress'
    }
    if (ledgerNow < until) return 'in-progress'
    got = await take(true)
  }
  if (got === 'held' || got === 'failed') return 'busy'
  const scope = got
  open.add(scope)
  // The record, with this scope's token, right after the lock is taken.
  if (!arm(scope, input.maxTime * 1000)) {
    close(scope)
    return 'not-noted'
  }

  // Inside the scope: a sent request that may still land refuses a new key.
  const settling = await withCrossTabLock(
    readerKeysLock(tab, reader),
    async () => {
      // Notes an earlier version wrote while a wallet was open, past the
      // time their request could land, go.
      const now = deps.now()
      for (const r of sentKeyRequests(tab, reader, storage))
        if (r.approving && !stillConfirming(r, now))
          clearSentKey(tab, reader, r.publicKey, storage)
      return stillSettingUp(deps, tab, reader, await input.bound())
    },
    { locks, signal: deps.lockWait() }
  )
  if (!settling.ran || settling.value) {
    close(scope)
    return settling.ran ? 'confirming' : 'busy'
  }
  // Taken over, or ended, during the check: nothing may be asked.
  if (scope.controller.signal.aborted || !ownsRecord(scope)) {
    close(scope)
    return 'busy'
  }
  return handle(scope, false)
}

/**
 * When this browser lets the reader set up again, on the device clock, after
 * an `in-progress` refusal: the other setup's recorded deadline, or the end
 * of a sighting of a holder this page cannot see. Null when the record says
 * neither.
 */
export function setupHeldUntil(
  deps: Pick<ReservationDeps, 'storage'>,
  tab: string,
  reader: string,
  ledgerOffset: number
): number | null {
  const storage = deps.storage()
  if (!storage) return null
  const record = readRecord(storage, tab, reader)
  const ledger =
    record?.seenHeldUntil ??
    (record?.holder && record.deadline !== null ? record.deadline : null)
  return ledger === null ? null : ledger - ledgerOffset
}

/** Keys of the reader bound here now: a scope whose sent key is among them
 * ends. Called wherever keys are bound to their ids. */
export function scopeKeysBound(
  tab: string,
  reader: string,
  bound: ReadonlySet<string>
): void {
  for (const scope of [...open])
    if (
      scope.tab === tab &&
      scope.reader === reader &&
      scope.sentKey &&
      bound.has(scope.sentKey)
    )
      close(scope)
}

/** The request with this hash failed on the network: it never registered
 * its key. Its note goes, and a scope of this page that sent it ends. */
export function requestFailed(
  deps: Pick<ReservationDeps, 'storage'>,
  tab: string,
  hash: string
): void {
  const storage = deps.storage()
  for (const scope of [...open]) {
    if (scope.tab !== tab || !scope.sentKey) continue
    const note = sentKeyRequests(tab, scope.reader, storage).find(
      (r) => r.hash === hash
    )
    if (note?.publicKey === scope.sentKey) close(scope)
  }
  clearSentHash(tab, hash, storage)
}

/**
 * Sign-out: every scope of this page that sent nothing ends at once; one
 * whose request may still land is waited for, at most `waitMs`. Resolves
 * to the keys still landing when the wait ended.
 */
export async function settleKeySetups(
  waitMs: number,
  locks: LockManagerLike | null = crossTabLocks()
): Promise<string[]> {
  const mine = () => [...open].filter((s) => !locks || s.locks === locks)
  for (const scope of mine()) if (scope.sentKey === null) close(scope)
  const landing = () => mine().flatMap((s) => (s.sentKey ? [s.sentKey] : []))
  if (landing().length === 0) return []
  await Promise.race([
    Promise.all(
      mine().map(
        (s) =>
          new Promise<void>((done) =>
            s.controller.signal.addEventListener('abort', () => done())
          )
      )
    ),
    new Promise<void>((done) => setTimeout(done, waitMs)),
  ])
  return landing()
}

/** This page's open scopes, for checks and tests. */
export function openScopes(locks: LockManagerLike | null = crossTabLocks()): {
  tab: string
  reader: string
  sent: boolean
}[] {
  return [...open]
    .filter((s) => !locks || s.locks === locks)
    .map((s) => ({
      tab: s.tab,
      reader: s.reader,
      sent: s.sentKey !== null,
    }))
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

/** A setup refused: nothing was asked of the wallet or sent. */
export class KeyReservationRefused extends Error {
  constructor(
    readonly result: ScopeRefusal | Exclude<SendAnswer, 'sent'>,
    /** For `in-progress`: when this browser lets the reader set up again
     * (device ms), when the record says. */
    readonly until: number | null = null
  ) {
    super(`The key setup was refused: ${result}`)
    this.name = 'KeyReservationRefused'
  }
}
