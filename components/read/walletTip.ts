import type { PendingLine } from '@/lib/walletTip/pending'

/** What the tip bar opens the wallet tip sheet with (`WALLET_TIP_SHEET`). */
export type WalletTipProps = {
  articleId: string
  articleSlug: string
  writerName: string
  /** The writer's payout address the page was given, or null. */
  payee: string | null
  /** The account that pressed it, null for nobody signed in. */
  reader: string | null
  amountCents: number
  /** "$1", in the bar's words. */
  amountDisplay: string
  line: PendingLine | null
  /** The tip without a wallet: a newcomer's first tip with a passkey, at
   * the bar's amount. Null when the bar does not offer it here. */
  withoutWallet?: WithoutWallet | null
}

/** "Create a passkey and tip $1": what the tip bar's own sign-in press
 * starts, offered by the wallet tip sheet to a reader with no wallet. */
export type WithoutWallet = {
  /** The amount in the bar's words ("$1"). */
  amountDisplay: string
  start: () => void
}
