/**
 * What the Shelf reads, behind one seam (`source.ts`).
 *
 * `ShelfTip` mirrors the part of the money layer's `ActivityItem` that the
 * Shelf shows (same names and shapes, as the balance sheet mirrors it in
 * `lib/pocket/types.ts`). When the money layer merges, this becomes
 * `Pick<ActivityItem, …>` from `@/lib/payments/types`, and the live source
 * reads `useActivity('reader')`. The Shelf never formats or adds money: it
 * shows the layer's `Money` through `MoneyFigure`.
 */

export type Money = {
  cents: number
  display: string
  spoken?: string
  converted?: boolean
}

export type ShelfTip = {
  id: string
  counterparty: { name: string; username: string | null }
  article: { title: string; href: string | null }
  /** The line tipped, or null for a tip on the whole article. */
  passage: string | null
  amount: Money
  status: 'sending' | 'sent' | 'on-chain' | 'not-paid'
  at: number
}

/** The reader's tips: a page of the money layer's reader activity. */
export type ShelfTipsView =
  | { status: 'loading' }
  /** The money layer is not part of this build yet. */
  | { status: 'not-connected' }
  | { status: 'unavailable' }
  | {
      status: 'ready'
      items: ShelfTip[]
      /** The receipt opens with the layer's whole item. */
      receiptProps: (id: string) => unknown
    }

/** A line the reader kept (a private highlight on their account). */
export type KeptLine = {
  id: string
  text: string
  /** The article at that line, or null when the article is gone. */
  href: string | null
  articleTitle: string | null
  writer: string | null
  at: number
}

export type KeptView =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; items: KeptLine[] }
