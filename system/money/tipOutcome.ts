import { registerOutcomes } from './outcomeRegistry'
import type { MoneyValue } from './figure'
import type { TipControlPhase } from './tip'
import { phaseShown, tipNote } from './tipNote'
import type { StopReason } from '@/lib/stellar/v2/tab'

/**
 * What a tip's failure code means for the reader: three outcomes, never two.
 * A charge is ruled out only on a confirmed refusal, and not for every one.
 * - 'sent': accepted. The server answers an exact repeat of an accepted
 *   submit with the acceptance itself, so no code means sent.
 * - 'refused': the server refused this request, or it stopped before
 *   anything was signed or sent, or the answer is final for this replay.
 *   For every code but those in `CHARGE_NOT_CLAIMED` (system/money/tipNote.ts)
 *   nothing was paid. `TAB_NOT_ACCEPTED`: a receipt accepted earlier closed
 *   unpaid, rejected or reset, and a partial payment may have come before
 *   the closure, so no surface may claim "not charged" for it.
 * - 'unknown': anything else, the signed tip with no answer first among
 *   them, and a duplicate reference: a receipt exists for this tip's
 *   reference but differs from this submit, so only that receipt says what
 *   was sent (`phaseAfterReceipt`, system/money/tipReceipt.ts). A code with no row here is 'unknown': the reader is never told
 *   they were not charged on a guess.
 */
export type TipOutcome = 'sent' | 'refused' | 'unknown'

/** The payment layer's refusal codes and the signer's stops before submit. */
const outcomes = {
  TAB_OVER_BALANCE: 'refused',
  TAB_OVER_GIFT: 'refused',
  TAB_GIFT_TOPPING_UP: 'refused',
  TAB_OVER_KEY_LIMIT: 'refused',
  TAB_RECEIPT_CAP: 'refused',
  TAB_DAILY_LIMIT: 'refused',
  TAB_KEY_EXPIRED: 'refused',
  TAB_KEY_UNKNOWN: 'refused',
  TAB_KEY_REVOKED: 'refused',
  TAB_KEY_UNPROTECTED: 'refused',
  TAB_KEY_ALREADY_REGISTERED: 'refused',
  // A writer's own reads refuse with these; no tip press does.
  TAB_WRITER_REQUIRED: 'refused',
  TAB_VOUCHER_INCOMPLETE: 'refused',
  TAB_PAGE_REQUIRED: 'refused',
  TAB_PAIR_CLOSED: 'refused',
  TAB_NO_ACCOUNT: 'refused',
  TAB_CLOSED: 'refused',
  TAB_CLOSING: 'refused',
  TAB_READER_UNVERIFIED: 'refused',
  // The prepare refused this press, not necessarily an earlier one for
  // the same words. Let the reader check Balance before another press.
  TAB_READER_CHANGED: 'refused',
  TAB_ARTICLE_HAS_SPLITS: 'refused',
  TAB_ARTICLE_NOT_REGISTERED: 'refused',
  TAB_ARTICLE_UNKNOWN: 'refused',
  TAB_WRITER_UNVERIFIED: 'refused',
  TAB_ABOVE_TIP_MAX: 'refused',
  TAB_BELOW_MINIMUM: 'refused',
  TAB_INVALID_AMOUNT: 'refused',
  TAB_SELF_TIP: 'refused',
  TAB_PRICE_UNAVAILABLE: 'refused',
  TAB_RECONCILE_PENDING: 'refused',
  TAB_FIRST_TIP_HELD: 'refused',
  // This request was refused; the earlier one for the same choice decides.
  TAB_TIP_PENDING: 'refused',
  TAB_PREPARE_EXPIRED: 'refused',
  TAB_PREPARE_NOT_FOUND: 'refused',
  TAB_STALE_PREPARE: 'refused',
  TAB_NO_WITHDRAWAL: 'refused',
  TAB_ACCEPTOR_UNAVAILABLE: 'refused',
  TAB_CHAIN_STATE_UNKNOWN: 'refused',
  TAB_NOT_READY: 'refused',
  TAB_ACCEPTOR_MISMATCH: 'refused',
  TAB_CONTRACT_MISMATCH: 'refused',
  TAB_PAGE_OLD: 'refused',
  TAB_EPOCH_CURRENT: 'refused',
  TAB_CONFIG_INVALID: 'refused',
  TAB_ACCOUNT_OTHER_USER: 'refused',
  TAB_INVALID_SIGNATURE: 'refused',
  TAB_RECEIPT_MISMATCH: 'refused',
  // A replay refused for a receipt accepted earlier that closed unpaid,
  // rejected or reset: final for the replay. Unlike the rows above, this
  // code makes no promise about a charge (a partial payment may have come
  // before the closure), and the reader's words for it say none
  // (`CHARGE_NOT_CLAIMED`).
  TAB_NOT_ACCEPTED: 'refused',
  STOPPED_wrong_tab: 'refused',
  STOPPED_wrong_reader: 'refused',
  STOPPED_malformed: 'refused',
  STOPPED_inconsistent: 'refused',
  STOPPED_pair_full: 'refused',
  STOPPED_above_limit: 'refused',
  STOPPED_key_missing: 'refused',
  STOPPED_key_unusable: 'refused',
  STOPPED_ledger_mismatch: 'refused',
  // This browser's signing bounds (lib/payments/signBounds.ts): refused
  // before anything was signed.
  STOPPED_wrong_writer: 'refused',
  STOPPED_price_out_of_bounds: 'refused',
  STOPPED_below_limit: 'refused',
  STOPPED_wrong_token: 'refused',
  STOPPED_wrong_key: 'refused',
  STOPPED_wrong_article: 'refused',
  // A receipt exists for this reference. It may be this tip or another:
  // phaseAfterReceipt tells them apart once the receipt is read. No code
  // reads it yet, so today the control says it is checking.
  TAB_DUPLICATE_REFERENCE: 'unknown',
  // The signed voucher was sent; no answer came. It may have been accepted.
  // No code reads its outcome back yet.
  UNCONFIRMED: 'unknown',
  // The server checks the session before it looks for an earlier submit of
  // this request (convex/tabs.ts), so a refused session says nothing about
  // a submit that left before.
  UNAUTHENTICATED: 'unknown',
  // Inferred, not confirmed: a tip missing from the newest receipts after
  // its window. It may have been accepted.
  EXPIRED: 'unknown',
  // A throw in the send: today it can come after the submit left.
  ERROR: 'unknown',
  // Refusals the payment layer reports (lib/payments/send-queue.ts):
  // the send threw before the submit was called, so it never left this
  // device. A rule the payment layer keeps: it reports NOT_SENT only when
  // no signed submit of the tip may have left (a voucher saved before its
  // submit is checked instead, never reported as not sent);
  NOT_SENT: 'refused',
  // the server answered, for this request id, that it was not accepted and
  // its window has ended, so the signed voucher can no longer be accepted.
  EXPIRED_CONFIRMED: 'refused',
  // the server can no longer tell how the tip ended (lib/payments/
  // reconcile.ts, rule 5). It is over here, the button is free, and no words
  // say that it was not sent or not charged (`CHARGE_NOT_CLAIMED`).
  OUTCOME_LOST: 'refused',
  // This press was stopped, with nothing signed, for an earlier tip of the
  // same choice that was sent. The page has said so or the prepare proved
  // it. The raw TAB_TIP_CROSSED remains unknown after a signed submit.
  EARLIER_TIP_SENT: 'refused',
  // Only an unsigned prepare can ask for a reload. A raw TAB_WORDS_CHANGED
  // after signing must leave the saved request open for reconciliation.
  WORDS_CHANGED: 'refused',
  // The prepare could not be reached: nothing was signed
  // (lib/tab-ui/tip-flow.ts).
  UNREACHABLE: 'refused',
  // Made on the device (lib/tab-ui/tip-flow.ts): the signer asked for a
  // fresh prepare twice. Any earlier submit in that flow was refused by the
  // server, so nothing was accepted.
  TAB_RETRY_EXHAUSTED: 'refused',
} satisfies Record<`STOPPED_${StopReason}`, TipOutcome> &
  Record<string, TipOutcome>

