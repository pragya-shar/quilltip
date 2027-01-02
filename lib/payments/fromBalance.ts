/**
 * How a tip ended that its reader sent from Balance with Send, for the words
 * that Balance or the bar has for a tip which nobody waits for any more
 * (./earlierEnds.ts; `scripts/payments/send-from-balance.test.ts`).
 */
import { tipOutcome } from '@/system/money/tipOutcome'
import type { EarlierOutcome } from './earlierEnds'
import type { JobStatus } from './tip-machine'

/**
 * Refusals that do not say how this tip ended, or not by themselves.
 * - `TAB_NOT_ACCEPTED`: accepted once, and closed unpaid. Part of it may have
 *   been paid. Balance lists it.
 * - `EARLIER_TIP_SENT`: a saved first tip for the same choice was sent, and
 *   this one was not. Balance lists that one, and the bar has its words.
 * - `NOT_SENT`, `UNREACHABLE`, `TAB_READER_CHANGED`: this press sent nothing.
 *   The same tip may have gone out by another press meanwhile, and
 *   Balance lists that one: no words about a charge, and no second press.
 * - `WORDS_CHANGED`: the same, where the article no longer has the words of
 *   this tip. Another press for it would stop in the same way.
 * - The others name another tip of its reader, and nobody knows yet how that
 *   one ends: no words may say that nothing was charged.
 */
const NOT_BY_ITSELF: Readonly<Record<string, EarlierOutcome>> = {
  TAB_NOT_ACCEPTED: 'not-completed',
  EARLIER_TIP_SENT: 'sent',
  NOT_SENT: 'stopped',
  UNREACHABLE: 'stopped',
  TAB_READER_CHANGED: 'stopped',
  WORDS_CHANGED: 'stopped',
  TAB_TIP_PENDING: 'lost',
  TAB_FIRST_TIP_HELD: 'lost',
  HOLD_LIVE: 'lost',
  OUTCOME_LOST: 'lost',
}

/** Null for a report that is no end, and for a tip that was sent: Balance
 * lists that one by itself, and says nothing more. */
export function fromBalanceOutcome(job: JobStatus): EarlierOutcome | null {
  if (job.status !== 'failed') return null
  const { code } = job
  if (Object.hasOwn(NOT_BY_ITSELF, code)) return NOT_BY_ITSELF[code]!
  return tipOutcome(code) === 'refused' ? 'not-sent' : 'lost'
}
