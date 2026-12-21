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
 * `other` is the slot for one more phase the money layer adds, with its own
 * words.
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
   * button opens Balance, and no second tip is offered beside it.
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
      /** Refused, but no promise about a charge may be made for it
       * (`CHARGE_NOT_CLAIMED`): its note says only that it did not go
       * through. Set by `phaseShown` from the code. */
      noChargeClaim?: true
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
 * gives one ("$1"), else the display text without its empty cents. */
export function labelAmount(value: MoneyValue): string {
  return value.short ?? value.display.replace(/\.00$/, '')
}

/**
 * The amount the tip button states and a press sends: one value for both.
 * Idle: the chosen amount. After a refusal or a short balance: the amount
 * chosen since, else the one that was tried. Every other phase: the
 * phase's own. Null when there is none (the press asks for an amount).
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
 * other phase the amount is the phase's own, so the amounts take no press
 * and the words and the press can never differ. After a refusal, or a tip that
 * could not be confirmed, there is no choice of amount beside the way on.
 */
export function amountChoosable(state: TipControlPhase): boolean {
  return (
    state.phase === 'idle' ||
    state.phase === 'found' ||
    state.phase === 'needs-funds'
  )
}

// How a tip's words name the writer: its own module (system/money/firstName.ts).
export { FIRST_NAME_MAX, firstName } from './firstName'

/**
 * The words on the tip button for a phase, and the amount apart from them:
 * the words may be cut with an ellipsis, the amount never is. `heard` is the
 * button's accessible name where it says more than the two.
 */
export function tipButtonParts(
  state: TipControlPhase,
  amount: MoneyValue | null,
  target: 'article' | 'passage',
  recipient = '',
  /** A refusal's own words for the button (`TipRefusal`). */
  retry = 'Try again'
): { words: string; amount: string | null; heard?: string } {
  switch (state.phase) {
    case 'sending':
      return { words: 'Sending', amount: labelAmount(state.amount) }
    case 'sent':
      return { words: 'Sent', amount: labelAmount(state.amount) }
    // Not known yet: no promise about money, and no new tip.
    case 'checking':
      return { words: 'Checking this tip', amount: labelAmount(state.amount) }
    // After a refusal the reader may choose another amount: the button
    // states the amount it will send now, as the amount control does.
    case 'failed': {
      // A refusal no retry can change: nothing to try again.
      if (state.final) return { words: 'Keep reading', amount: null }
      const again = labelAmount(buttonAmount(state, amount)!)
      return {
        words: retry,
        amount: again,
        ...(retry === 'Try again'
          ? { heard: `Try again: tip ${again}` }
          : null),
      }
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
    // Could not be confirmed here: the one action opens Balance.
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

/** The whole label, as a screen reader hears it. */
export function tipButtonLabel(
  state: TipControlPhase,
  amount: MoneyValue | null,
  target: 'article' | 'passage',
  recipient = ''
): string {
  const parts = tipButtonParts(state, amount, target, recipient)
  if (parts.heard) return parts.heard
  return parts.amount ? `${parts.words} ${parts.amount}` : parts.words
}

/**
 * Why a tip was refused, in plain words, and what the button does about it:
 * `leave` is its words when the same tip would be refused again, and
 * pressing it sends nothing. Without it the button is Try again.
 */
export type TipRefusal = {
  words: string
  leave?: string
  /** The button's words where Try again would not be true: the last tip is
   * known not to have been sent, and this is a new one. */
  again?: string
}

/** The quick amounts, in cents. */
const QUICK_CENTS = [100, 200, 500]

/**
 * The amounts in view beside the button: $1, $2 and $5, those that fit. A
 * reader for whom only one of them fits gets the largest three that do.
 */
export function quickPicks<T extends MoneyValue>(amounts: readonly T[]): T[] {
  const quick = amounts.filter((each) => QUICK_CENTS.includes(each.cents ?? -1))
  return quick.length > 1 ? quick : amounts.slice(-3)
}

/**
 * Refusal codes that make no promise about a charge, so no surface may say
 * "You were not charged." for them. `TAB_NOT_ACCEPTED`: a receipt accepted
 * earlier closed unpaid, rejected or reset, and a partial payment may have
 * come before the closure. The one list: the tip outcome table
 * (`tipOutcome.ts`) and the reader's words (`refusalWords.ts`) follow it.
 */
export const CHARGE_NOT_CLAIMED: ReadonlySet<string> = new Set([
  'TAB_NOT_ACCEPTED',
])

/** The line that explains a refusal (it takes focus), if any. */
export function tipNote(state: TipControlPhase): string | null {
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
  if (state.phase === 'unconfirmed') return TIP_UNCONFIRMED_WORDS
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
        ...(CHARGE_NOT_CLAIMED.has(state.code)
          ? { noChargeClaim: true as const }
          : {}),
      }
    : outcome === 'sent'
      ? { phase: 'sent', amount: state.amount }
      : { phase: 'checking', amount: state.amount }
}
