/**
 * The token-aware rules of a balance tip, as pure functions: its amount in
 * the token, the writer's acceptance, the limits in dollars across tokens,
 * and the one pot it is paid from.
 *
 * A reader holds one account per token (one balance contract each), and in
 * an account two pots: the gift, which only a granted key spends, and the
 * reader's own money, which only the reader's own keys spend. So a tip is
 * named by its token and its key, and is paid from exactly one pot of one
 * token. Nothing here combines pots or tokens.
 *
 * The rules, in the order the ledger applies them:
 *
 * 1. `priceTip`: the tip's cents in the token's base units. Exact for a
 *    dollar token; at the quoted price, rounded down, for a moving one.
 * 2. `checkWriterAccepts`: the writer accepts the token.
 * 3. `checkTipLimits`: the token's minimum; the most one tip may be; the
 *    most a day's tips may add up to. Both limits are in dollars. The day's
 *    limit counts every token the reader tipped in that day. A moving token
 *    also keeps a bound in its own units against a broken price.
 * 4. `checkTipPot`: the pot of the key covers the whole tip. Every tip
 *    accepted this way settles in full in any order, because a pot never
 *    promises more than it holds and nothing else draws on it.
 *
 * For a deployment with one balance contract holding XLM these give the
 * figures and refusals the ledger gave before tokens (a test compares).
 *
 * Whose figures these are. Every input is the server's own: the token is an
 * entry of the server's registry (`requireTipToken` refuses any other id
 * before anything else is read), the prices are the server's, and the day's
 * totals are what the server accepted. The only thing a client says is how
 * many cents to tip. There is one price per token, `prices[token.id]`: the
 * tip, its maximum and the day are all read at it, and a tip whose units do
 * not match its cents at that price is refused.
 */
import {
  TokenAmountError,
  toBaseUnits,
  toCents,
} from '../../../lib/tokens/amounts'
import type { TokenEntry, TokenId } from '../../../lib/tokens/registry'

const ZERO = BigInt(0)

export type PotKind = 'gift' | 'own'

/** What each pot of one account can still spend, in the token's base units. */
export type Pots = { gift: bigint; own: bigint }

export type TipRefusal =
  | 'TAB_INVALID_AMOUNT'
  | 'TAB_PRICE_UNAVAILABLE'
  | 'TAB_TOKEN_NOT_ACCEPTED'
  | 'TAB_BELOW_MINIMUM'
  | 'TAB_ABOVE_TIP_MAX'
  | 'TAB_DAILY_LIMIT'
  | 'TAB_OVER_BALANCE'
  | 'TAB_OVER_GIFT'

export type Refused = { ok: false; code: TipRefusal }
const refuse = (code: TipRefusal): Refused => ({ ok: false, code })

type PricedToken = Pick<TokenEntry, 'id' | 'decimals' | 'price'>

/** The pot a key spends: the gift for a granted key, own money otherwise. */
export function potOfKey(key: { granted?: boolean }): PotKind {
  return key.granted ? 'gift' : 'own'
}

/** 1. The tip in the token's base units. */
export function priceTip(input: {
  cents: number
  token: PricedToken
  priceUsd?: number | null
}): { ok: true; baseUnits: bigint } | Refused {
  try {
    return {
      ok: true,
      baseUnits: toBaseUnits(input.cents, input.token, input.priceUsd),
    }
  } catch (error) {
    if (error instanceof TokenAmountError) {
      return refuse(
        error.code === 'price-unavailable'
          ? 'TAB_PRICE_UNAVAILABLE'
          : 'TAB_INVALID_AMOUNT'
      )
    }
    throw error
  }
}

/** 2. The writer accepts the token (`acceptedTokensOf`). */
export function checkWriterAccepts(input: {
  token: Pick<TokenEntry, 'id'>
  accepted: readonly TokenId[]
}): { ok: true } | Refused {
  return input.accepted.includes(input.token.id)
    ? { ok: true }
    : refuse('TAB_TOKEN_NOT_ACCEPTED')
}

/** The limits a reader's tips are held to, in US cents. */
export type DollarLimits = { tipMaxCents: number; dailyCents: number }

/**
 * Bounds in a moving token's own base units, against a price read far too
 * low. A dollar token needs none.
 */
export type UnitGuards = { tipMax: bigint; dailyLimit: bigint }

/** What one of the reader's accounts accepted on the tip's day (UTC). */
export type DayAccepted = {
  tokenId: TokenId
  /** In the tips' own cents; null on an account from before the field. */
  cents: number | null
  baseUnits: bigint
}

/**
 * The day's accepted total in cents across every token. An account from
 * before cents were kept reads its base units at its token's price; with
 * no usable price for it the total is unknown, and the tip is not priced.
 */
