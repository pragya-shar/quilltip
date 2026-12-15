'use client'

import { useSyncExternalStore } from 'react'
import { Button } from '@/system/components/Button'
import { sheetStack } from '@/shell/sheetStack'
import { WALLET_TIP_SHEET } from '@/lib/walletTip/flag'
import {
  pendingSnapshot,
  readPending,
  subscribePending,
} from '@/lib/walletTip/pending'
import { ACTION, ACTION_PENDING } from '@/lib/walletTip/words'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import type { WalletTipProps } from './walletTip'

/** The one amount a wallet tip sends, in cents and in the bar's words. */
const AMOUNT = { cents: 100, display: '$1' }

/**
 * "Tip $1 from wallet", beside the balance tip: one press opens the wallet
 * tip sheet, which asks the wallet at once when one is connected. It reads
 * only this browser's open wallet tip, so no wallet code loads before the
 * press. While that tip is being checked the action says so and opens it
 * again instead of starting another.
 */
export function WalletTipAction({
  article,
  passage,
}: {
  article: IslandArticle
  passage: ChosenLine | null
}) {
  const stored = useSyncExternalStore(
    subscribePending,
    () => pendingSnapshot(),
    () => ''
  )
  const open = stored ? readPending() : null
  const checking = !!open?.submissionId
  const props: WalletTipProps = {
    articleId: article.id,
    articleSlug: article.slug,
    writerName: article.writer.firstName || article.writer.name,
    payee: article.writer.payTo,
    amountCents: AMOUNT.cents,
    amountDisplay: AMOUNT.display,
    line: passage
      ? {
          text: passage.text,
          startOffset: passage.startOffset,
          endOffset: passage.endOffset,
        }
      : null,
  }
  return (
    <div className="qt-read__wallet">
      <Button
        variant="secondary"
        block
        data-wallet-tip-action={checking ? 'checking' : 'idle'}
        onClick={() => sheetStack.open(WALLET_TIP_SHEET, props)}
      >
        {checking ? ACTION_PENDING : ACTION}
      </Button>
    </div>
  )
}
