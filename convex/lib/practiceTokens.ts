/** Practice money: cents to the base units a grant carries. */

/** Base units worth `cents` US cents plus `marginPct` percent at `priceUsd`. */
export function tokensFor(
  cents: number,
  priceUsd: number,
  marginPct: number
): bigint {
  if (!(priceUsd > 0) || !Number.isFinite(priceUsd) || cents <= 0) {
    return BigInt(0)
  }
  // Whole 1/10,000 cents and whole percent, so the product is exact.
  const units = BigInt(Math.round(cents * 10_000)) * BigInt(100 + marginPct)
  const microUsdPerXlm = BigInt(Math.round(priceUsd * 1_000_000))
  if (microUsdPerXlm <= BigInt(0)) return BigInt(0)
  // stroops = cents/100 USD * (1+m) / price * 1e7
  return (
    (units * BigInt(10_000_000) * BigInt(1_000_000)) /
    (BigInt(100) * BigInt(10_000) * BigInt(100) * microUsdPerXlm)
  )
}
