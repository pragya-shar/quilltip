import type { ShelfTip } from '@/components/shelf/types'
import type { statusCopy as StatusCopy } from '@/lib/payments/copy'
import type { ThanksView } from '@/lib/payments/thanks'
import type { ActivityItem } from '@/lib/payments/types'

/**
 * The reader's tips as the Shelf shows them: the money layer's items, with
 * the layer's own sentence for a tip that was not paid in full
 * (`statusCopy(item).detail`): waiting for the balance, paid in part, or
 * back in the balance. The Shelf never words money itself. `thanksOf`
 * answers whether the tip's writer thanked the reader.
 */
export function shelfTipsOf(
  items: readonly ActivityItem[],
  copy: typeof StatusCopy,
  thanksOf: ThanksView['of'] = () => null
): ShelfTip[] {
  return items
    .filter((item) => item.role === 'reader')
    .map((item) => ({
      id: item.id,
      counterparty: item.counterparty,
      article: { title: item.article.title, href: item.article.href },
      passage: item.passage,
      amount: item.amount,
      status: item.status,
      at: item.at,
      note: item.status === 'not-paid' ? copy(item).detail : null,
      thanks: thanksOf(item.id),
    }))
}
