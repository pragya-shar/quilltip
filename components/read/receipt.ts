import type { Money } from '@/hooks/read/payments'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'

/** The receipt sheet's id (declared in shell/sheets/read.ts). */
export const RECEIPT_SHEET = 'read-receipt'

export type ReceiptProps = {
  /** The tip's request id: the receipt asks for its supporter number by it. */
  requestId: string
  amount: Money
  article: Pick<IslandArticle, 'id' | 'href' | 'title'> & {
    writer: Pick<
      IslandArticle['writer'],
      'id' | 'name' | 'firstName' | 'username'
    >
  }
  /** The tipped line, or null for a tip on the whole article. */
  line: Pick<ChosenLine, 'text' | 'startOffset' | 'endOffset' | 'anchor'> | null
}
