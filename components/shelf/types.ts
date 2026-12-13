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
  /** The money layer's own sentence for a tip not paid in full (waiting
   * for the balance, paid in part, back in the balance); null otherwise. */
  note: string | null
  /** The writer who thanked the reader for it, as the line names them
   * ("Tomás", "The writer"); null for no thanks, or not known. */
  thankedBy: string | null
}

/** How many of the newest tips the Shelf shows; the rest are in Balance. */
export const SHELF_TIPS = 3

/** The reader's tips: a page of the money layer's reader activity. */
export type ShelfTipsView =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | {
      status: 'ready'
      items: ShelfTip[]
      /** The receipt opens with the layer's whole item. */
      receiptProps: (id: string) => unknown
    }

/** A line the reader kept (`shelf.keptLines`: a highlight on their
 * account, in an article that is still published). */
export type KeptLine = {
  id: string
  text: string
  /** The article at that line. */
  href: string
  articleTitle: string
  writer: string
  at: number
}

export type KeptView =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | {
      status: 'ready'
      items: KeptLine[]
      /** Another page exists; `loadMore` asks for it. */
      canLoadMore: boolean
      loadingMore: boolean
      loadMore(): void
    }

/** The signed-in person on the way to You (`shelf.you`). */
export type YouMark = { name: string | null; avatar: string | null }