export function dayTotalCents(
  day: readonly DayAccepted[],
  tokens: readonly PricedToken[],
  prices: Readonly<Record<TokenId, number | null | undefined>>
): number | null {
  let total = 0
  for (const part of day) {
    if (part.cents !== null) {
      total += part.cents
      continue
    }
    if (part.baseUnits <= ZERO) continue
    const token = tokens.find((t) => t.id === part.tokenId)
    const figure = token
      ? toCents(part.baseUnits, token, prices[part.tokenId])
      : null
    if (figure === null) return null
    total += figure.cents
  }
  return total
}

/** 3. The minimum, the most one tip may be, and the day's limit. */
export function checkTipLimits(input: {
  cents: number
  /** The tip in base units: `priceTip` of `cents` at the server's price. */
  baseUnits: bigint
  token: PricedToken
  /** The token's smallest tip, base units. */
  minTip: bigint
  limits: DollarLimits
  /** For a moving token; omit for a dollar token. */
  guards?: UnitGuards
  /** The reader's accounts on the tip's day, every token. */
  day: readonly DayAccepted[]
  tokens: readonly PricedToken[]
  /** The server's price per moving token. Never a client's figure. */
  prices: Readonly<Record<TokenId, number | null | undefined>>
}): { ok: true } | Refused {
  const { cents, baseUnits, token, limits, guards } = input
  const priceUsd = input.prices[token.id]
  // The units must be these cents at the server's price: the limits below
  // are in cents, so units priced any other way would slip past them.
  const own = priceTip({ cents, token, priceUsd })
  if (!own.ok) return own
  if (own.baseUnits !== baseUnits) return refuse('TAB_INVALID_AMOUNT')
  if (baseUnits < input.minTip) return refuse('TAB_BELOW_MINIMUM')

  // The most one tip may be: the dollar limit in this token's units at the
  // tip's own price, and never above the token's own bound.
  const priced = priceTip({ cents: limits.tipMaxCents, token, priceUsd })
  if (!priced.ok) return priced
  const tipMax =
    guards && guards.tipMax < priced.baseUnits
      ? guards.tipMax
      : priced.baseUnits
  if (baseUnits > tipMax) return refuse('TAB_ABOVE_TIP_MAX')

  // The day, in dollars, across tokens: a tip in one token counts against
  // the same limit as a tip in another.
  const total = dayTotalCents(input.day, input.tokens, input.prices)
  if (total === null) return refuse('TAB_PRICE_UNAVAILABLE')
  if (total + cents > limits.dailyCents) return refuse('TAB_DAILY_LIMIT')
  if (guards) {
    const sameToken = input.day
      .filter((d) => d.tokenId === token.id)
      .reduce((sum, d) => sum + d.baseUnits, ZERO)
    if (sameToken + baseUnits > guards.dailyLimit) {
      return refuse('TAB_DAILY_LIMIT')
    }
  }
  return { ok: true }
}

/**
 * 4. The pot of the key covers the whole tip. `pots` are those of the
 * account in the tip's token, each already less what is reserved against
 * it. A pot is not helped by the other pot, nor by another token.
 */
export function checkTipPot(input: {
  baseUnits: bigint
  pot: PotKind
  pots: Pots
}): { ok: true } | Refused {
  if (input.pot === 'gift') {
    return input.baseUnits > input.pots.gift
      ? refuse('TAB_OVER_GIFT')
      : { ok: true }
  }
  return input.baseUnits > input.pots.own
    ? refuse('TAB_OVER_BALANCE')
    : { ok: true }
}

export type TipPlan =
  | { ok: true; tokenId: TokenId; baseUnits: bigint; pot: PotKind }
  | Refused

/** The four rules in order: the first refusal, or the plan. */
export function planTip(input: {
  cents: number
  token: PricedToken
  /** The key the reader tips with. */
  key: { granted?: boolean }
  accepted: readonly TokenId[]
  /** The pots of the reader's account in this token. */
  pots: Pots
  minTip: bigint
  limits: DollarLimits
  guards?: UnitGuards
  day: readonly DayAccepted[]
  tokens: readonly PricedToken[]
  prices: Readonly<Record<TokenId, number | null | undefined>>
}): TipPlan {
  const priceUsd = input.prices[input.token.id]
  const priced = priceTip({ cents: input.cents, token: input.token, priceUsd })
  if (!priced.ok) return priced
  const accepts = checkWriterAccepts(input)
  if (!accepts.ok) return accepts
  const limits = checkTipLimits({
    cents: input.cents,
    baseUnits: priced.baseUnits,
    token: input.token,
    minTip: input.minTip,
    limits: input.limits,
    guards: input.guards,
    day: input.day,
    tokens: input.tokens,
    prices: input.prices,
  })
  if (!limits.ok) return limits
  const pot = potOfKey(input.key)
  const covered = checkTipPot({
    baseUnits: priced.baseUnits,
    pot,
    pots: input.pots,
  })
  if (!covered.ok) return covered
  return {
    ok: true,
    tokenId: input.token.id,
    baseUnits: priced.baseUnits,
    pot,
  }
}
