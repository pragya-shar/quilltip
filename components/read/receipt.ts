import type { Money } from '@/hooks/read/payments'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'

/** A tip that was sent, as its receipt in the dock says it. */
export type SentReceipt = {
  requestId: string
  amount: Money
  /** Where it came from: the balance, or the reader's own wallet, which
   * pays the writer directly, so it has arrived once it is verified. */
  payer: 'balance' | 'wallet'
  article: Pick<
    IslandArticle,
    'id' | 'href' | 'title' | 'credit' | 'version'
  > & {
    writer: Pick<IslandArticle['writer'], 'id' | 'name' | 'firstName'>
  }
  /** The tipped line, or null for a tip on the whole article. */
  line: ChosenLine | null
}
