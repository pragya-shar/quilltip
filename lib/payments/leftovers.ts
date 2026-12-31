/**
 * The tips of other page loads: this page only learns how they ended, and
 * closes what is still open (`scripts/payments/leftovers.test.ts`).
 *
 * Rules:
 *
 * 1. **Never sent from here.** Nothing in this file prepares, signs or
 *    submits. A tip that never left goes out again only on a press.
 * 2. **Taken over first.** A tip is closed only by a page that holds the lock
 *    of the load it was pressed on, and has written "taken over" into its
 *    entry. That load, if it ever runs on, then finds that it may not send.
 *    While the lock is held elsewhere, the tip is that page's: here it only
 *    reads as being checked, and only an acceptance ends it (the session
 *    lists it, so nothing is asked before).
 * 3. **Only the server's answer ends it.** "Not sent" needs an answer for
 *    every id the tip has had: closed, or nothing at all when the tip was
 *    never signed. An open one is closed by its request id, and only the
 *    server's `true` counts as closed. A `false`, a refusal, a lost question
 *    and an id the answer leaves out prove nothing: it is asked again. A tip
 *    whose end the server cannot know any more is not called "not sent"
 *    (rule 5 in lib/payments/reconcile.ts).
 * 4. **An acceptance wins.** Under any of its ids it ends the tip as sent.
 *    Its amount stays off the balance until the page has read one that lists
 *    it (`counted`), and at the longest until the next look: the entry is
 *    kept that long.
 * 5. **No clock decides.** Time only says when to ask again.
 */
import {
  crossTabLocksSupported,
  withCrossTabLock,
  type CrossTabLockResult,
} from '@/lib/browser/crossTabLock'
import { clocksNow } from './firstTipRequest'
import { idsOf, type Outbox, type OutboxEntry } from './outbox'
import { loadLockName } from './pageLoad'
import {
  EXPIRED_CONFIRMED,
  MOST_FOLLOWED,
  OUTCOME_LOST,
  PREPARE_KEY,
  conclude,
  datedAfterSigning,
  isLost,
  keysOf,
  nextAskIn,
  readBy,
  stillAsAsked,
  type RequestAnswer,
} from './reconcile'
import { tipLockName } from './send-queue'
import type { JobStatus } from './tip-machine'

/** A prepared row to close; its id only where a signed voucher names it. */
export type OpenRow = { requestId: string; prepareId?: string }

export type LeftoverStep =
  /** Nothing more is known now. */
  | { do: 'wait' }
  /** The server named more ids of the same tip. */
  | { do: 'ask'; ids: string[] }
  | { do: 'close'; rows: OpenRow[] }
  /** `sameId`: the server never had it, so a new press may use its id. */
  | { do: 'end'; job: JobStatus; sameId: boolean }

const signed = (entry: OutboxEntry) => !!entry.submit || !!entry.signBase

/** Every key the server knows a tip by, those of the entry and `more`. */
export const leftoverKeys = (
  entry: OutboxEntry,
  more: readonly string[] = []
): string[] => [...new Set([...more, ...keysOf(entry)])]

/**
 * What the answers for all of a tip's keys (`leftoverKeys`) allow now.
 * `stuck`: the ids the server would not close, prepared in another session;
 * they end by the server's own window.
 */
