/**
 * A reader starts the withdrawal of an open balance (`Tab.withdraw_start`),
 * as the balance withdraw sheet decides it. The first step of the reader's
 * own withdrawal: the balance then waits 3 days (the contract's
 * `WITHDRAW_DELAY`, contracts/tab/src/storage.rs), and `./balanceWithdraw.ts`
 * withdraws it once it has unlocked.
 *
 * Pure, so a test pins each rule. What the contract does decides what is
 * offered (contracts/tab/src/contract.rs, `withdraw_start`):
 * - it refuses a balance that holds nothing above its unspent practice money
 *   (`NothingToWithdraw`): practice money alone, or nothing at all, is never
 *   offered a start;
 * - it refuses a balance already being withdrawn (`WithdrawPending`);
 * - once started, the server refuses every tip from the balance, quick tips
 *   included (`TAB_CLOSING`, convex/lib/chain/tabLedger.ts), until the
 *   withdrawal ends; a deposit cancels it (`WithdrawCancelled`);
 * - the practice money stays in the balance: `withdraw` pays only the
 *   balance above it.
 */
import { failureView, type FailureView } from '@/lib/addMoney/failures'
import type { Reading, StepFailure } from '@/lib/addMoney/services'
import { REQUEST_CANCELLED } from './askNetwork'
import { withdrawRefusalWords } from './balanceWithdraw'
import { nothingOwnWords } from './withdrawAmount'
import { feeShortWords, feeTooHighWords } from './withdrawalFee'

/** Days the contract waits between the start and the unlock: its
 * WITHDRAW_DELAY (contracts/tab/src/storage.rs), 3 * DAY. A unit test reads it. */
export const UNLOCK_DAYS = 3

export type StartWithdrawalState =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  /** No wallet is linked to the account on this network (a passkey
   * account, too): no wallet can sign the start. */
  | { kind: 'no-wallet' }
  /** No balance, or an empty one: nothing to withdraw. */
  | { kind: 'no-balance' }
  /** Only practice money: the contract refuses a start. */
  | { kind: 'practice-only' }
  /** A withdrawal is under way already (started here or elsewhere). */
  | { kind: 'started' }
  /**
   * Open, with money of the reader's own. Stroops: `own`, what is above the
   * unspent practice money now (what `withdraw` would pay today);
   * `practice`, the practice money that stays; `owed`, tips already
   * accepted that still settle from the balance meanwhile.
   */
  | { kind: 'ready'; own: string; practice: string; owed: string }

const ZERO = BigInt(0)
const atLeastZero = (value: bigint) => (value > ZERO ? value : ZERO)

/**
 * Where the reader's start stands, from the sheet's own reading (the
 * server's balance session). An answer without the gift counts none: the
 * contract then refuses a balance of practice money alone before the
 * wallet is asked (the simulation).
 */
export function startWithdrawalState(
  reading: Reading | undefined
): StartWithdrawalState {
  if (reading === undefined) return { kind: 'loading' }
  if (!reading.userId) return { kind: 'signed-out' }
  if (!reading.address) return { kind: 'no-wallet' }
  if (reading.status === 'closing') return { kind: 'started' }
  if (reading.status === 'none') return { kind: 'no-balance' }
  const confirmed = BigInt(reading.confirmed)
  if (confirmed <= ZERO) return { kind: 'no-balance' }
  const gift = BigInt(reading.gift ?? '0')
  const practice = gift < confirmed ? atLeastZero(gift) : confirmed
  const own = confirmed - practice
  if (own <= ZERO) return { kind: 'practice-only' }
  return {
    kind: 'ready',
    own: own.toString(),
    practice: practice.toString(),
    owed: atLeastZero(confirmed - BigInt(reading.available)).toString(),
  }
}

/** A withdrawal is under way already: the contract refuses another. The
 * contract pays what the reader added, and practice money stays behind. */
export const ALREADY_STARTED =
  'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.'

/** The same, once that withdrawal has unlocked. */
const STARTED_AND_UNLOCKED =
  'A withdrawal of your balance has already started, and it has unlocked. The money you added can now be withdrawn.'

/**
 * A withdrawal under way already, as the figures of the balance have it:
 * with nothing of the reader's own left in it, no money is named.
 */
