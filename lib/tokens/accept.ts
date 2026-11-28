/**
 * Which tokens a writer accepts, and which token a tip is drawn from.
 *
 * - A profile stores `acceptedTokens`: registry ids in the writer's order.
 *   Unset means every token the deployment holds balances in.
 * - A verified project may accept only its own token: one id, whose home
 *   domain is the project's verified domain.
 * - A tip is drawn from one pot, in one token the writer accepts. It is
 *   never split across tokens or pots: a tip either settles whole from one
 *   place or is not offered.
 *
 * The chain does not enforce acceptance (a direct call to the tipping
 * contract in another allowed token still pays the writer), so the server
 * applies these rules when it prepares a tip.
 */
import { TokenAmountError, toBaseUnits } from './amounts'
import {
  heldTokens,
  tokenById,
  type ActiveToken,
  type TokenEntry,
  type TokenId,
} from './registry'

/** A profile lists at most this many tokens. */
export const MAX_ACCEPTED_TOKENS = 8

export type AcceptedInput =
  | { ok: true; tokens: TokenId[] }
  | {
      ok: false
      reason: 'not-a-list' | 'empty' | 'too-many' | 'unknown-token'
      token?: string
    }

/**
 * Checks what a writer chose. Every id must be a token this deployment
 * holds balances in. Repeats are dropped; the order is kept.
 */
export function checkAcceptedTokens(
  input: unknown,
  tokens: readonly ActiveToken[]
): AcceptedInput {
  if (!Array.isArray(input)) return { ok: false, reason: 'not-a-list' }
  const held = heldTokens(tokens)
  const out: TokenId[] = []
  for (const value of input) {
    if (typeof value !== 'string' || !tokenById(held, value)) {
      return {
        ok: false,
        reason: 'unknown-token',
        token: typeof value === 'string' ? value.slice(0, 24) : undefined,
      }
    }
    if (!out.includes(value)) out.push(value)
  }
  if (out.length === 0) return { ok: false, reason: 'empty' }
  if (out.length > MAX_ACCEPTED_TOKENS) return { ok: false, reason: 'too-many' }
  return { ok: true, tokens: out }
}

/**
 * The tokens a writer accepts now, in order. Unset: every held token, in the
 * registry's order. A stored id the deployment no longer holds is left out;
 * the result can be empty, and then no balance tip is offered: a writer who
 * accepts only one token is never paid in another.
 */
export function acceptedTokensOf(
  profile: { acceptedTokens?: readonly string[] | null },
  tokens: readonly ActiveToken[]
): TokenId[] {
  const held = heldTokens(tokens)
  if (!profile.acceptedTokens) return held.map((t) => t.id)
  const out: TokenId[] = []
  for (const id of profile.acceptedTokens) {
    if (tokenById(held, id) && !out.includes(id)) out.push(id)
  }
  return out
}

/** A currency a domain's `stellar.toml` lists. */
export type TomlCurrency = { code?: string; issuer?: string }

const sameDomain = (a: string, b: string) =>
  a.trim().toLowerCase().replace(/\.$/, '') ===
  b.trim().toLowerCase().replace(/\.$/, '')

/**
 * Whether a profile may present a token as its own (and so accept only that
 * token as a verified project): the token names a home domain, it is the
 * profile's verified domain, and that domain's `stellar.toml` lists the
 * asset with the same issuer. The caller verifies the domain and fetches
 * the file; this is the comparison.
 */
export function isOwnToken(input: {
  token: Pick<TokenEntry, 'code' | 'issuer' | 'homeDomain'>
  verifiedDomain: string | null | undefined
  tomlCurrencies: readonly TomlCurrency[]
}): boolean {
  const { token, verifiedDomain } = input
  if (!token.issuer || !token.homeDomain || !verifiedDomain) return false
  if (!sameDomain(token.homeDomain, verifiedDomain)) return false
  return input.tomlCurrencies.some(
    (c) => c.code === token.code && c.issuer === token.issuer
  )
}

/** One place a reader's money sits: a token, and within it a pot. */
export type Pot<K = undefined> = {
  tokenId: TokenId
  /** What this pot can spend now, in the token's base units. */
  spendable: bigint
  /** The caller's own label for the pot, returned unchanged. */
  key?: K
}

export type TipTokenChoice<K = undefined> =
  | { ok: true; token: ActiveToken; pot: Pot<K>; baseUnits: bigint }
  | {
      ok: false
      /**
       * - `writer-accepts-none`: the writer accepts no token this deployment
       *   holds.
       * - `add-token`: the reader holds nothing in a token the writer
       *   accepts; `token` is the one to add.
       * - `short`: the reader holds an accepted token, and no single pot
       *   covers the amount; `token` is the one held.
       * - `price-unavailable`: the only pots that could pay are in a token
       *   whose price is not known now.
       */
      reason:
        | 'writer-accepts-none'
        | 'add-token'
        | 'short'
        | 'price-unavailable'
      token?: ActiveToken
    }

/**
 * Chooses the pot a tip of `cents` is drawn from.
 *
 * It walks the writer's accepted tokens in order and, within a token, the
 * reader's pots in the order given, and takes the first pot that covers the
 * whole amount. Nothing is combined: two pots that only together cover the
 * amount do not pay it.
 */
export function chooseTipToken<K = undefined>(input: {
  cents: number
  accepted: readonly TokenId[]
  pots: readonly Pot<K>[]
  tokens: readonly ActiveToken[]
  prices?: Readonly<Record<TokenId, number | null | undefined>>
}): TipTokenChoice<K> {
  const held = heldTokens(input.tokens)
  const accepted = input.accepted
    .map((id) => tokenById(held, id))
    .filter((t): t is ActiveToken => t !== null)
  if (accepted.length === 0) return { ok: false, reason: 'writer-accepts-none' }

  let heldAccepted: ActiveToken | null = null
  let unpriced: ActiveToken | null = null
  for (const token of accepted) {
    const pots = input.pots.filter(
      (p) => p.tokenId === token.id && p.spendable > BigInt(0)
    )
    if (pots.length === 0) continue
    heldAccepted ??= token
    let baseUnits: bigint
    try {
      baseUnits = toBaseUnits(input.cents, token, input.prices?.[token.id])
    } catch (error) {
      if (
        error instanceof TokenAmountError &&
        error.code === 'price-unavailable'
      ) {
        unpriced ??= token
        continue
      }
      throw error
    }
    const pot = pots.find((p) => p.spendable >= baseUnits)
    if (pot) return { ok: true, token, pot, baseUnits }
  }
  if (!heldAccepted) {
    return { ok: false, reason: 'add-token', token: accepted[0] }
  }
  if (unpriced && unpriced.id === heldAccepted.id) {
    return { ok: false, reason: 'price-unavailable', token: unpriced }
  }
  return { ok: false, reason: 'short', token: heldAccepted }
}