export function leftoverStep(
  entry: OutboxEntry,
  keys: readonly string[],
  answers: ReadonlyMap<string, RequestAnswer>,
  stuck: ReadonlySet<string> = new Set()
): LeftoverStep {
  const given = keys.map((key) => answers.get(key))
  if (given.some((answer) => answer?.state === 'accepted')) {
    // No refusal can come of this, so no clock is read.
    const ended = conclude(entry, answers, 0, [...keys], false)
    // A receipt with no amount cannot be named: it stays not known.
    return ended ? { do: 'end', job: ended.job, sameId: false } : { do: 'wait' }
  }
  const newIds = given.flatMap((answer) =>
    answer?.state === 'closed' &&
    answer.replacedByRequestId &&
    !keys.includes(answer.replacedByRequestId)
      ? [answer.replacedByRequestId]
      : []
  )
  if (newIds.length > 0) return { do: 'ask', ids: [...new Set(newIds)] }
  // One question it did not answer, or a row that is not this reader's. Not
  // where nobody can tell any more how the tip ended: what is still open is
  // closed first.
  const lost = isLost(given.filter((answer) => answer?.state !== 'open'))
  if (
    given.some((answer) => !answer) ||
    (!lost && given.some((answer) => answer!.state === 'unknown'))
  )
    return { do: 'wait' }
  const rows = new Map<string, OpenRow>()
  for (const answer of given) {
    if (
      answer!.state !== 'open' &&
      !(answer!.state === 'closed' && answer!.mayRefresh)
    )
      continue
    const key = answer!.requestId
    // The row a signed voucher names is the row of the tip's present id.
    const requestId = key.startsWith(PREPARE_KEY) ? entry.requestId : key
    if (stuck.has(requestId)) return { do: 'wait' }
    rows.set(requestId, {
      requestId,
      ...(entry.submit?.prepareId && requestId === entry.requestId
        ? { prepareId: entry.submit.prepareId }
        : {}),
    })
  }
  // The tip's present id first: the server says "closed" of an older one only
  // when nothing that took its place can be accepted.
  const own = rows.get(entry.requestId)
  rows.delete(entry.requestId)
  const open = [...(own ? [own] : []), ...rows.values()]
  if (open.length > 0) return { do: 'close', rows: open }
  if (lost)
    return {
      do: 'end',
      job: { status: 'failed', code: OUTCOME_LOST },
      sameId: false,
    }
  // Every id is closed, or the server has nothing under it. For a signed tip
  // "nothing" counts only when the server looked after its prepare had ended.
  const over = given.every(
    (answer) =>
      answer!.state === 'closed' ||
      !signed(entry) ||
      datedAfterSigning(entry, answer)
  )
  // A voucher that names no prepared row cannot be shown to be dead.
  if (!over || (entry.submit && !entry.submit.prepareId)) return { do: 'wait' }
  const partlyPaid = given.some(
    (answer) =>
      answer!.state === 'closed' && answer!.code === 'TAB_NOT_ACCEPTED'
  )
  return {
    do: 'end',
    job: {
      status: 'failed',
      code: partlyPaid ? 'TAB_NOT_ACCEPTED' : EXPIRED_CONFIRMED,
    },
    sameId: !signed(entry) && answers.get(entry.requestId)?.state === 'none',
  }
}

export type LeftoverDeps = {
  /** This reader's tips of other loads, as storage has them now. */
  list(): OutboxEntry[]
  outbox: Pick<Outbox, 'takeOver' | 'remove'>
  /** The session this page has read lists the tip as accepted. */
  counted(entry: OutboxEntry): boolean
  /** More ids another tab wrote down for the tip (lib/payments/tipEnds.ts). */
  moreIds(entry: OutboxEntry): string[]
  /** The server's answers; null when it could not be asked, or was silent. */
  ask(keys: string[]): Promise<Map<string, RequestAnswer> | null>
  /** Closes a prepared tip. True: it can no longer be accepted. False: the
   * server would not. Null: no answer. */
  close(row: OpenRow, entry: OutboxEntry): Promise<boolean | null>
  /** The page is on screen's side and its session names this reader. */
  mayAsk(): boolean
  report(ids: string[], job: JobStatus, entry: OutboxEntry): void
  /** Nothing was ever made for it: the next press of it keeps its id. */
  neverLeft(entry: OutboxEntry): void
  lock?(
    name: string,
    fn: () => Promise<void>,
    options: { ifAvailable?: boolean; signal?: AbortSignal }
  ): Promise<CrossTabLockResult<void>>
  locksSupported?(): boolean
}

export type Leftovers = {
  /** Looks now. A round still under way is given up when `again`. */
  check(again?: boolean): void
  /** Gives up what is under way and lets every lock go. */
  stop(): void
}

