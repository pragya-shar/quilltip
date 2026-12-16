import type { PendingLine } from '@/lib/walletTip/pending'

/** What the tip bar opens the wallet tip sheet with (`WALLET_TIP_SHEET`). */
export type WalletTipProps = {
  articleId: string
  articleSlug: string
  writerName: string
  /** The writer's payout address the page was given, or null. */
  payee: string | null
  amountCents: number
  /** "$1", in the bar's words. */
  amountDisplay: string
  line: PendingLine | null
}
