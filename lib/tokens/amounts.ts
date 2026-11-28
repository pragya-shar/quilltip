/**
 * Dollar amounts and token amounts, per token.
 *
 * Tips and limits are set in US cents. What moves on chain is a token's base
 * units. For a dollar token the two are the same number on two scales, so
 * the conversion is exact in both directions and needs no price. For a
 * token whose value moves, the conversion uses a price, rounds down, and
 * the dollar figure is a conversion: it carries `converted: true`, which is
 * the one thing a screen reads to decide whether to write "≈".
 *
 * The arithmetic for a moving token repeats the ledger's
 * (`centsToStroops` and `centsFromBaseUnits` in
 * `convex/lib/chain/tabLedger.ts`), so both give the same figure.
 */
import type { TokenEntry, TokenId } from './registry'

/** The largest tip, in cents, the ledger accepts. */
export const MAX_AMOUNT_CENTS = 1_000_000

export class TokenAmountError extends Error {
  constructor(
    readonly code: 'invalid-amount' | 'price-unavailable',
    message: string
  ) {
    super(message)
    this.name = 'TokenAmountError'
  }
}

/** A price is usable when it is a positive, finite number. */
export function usablePrice(priceUsd: number | null | undefined): boolean {
  return (
    typeof priceUsd === 'number' && Number.isFinite(priceUsd) && priceUsd > 0
  )
}

/** Whether a dollar figure in this token is a conversion at a price. */
export function isConverted(token: Pick<TokenEntry, 'price'>): boolean {
  return token.price.kind !== 'peg'
}

function unitsPerToken(token: Pick<TokenEntry, 'decimals'>): number {
  return 10 ** token.decimals
}

/**
 * Base units for a whole number of cents. Exact for a dollar token. For a
 * moving token: at `priceUsd` per token, rounded down, so a tip never costs
 * more than its dollar amount.
 */
export function toBaseUnits(
  cents: number,
  token: Pick<TokenEntry, 'decimals' | 'price'>,
  priceUsd?: number | null
): bigint {
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > MAX_AMOUNT_CENTS) {
    throw new TokenAmountError('invalid-amount', 'Invalid amount.')
  }
  if (token.price.kind === 'peg') {
    return BigInt(cents) * BigInt(unitsPerToken(token) / 100)
  }
  if (!usablePrice(priceUsd)) {
    throw new TokenAmountError('price-unavailable', 'No price is available.')
  }
  const units = Math.floor((cents * unitsPerToken(token)) / (priceUsd! * 100))
  if (!Number.isFinite(units)) {
    throw new TokenAmountError('price-unavailable', 'No price is available.')
  }
  return BigInt(units)
}

export type DollarFigure = {
  /** US cents. Exact for a dollar token (it may carry fractions of a cent,
   * down to 1/100,000); floored to the cent for a moving token. */
  cents: number
  /** True when the figure is a price applied to a token amount. */
  converted: boolean
}

/**
 * What a token amount is worth in cents, or null when the token's value
 * moves and no usable price is at hand: an unknown price is never shown as
 * zero.
 */
export function toCents(
  baseUnits: bigint,
  token: Pick<TokenEntry, 'decimals' | 'price'>,
  priceUsd?: number | null
): DollarFigure | null {
  const base = baseUnits > BigInt(0) ? baseUnits : BigInt(0)
  if (token.price.kind === 'peg') {
    return {
      cents: Number(base) / (unitsPerToken(token) / 100),
      converted: false,
    }
  }
  if (!usablePrice(priceUsd)) return null
  return {
    cents: Math.floor((Number(base) * priceUsd! * 100) / unitsPerToken(token)),
    converted: true,
  }
}

export type Holding = { token: TokenEntry; baseUnits: bigint }

export type BalanceSum = {
  /** The sum of the parts whose value is known, in cents. */
  cents: number
  /**
   * True when a part with money in it is a conversion. A balance held only
   * in dollar tokens is exact; an empty moving-token part does not make an
   * exact balance approximate.
   */
  converted: boolean
  /** Tokens with money in them and no usable price. When this is not empty
   * the sum is not the whole balance, and a screen must not show it as one. */
  unpriced: TokenId[]
}

/**
 * A reader's balance as one figure in dollars: the sum over the tokens
 * held. `prices` gives the dollar price per token id for moving tokens.
 */
export function sumInDollars(
  holdings: readonly Holding[],
  prices: Readonly<Record<TokenId, number | null | undefined>> = {}
): BalanceSum {
  let cents = 0
  let converted = false
  const unpriced: TokenId[] = []
  for (const h of holdings) {
    if (h.baseUnits <= BigInt(0)) continue
    const figure = toCents(h.baseUnits, h.token, prices[h.token.id])
    if (figure === null) {
      unpriced.push(h.token.id)
      continue
    }
    cents += figure.cents
    converted ||= figure.converted
  }
  return { cents, converted, unpriced }
}
