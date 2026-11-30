import type { MoneyValue } from './figure'
import type { TipOutcome } from './tipOutcome'
// The outcome table and `phaseAfterFailure` are in ./tipOutcome, which this
// file never imports: the table stays out of a page's first load.
import { firstName } from './firstName'

/**
 * The tip control's phases. Structurally the same as `TipPhase`
 * in lib/payments/types.ts, so a surface passes `useTip(...).state` straight
 * in. Sent only after the server accepted; there is no Undo. "Refused" is
 * `failed` (the server said no) or `needs-funds` (checked before sending);
 * "unavailable" is the control's `unavailable` prop.
 *
 * `holding` is the hold before sending, between `idle` and `sending`: the
 * tip can still be cancelled; the control's `hold` prop carries Cancel and
 * +$1. `other` is the slot for one more phase the money layer adds, with
 * its own words.
 */
/** A receipt's own facts, as the screen names them. */
export type FoundReceipt = {
  amount: MoneyValue
  writerName: string
  /** "“Twenty grams”", "a line of “Twenty grams”"; null when unknown. */
  targetLabel: string | null
}

export type TipControlPhase =
  | { phase: 'idle' }
  | { phase: 'holding'; amount: MoneyValue }
  | { phase: 'sending'; amount: MoneyValue }
  /** Accepted: this tip, to this writer, for this article or line. */
  | {
      phase: 'sent'
      amount: MoneyValue
      /** The request it answers, when the money layer follows one. */
      requestId?: string
    }
  /**
   * A receipt was found for this tip's reference, and it is not the tip the
   * reader chose (another amount, writer, article or line). The control
   * says what that receipt is, from its own facts, and marks nothing here:
   * the button is the usual one, and a new tip takes a fresh press.
   */
  | { phase: 'found'; receipt: FoundReceipt }
  /**
   * It could not be confirmed here whether the tip went through (the money
   * layer cannot ask about every id it had). No promise either way: the
   * main button opens Balance, and tipping again is a separate, smaller
   * button ("Tip $1 again", `onTipAgain`).
   */
  | { phase: 'unconfirmed'; amount: MoneyValue }
  /**
   * A failure. With a `code` (the money layer's `failed` phase passed as
   * is), the control draws it by the code's outcome (`phaseShown`): only a
   * confirmed refusal says nothing was paid; any other code is `checking`.
   * Without a code, the caller has already decided it is a refusal.
   * `final`: a refusal no retry can change (the prepared tip does not
   * match the article, writer, tab or token: `mismatch`). The control
   * then offers no Try again, only Keep reading.
   */
  | {
      phase: 'failed'
      amount: MoneyValue
      code?: string
      final?: 'mismatch'
    }
  /** Sent, and its answer lost: it may have been accepted. The page
   * reconciles it with the same request; nothing new is sent meanwhile. */
  | {
      phase: 'checking'
      amount: MoneyValue
      /** The request the tip was sent with, when known. */
      requestId?: string
    }
  | { phase: 'offline'; amount: MoneyValue }
  | { phase: 'needs-funds'; amount: MoneyValue; available: MoneyValue | null }
  | {
      phase: 'other'
      words: string
      amount: MoneyValue
      busy: boolean
      /** A second, smaller line inside the button: what the wait is
       * ("Opening your account"). Inside it, so nothing around moves. */
      detail?: string
    }

/** The amount as a label says it: the short text when the money layer
 * gives one ("$1"), else the display text ("$1.00"). */
export function labelAmount(value: MoneyValue): string {
  return value.short ?? value.display
}

/**
 * The amount the tip button states and a press sends: one value for both.
 * Idle: the chosen amount. After a refusal or a short balance: the amount
 * chosen since, else the one that was tried. Every other phase: the
 * phase's own. Null when there is none (the press opens the amount tray).
 */
export function buttonAmount(
  state: TipControlPhase,
  amount: MoneyValue | null
): MoneyValue | null {
  switch (state.phase) {
    case 'idle':
    case 'found':
    case 'unconfirmed':
      return amount
    // A refusal no retry can change sends nothing.
    case 'failed':
      return state.final ? null : (amount ?? state.amount)
    case 'needs-funds':
      return amount ?? state.amount
    default:
      return state.amount
  }
}

