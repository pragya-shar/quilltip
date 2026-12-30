/**
 * The page's queue of balance tips, one per signed-in reader. Pure logic
 * with its collaborators injected, so the rules below are unit-tested
 * (`scripts/payments/balance-send-queue.test.ts`).
 *
 * Rules:
 *
 * 1. **Single flight.** Jobs run one at a time, so two taps never prepare
 *    the same pair at once.
 * 2. **An error ends one job only.** Every job catches its own errors and
 *    the chain link always resolves, so a throw never stops later tips.
 *    A signed submit is sent only after its save to storage held
 *    (`sendBalanceTip`). A job that throws after a submit was saved (by
 *    this job, as it recorded, or by an earlier page) is left in the outbox
 *    for resume: it may have reached the server. An unsigned tip is reported
 *    `NOT_SENT` once its entry is discarded. If storage refuses deletion,
 *    the original request remains pending until it resumes or expires. A
 *    tip whose job keeps throwing is not run again in this page after
 *    `maxErrors` attempts. A signed tip with no answer (a lost reply, a
 *    throw after the save, a code that is not a confirmed refusal, a
 *    duplicate reference) is reported `checking` and stays in the outbox:
 *    only the server's answer for its request id ends it, as sent, found or
 *    a confirmed refusal (lib/payments/reconcile.ts).
 * 3. **Bound to one reader.** A queue is created for one user id and reader
 *    address. A job runs only while the current session, the reader address
 *    and the signer's key scope all still equal its own; otherwise it does
 *    nothing and the entry stays, untouched, in that user's outbox.
 * 4. **Account change mid-send.** Before every network call (a prepare, a
 *    submit, a resend after backoff, a fresh prepare), the job asks whether
 *    the page's session still names its reader (`bound`, which includes the
 *    engine's `mayStart`). If not, the call is not made: the job ends,
 *    counted as no error, so the client never asks the server for another
 *    account. The refusal ends the flow: the entry
 *    is not renamed (`NOT_THIS_READER` is final in the tip flow). A voucher
 *    signed here that the guard stopped before it left is marked waiting,
 *    so it goes only on its reader's press. A submit already in flight when
 *    the account changes may land for the reader who signed it (the server
 *    replays an acceptance, never a second one). A kept entry is never sent
 *    again by itself after a switch away and back (the engine marks it
 *    waiting for its reader). So each tip is accepted at most once, and only
 *    for the reader who pressed it.
 * 5. **One tab per tip.** A job runs only while its tab holds the tip's
 *    lock across tabs (`tipLockName`, kept through a fresh prepare's new
 *    request id); a tip another tab is running is skipped here, and read
 *    again from the outbox under the lock. A browser without such locks
 *    sends nothing: an unsigned tip is reported `NOT_SENT`, a signed one
 *    stays `checking` for the server's answer.
 * 6. **Only the load it was pressed on.** A job sends a tip only while its
 *    entry is there and still this page load's (`mine`): asked before every
 *    prepare, before a signature is noted, before a voucher is saved and
 *    before every submit. A page that was put away and came back, or whose
 *    tip another page took over, stops there and says nothing of an end:
 *    the page that asks the server does (lib/payments/leftovers.ts). A call
 *    under way when the page was put away is not sent again by the page's
 *    connection either (lib/payments/sentOnce.ts).
 * 7. **A prepare given up on leaves nothing behind.** Its tip ended as not
 *    sent, but the page's connection sends the call again once it is back,
 *    and the server then prepares a tip nobody signs, which would refuse
 *    the reader's next press for the same choice for minutes. When that
 *    late answer comes, the queue drops what it prepared. A press that
 *    arrives first waits for the drop and asks once more.
 * 8. **A second look at the session is no change of account.** While the page
 *    asks whether its session still holds (`away` says `asking`: the token's
 *    end passed as the phone slept, say), a job waits before its next step,
 *    the signature among them, and goes on for the same reader. Nothing is
 *    marked, and nothing of the tip is given up. An answer that names
 *    somebody else, another session or nobody ends the job as rule 4 says;
 *    the same session named again after nobody was takes the tip up again.
 *    A tip whose voucher never left ends here, as not sent and with its
 *    prepare closed, when the press is too old by then (`pressTooOld`) or
 *    when the reader's balance takes no tips any more (`closed`). One closing
 *    since the press is enough (`closings`), also when the balance is open
 *    again by the time an answer comes: the reader asked to withdraw after
 *    that press. The next press is a tip.
 */
