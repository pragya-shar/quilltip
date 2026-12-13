import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { EarningsView } from './types'
import type { WithdrawalPageStatus } from './withdrawalStore'

export type WithdrawalStatus = FunctionReturnType<typeof api.tabWithdraw.status>
export type WithdrawalJob = Id<'tabWithdrawals'>

export const LONG_CHECK_MS = 60_000

export function shortenWithdrawalAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}

export function withdrawalAccount(
  page: { bound?: string; retired?: boolean },
  stored: string | null
): Id<'users'> | null {
  return !page.retired && page.bound && page.bound === stored
    ? (page.bound as Id<'users'>)
    : null
}

export function withdrawalMoney(earnings: EarningsView, amount: string | null) {
  return amount !== null &&
    earnings.status === 'ready' &&
    earnings.exact?.available === amount
    ? earnings.available
    : null
}

export const withdrawalUnavailable =
  'Withdrawing is not available right now. Your earnings stay here.'
export const withdrawalLater =
  'Moving earnings out of Quilltip comes later. Until then, they stay yours here.'
export const passkeyWithdrawalLater =
  'Withdrawing to a passkey account comes later. Your earnings stay yours here.'
const stillChecking = 'Still checking. Your earnings are safe either way.'

export function withdrawalView(
  status: WithdrawalPageStatus,
  longCheck = false
): { message: string; action: 'Withdraw' | 'Try again' | 'Done' | null } {
  switch (status?.state) {
    case undefined:
      return { message: 'Loading withdrawal…', action: null }
    case 'ready':
      return {
        message: 'Ready to withdraw',
        action: status.canRequest && status.address ? 'Withdraw' : null,
      }
    case 'sending':
      return { message: 'Sending…', action: null }
    case 'still_checking':
      return { message: stillChecking, action: null }
    case 'checking':
      return {
        message: longCheck ? stillChecking : 'Checking…',
        action: null,
      }
    case 'received':
      return { message: 'Received.', action: 'Done' }
    case 'not_sent':
      return {
        message: 'Not sent. Your earnings are still here.',
        action: status.canRequest && status.address ? 'Try again' : 'Done',
      }
    case 'claimed_elsewhere':
      return {
        message: 'These earnings were already collected to your wallet.',
        action: 'Done',
      }
    case 'nothing_ready':
      return { message: 'Nothing is ready to withdraw yet.', action: null }
    case 'unconfirmed':
      return {
        message:
          'This withdrawal could not be confirmed. Your balance shows what is still here.',
        action: 'Done',
      }
    case 'not_eligible':
    case 'off':
      return { message: withdrawalUnavailable, action: null }
  }
}
