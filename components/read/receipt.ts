import type { Money } from '@/hooks/read/payments'
import type { ChosenLine } from './LineEngine'

/** The receipt sheet's id (declared in shell/sheets/read.ts). */
export const RECEIPT_SHEET = 'read-receipt'

export type ReceiptProps = {
  amount: Money
  writerName: string
  articleTitle: string
  articleId: string
  fallbackHref: string
  /** The tipped line, or null for a tip on the whole article. */
  line: ChosenLine | null
}