type Round = {
  live: boolean
  /** Resolves when it is given up, or done. */
  over: Promise<void>
  end(): void
  /** Resolves when it holds no lock any more. */
  free: Promise<unknown>
}

/** The first wait between two looks; `nextAskIn` lengthens it. */
const FIRST_WAIT_MS = 5_000
/** Answers followed for one tip in one round. */
const MAX_TURNS = 6

export function createLeftovers(deps: LeftoverDeps): Leftovers {
  const lock = deps.lock ?? withCrossTabLock
  const locksSupported = deps.locksSupported ?? crossTabLocksSupported
  /** The round under way: its end lets its locks go. */
  let round: Round | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let wait = FIRST_WAIT_MS
  let stopped = false
  /** Tips said to be checked, tips accepted at the last look, ids the server
   * would not close, and the locks waited for. */
  const told = new Set<string>()
  const accepted = new Set<string>()
  const stuck = new Set<string>()
  const waiting = new Map<string, AbortController>()

  const lockOf = (entry: OutboxEntry) =>
    entry.load ? loadLockName(entry.load) : tipLockName(entry)

  const say = (entry: OutboxEntry, job: JobStatus, more: string[] = []) =>
    deps.report([...new Set([...idsOf(entry), ...more])], job, entry)

  /** Taken out for good. False when storage still holds it. */
  const forget = (entry: OutboxEntry) => {
    if (!deps.outbox.remove(entry.requestId)) return false
    accepted.delete(entry.requestId)
    return true
  }

  /** Asks and closes until the tip has an end or no answer is left. */
  async function settle(
    entry: OutboxEntry,
    /** This page has it: closed here, and may end as not sent. */
    ours: boolean,
    answers: Map<string, RequestAnswer>,
    live: () => boolean
  ) {
    let keys = leftoverKeys(entry, deps.moreIds(entry))
    const askAlso = async (more: string[]) => {
      const got = await deps.ask(more)
      if (!got || !live()) return false
      for (const [key, answer] of got) answers.set(key, answer)
      return true
    }
    let turn = 0
    let followed = 0
    while (turn < MAX_TURNS) {
      const read = readBy(entry, answers, clocksNow(), false)
      const step = leftoverStep(entry, keys, read, stuck)
      if (step.do === 'wait') return
      if (step.do === 'ask') {
        // One id after the other takes no turn of the rest.
        if (++followed > MOST_FOLLOWED) return
        keys = [...keys, ...step.ids]
        if (!(await askAlso(step.ids))) return
        continue
      }
      turn += 1
      if (step.do === 'end') {
        if (step.job.status !== 'failed') {
          // Rule 4: kept until the next look unless its amount counts now.
          if (!deps.counted(entry) || !forget(entry))
            accepted.add(entry.requestId)
          say(entry, step.job, keys)
          return
        }
        if (!ours) return
        // Decided on the entry as it is now, not on the copy asked with.
        const now = deps
          .list()
          .find(({ requestId }) => requestId === entry.requestId)
        if (!now || !stillAsAsked(entry, now) || !forget(entry)) return
        if (step.sameId) deps.neverLeft(entry)
        say(entry, step.job, keys)
        return
      }
      if (!ours) return
      for (const row of step.rows) {
        const closed = await deps.close(row, entry)
        if (closed === null || !live()) return
        const rowKeys = [
          row.requestId,
          ...(row.prepareId ? [PREPARE_KEY + row.prepareId] : []),
        ]
        if (closed) {
          for (const key of rowKeys)
            answers.set(key, { requestId: key, state: 'closed' })
          continue
        }
        // It would not. Accepted meanwhile, over by itself, or prepared in
        // another session: only the server can say which.
        if (!(await askAlso(rowKeys))) return
        for (const key of rowKeys) {
          const answer = answers.get(key)
          if (answer?.state === 'open') stuck.add(row.requestId)
          // Over in any case, and not this session's to clear away.
          if (answer?.state === 'closed')
            answers.set(key, { ...answer, mayRefresh: undefined })
        }
      }
    }
  }

  async function look(
    entries: OutboxEntry[],
    ours: boolean,
    live: () => boolean
  ) {
    if (entries.length === 0) return
    const answers = await deps.ask([
      ...new Set(
        entries.flatMap((entry) => leftoverKeys(entry, deps.moreIds(entry)))
      ),
    ])
    if (!answers || !live()) return
    for (const entry of entries) {
      await settle(entry, ours, answers, live)
      if (!live()) return
    }
  }

  /** Another page's tips: only one that the session lists has an end here. */
  const lookOnly = (entries: OutboxEntry[], live: () => boolean) =>
    look(entries.filter(deps.counted), false, live)

  /** This page has them: taken over, before the first question about them.
   * Where that cannot be written, they are looked at only. */
  async function takeAndLook(entries: OutboxEntry[], live: () => boolean) {
    if (!live()) return
    const taken = entries.filter(({ requestId }) =>
      deps.outbox.takeOver(requestId)
    )
    await look(taken, true, live)
    if (live())
      await lookOnly(
        entries.filter((entry) => !taken.includes(entry)),
        live
      )
  }

  /** Looks again when the page that holds these tips lets them go. */
  function waitFor(name: string) {
    if (waiting.has(name)) return
    const given = new AbortController()
    waiting.set(name, given)
    void lock(name, async () => {}, { signal: given.signal })
      .catch(() => null)
      .then((held) => {
        if (waiting.get(name) === given) waiting.delete(name)
        if (held?.ran && !stopped) check(true)
      })
  }

  async function run(mine: Round, before: Round | null) {
    // The round given up for this one frees its locks first.
    await before?.free
    const live = () => mine.live && deps.mayAsk()
    if (!live()) return
    // Accepted at the last look: the page has read the balance since.
    for (const entry of deps.list())
      if (accepted.has(entry.requestId)) forget(entry)
    const groups = new Map<string, OutboxEntry[]>()
    for (const entry of deps.list()) {
      const name = lockOf(entry)
      groups.set(name, [...(groups.get(name) ?? []), entry])
      if (told.has(entry.requestId)) continue
      told.add(entry.requestId)
      say(entry, { status: 'checking' })
    }
    const asked = [...groups].map(([name, entries]) => {
      const held = lock(
        name,
        // Given up (the page is put away, or looks again): the lock goes at
        // once, whatever is still under way.
        () => Promise.race([mine.over, takeAndLook(entries, live)]),
        { ifAvailable: true }
      ).catch(() => null)
      return { name, entries, held }
    })
    mine.free = Promise.all(asked.map(({ held }) => held))
    await Promise.all(
      asked.map(async ({ name, entries, held }) => {
        const result = await held
        if (!live() || result?.ran) return
        // No locks in this browser: no page of it sends anything either.
        if (result?.reason === 'unsupported' && !locksSupported())
          return takeAndLook(entries, live)
        waitFor(name)
        await lookOnly(entries, live)
      })
    )
  }

  function check(again = false) {
    if (stopped || (round?.live && !again)) return
    clearTimeout(timer)
    const before = round
    before?.end()
    round = null
    if (deps.list().length === 0) {
      wait = FIRST_WAIT_MS
      return
    }
    let end = () => {}
    const over = new Promise<void>((resolve) => {
      end = resolve
    })
    const mine: Round = {
      live: true,
      over,
      end() {
        mine.live = false
        end()
      },
      free: before?.free ?? Promise.resolve(),
    }
    round = mine
    void run(mine, before)
      .catch(() => {})
      .finally(() => {
        const given = !mine.live
        mine.end()
        if (given || stopped) return
        // The next look, while any tip here has no end.
        const left = deps.list()
        if (left.length === 0) return
        wait = nextAskIn(left, Date.now(), wait)
        timer = setTimeout(() => check(), wait)
      })
  }

  return {
    check,
    stop() {
      stopped = true
      clearTimeout(timer)
      round?.end()
      for (const each of waiting.values()) each.abort()
      waiting.clear()
    },
  }
}
