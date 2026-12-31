/**
 * What each stopped step says, and what the reader can do next. A wallet
 * declined, closed or left unanswered is the reader's choice: no message
 * here (`null`); the sheet closes back to the tip, or returns to the amount
 * with one neutral line. Everything else stays in the sheet with plain
 * words and says what did not happen.
 */
import { shortAddress } from '@/lib/payments/format'
import { highFeeWords } from '@/lib/payments/highFee'
import { feeShortWords } from '@/lib/pocket/withdrawalFee'
import type { StepFailure } from './services'
import {
  APPROVED_NOT_SENT,
  OTHER_REQUEST_ENDING,
  heldElsewhereWords,
  noKeyHere,
} from './words'

export type FailureAction =
  | 'try-again'
  | 'connect-again'
  | 'check-again'
  | 'choose-another'
  /** Nothing to try: the sheet only closes. */
  | 'none'

export type FailureView = {
  body: string
  action: FailureAction
  /** Try again opens at this time (device ms), and the words change. */
  retryAt?: number
}

/** `verb`: "added" for Add money, "set up" for quick tips. */
export function failureView(
  failure: StepFailure,
  context: {
    balance: string | null
    verb: 'add' | 'approve'
    /** The device clock, for a refusal with a time. */
    now?: number
  }
): FailureView | null {
  switch (failure.kind) {
    case 'cancelled':
      return null
    case 'popup-blocked':
      return {
        body: `Your browser blocked the ${failure.wallet} window. Allow pop-ups for this site, then tap Try again. Nothing was sent.`,
        action: 'try-again',
      }
    case 'locked':
      return {
        body: 'Your wallet is locked. Unlock it, then connect again. Nothing was sent.',
        action: 'connect-again',
      }
    case 'wrong-network':
      return failure.when === 'before'
        ? {
            body: `Switch your wallet to Testnet.${failure.network ? ` It is on ${failure.network}.` : ''} Quilltip runs on Stellar testnet only. Nothing was sent.`,
            action: 'check-again',
          }
        : {
            body: 'Your wallet signed for another network. Switch it to Testnet, then try again. Nothing was sent.',
            action: 'try-again',
          }
    case 'unsupported':
      return {
        body: `${failure.wallet} cannot sign this kind of request. Choose another wallet. Nothing was sent.`,
        action: 'choose-another',
      }
    case 'wrong-account':
      // Found before the wallet was asked, with the account it is on; or
      // after its answer, which another account signed (no account named).
      // While a wallet is being linked, no linked one can be named.
      return {
        body: failure.actual
          ? `Switch your wallet to ${shortAddress(failure.expected)}. That is the wallet linked to your Quilltip account. Your wallet is on ${shortAddress(failure.actual)}. Switch accounts in your wallet, then connect again. Nothing was signed.`
          : `Your wallet signed with another account. Switch it ${failure.expected ? `to ${shortAddress(failure.expected)}, the one linked to your Quilltip account` : 'back to the one you connected'}, then connect again. Nothing was sent.`,
        action: 'connect-again',
      }
    case 'fee-too-high':
      return {
        body: highFeeWords('this request', failure.feeStroops),
        action: 'try-again',
      }
    // Only taking money out meets these two; each of its sheets names its
    // own step (`withdrawFailureView`, `startFailureView`).
    case 'fee-short':
      return { body: feeShortWords('balance', failure), action: 'try-again' }
    case 'no-account':
      return {
        body: 'Your wallet has no account on Stellar testnet yet, so it cannot pay the network fee. Nothing was sent. Add test XLM to it, then try again.',
        action: 'try-again',
      }
    case 'fee-unread':
      return {
        body: 'Quilltip could not read the Stellar testnet fee. Nothing was sent. Try again.',
        action: 'try-again',
      }
    case 'envelope-changed':
      return {
        body: 'Your wallet changed the request, so it was not sent. Nothing was sent.',
        action: 'try-again',
      }
    case 'not-ours':
      return {
        body: 'This request does not match this device, so it was not signed. Nothing was sent.',
        action: 'try-again',
      }
    case 'offline':
      return {
        body: 'You are offline. Nothing was sent. Try again when you are back online.',
        action: 'try-again',
      }
    case 'refused':
      return {
        body: `${failure.message} ${failure.otherRequest ? OTHER_REQUEST_ENDING : 'No money was sent.'}`,
        action: failure.retry === false ? 'none' : 'try-again',
      }
    // Try again builds the request and reads the withdrawal again; the
    // review that follows shows what is there now. A request the wallet
    // had approved says so first: it is never the sentence for a wallet
    // that was not asked.
    case 'withdrawal-check':
      return {
        body: failure.approved
          ? `${APPROVED_NOT_SENT} ${failure.message}`
          : `${failure.message} Nothing was sent.`,
        action: 'try-again',
      }
    case 'no-key':
      return {
        body:
          context.verb === 'approve'
            ? noKeyHere(failure.cause)
            : `${noKeyHere(failure.cause)} No money was sent.`,
        action: failure.cause === 'failed' ? 'try-again' : 'none',
      }
    case 'held-elsewhere':
      return {
        body: `${heldElsewhereWords(failure.until, context.now ?? Date.now())} ${OTHER_REQUEST_ENDING}`,
        action: 'try-again',
        retryAt: failure.until,
      }
    case 'failed':
      return {
        body:
          context.verb === 'add'
            ? // Of this request only: another tab can have added money, and
              // the balance read can be behind.
              `This did not go through, so it added no money.${context.balance ? ` Your balance shows ${context.balance}, and it can take a while to update.` : ''}`
            : // Of this request only: another tab or device can have changed
              // the balance or its approvals.
              'This did not go through, so it set up nothing on this device.',
        action: 'try-again',
      }
    case 'expired':
      return {
        body:
          context.verb === 'add'
            ? `This timed out. Stellar testnet did not confirm it in time.${context.balance ? ` Your balance shows ${context.balance}; check it before you try again.` : ''}`
            : 'This timed out. Stellar testnet did not confirm it in time. Check this device before you try again.',
        action: 'try-again',
      }
    case 'wallet-failed':
      return {
        body: `${failure.message} Nothing was sent.`.replace(
          /Nothing was (sent|signed)\. Nothing was sent\.$/,
          'Nothing was $1.'
        ),
        action: 'try-again',
      }
  }
}