export function alreadyStartedWords(
  balance: { confirmed: string; gift?: string },
  unlocked = false
): string {
  const nothing = nothingOwnWords(balance)
  if (nothing === null) return unlocked ? STARTED_AND_UNLOCKED : ALREADY_STARTED
  return unlocked
    ? `A withdrawal of your balance has already started, and it has unlocked. ${nothing}`
    : `A withdrawal of your balance has already started. ${nothing}`
}

/** Nothing of the reader's own: the contract refuses a start. */
export const NOTHING_OF_YOUR_OWN =
  'Nothing of your own is in your balance to withdraw. Practice money can only be tipped.'

/** No balance, or an empty one. */
export const NOTHING_TO_WITHDRAW =
  'Your balance is empty, so there is nothing to withdraw.'

/** The server's balance session, as `balance.session` answers it. */
export type SessionForStart = {
  status: 'none' | 'open' | 'closing'
  tokens: readonly { confirmed: string; gift?: string }[]
} | null

/**
 * The server's own balance, read again as the start is prepared: what it
 * refuses before the wallet is asked, in the reader's words, or null when a
 * start is allowed. The contract refuses the same (`WithdrawPending`,
 * `NothingToWithdraw`).
 */
export function startRefusal(session: SessionForStart): string | null {
  if (!session || session.status === 'none') return NOTHING_TO_WITHDRAW
  const token = session.tokens[0]
  if (session.status === 'closing')
    return token ? alreadyStartedWords(token) : ALREADY_STARTED
  const confirmed = BigInt(token?.confirmed ?? '0')
  if (confirmed <= ZERO) return NOTHING_TO_WITHDRAW
  if (confirmed <= BigInt(token?.gift ?? '0')) return NOTHING_OF_YOUR_OWN
  return null
}

/**
 * The server's refusals of `tabs.prepareWithdrawStart` in the reader's
 * words: the withdrawal's own (paused, unverified, another account), and
 * no account as an empty balance.
 */
export function startRefusalWords(code: string): string {
  if (code === 'TAB_NO_ACCOUNT') return NOTHING_TO_WITHDRAW
  return withdrawRefusalWords(code)
}

/** While Stellar testnet is asked whether a withdrawal started, after a
 * request that did not start one as far as this page saw, once it takes
 * long. Before that it is `CHECKING_WITHDRAWAL`. */
export const STILL_CHECKING_START =
  'Still checking your withdrawal on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether it started. You can wait, or close this. If it started, your balance will show it.'

/** Stellar testnet shows no withdrawal of this balance. */
export const NONE_UNDER_WAY = 'Stellar testnet shows no withdrawal under way.'

/**
 * What the sheet says once Stellar testnet has answered whether a
 * withdrawal waits (`waits`), after a start that ended without starting one
 * as far as this page saw. One that waits was started from another tab or
 * device: this sheet cannot start a second.
 */
export function startOutcomeView(
  end: 'failed' | 'expired',
  waits: boolean
): FailureView {
  if (waits) return { body: ALREADY_STARTED, action: 'none' }
  return {
    body: `${end === 'failed' ? 'This did not go through.' : 'This timed out.'} ${NONE_UNDER_WAY} You can try again.`,
    action: 'try-again',
  }
}

/** After a request the reader did not approve, when a withdrawal waits. */
export const CANCELLED_AND_STARTED: FailureView = {
  body: `${REQUEST_CANCELLED} ${ALREADY_STARTED}`,
  action: 'none',
}

/**
 * What a step that stopped before the network had the request says in the
 * start, and what the reader can do next. Declining in the wallet is the
 * reader's choice (`null`). A request that the network refused, or that ran
 * out of time, says nothing of the withdrawal by itself: the network is
 * asked first (`startOutcomeView`).
 */
export function startFailureView(
  failure: Exclude<StepFailure, { kind: 'failed' | 'expired' }>,
  now?: number
): FailureView | null {
  switch (failure.kind) {
    case 'fee-too-high':
      return { body: feeTooHighWords('start', failure), action: 'try-again' }
    case 'fee-short':
      return { body: feeShortWords('start', failure), action: 'try-again' }
    default:
      return failureView(failure, { balance: null, verb: 'approve', now })
  }
}
