/**
 * A reader's own withdrawal of a closing balance once it has unlocked
 * (`Tab.withdraw`), as the balance withdraw sheet decides it. Not the
 * writer's earnings withdrawal (`./withdrawal.ts`): this one moves the
 * reader's balance back to the reader's own wallet, which signs it.
 *
 * Pure, so a test pins each rule: the sheet offers the wallet step only
 * when the balance is closing and unlocked by the same rule the balance
 * says "Unlocked" with (`withdrawUnlock`, lib/payments/format.ts), never
 * before; the amount is what the contract pays (the balance less unspent
 * practice money, which stays); and every refusal is in the reader's
 * words.
 */
import { withdrawUnlock, type WithdrawUnlock } from '@/lib/payments/format'
import { failureView, type FailureView } from '@/lib/addMoney/failures'
import type { Reading, StepFailure } from '@/lib/addMoney/services'

export type BalanceWithdrawState =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  /** No wallet is linked to the account on this network. */
  | { kind: 'no-wallet' }
  /**
   * Nothing is being withdrawn. `open`: a deposit cancelled the
   * withdrawal, so the balance tips again. `none`: no balance, or it was
   * withdrawn already.
   */
  | { kind: 'not-closing'; status: 'open' | 'none' }
  /** Closing, and the unlock ledger is not reached yet. */
  | { kind: 'locked'; unlock: WithdrawUnlock }
  /**
   * Closing and unlocked. `amount`: stroops the contract pays to the
   * wallet. `stays`: stroops of practice money that stay in the balance.
   */
  | { kind: 'ready'; amount: string; stays: string }

/** What `Tab.withdraw` pays: the balance less unspent practice money. */
export function withdrawAmount(reading: Pick<Reading, 'confirmed' | 'gift'>): {
  amount: string
  stays: string
} {
  const confirmed = BigInt(reading.confirmed)
  const gift = BigInt(reading.gift ?? '0')
  const stays = gift < confirmed ? gift : confirmed
  const amount = confirmed - stays
  return {
    amount: (amount > BigInt(0) ? amount : BigInt(0)).toString(),
    stays: (stays > BigInt(0) ? stays : BigInt(0)).toString(),
  }
}

/**
 * Where the reader's withdrawal stands, from the sheet's own reading (the
 * server's balance session) and the device clock.
 */
export function balanceWithdrawState(
  reading: Reading | undefined,
  now: number
): BalanceWithdrawState {
  if (reading === undefined) return { kind: 'loading' }
  if (!reading.userId) return { kind: 'signed-out' }
  if (!reading.address) return { kind: 'no-wallet' }
  if (reading.status !== 'closing')
    return { kind: 'not-closing', status: reading.status }
  const unlock = withdrawUnlock({
    unlockLedger: reading.withdrawUnlockLedger ?? null,
    clock: reading.ledger,
    now,
  })
  if (!unlock.ready) return { kind: 'locked', unlock }
  return { kind: 'ready', ...withdrawAmount(reading) }
}

/** The server's prepare says the unlock ledger is not reached yet. */
export const NOT_UNLOCKED =
  'Your balance has not unlocked on Stellar testnet yet. Try again in a few minutes.'

/** No withdrawal is pending on the server any more. */
export const NO_WITHDRAWAL =
  'No withdrawal is waiting on your balance. Adding money cancels one, and a finished one leaves nothing to withdraw.'

/** Quilltip's payments are switched off, or not set up on this site. */
export const WITHDRAW_PAUSED =
  'Withdrawing is paused on Quilltip right now. Your balance is safe and stays where it is. Try again later.'

/**
 * The server's refusals of `tabs.prepareWithdraw` in the reader's words,
 * never the server's own (it names the tab and the ledger). The failure
 * view adds "Nothing was sent."
 */
const REFUSALS: Record<string, string> = {
  TAB_NO_WITHDRAWAL: NO_WITHDRAWAL,
  TAB_NO_ACCOUNT: NO_WITHDRAWAL,
  TAB_READER_UNVERIFIED: 'Link your wallet to your Quilltip account first.',
  TAB_ACCOUNT_OTHER_USER:
    'This wallet’s balance belongs to another Quilltip account.',
  // The indexer is behind, missing or reset.
  TAB_CHAIN_STATE_UNKNOWN:
    'Quilltip is catching up with Stellar testnet. Try again in a minute.',
  CHAIN_V2_DISABLED: WITHDRAW_PAUSED,
  CHAIN_CONFIG_MISSING: WITHDRAW_PAUSED,
  CHAIN_CONFIG_INVALID: WITHDRAW_PAUSED,
  TAB_CONFIG_INVALID: WITHDRAW_PAUSED,
  TAB_NOT_READY: WITHDRAW_PAUSED,
}

/** The codes with words of their own. */
export const WITHDRAW_REFUSAL_CODES: readonly string[] = Object.keys(REFUSALS)

export function withdrawRefusalWords(code: string): string {
  return REFUSALS[code] ?? 'Quilltip could not prepare the withdrawal.'
}

/**
 * What a stopped step says in the withdraw sheet, and what the reader can
 * do next. Declining in the wallet is the reader's choice (`null`: the
 * sheet returns to the review with one neutral line). A request that the
 * network refused or that ran out of time never says money moved.
 */
export function withdrawFailureView(
  failure: StepFailure,
  now?: number
): FailureView | null {
  switch (failure.kind) {
    case 'failed':
      return {
        body: 'This did not go through. Stellar testnet did not confirm it, and nothing was withdrawn.',
        action: 'try-again',
      }
    case 'expired':
      return {
        body: 'This timed out. Stellar testnet did not confirm it in time. If it went through, your balance shows it in a few minutes; check before you try again.',
        action: 'try-again',
      }
    default:
      return failureView(failure, { balance: null, verb: 'approve', now })
  }
}

/** The withdrawal this page sent and has not seen settled, per reader. */
export type SentWithdrawal = {
  address: string
  hash: string
  /** Unix seconds: the request's time bound. */
  maxTime: number
  /** Stroops it pays. */
  amount: string
}

/**
 * Kept for this page only: reopening the sheet while a withdrawal is on
 * its way follows that one and never asks the wallet again. Another tab
 * or a reload that signs a second one is refused by the contract (no
 * withdrawal is pending once the first lands), and the sheet then reads
 * the balance.
 */
let sent: SentWithdrawal | null = null

export function noteSentWithdrawal(note: SentWithdrawal): void {
  sent = note
}

/** The note for `address`, while its time bound (and a minute) lasts. */
export function sentWithdrawal(
  address: string | null,
  now: number
): SentWithdrawal | null {
  if (!sent || !address || sent.address !== address) return null
  if (now > sent.maxTime * 1000 + 60_000) {
    sent = null
    return null
  }
  return sent
}

export function clearSentWithdrawal(hash: string): void {
  if (sent?.hash === hash) sent = null
}
