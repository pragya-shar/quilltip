import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import { shortAddress } from '@/lib/payments/format'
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

/**
 * The dollars the earnings state for a withdrawal of `amount`, or null when
 * they are not of that amount: another amount than the one read, or a
 * figure that also counts tips in another asset, which stay behind. The
 * withdrawal then shows its token amount alone.
 */
export function withdrawalMoney(earnings: EarningsView, amount: string | null) {
  return amount !== null &&
    earnings.status === 'ready' &&
    !earnings.availableMixed &&
    earnings.exact?.available === amount
    ? earnings.available
    : null
}

export const withdrawalUnavailable =
  'Withdrawing is not available right now. Your earnings stay here.'
/** No verified wallet on this network: nothing can withdraw, and nothing
 * here promises a way that is not offered. */
export const withdrawalLater =
  'No Stellar testnet wallet is linked to your account, so your earnings stay here.'
/** No withdrawal read at all (a page without one): only what is sure. */
export const earningsStayHere = 'Your earnings stay here.'
export const passkeyWithdrawalLater =
  'Withdrawing to a passkey account comes later. Your earnings stay yours here.'
/** Beside the figure "Paid to your passkey account": Quilltip offers no way
 * to send money on from that account. When it does, this line goes. */
export const passkeyPaidStays =
  'What was paid to your passkey account is yours. You cannot send it on from there yet.'
/** Quilltip's withdrawal is off, and the writer's wallet can withdraw what
 * has arrived (`walletCollect` is `collect`). */
export const walletCollectLine =
  'Withdraw what has arrived with your own wallet. Your wallet pays a Stellar testnet network fee.'
/** As above, beside an earlier-wallet line that says what Withdraw takes
 * (`earlierWallet(..., true)`, `shared` or `unchecked`). */
export const walletCollectFee =
  'Your wallet pays a Stellar testnet network fee to withdraw.'
/** As above, with nothing arrived yet (`nothing`). */
export const walletCollectLater =
  'Once tips arrive, you can withdraw them with your own wallet.'
const stillChecking = 'Still checking. Your earnings are safe either way.'

const takesOnlyThisWallet =
  'Withdraw takes only what your wallet now can collect, and shows that amount before you sign.'

/**
 * What "Your earnings" says of a wallet the writer changed from, from
 * `EarningsView.wallets`; null when every article was checked and none is
 * set up for one. The rows prove only which wallet each registered article
 * pays, not how much of what arrived is whose, so no line divides the
 * figure. Articles that are unpublished or deleted count (their money is
 * held all the same), so nothing promises they take tips again.
 * - `held`: every article pays the earlier wallet, so Withdraw is not
 *   offered and the line says how to reach the money.
 * - `shared`: an earlier wallet was found and Withdraw may be offered (an
 *   article pays the verified wallet, or not every article was checked).
 * - `unchecked`: none found, but not every article was checked (past the
 *   server's cap), so the line says that instead of claiming none.
 * `withdraw`: a Withdraw button is beside the line, so it also says what
 * Withdraw takes; never without one.
 * The newest earlier wallet is named; there may be others, so no sentence
 * says it is the only one.
 */
export function earlierWallet(
  earnings: EarningsView,
  withdraw: boolean
): { line: string; kind: 'held' | 'shared' | 'unchecked' } | null {
  const wallets = earnings.status === 'ready' ? earnings.wallets : null
  if (!wallets) return null
  const takes = withdraw ? ` ${takesOnlyThisWallet}` : ''
  if (!wallets.earlier)
    return wallets.complete
      ? null
      : {
          kind: 'unchecked',
          line: `Pocket did not check all of your articles for a wallet you used before. If one is still set up for an earlier wallet, its tips stay held for that wallet.${takes}`,
        }
  const old = shortAddress(wallets.earlier)
  // Two ways to resume an article's tips: move it from its tips step, or
  // change back. Only changing back reaches what is already held.
  const resume = `To resume tips on an article you still publish, move it to your current wallet from its tips step, or change your wallet back to ${old}.`
  if (!heldForEarlier(earnings))
    return {
      kind: 'shared',
      line: `Articles still set up for ${old}, a wallet you used before, keep their tips held for that wallet.${takes} Change your wallet back to ${old} to withdraw those tips. ${resume}`,
    }
  return {
    kind: 'held',
    line: `Articles still set up for ${old}, a wallet you used before, keep their tips held for that wallet, as does any balance you added from it. Change your wallet back to ${old} to withdraw them. ${resume}`,
  }
}

/** What "Your earnings" says of withdrawing with the writer's own wallet
 * while Quilltip's withdrawal is off (`walletCollect` not null), beside the
 * earlier-wallet line. */
export function walletCollectGuidance(
  collect: 'collect' | 'nothing' | 'earlier',
  earlier: ReturnType<typeof earlierWallet>
): string | null {
  if (collect === 'earlier') return null
  if (collect === 'nothing') return walletCollectLater
  return earlier && earlier.kind !== 'held'
    ? walletCollectFee
    : walletCollectLine
}

/** Every article read, and none pays the verified wallet: what arrived is
 * held for an earlier one, so withdrawing with this wallet finds nothing. */
function heldForEarlier(earnings: EarningsView): boolean {
  const wallets = earnings.status === 'ready' ? earnings.wallets : null
  return Boolean(wallets?.earlier && !wallets.current && wallets.complete)
}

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

const positiveUnits = (value: string | null | undefined): boolean => {
  try {
    return BigInt(value ?? '0') > BigInt(0)
  } catch {
    return false
  }
}

/**
 * Whether the earnings offer the wallet's withdrawal, by the server's
 * state alone: `collect` (offered), `nothing` (offered once something has
 * arrived) or null (not this way: Quilltip's withdrawal decides, or the
 * account cannot sign a claim).
 *
 * Only while Quilltip's withdrawal is `off`: then no request of Quilltip's
 * can start, and none is running (the server shows a running one instead
 * of `off`). Only for a classic wallet (G…) account: a passkey account has
 * no wallet to sign with, and an account with no linked wallet has no
 * address the earnings were paid to. `earlier` when every article pays a
 * wallet the writer changed from (`earlierWallet` says so instead of a
 * button that could only find nothing). `collect` needs the server to count
 * something arrived; the sheet then reads the contract before any wallet
 * step and offers nothing when it holds nothing.
 */
export function walletCollect(input: {
  /** Quilltip's withdrawal, its latest state; undefined while loading. */
  latest: Pick<WithdrawalStatus, 'state'> | undefined
  /** The writer's verified address; null with none, undefined loading. */
  walletAddress: string | null | undefined
  /** A passkey account: true; null while not known. */
  passkey: boolean | null
  earnings: EarningsView
}): 'collect' | 'nothing' | 'earlier' | null {
  const { latest, walletAddress, passkey, earnings } = input
  if (latest?.state !== 'off') return null
  if (passkey !== false || !walletAddress?.startsWith('G')) return null
  if (earnings.status !== 'ready') return null
  if (heldForEarlier(earnings)) return 'earlier'
  return positiveUnits(earnings.exact?.available) ||
    (!earnings.exact && (earnings.available?.cents ?? 0) > 0)
    ? 'collect'
    : 'nothing'
}
