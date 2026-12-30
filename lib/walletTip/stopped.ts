/**
 * Why a wallet tip stopped before it was sent, in the bar's words, with the
 * one way on that helps. The cause is the one the code has already named
 * (lib/payments/failures.ts); one it could not name keeps the plain
 * sentence, and no text of the wallet or the network is shown. Loaded with
 * the live services (`./live.ts`), never in a first load.
 */
import type { TxOutcomeView } from '@/lib/payments/failures'
import { WORDS, type WalletTipWay } from './words'

/** True before the wallet signed and after it: some wallets cannot say
 * their network or account, and only their signature shows it. */
export const STOPPED = {
  lowBalance:
    'This wallet needs more testnet XLM for the tip and fee. Nothing was sent.',
  noAccount: 'Your wallet has no testnet XLM yet. Nothing was sent.',
  network:
    'Your wallet is on another network. Switch it to Testnet, then try again. Nothing was sent.',
  locked: 'Your wallet is locked. Unlock it, then try again. Nothing was sent.',
  noAnswer:
    'Your wallet did not answer. Open it, then try again. Nothing was sent.',
  popup:
    'Your browser blocked the wallet’s window. Allow pop-ups for this site, then try again. Nothing was sent.',
  signer:
    'Your wallet signed with another account. Switch it back, then try again. Nothing was sent.',
  /** The connection has followed the wallet: the next tip is from there. */
  moved: 'Your wallet changed account before signing. Nothing was sent.',
} as const

/** What helps is another wallet, or the same one with XLM in it: the list. */
const ANOTHER: readonly string[] = [STOPPED.lowBalance, STOPPED.noAccount]

export type StoppedPayer = {
  /** The wallet was found on another account before it was asked to sign. */
  moved: boolean
  /** The page has another wallet or account by now, or none. */
  changed: boolean
  /** The network answered that it has no such account. */
  missing: boolean
}

function words({ show, record }: TxOutcomeView, payer: StoppedPayer): string {
  // The signed tip was given to the network, which did not take it. No cause
  // is named once anything has left the page.
  if (record?.reason === 'send_error') return WORDS.failed
  const notice = show.kind === 'notice' ? show.notice.kind : null
  if (notice === 'paused') return WORDS.paused
  if (notice === 'tips-unavailable') return WORDS.unavailable
  if (payer.moved) return STOPPED.moved
  // The other causes speak of the wallet that was asked, so none is named
  // once the page has another, or none.
  if (payer.changed) return WORDS.failed
  if (payer.missing) return STOPPED.noAccount
  if (notice === 'insufficient-balance') return STOPPED.lowBalance
  if (record?.reason !== 'wallet_rejected') return WORDS.failed
  // A wallet's kind of failure (`WalletErrorKind`).
  switch (record.detail) {
    case 'wrong-network':
      return STOPPED.network
    case 'locked':
      return STOPPED.locked
    case 'timeout':
      return STOPPED.noAnswer
    case 'popup-blocked':
      return STOPPED.popup
    case 'wrong-account':
      return STOPPED.signer
    default:
      return WORDS.failed
  }
}

export function stoppedWords(
  view: TxOutcomeView,
  payer: StoppedPayer
): { message: string; way?: WalletTipWay } {
  const message = words(view, payer)
  return ANOTHER.includes(message) ? { message, way: 'another' } : { message }
}
