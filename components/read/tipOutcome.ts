/**
 * What a failed tip's code means for the reader: sent, refused (nothing was
 * charged), or not known yet. The same table as the system's `tipOutcome`
 * (system/money/tip.ts), which replaces this file once it is in the base;
 * the bar keeps no words of its own.
 */
import type { StopReason } from '@/lib/stellar/v2/tab'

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
 * compiler fails when one has no row. Nothing was signed. */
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
  // read it before saying anything.
  TAB_DUPLICATE_REFERENCE: 'unknown',
  // The signed voucher was sent; no answer came. The page reconciles it
  // with the same request.
  UNCONFIRMED: 'unknown',
  // Its prepare window ended and the session never listed it as accepted:
  // the server can no longer accept it (components/payments/PaymentsEngine).
  EXPIRED: 'refused',
  // Failed before the signed submit was saved, and so before it was sent
  // (lib/payments/send-queue.ts): it never left this device.
  ERROR: 'refused',
  // The prepare could not be reached: nothing was signed
  // (lib/tab-ui/tip-flow.ts).
  UNREACHABLE: 'refused',
}

/** The outcome of a failure code: its row, else 'unknown'. */
export function tipOutcome(code: string): TipOutcome {
  return TIP_OUTCOMES[code] ?? 'unknown'
}