import { convexErrorCode, type TabTipOutcome } from '@/lib/tab-ui/tip-flow'
import { tipOutcome } from '@/system/money/tipOutcome'
import {
  crossTabLockName,
  crossTabLocksSupported,
  withCrossTabLock,
  type CrossTabLockResult,
} from '@/lib/browser/crossTabLock'
import {
  NO_ANSWER_MS,
  OUTBOX_TTL_MS,
  type Outbox,
  type OutboxEntry,
} from './outbox'
import { pressTooOld } from './firstTipRequest'
import { NOT_THIS_LOAD } from './sentOnce'
import { NOT_SENT, type BalanceTipDeps } from './tip'
import type { JobStatus } from './tip-machine'

export type QueueBinding = { userId: string; readerAddress: string }

export type QueueSigner = {
  scope: { readerAddress: string }
  send(
    entry: OutboxEntry,
    keyId: number,
    deps: Omit<BalanceTipDeps, 'sign' | 'commit'>
  ): Promise<TabTipOutcome>
}

/** What the page holds at the moment a job runs. */
export type QueueContext = {
  binding: QueueBinding | null
  signer: QueueSigner | null
  /** This device's key id, from a reading of the current reader's keys. */
  keyId: number | null
}

/**
 * Why no call may be made for a queue's reader now:
 * - `asking`: the page looks at its session again, or has the answer and
 *   reads the reader's balance and key again. Nobody else is named.
 * - `closed`: the reader is here, and their balance takes no tips: they asked
 *   to withdraw it.
 * - `gone`: signed out, another account, or another session of this one.
 */
export type Away = 'asking' | 'closed' | 'gone'

export type SendQueueDeps = {
  context(): QueueContext
  outbox: Pick<Outbox, 'list' | 'update' | 'remove'>
  convex: Pick<BalanceTipDeps, 'prepareTip' | 'submitTip'> & {
    /** Without `prepareId`: whatever this session has open for the request. */
    releasePrepare?(args: {
      requestId: string
      prepareId?: string
    }): Promise<boolean>
  }
  newRequestId(): string
  report(requestId: string, job: JobStatus): void
  /**
   * Whether a job may start now, read when it starts, not when it was
   * queued: a job queued behind one in flight starts later, and by then the
   * session may name someone else (the engine passes its binding check).
   * False leaves the entry in the outbox for its own reader's next resume.
   */
  mayStart?(): boolean
  /** Asked only while no call may be made (rule 8). Left out: `gone`. */
  away?(): Away
  /** Calls `look` whenever `away` may have changed; returns the stop. */
  onAway?(look: () => void): () => void
  /** How often this page has seen the balance stop taking tips. */
  closings?(): number
  /** Whether this load of this page may still send the entry
   * (`pressedOn`, lib/payments/outbox.ts), read at each step. */
  mine?(entry: OutboxEntry): boolean
  /** Throwing attempts per tip before this page stops running it. */
  maxErrors?: number
  /** Tests: how long a call may go unanswered (default NO_ANSWER_MS). */
  noAnswerMs?: number
  /**
   * Runs `fn` only while this tab holds the named lock across tabs, and
   * not at all when another tab holds it (`withCrossTabLock` with
   * `ifAvailable`, the default).
   */
  lock?(
    name: string,
    fn: () => Promise<void>
  ): Promise<CrossTabLockResult<void>>
  /** Whether this browser has a lock across tabs (`crossTabLocksSupported`). */
  locksSupported?(): boolean
  /**
   * Writes every id the tip has had for the other tabs
   * (lib/payments/tipEnds.ts), while this job holds the tip's lock: before
   * the first prepare and on every rename, before the new id is used.
   * False when storage refused it: a new id is then never used, so a
   * record never looks complete without it.
   */
  noteIds?(ids: string[]): boolean
}

