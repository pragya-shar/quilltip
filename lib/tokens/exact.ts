import { formatTokenAmount } from '../payments/money'

/** The asset the server names for an exact amount, null when it knows none. */
export type AmountAsset = 'XLM' | 'USDC' | null

/**
 * "2.8571428 XLM" or "0.5 USDC": an exact amount in the asset the server
 * names for it. An asset with no name here, also one that only a newer
 * server knows, gets no figure: digits without their asset would read as
 * an amount of another one. Every listed asset has 7 decimals
 * (`registry.ts`), so the digits are the same for each.
 */
export function formatExactAmount(
  baseUnits: string,
  asset: AmountAsset
): string {
  const lumens = formatTokenAmount(baseUnits)
  switch (asset) {
    case 'XLM':
      return lumens
    case 'USDC':
      return lumens.replace(/XLM$/, asset)
    default:
      return 'Unknown asset'
  }
}
