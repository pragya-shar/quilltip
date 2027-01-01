/**
 * How the tips of earlier page loads ended, until the reader was told once
 * (`scripts/payments/earlier-ends.test.ts`). Kept in this page's memory only.
 *
 * Nobody pressed anything for these, so they are said where the reader is:
 * in the tip bar when it is on the same article, otherwise in Balance, and
 * never in both. Balance lists a tip that was sent, or that did not complete,
 * by itself; so only one that was not sent, one whose "Send" was stopped, or
 * one of which nobody can tell whether it was sent, has a row of its own there.
 */
import type { OutboxEntry } from './outbox'
import { EXPIRED_CONFIRMED, OUTCOME_LOST } from './reconcile'
import type { JobStatus } from './tip-machine'

/** `stopped`: the press on "Send" sent nothing. It says nothing of a charge:
 * the same tip may have gone out by another press (./fromBalance.ts). */
export type EarlierOutcome =
  | 'sent'
  | 'not-sent'
  | 'stopped'
  | 'not-completed'
  | 'lost'
/** The ones that Balance does not list by itself. */
export type OwnRow = Extract<EarlierOutcome, 'not-sent' | 'stopped' | 'lost'>
const hasOwnRow = (outcome: EarlierOutcome): outcome is OwnRow =>
  outcome === 'not-sent' || outcome === 'stopped' || outcome === 'lost'

export type EarlierEnd = {
  /** The signed-in user and session it belongs to. */
  pair: string
  /** Every request id the tip has had. */
  ids: readonly string[]
  entry: OutboxEntry
  outcome: EarlierOutcome
  /** Who tells the reader: Balance, or the one bar it names. None yet:
   * neither has been on screen since. */
  place?: 'balance' | { bar: object }
}

/** What a tip's last report means here; null for one that is no end. */
export function earlierOutcome(job: JobStatus): EarlierOutcome | null {
  if (job.status === 'sent') return 'sent'
  if (job.status !== 'failed') return null
  if (job.code === OUTCOME_LOST) return 'lost'
  return job.code === EXPIRED_CONFIRMED ? 'not-sent' : 'not-completed'
}

let ends: readonly EarlierEnd[] = []
/** The ids this page has asked about itself: the server's list of recent
 * tips says nothing more about them. */
const known = new Set<string>()
let version = 0
const listeners = new Set<() => void>()
const set = (next: readonly EarlierEnd[]) => {
  if (next.length === ends.length && next.every((end, i) => end === ends[i]))
    return
  ends = next
  version += 1
  for (const listener of listeners) listener()
}

export const earlierEnds = {
  /** This page asks about these ids itself. */
  note(ids: readonly string[]) {
    for (const id of ids) known.add(id)
  },
  knows: (id: string) => known.has(id),
  /** `inBalance`: only Balance tells it. The reader is there now, also over an
   * article, or it is told as Balance opens next. */
  add(end: EarlierEnd, inBalance: boolean) {
    earlierEnds.note(end.ids)
    // Said already, or about to be: one end for each tip.
    if (ends.some(({ ids }) => ids.some((id) => end.ids.includes(id)))) return
    if (!inBalance) return set([...ends, end])
    if (hasOwnRow(end.outcome)) set([...ends, { ...end, place: 'balance' }])
  },
  /** The newest one that `bar`, a bar on this article, has to tell: neither
   * Balance nor another bar has told it. */
  forBar: (
    pair: string | null,
    articleId: string,
    bar: object
  ): EarlierEnd | null =>
    ends.findLast(
      (end) =>
        end.pair === pair &&
        end.entry.articleId === articleId &&
        (!end.place || (end.place !== 'balance' && end.place.bar === bar))
    ) ?? null,
  /** `bar` shows it now. */
  inBar(id: string, bar: object) {
    set(
      ends.map((end) =>
        !end.place && end.ids.includes(id) ? { ...end, place: { bar } } : end
      )
    )
  },
  /** Balance is on screen: it tells what no bar has told. */
  takeForBalance() {
    set(
      ends.flatMap((end) =>
        end.place
          ? [end]
          : hasOwnRow(end.outcome)
            ? [{ ...end, place: 'balance' as const }]
            : []
      )
    )
  },
  /** The reader left Balance: its ends are told. */
  leftBalance() {
    set(ends.filter(({ place }) => place !== 'balance'))
  },
  inBalance: (pair: string | null): EarlierEnd[] =>
    ends.filter((end) => end.pair === pair && end.place === 'balance'),
  /** Told: it is said nowhere again. */
  told(id: string) {
    set(ends.filter(({ ids }) => !ids.includes(id)))
  },
  /** Another reader or session here, or nobody: nothing of the last stays. */
  keepOnly(pair: string | null) {
    set(ends.filter((end) => end.pair === pair))
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  version: () => version,
}
