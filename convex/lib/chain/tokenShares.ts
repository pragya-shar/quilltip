/**
 * The 97.5% and 2.5% split, per token.
 *
 * The balance contract pays a pair by its cumulative amount: the fee of a
 * settlement is `fee(paid after) − fee(paid before)`, where
 * `fee(x) = floor(x × 250 / 10,000)`. A pair is one reader, one key, one
 * writer, in one contract, so in one token. The split is therefore always
 * taken inside a token, in that token's base units.
 *
 * Amounts of different tokens are never added in base units and never
 * share a rounding: `TokenAmounts` keeps one figure per token contract, and
 * the only sum across tokens is a sum of dollars
 * (`lib/tokens/amounts.ts`, `sumInDollars`).
 */
import { looksLikeContractId } from '../../../lib/tokens/registry'
import { BPS_DENOMINATOR, FEE_BPS } from './fees'

const ZERO = BigInt(0)

/** The platform's part of a cumulative amount: `floor(x × 250 / 10,000)`. */
export function feeOf(cumulative: bigint): bigint {
  return (cumulative * BigInt(FEE_BPS)) / BigInt(BPS_DENOMINATOR)
}

export type Share = { gross: bigint; fee: bigint; net: bigint }

/**
 * What one settlement of a pair pays, as the contract computes it: the
 * pair's cumulative paid amount goes from `paidBefore` to `paidAfter`.
 */
export function shareOf(paidBefore: bigint, paidAfter: bigint): Share {
  if (paidBefore < ZERO || paidAfter < paidBefore) {
    throw new RangeError('A pair’s paid amount never falls.')
  }
  const gross = paidAfter - paidBefore
  const fee = feeOf(paidAfter) - feeOf(paidBefore)
  return { gross, fee, net: gross - fee }
}

/** One figure per token contract, as decimal strings (the stored form). */
export type TokenAmounts = Record<string, string>

/**
 * The stored figure under a token contract, or undefined. The key must have
 * the shape of a contract address, and only the record's own entries are
 * read: a name every object carries, such as `constructor` or `__proto__`,
 * is refused and never read as a figure.
 */
function storedFigure(
  totals: Readonly<TokenAmounts> | undefined,
  tokenContract: string
): string | undefined {
  if (
    typeof tokenContract !== 'string' ||
    !looksLikeContractId(tokenContract)
  ) {
    throw new RangeError('A token figure is kept under a contract address.')
  }
  return totals !== undefined &&
    Object.prototype.hasOwnProperty.call(totals, tokenContract)
    ? totals[tokenContract]
    : undefined
}

/** Adds an amount to one token's figure. Other tokens are not touched. */
export function addTokenAmount(
  totals: Readonly<TokenAmounts> | undefined,
  tokenContract: string,
  amount: bigint
): TokenAmounts {
  const next = BigInt(storedFigure(totals, tokenContract) ?? '0') + amount
  if (next < ZERO) throw new RangeError('A token figure never falls below 0.')
  return { ...totals, [tokenContract]: next.toString() }
}

/** One token's figure, zero when the token has none. */
export function tokenAmount(
  totals: Readonly<TokenAmounts> | undefined,
  tokenContract: string
): bigint {
  return BigInt(storedFigure(totals, tokenContract) ?? '0')
}
