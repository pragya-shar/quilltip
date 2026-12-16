'use client'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { Button } from '@/system/components/Button'
import { sheetStack } from '@/shell/sheetStack'
import { tipAmount } from '@/lib/payments/money'
import { WALLET_TIP_SHEET } from '@/lib/walletTip/flag'
import { isFinal, receiptPhase } from '@/lib/walletTip/flow'
import {
  clearPending,
  holdsBrowser,
  pendingSnapshot,
  readPending,
  releaseAt,
  subscribePending,
} from '@/lib/walletTip/pending'
import { announceWalletTipSent, onWalletTipSent } from '@/lib/walletTip/sent'
import type { WalletTipReceiptView } from '@/lib/walletTip/services'
import { ACTION, ACTION_LINE, ACTION_PENDING } from '@/lib/walletTip/words'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import type { SentTip } from './TipBar'
import type { WalletTipProps, WithoutWallet } from './walletTip'

/** The one amount a wallet tip sends, in cents and in the bar's words. */
const AMOUNT = { cents: 100, display: '$1' }

/**
 * "Tip $1 from wallet" ("Tip this line $1 from wallet" with a line
 * chosen), beside the balance tip: one press opens the wallet
 * tip sheet, which asks the wallet at once when one is connected. It reads
 * only this tab's open wallet tip, so no wallet code loads before the
 * press. TipBar loads it after the page, in a row kept for it. While that
 * tip is being checked the action says so and opens it again instead of
 * starting another.
 *
 * It also follows that tip with the sheet closed, and when a tip for this
 * article is verified it tells the bar (`onSent`), which marks its line as
 * it marks a balance tip's.
 */
export function WalletTipAction({
  article,
  passage,
  onSent,
  withoutWallet = null,
}: {
  article: IslandArticle
  passage: ChosenLine | null
  onSent: (sent: SentTip) => void
  /** The bar's tip without a wallet (a passkey), offered in the sheet to a
   * reader who has none; null where the bar does not offer it. */
  withoutWallet?: WithoutWallet | null
}) {
  const stored = useSyncExternalStore(
    subscribePending,
    () => pendingSnapshot(),
    () => ''
  )
  // Redrawn when the kept tip lets the tab go.
  const [now, setNow] = useState(() => Date.now())
  const kept = useMemo(() => (stored ? readPending() : null), [stored])
  const open = holdsBrowser(kept, now) ? kept : null
  const checking = open !== null

  useEffect(() => {
    if (!kept?.submissionId) return
    const wait = releaseAt(kept) - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(() => setNow(Date.now()), wait + 50)
    return () => clearTimeout(timer)
  }, [kept])

  // The open tip's receipt, read with this tab's observer key.
  const receipt = useQuery(
    api.walletTips.receipt,
    open
      ? {
          submissionId: open.submissionId as Id<'chainSubmissions'>,
          observerKey: open.observerKey,
        }
      : 'skip'
  ) as WalletTipReceiptView | null | undefined
  useEffect(() => {
    if (!open || receipt === undefined) return
    // Deleted by the server once no ledger could take it: nothing was sent.
    if (receipt === null) {
      clearPending(open.requestId)
      return
    }
    const phase = receiptPhase(receipt, open.txHash !== null)
    if (!isFinal(phase.phase)) return
    if (phase.phase === 'sent')
      announceWalletTipSent({
        requestId: open.requestId,
        articleId: open.articleId,
        amountCents: open.amountCents,
        line: open.line,
      })
    clearPending(open.requestId)
  }, [open, receipt])

  // A verified wallet tip on this article marks its line.
  useEffect(
    () =>
      onWalletTipSent((sent) => {
        if (sent.articleId !== article.id) return
        onSent({
          requestId: sent.requestId,
          amount: tipAmount(sent.amountCents),
          passage: sent.line
            ? {
                ...sent.line,
                // The offsets are what mark the line.
                startContainerPath: '',
                endContainerPath: '',
                via: 'tap',
                anchor: null,
              }
            : null,
        })
      }),
    [article.id, onSent]
  )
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
    withoutWallet,
  }
  return (
    <Button
      variant="secondary"
      block
      data-wallet-tip-action={checking ? 'checking' : 'idle'}
      onClick={() => sheetStack.open(WALLET_TIP_SHEET, props)}
    >
      {checking ? ACTION_PENDING : passage ? ACTION_LINE : ACTION}
    </Button>
  )
}