/**
 * How long the button ignores presses after the phase becomes this one, in
 * ms. A refusal or a short balance turns the button into another action
 * (Try again, Add money): the second tap of a double tap that sent the
 * first must not start it.
 */
export function pressHoldAfter(
  phase: TipControlPhase['phase'],
  from?: TipControlPhase['phase']
): number {
  return phase === 'failed' ||
    phase === 'needs-funds' ||
    phase === 'found' ||
    phase === 'unconfirmed' ||
    // A tip that was not known: a new one takes a fresh press.
    from === 'checking'
    ? 500
    : 0
}

/**
 * Whether the reader may choose the amount in this phase: only where the
 * button's amount is the chosen one (`buttonAmount` reads it). In every
 * other phase the amount is the phase's own, so the amount control is not
 * shown and the words and the press can never differ.
 */
export function amountChoosable(state: TipControlPhase): boolean {
  return (
    state.phase === 'idle' ||
    state.phase === 'found' ||
    state.phase === 'unconfirmed' ||
    (state.phase === 'failed' && !state.final) ||
    state.phase === 'needs-funds'
  )
}

// How a tip's words name the writer: its own module (system/money/firstName.ts).
export { FIRST_NAME_MAX, firstName } from './firstName'

/**
 * The words on the tip button for a phase, and the amount apart from them:
 * the words may be cut with an ellipsis, the amount never is.
 */
export function tipButtonParts(
  state: TipControlPhase,
  amount: MoneyValue | null,
  target: 'article' | 'passage',
  recipient = ''
): { words: string; amount: string | null } {
  switch (state.phase) {
    case 'holding':
    case 'sending':
      return { words: 'Sending', amount: labelAmount(state.amount) }
    case 'sent':
      return { words: 'Sent', amount: labelAmount(state.amount) }
    // Not known yet: no promise about money, and no new tip.
    case 'checking':
      return { words: 'Checking your tip', amount: labelAmount(state.amount) }
    // After a refusal the reader may choose another amount: the button
    // states the amount it will send now, as the amount control does.
    case 'failed':
      // A refusal no retry can change: nothing to try again.
      if (state.final) return { words: 'Keep reading', amount: null }
      return {
        words: 'Try again: tip',
        amount: labelAmount(buttonAmount(state, amount)!),
      }
    case 'offline':
      return { words: 'Offline. You can tip when you reconnect.', amount: null }
    case 'needs-funds':
      return {
        words: 'Add money to tip',
        amount: labelAmount(buttonAmount(state, amount)!),
      }
    case 'other':
      return { words: state.words, amount: labelAmount(state.amount) }
    // A previous tip was found: the note says what it was; the button is
    // the usual one for this article or line.
    // Could not be confirmed here: the main action opens Balance; tipping
    // again is the control's separate, smaller button.
    case 'unconfirmed':
      return { words: 'Open Balance', amount: null }
    case 'found':
    case 'idle': {
      if (!amount) return { words: 'Choose an amount', amount: null }
      if (target === 'passage')
        return { words: 'Tip this line', amount: labelAmount(amount) }
      return {
        words: `Tip ${firstName(recipient)}`,
        amount: labelAmount(amount),
      }
    }
  }
}

/** The whole label, as a screen reader and a test read it. */
export function tipButtonLabel(
  state: TipControlPhase,
  amount: MoneyValue | null,
  target: 'article' | 'passage',
  recipient = ''
): string {
  const parts = tipButtonParts(state, amount, target, recipient)
  return parts.amount ? `${parts.words} ${parts.amount}` : parts.words
}

