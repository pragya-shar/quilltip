/**
 * What taking money out says about its network fee, before the wallet
 * opens. A withdrawal goes on at any fee the wallet can pay: it is the
 * reader's own money. Above `FEE_CEILING_STROOPS` the review says the fee
 * in a sentence of its own, with what stays as it is if they wait, and the
 * reader decides. A fee that no transaction can carry stops it, whatever the
 * wallet holds. A fee Quilltip pays costs the reader nothing, so it says
 * nothing.
 */
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import type { PreparedRequest, StepFailure } from '@/lib/addMoney/services'
import { feeAmount, highFeeChoice } from '@/lib/payments/highFee'
import { formatTokenAmount } from '@/lib/payments/money'

type Fee = PreparedRequest['fee']

/** The writer's earnings; the reader's balance; the start of that
 * withdrawal; and its end with nothing of the reader's own left in it. */
export type WithdrawalStep = 'earnings' | 'balance' | 'start' | 'end'

const WORDS: Record<WithdrawalStep, { what: string; wait: string }> = {
  earnings: {
    what: 'for this withdrawal',
    wait: 'If you wait, your earnings stay here.',
  },
  balance: {
    what: 'for this withdrawal',
    // The contract keeps the withdrawal open until it is taken or money is
    // added, and the server takes no tip from the balance while it is open.
    wait: 'If you wait, your money stays in your balance, and tipping from it stays paused.',
  },
  start: {
    what: 'to start this withdrawal',
    wait: 'Your wallet pays a network fee again when you withdraw. If you wait, your balance stays as it is.',
  },
  end: {
    what: 'to end this withdrawal',
    wait: 'If you wait, the withdrawal stays open.',
  },
}

/** A fee as the network usually asks for a withdrawal or its start: its row
 * keeps the room for it while the request is built. */
export const USUAL_WITHDRAWAL_FEE = '187654'

const high = (stroops: string) => BigInt(stroops) > FEE_CEILING_STROOPS

/** The review's sentence for a fee far above normal, or null. */
export function withdrawalFeeWords(
  step: WithdrawalStep,
  fee: Fee
): string | null {
  if (fee.paidBy !== 'wallet' || !high(fee.stroops)) return null
  const { what, wait } = WORDS[step]
  return highFeeChoice(what, fee.stroops, wait)
}

/** The review's sentence for a fee that costs the reader as much as the
 * withdrawal brings, or null. */
export function feeOverWords(fee: Fee, amount: string): string | null {
  return fee.paidBy === 'wallet' && BigInt(fee.stroops) >= BigInt(amount)
    ? 'The network fee is as much as this amount or more.'
    : null
}

/** No wallet can pay the fee: more test XLM would not help. */
export function feeTooHighWords(
  step: WithdrawalStep,
  failure: Extract<StepFailure, { kind: 'fee-too-high' }>
): string {
  return highFeeChoice(
    WORDS[step].what,
    failure.feeStroops,
    'Nothing was sent. Try again later.'
  )
}

/** The wallet cannot pay the fee: said before it is asked to approve. */
export function feeShortWords(
  step: WithdrawalStep,
  failure: Extract<StepFailure, { kind: 'fee-short' }>
): string {
  const far = high(failure.feeStroops)
  return `The Stellar testnet fee ${WORDS[step].what} is ${feeAmount(failure.feeStroops)}${far ? ' right now, far above normal' : ''}. Your wallet can spend ${formatTokenAmount(failure.spendable)} after Stellar’s reserve. Nothing was sent. Add test XLM to your wallet, ${far ? 'or try again later' : 'then try again'}.`
}
