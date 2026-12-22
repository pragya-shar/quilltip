import type { MoneyValue } from '../money/figure'

/** The quick tip amounts of the samples, with their spoken words as the
 * money layer gives them: their own module, so the sample reading page loads
 * them without the gallery's other sample data. */
export const amounts: MoneyValue[] = [
  { cents: 100, display: '$1', spoken: '1 dollar' },
  { cents: 200, display: '$2', spoken: '2 dollars' },
  { cents: 300, display: '$3', spoken: '3 dollars' },
  { cents: 500, display: '$5', spoken: '5 dollars' },
  { cents: 1000, display: '$10', spoken: '10 dollars' },
]