/** The lock a tip's job holds: one name for the tip, whatever its request
 * id becomes after a fresh prepare. */
export const tipLockName = (entry: OutboxEntry) =>
  crossTabLockName('tip', entry.originId ?? entry.requestId)

export type SendQueue = {
  binding: QueueBinding
  /** Queues the entry; false when it is not this queue's or not runnable.
   * `closings`: as they were at the press that sends it now. A voucher that
   * the entry holds already (a kept tip) has then never left. */
  enqueue(entry: OutboxEntry, closings?: number): boolean
  /** Resolves when every queued job has finished. Never rejects. */
  idle(): Promise<void>
  dispose(): void
}

export const MAX_JOB_ERRORS = 3

/** Refusals that mean "not now", not "not this tip": keep the entry. */
const KEEP_ON_REFUSAL = new Set(['UNAUTHENTICATED', 'NOT_THIS_READER'])

export function createSendQueue(
  binding: QueueBinding,
  deps: SendQueueDeps
): SendQueue {
  const maxErrors = deps.maxErrors ?? MAX_JOB_ERRORS
  let tail: Promise<void> = Promise.resolve()
  let disposed = false
  const queued = new Set<string>()
  const errors = new Map<string, number>()
  /** Rule 8: how often the balance had closed as each press was made. */
  const closingsAt = new Map<string, number>()
  /** Rule 8: the presses whose saved voucher has never left. */
  const unsent = new Set<string>()
  /** Rule 7: the drop of each prepare given up on, by its request id. */
  const drops = new Map<string, Promise<unknown>>()

  /** The context, if the session still names this queue's reader. */
  const sameReader = (): QueueContext | null => {
    if (disposed) return null
    const c = deps.context()
    if (
      c.binding?.userId !== binding.userId ||
      c.binding.readerAddress !== binding.readerAddress ||
      c.signer?.scope.readerAddress !== binding.readerAddress
    )
      return null
    return c
  }
  /** The context, if it still belongs to this queue's reader and the
   * engine still lets it call the server (`mayStart`, read now). */
  const bound = (): QueueContext | null => {
    const c = sameReader()
    if (!c) return null
    if (deps.mayStart && !deps.mayStart()) return null
    return c
  }
  /** Thrown by a guarded call when the session no longer names this
   * queue's reader: the call is not made, and the entry stays as it is.
   * Shaped as a refusal, so the tip flow stops at once instead of
   * resending. */
  const NOT_THIS_READER = Object.assign(new Error('not this reader'), {
    data: {
      code: 'NOT_THIS_READER',
      message: 'The session no longer names this reader.',
    },
  })
  const guard =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> =>
      bound() ? call(...args) : Promise.reject(NOT_THIS_READER)
  /** Rule 8: why no call may be made now, or null while one may. */
  const away = (): Away | null =>
    bound() ? null : disposed ? 'gone' : (deps.away?.() ?? 'gone')
  const closings = () => deps.closings?.() ?? 0
  /** One press of a tip: a kept tip that is sent again is another one. */
  const pressOf = (entry: OutboxEntry) =>
    `${entry.originId ?? entry.requestId} ${entry.pressedAt ?? entry.createdAt}`
  /** Rule 8: the balance has closed since this press, and its reader is
   * here to hear of it. */
  const shut = (entry: OutboxEntry) =>
    away() === 'closed' ||
    (away() !== 'gone' && closings() !== closingsAt.get(pressOf(entry)))
  /** A voucher of this tip may have left the device. */
  const mayHaveLeft = (entry: OutboxEntry) =>
    !!entry.submit && !unsent.has(pressOf(entry))
  /** Closes what an earlier step prepared for this tip, if anything. Nothing
   * waits for it here: a new press of the same tip does (rule 7). */
  const dropPrepare = ({ requestId }: OutboxEntry) => {
    const close = deps.convex.releasePrepare
    if (close)
      drops.set(
        requestId,
        close({ requestId }).catch(() => {})
      )
  }
  /** The jobs that wait for `known`, to look again when the queue stops. */
  const looks = new Set<() => void>()
  /** Resolves once the page knows who is here: at once when it does. */
  const known = async (): Promise<void> => {
    if (away() !== 'asking') return
    await new Promise<void>((resolve) => {
      let stop = () => {}
      const look = () => {
        if (away() === 'asking') return
        looks.delete(look)
        stop()
        resolve()
      }
      looks.add(look)
      stop = deps.onAway?.(look) ?? stop
    })
  }
  /** This queue's reader hears how a tip ended, also once their balance
   * takes no more. Never anybody else. */
  const hears = () => !!sameReader() || away() === 'closed'
  /** A tip stopped here before its voucher left, shaped as a refusal. */
  const stoppedHere = (code: string) =>
    Object.assign(new Error('stopped before it left'), {
      data: { code, message: 'The tip was not sent.' },
    })
  /** Thrown when the tip is not this page load's to send any more (rule 6):
   * the call is not made. Its code is no confirmed refusal, so a tip whose
   * voucher may have left stays not known. */
  const notThisLoad = Object.assign(new Error('not this page load'), {
    data: NOT_THIS_LOAD,
  })
  /** Thrown, shaped as a refusal, when a call went unanswered for
   * NO_ANSWER_MS: the flow stops at once and sends nothing new. */
  const NO_ANSWER = Object.assign(new Error('no answer'), {
    data: {
      code: 'NO_ANSWER',
      message: 'The server did not answer in time.',
    },
  })
  const find = (requestId: string) =>
    deps.outbox.list(binding.userId).find((e) => e.requestId === requestId)
  const mine = (entry: OutboxEntry) => deps.mine?.(entry) ?? true
  /** Rule 6: the entry is there, and it is still this load that sends it. */
  const ours = (requestId: string) => {
    const entry = find(requestId)
    return !!entry && mine(entry)
  }

  const lock =
    deps.lock ??
    ((name: string, fn: () => Promise<void>) =>
      withCrossTabLock(name, fn, { ifAvailable: true }))

  /** Whether the balance stopped taking tips before this one's turn came: it
   * ends here, its prepare closed. One that may have left does not. */
  function closedFirst(entry: OutboxEntry): boolean {
    if (!shut(entry)) return false
    const fresh = find(entry.requestId)
    if (!fresh || !mine(fresh) || mayHaveLeft(fresh)) return false
    if (deps.outbox.remove(fresh.requestId)) {
      dropPrepare(fresh)
      deps.report(fresh.requestId, { status: 'failed', code: NOT_SENT })
    }
    return true
  }

  /** One tip, run only by the tab that holds its lock (rule 5). */
  async function job(entry: OutboxEntry): Promise<void> {
    await known()
    if (closedFirst(entry) || !bound()) return
    const held = await lock(tipLockName(entry), () => run(entry))
    if (held.ran) return
    // 'held': another tab owns this tip, not a failure; this tab says it is
    // being checked, and learns the end from the server. 'lost': the lock
    // was taken away mid-run, so its outcome is not known here; the entry
    // stays for the next resume and the server's answer.
    // A request that failed in a browser that has locks proves nothing
    // about the tip: another tab may be running it. Treated as held.
    const locks = (deps.locksSupported ?? crossTabLocksSupported)()
    if (
      held.reason === 'held' ||
      held.reason === 'lost' ||
      (held.reason === 'unsupported' && locks)
    ) {
      if (bound()) deps.report(entry.requestId, { status: 'checking' })
      return
    }
    if (held.reason !== 'unsupported') return
    // No lock across tabs in this browser: nothing is sent from here.
    const fresh = find(entry.requestId)
    if (!fresh || !mine(fresh) || !bound()) return
    if (fresh.submit) deps.report(fresh.requestId, { status: 'checking' })
    else if (deps.outbox.remove(fresh.requestId))
      deps.report(fresh.requestId, { status: 'failed', code: NOT_SENT })
  }

  async function run(entry: OutboxEntry): Promise<void> {
    await known()
    if (closedFirst(entry)) return
    const c = bound()
    if (!c || c.keyId === null) return
    // Read again under the lock: another tab may have ended or renamed it.
    const fresh = find(entry.requestId)
    if (!fresh || !mine(fresh)) return
    if (Date.now() - fresh.createdAt > OUTBOX_TTL_MS) return
    let current = fresh.requestId
    // Whether a signed submit of this tip may have left the device: one
    // saved by an earlier page, or one this job saved (a submit is sent only
    // after its save held). Known here, never read back from storage.
    let saved = !!fresh.submit
    // Whether a voucher of this tip may have left the device: one an
    // earlier page saved, or a submit call that got past the guard here.
    let left = mayHaveLeft(fresh)
    // A prepare and a submit are made only while the tip is this load's.
    const guardOurs = <A extends unknown[], R>(
      call: (...args: A) => Promise<R>
    ) =>
      guard((...args: A) =>
        ours(current) ? call(...args) : Promise.reject<R>(notThisLoad)
      )
    const submitTip = guardOurs(deps.convex.submitTip)
    // A call with no answer after NO_ANSWER_MS is given up: the tip is not
    // known (`onLimit`), and every later call of this run is refused at
    // once, so the queue is free at the first limit. A late answer is not
    // read; the server's answer for the request id ends the tip
    // (lib/payments/reconcile.ts).
    let unanswered = false
    const limitMs = deps.noAnswerMs ?? NO_ANSWER_MS
    const timed = <R>(call: () => Promise<R>, onLimit?: () => void) =>
      unanswered
        ? Promise.reject<R>(NO_ANSWER)
        : new Promise<R>((resolve, reject) => {
            const limit = setTimeout(() => {
              unanswered = true
              onLimit?.()
              reject(NO_ANSWER)
            }, limitMs)
            call().then(
              (value) => {
                clearTimeout(limit)
                resolve(value)
              },
              (error) => {
                clearTimeout(limit)
                reject(error)
              }
            )
          })
    // A voucher saved here that never left, stopped by the guard: it waits
    // for its reader's press, like an unsigned tip (`waitsForReader`).
    const holdIfUnsent = () => {
      if (saved && !left) deps.outbox.update(current, { waiting: true })
    }
    // The control waits on the id it sent; a fresh prepare renames the entry.
    const first = fresh.originId ?? fresh.requestId
    let past = fresh.pastIds ?? []
    const ids = () => [...new Set([first, ...past, fresh.requestId, current])]
    // Before anything is asked of the server: the other tabs can then
    // always learn every id this tip has had.
    deps.noteIds?.(ids())
    const report = (job: JobStatus) => {
      deps.report(fresh.requestId, job)
      if (current !== fresh.requestId) deps.report(current, job)
    }
    const prepareTip = guardOurs(deps.convex.prepareTip)
    // Its reader closes it, also once their balance takes no more tips.
    const close = deps.convex.releasePrepare
    const releasePrepare =
      close &&
      (async (args: Parameters<typeof close>[0]) => {
        await known()
        if (away() === 'gone') throw NOT_THIS_READER
        return close(args)
      })
    /** Whether this job stopped as the reader's balance takes no more. */
    let closedHere = false
    const closed = () => {
      closedHere = true
      return stoppedHere('TAB_CLOSING')
    }
    /** Rule 8: why a tip whose voucher has not left goes no further. */
    const stops = () => {
      if (left || away() === 'gone' || !ours(current)) return null
      if (shut(fresh)) return closed()
      return pressTooOld(fresh.pressedAt ?? fresh.createdAt, Date.now())
        ? stoppedHere('TAB_PREPARE_EXPIRED')
        : null
    }
    /** Asks for a prepare. One refused for a prepare this queue gave up on
     * asks once more when that one is dropped (rule 7), unless it was given
     * up on itself by then. */
    const prepare: typeof prepareTip = (args) =>
      prepareTip(args).catch(async (error) => {
        const drop = drops.get(convexErrorCode(error)?.earlierRequestId ?? '')
        if (!drop) throw error
        await drop
        if (unanswered) throw error
        return prepareTip(args)
      })
    /** Set when a prepare is given up on: drops what it still prepares. */
    let dropLate = () => {}
    // A persisted entry can resume after a reload. Only offer a new tip once
    // the original has been discarded; otherwise keep its existing request.
    const finishRefusal = (code: string) => {
      // The reader may cancel the withdrawal: then only this is still true.
      if (closedHere) code = NOT_SENT
      const removed = deps.outbox.remove(current)
      // A tip that stays keeps its prepare too: its resume continues it.
      if (removed) dropLate()
      report(removed ? { status: 'failed', code } : { status: 'sending' })
    }
    /** Rule 6: the entry is there, and another page load has it now. */
    const givenUp = () => {
      try {
        const still = find(current)
        return !!still && !mine(still)
      } catch {
        // Storage cannot be read now: nothing says so.
        return false
      }
    }
    let outcome: TabTipOutcome
    try {
      outcome = await c.signer!.send(fresh, c.keyId, {
        // Each call checks the session again when it is made.
        prepareTip: async (args) => {
          const { requestId } = args
          let asked: ReturnType<typeof prepare>
          await known()
          if (shut(fresh)) {
            dropPrepare(fresh)
            throw closed()
          }
          const prepared = await timed(
            () => (asked = prepare(args)),
            () => {
              dropLate = () =>
                drops.set(
                  requestId,
                  asked
                    .then(({ prepareId }) =>
                      releasePrepare?.({ requestId, prepareId })
                    )
                    .catch(() => {})
                )
            }
          )
          // No signature begins while the page does not know who is here.
          await known()
          if (away() === 'gone') throw NOT_THIS_READER
          if (!shut(fresh)) return prepared
          const { prepareId } = prepared
          if (releasePrepare)
            await timed(() => releasePrepare({ requestId, prepareId })).catch(
              () => {}
            )
          throw closed()
        },
        releasePrepare:
          releasePrepare && ((args) => timed(() => releasePrepare(args))),
        submitTip: async (args) => {
          // In the moment it is saved, before the page can ask about it.
          if (away() === 'asking') await known()
          const why = stops()
          if (why) throw why
          if (bound() && ours(current)) {
            left = true
            unsent.delete(pressOf(fresh))
          }
          // Its voucher may be accepted: not known, said at once.
          return timed(
            () => submitTip(args),
            () => {
              if (sameReader()) report({ status: 'checking' })
            }
          )
        },
        newRequestId: deps.newRequestId,
        saveSubmit: (requestId, submit) => {
          const kept =
            ours(requestId) && deps.outbox.update(requestId, { submit })
          if (kept) {
            saved = true
            // Until its submit passes the guard, it has not left. An earlier
            // voucher of this press may have.
            if (!left) unsent.add(pressOf(fresh))
          }
          return kept
        },
        // Saved before the press's first signature: every later signature
        // for this press, on any resume, is bounded by it.
        noteSignBase: (base) =>
          away() !== 'gone' &&
          ours(current) &&
          deps.outbox.update(current, { signBase: base }),
        renameRequest: (from, to) => {
          if (!ours(from)) throw notThisLoad
          // The old voucher belongs to the old request: never resent
          // under the new one.
          const before = [...new Set([...past, from])].filter(
            (x) => x !== first
          )
          // The other tabs learn the new id before it is used; if the record
          // cannot hold it, the new id is not used (the flow stops, the tip
          // stays not known), so no tab ever reads a record missing an id.
          if (deps.noteIds && !deps.noteIds([...ids(), to]))
            throw new Error('Could not record the new tip request ID')
          if (
            !deps.outbox.update(from, {
              requestId: to,
              originId: first,
              replacesRequestId: from,
              // The new id's prepare is this press's own.
              freshUntil: undefined,
              // Every id the tip has had stays with it.
              pastIds: before,
              submit: undefined,
            })
          )
            throw new Error('Could not save the new tip request ID')
          past = before
          current = to
        },
      })
    } catch (error) {
      if (error === NOT_THIS_READER) holdIfUnsent()
      const n = (errors.get(fresh.requestId) ?? 0) + 1
      errors.set(fresh.requestId, n)
      if (current !== fresh.requestId) errors.set(current, n)
      await known()
      if (!hears()) return
      if (givenUp()) {
        report({ status: 'checking' })
        return
      }
      if (saved) {
        // It may have reached the server: leave it for resume, and for the
        // server's answer for its request id (lib/payments/reconcile.ts).
        report(n >= maxErrors ? { status: 'checking' } : { status: 'sending' })
        return
      }
      // No signed submit was saved, so none was sent: nothing left the
      // device.
      finishRefusal(NOT_SENT)
      return
    }
    if (outcome.kind === 'refused' && outcome.code === 'NOT_THIS_READER')
      holdIfUnsent()
    // The end goes to this queue's reader even while the engine briefly
    // lets no call start (a reconnect reloading the session); never to
    // another reader.
    await known()
    if (!hears()) return
    if (outcome.kind === 'accepted') {
      report({ status: 'sent' })
      return
    }
    // The page that asks the server about it says how it ended.
    if (givenUp()) {
      report({ status: 'checking' })
      return
    }
    // The signed voucher went and no answer came: not known until the
    // server's answer for this request ends it.
    if (outcome.kind === 'unconfirmed') {
      report({ status: 'checking' })
      return
    }
    if (outcome.kind === 'refused' && KEEP_ON_REFUSAL.has(outcome.code)) return
    // A voucher this job or an earlier page saved may have left: a refusal
    // made on the device (NOT_SENT after a resend's save) proves nothing.
    if (outcome.kind === 'refused' && outcome.code === NOT_SENT && saved) {
      report({ status: 'checking' })
      return
    }
    if (outcome.kind === 'refused' && tipOutcome(outcome.code) !== 'refused') {
      // A code that is not a confirmed refusal (a duplicate reference, an
      // unlisted code): after a signed submit it may have been accepted, so
      // the entry stays for the answer for its request id. With nothing signed,
      // nothing left the device.
      if (saved) report({ status: 'checking' })
      else finishRefusal(NOT_SENT)
      return
    }
    finishRefusal(
      outcome.kind === 'refused'
        ? outcome.code
        : outcome.kind === 'stopped'
          ? `STOPPED_${outcome.reason}`
          : 'UNREACHABLE'
    )
  }

  return {
    binding,
    enqueue(entry, atPress) {
      if (disposed || entry.userId !== binding.userId) return false
      if (!mine(entry)) return false
      const press = pressOf(entry)
      if (!closingsAt.has(press)) closingsAt.set(press, atPress ?? closings())
      if (atPress !== undefined && entry.submit) unsent.add(press)
      if (queued.has(entry.requestId)) return false
      if ((errors.get(entry.requestId) ?? 0) >= maxErrors) return false
      queued.add(entry.requestId)
      tail = tail
        .then(() => job(entry))
        .catch(() => {
          // A job never rejects the queue; its own catch reported it.
        })
        .finally(() => {
          queued.delete(entry.requestId)
        })
      return true
    },
    idle: () => tail,
    dispose() {
      disposed = true
      for (const look of [...looks]) look()
    },
  }
}
