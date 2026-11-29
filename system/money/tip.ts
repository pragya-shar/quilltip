import type { StopReason } from '@/lib/stellar/v2/tab'
import type { MoneyValue } from './figure'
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
  /** Refused, confirmed by the server, or stopped before anything was
   * sent: nothing was paid. */
  | { phase: 'failed'; amount: MoneyValue }
  /** Sent, and its answer lost: it may have been accepted. The page
   * reconciles it with the same request; nothing new is sent meanwhile. */
  | {
      phase: 'checking'
      amount: MoneyValue
      /** The request being reconciled: the same one ends it. */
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
      return amount
    case 'failed':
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
    state.phase === 'failed' ||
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
    return `That tip did not go through. Your ${labelAmount(state.amount)} is back in your balance. You were not charged.`
  if (state.phase === 'found') {
    const { amount, writerName, targetLabel } = state.receipt
    return `Previous tip found: ${labelAmount(amount)} to ${writerName}${
      targetLabel ? `, for ${targetLabel}` : ''
    }. Nothing more was sent.`
  }
  return null
}

/**
 * What a tip's failure code means for the reader: three outcomes, never two.
 * Money back is promised only on a confirmed refusal.
 * - 'sent': accepted. The server answers an exact repeat of an accepted
 *   submit with the acceptance itself, so no code means sent.
 * - 'refused': the server refused this request, or it stopped before
 *   anything was signed or sent. Nothing was paid.
 * - 'unknown': anything else, the signed tip with no answer first among
 *   them, and a duplicate reference: a receipt exists for this tip's
 *   reference but differs from this submit, so only that receipt says what
 *   was sent (`phaseAfterReceipt`). A code with no row here is 'unknown': the reader is never told
 *   they were not charged on a guess.
 */
export type TipOutcome = 'sent' | 'refused' | 'unknown'

/**
 * The server's refusals of a request (lib/payments/failures.ts owns them,
 * as TAB_REFUSAL_CODES; a unit test keeps this list equal to it). Each
 * means this request was not accepted.
 */
const REFUSED_BY_SERVER = [
  'TAB_OVER_BALANCE',
  'TAB_OVER_KEY_LIMIT',
  'TAB_RECEIPT_CAP',
  'TAB_DAILY_LIMIT',
  'TAB_KEY_EXPIRED',
  'TAB_KEY_UNKNOWN',
  'TAB_KEY_REVOKED',
  'TAB_KEY_ALREADY_REGISTERED',
  'TAB_PAIR_CLOSED',
  'TAB_NO_ACCOUNT',
  'TAB_CLOSED',
  'TAB_CLOSING',
  'TAB_READER_UNVERIFIED',
  'TAB_ARTICLE_HAS_SPLITS',
  'TAB_ARTICLE_NOT_REGISTERED',
  'TAB_ARTICLE_UNKNOWN',
  'TAB_WRITER_UNVERIFIED',
  'TAB_ABOVE_TIP_MAX',
  'TAB_BELOW_MINIMUM',
  'TAB_INVALID_AMOUNT',
  'TAB_SELF_TIP',
  'TAB_PRICE_UNAVAILABLE',
  'TAB_RECONCILE_PENDING',
  'TAB_PREPARE_EXPIRED',
  'TAB_PREPARE_NOT_FOUND',
  'TAB_STALE_PREPARE',
  'TAB_NO_WITHDRAWAL',
  'TAB_ACCEPTOR_UNAVAILABLE',
  'TAB_CHAIN_STATE_UNKNOWN',
  'TAB_NOT_READY',
  'TAB_ACCEPTOR_MISMATCH',
  'TAB_CONTRACT_MISMATCH',
  'TAB_EPOCH_CURRENT',
  'TAB_CONFIG_INVALID',
  'TAB_ACCOUNT_OTHER_USER',
  'TAB_INVALID_SIGNATURE',
  'TAB_RECEIPT_MISMATCH',
  // The session's own refusal of the submit.
  'UNAUTHENTICATED',
] as const

/** Every reason the signer stops before signing (`StopReason`); the
 * compiler fails when one has no row. Nothing was signed: a stop after a
 * re-prepare follows a submit the server refused. */
const STOP_REASONS = [
  'wrong_tab',
  'wrong_reader',
  'malformed',
  'inconsistent',
  'pair_full',
  'above_limit',
  'key_missing',
  'key_unusable',
  'ledger_mismatch',
] as const satisfies readonly StopReason[]
const everyStopListed: Exclude<
  StopReason,
  (typeof STOP_REASONS)[number]
> extends never
  ? true
  : never = true
void everyStopListed

/** One row per failure code the payment layer reports. */
export const TIP_OUTCOMES: Readonly<Record<string, TipOutcome>> = {
  ...Object.fromEntries(REFUSED_BY_SERVER.map((code) => [code, 'refused'])),
  ...Object.fromEntries(
    STOP_REASONS.map((reason) => [`STOPPED_${reason}`, 'refused'])
  ),
  // A receipt exists for this reference, and differs from this submit:
  // read it before saying anything (phaseAfterReceipt).
  TAB_DUPLICATE_REFERENCE: 'unknown',
  // The signed voucher was sent; no answer came. The page reconciles it
  // with the same request.
  UNCONFIRMED: 'unknown',
  // Inferred, not confirmed: a tip missing from the newest receipts after
  // its window. It may have been accepted.
  EXPIRED: 'unknown',
  // A throw in the send: today it can come after the submit left.
  ERROR: 'unknown',
  // The confirmed cases, reported by the payment layer when it has proof
  // (lib/payments/send-queue.ts):
  // the send threw before the submit was called, so it never left this
  // device;
  NOT_SENT: 'refused',
  // the server answered, for this request id, that it was not accepted and
  // its window has ended, so the signed voucher can no longer be accepted.
  EXPIRED_CONFIRMED: 'refused',
  // The prepare could not be reached: nothing was signed
  // (lib/tab-ui/tip-flow.ts).
  UNREACHABLE: 'refused',
  // Made on the device (lib/tab-ui/tip-flow.ts): the signer asked for a
  // fresh prepare twice. Any earlier submit in that flow was refused by the
  // server, so nothing was accepted.
  TAB_RETRY_EXHAUSTED: 'refused',
}

/** The outcome of a failure code: its row, else 'unknown'. */
export function tipOutcome(code: string): TipOutcome {
  return TIP_OUTCOMES[code] ?? 'unknown'
}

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

/** The control's phase after a failure with `code`. */
export function phaseAfterFailure(
  code: string,
  amount: MoneyValue,
  requestId?: string
): TipControlPhase {
  const outcome = tipOutcome(code)
  const request = requestId === undefined ? {} : { requestId }
  return outcome === 'sent'
    ? { phase: 'sent', amount, ...request }
    : outcome === 'unknown'
      ? { phase: 'checking', amount, ...request }
      : { phase: 'failed', amount }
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