export const TIP_OUTCOMES: Readonly<Record<string, TipOutcome>> = outcomes

/**
 * What a signer's stop (`STOPPED_<reason>`, a confirmed refusal: nothing
 * was signed) means for the reader's next press:
 * - `retry`: a new press can succeed (the price moved between the press and
 *   the prepare, past the most or the least the press allows; the new press
 *   prices at the current price).
 * - `pause`: the price is too far from the one this device remembers; a
 *   retry now meets the same bound.
 * - `device`: this device's key cannot sign; a retry from this device
 *   cannot succeed.
 * - `limit`: this device's key holds as many receipts for this writer as
 *   a key can. The key still signs for other writers, so the device reads
 *   ready, and a retry meets the same stop: final for this page view, with
 *   no Try again. Nothing was signed.
 * - `mismatch`: the prepared tip does not match what the page was rendered
 *   with, or is not a well-formed tip: the server and the page disagree. A
 *   retry meets the same server, so the refusal is final for this page
 *   view, with no Try again.
 */
export type StopClass = 'retry' | 'pause' | 'device' | 'limit' | 'mismatch'

const STOP_CLASSES = {
  above_limit: 'retry',
  below_limit: 'retry',
  price_out_of_bounds: 'pause',
  key_missing: 'device',
  key_unusable: 'device',
  ledger_mismatch: 'device',
  pair_full: 'limit',
  wrong_tab: 'mismatch',
  wrong_reader: 'mismatch',
  wrong_writer: 'mismatch',
  wrong_token: 'mismatch',
  wrong_key: 'mismatch',
  wrong_article: 'mismatch',
  malformed: 'mismatch',
  inconsistent: 'mismatch',
} satisfies Record<StopReason, StopClass>

/**
 * Whether a confirmed refusal is final for this page view: a retry can
 * never succeed. A signer's stop of the `mismatch` or `limit` class, or the
 * server's own configuration refusals (the Tab contract or the acceptor key
 * the server holds does not match the Tab), which pause tips until an
 * operator acts.
 */
export function refusalIsFinal(code: string): boolean {
  const stop = stopClassOf(code)
  return stop === 'mismatch' || stop === 'limit' || SERVER_FINAL.has(code)
}

const SERVER_FINAL = new Set(['TAB_CONTRACT_MISMATCH', 'TAB_ACCEPTOR_MISMATCH'])

/** The class of a signer's stop, or null for any other code. */
export function stopClassOf(code: string): StopClass | null {
  if (!code.startsWith('STOPPED_')) return null
  const reason = code.slice('STOPPED_'.length)
  return Object.hasOwn(STOP_CLASSES, reason)
    ? STOP_CLASSES[reason as StopReason]
    : null
}

/** The outcome of a failure code: its row, else 'unknown'. */
export function tipOutcome(code: string): TipOutcome {
  return Object.hasOwn(TIP_OUTCOMES, code) ? TIP_OUTCOMES[code]! : 'unknown'
}

// For the tip control, which reads the table and the words for a refusal only
// once they are loaded (system/money/outcomeRegistry.ts).
registerOutcomes({
  shown: (state) => phaseShown(state, tipOutcome),
  note: tipNote,
})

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