/** The line that explains a refusal (it takes focus), if any. */
export function tipNote(state: TipControlPhase): string | null {
  if (state.phase === 'failed')
    return state.final ? TIP_FINAL_REFUSAL_WORDS : TIP_REFUSED_WORDS
  if (state.phase === 'found') {
    const { amount, writerName, targetLabel } = state.receipt
    return `Previous tip found: ${labelAmount(amount)} to ${writerName}${
      targetLabel ? `, for ${targetLabel}` : ''
    }. Nothing more was sent.`
  }
  if (state.phase === 'unconfirmed') return TIP_UNCONFIRMED_WORDS
  return null
}

/** The note for a refused tip the reader can try again. */
export const TIP_REFUSED_WORDS =
  'That tip did not go through. You were not charged.'

/** A refusal no retry can change (`final`), in short: what a page shows
 * after the reader moved on (Keep reading), in its own place. */
export const TIP_FINAL_REFUSAL_SHORT =
  'Tips on this article are not working right now.'

/** The note for a refusal no retry can change (`final`): true whether the
 * browser stopped it before signing or the server refused it after. */
export const TIP_FINAL_REFUSAL_WORDS = `${TIP_FINAL_REFUSAL_SHORT} This tip did not go through, and you were not charged.`

/** The note for a tip whose outcome could not be confirmed here. */
export const TIP_UNCONFIRMED_WORDS =
  'This tip could not be confirmed here. It may have gone through. Balance lists every tip that went through.'

/** The tip the reader chose, by identity: what a receipt must match. */
export type TipIntent = { cents: number; writer: string; target: string }

/** A receipt accepted for a tip's reference (the money layer reads it). */
export type AcceptedReceipt = {
  amount: MoneyValue
  writer: string
  target: string
  /** How the screen names them: "Mara", "a line of “Twenty grams”". */
  writerName: string
  targetLabel: string | null
}

/**
 * After a duplicate reference, the receipt accepted for it decides. The
 * same amount, writer and article or line: Sent, with that receipt. Else
 * 'found': the receipt's own facts, nothing marked here and nothing shown
 * as sent to this article's writer.
 */
export function phaseAfterReceipt(
  intent: TipIntent,
  receipt: AcceptedReceipt
): TipControlPhase {
  const same =
    Math.round(receipt.amount.cents * 1e6) === Math.round(intent.cents * 1e6) &&
    receipt.writer === intent.writer &&
    receipt.target === intent.target
  return same
    ? { phase: 'sent', amount: receipt.amount }
    : {
        phase: 'found',
        receipt: {
          amount: receipt.amount,
          writerName: receipt.writerName,
          targetLabel: receipt.targetLabel,
        },
      }
}

/**
 * The phase the control draws: a `failed` phase that carries a code is
 * drawn by that code's outcome, so `state` can be the money layer's phase
 * as is and never says "not charged" for a tip that may have been accepted.
 * `outcomeOf` is `tipOutcome` (system/money/tipOutcome.ts), passed in so
 * the table stays out of a page's first load; until it is given, a coded
 * failure is not known, and reads as checking. Every other phase is drawn
 * as given.
 */
export function phaseShown(
  state: TipControlPhase,
  outcomeOf: ((code: string) => TipOutcome) | null
): TipControlPhase {
  if (state.phase !== 'failed' || state.code === undefined) return state
  const outcome = outcomeOf ? outcomeOf(state.code) : 'unknown'
  return outcome === 'refused'
    ? {
        phase: 'failed',
        amount: state.amount,
        ...(state.final ? { final: state.final } : {}),
      }
    : outcome === 'sent'
      ? { phase: 'sent', amount: state.amount }
      : { phase: 'checking', amount: state.amount }
}

/** Said once when the reader cancels a hold. */
export const HOLD_CANCELLED = 'Cancelled. Nothing was sent.'

/**
 * Cents from what a reader typed in "Other": "2", "2.5", "2.50", "$2.50",
 * and the decimal comma ("2,50"). Null for anything else, and for a
 * thousands separator ("1,000"), which would read as a decimal comma.
 * Limits are the money layer's to check.
 */
export function centsFromInput(text: string): number | null {
  const match = /^\$?\s*(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!match) return null
  const cents =
    Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || 0)
  return cents > 0 ? cents : null
}
