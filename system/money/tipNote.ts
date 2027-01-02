import { labelAmount, type TipControlPhase } from './tip'
import type { TipOutcome } from './tipOutcome'

/**
 * The words above the tip button, and how a coded failure is drawn. Only a tip
 * that was refused, found or not confirmed needs them, so no page's first load
 * holds this file: it comes with the outcome table (./tipOutcome), which the
 * money layer loads, and the tip control reads both from ./outcomeRegistry.
 */

/**
 * Refusal codes that make no promise about a charge, so no surface may say
 * "You were not charged." for them. `TAB_NOT_ACCEPTED`: a receipt accepted
 * earlier closed unpaid, rejected or reset, and a partial payment may have
 * come before the closure. `OUTCOME_LOST`: nobody can tell any more whether
 * the tip was sent. The one list: the tip outcome table
 * (`tipOutcome.ts`) and the reader's words (`refusalWords.ts`) follow it.
 */
export const CHARGE_NOT_CLAIMED: ReadonlySet<string> = new Set([
  'TAB_NOT_ACCEPTED',
  // Only the current press was refused. Another wallet may have paid.
  'TAB_READER_CHANGED',
  // A different edition tells us nothing about an earlier tip.
  'WORDS_CHANGED',
  'OUTCOME_LOST',
])

/** The line that explains a refusal (it takes focus), if any. A phase that has
 * one reads as checking until this file is there (`phaseUntilKnown`, ./tip). */
export function tipNote(state: TipControlPhase): string | null {
  if (state.phase === 'failed' && state.lost) return TIP_LOST_WORDS
  if (state.phase === 'failed' && state.noChargeClaim)
    return state.final ? TIP_FINAL_REFUSAL_SHORT : NOT_COMPLETED.press
  if (state.phase === 'failed')
    return state.final ? TIP_FINAL_REFUSAL_WORDS : TIP_REFUSED_WORDS
  if (state.phase === 'found') {
    const { amount, writerName, targetLabel } = state.receipt
    return `Previous tip found: ${labelAmount(amount)} to ${writerName}${
      targetLabel ? `, for ${targetLabel}` : ''
    }. Nothing more was sent.`
  }
  if (state.phase === 'unconfirmed')
    return state.earlier
      ? 'We can’t confirm an earlier tip. Check Balance.'
      : TIP_UNCONFIRMED_WORDS
  return null
}

/** A refused tip, with no claim about a charge. */
export const TIP_NOT_THROUGH_WORDS = 'That tip did not go through.'

/**
 * A tip that did not complete, for a code or an end that makes no promise
 * about a charge: part of it may have been paid before it closed. No words
 * about a charge or an amount. The one place for them: the press refused
 * (`CHARGE_NOT_CLAIMED`), an earlier tip for the same choice that ended as
 * failed, and this page's own request that ended so while the bar held it.
 */
export const NOT_COMPLETED = {
  press: 'That tip did not complete.',
  earlier: 'Your earlier tip did not complete.',
  own: 'Your tip did not complete.',
} as const

/** A tip that is over, and nobody can tell whether it was sent: the server's
 * data was put back to a copy that may lack its receipt. */
export const TIP_LOST_WORDS = 'We can’t tell whether this tip was sent.'

/** The note for a refused tip the reader can try again. */
export const TIP_REFUSED_WORDS = `${TIP_NOT_THROUGH_WORDS} You were not charged.`

/** A refusal no retry can change (`final`), in short: what a page shows
 * after the reader moved on (Keep reading), in its own place. */
export const TIP_FINAL_REFUSAL_SHORT = 'Tips on this article are not working.'

/** The note for a refusal no retry can change (`final`): true whether the
 * browser stopped it before signing or the server refused it after. */
export const TIP_FINAL_REFUSAL_WORDS = `${TIP_FINAL_REFUSAL_SHORT} You were not charged.`

/** The note for a tip whose outcome could not be confirmed here. */
export const TIP_UNCONFIRMED_WORDS =
  'Not confirmed. If it went through, Balance lists it.'

/**
 * The phase the control draws: a `failed` phase that carries a code is
 * drawn by that code's outcome, so `state` can be the money layer's phase
 * as is and never says "not charged" for a tip that may have been accepted.
 * `outcomeOf` is `tipOutcome` (system/money/tipOutcome.ts). Every other
 * phase is drawn as given.
 */
export function phaseShown(
  state: TipControlPhase,
  outcomeOf: (code: string) => TipOutcome
): TipControlPhase {
  if (state.phase !== 'failed' || state.code === undefined) return state
  const outcome = outcomeOf(state.code)
  return outcome === 'refused'
    ? {
        phase: 'failed',
        amount: state.amount,
        ...(state.final ? { final: state.final } : {}),
        ...(CHARGE_NOT_CLAIMED.has(state.code)
          ? { noChargeClaim: true as const }
          : {}),
        ...(state.code === 'OUTCOME_LOST' ? { lost: true as const } : {}),
      }
    : outcome === 'sent'
      ? { phase: 'sent', amount: state.amount }
      : { phase: 'checking', amount: state.amount }
}
