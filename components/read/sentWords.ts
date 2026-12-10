import { labelAmount } from '@/system/money/tip'
import type { Money } from '@/lib/payments/types'

/** An accepted tip, said once: "Sent $1. You tipped Tomás." Passed by
 * `LiveTip` (an accepted tip comes only from it), so the page's first load
 * carries none of it. The amount is in the bar's short form. */
export const sentWords = (amount: Money, writer: string) =>
  `Sent ${labelAmount(amount)}. You tipped ${writer}.`
