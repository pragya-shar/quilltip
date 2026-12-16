/**
 * The token registry: one entry per asset a reader can hold and a writer can
 * accept, and the balance contract that holds each one.
 *
 * - An entry is a fact about an asset on a network: its code, issuer, token
 *   contract (the Stellar Asset Contract), how its dollar value is known,
 *   and the limits its balance contract is deployed with. Adding an asset is
 *   one entry here.
 * - Which balance contract holds a token is configuration, because it is a
 *   fact about a deployment: `BALANCE_CONTRACTS` (and
 *   `NEXT_PUBLIC_BALANCE_CONTRACTS` in the browser) lists
 *   `<token id>:<contract id>` pairs. A balance contract holds exactly one
 *   token, so one contract per token.
 * - Without that setting, the single `TAB_CONTRACT_ID` and
 *   `TOKEN_CONTRACT_ID` describe a registry of one token, so a deployment
 *   that has one balance contract needs no new setting.
 *
 * Nothing here reads the environment, the network or a clock; callers pass
 * what they read. No dependency, so the server, the browser and tooling
 * share it.
 */

export type TokenId = string

/** The app's network names (`lib/stellar/network.ts`). */
export type TokenNetwork = 'TESTNET' | 'LOCAL'

/**
 * How a token's dollar value is known.
 *
 * - `peg`: one token is one dollar. Dollar figures are exact and need no
 *   price; a figure in this token is never a conversion.
 * - `oracle`: the value moves; a dollar figure is today's price applied to
 *   the amount held, and is a conversion. `feed` names the price the app
 *   keeps (`xlm-usd` is the cached XLM price).
 */
export type TokenPrice =
  | { kind: 'peg'; usd: 1 }
  | { kind: 'oracle'; feed: 'xlm-usd' }

export type TokenEntry = {
  /** Stable key, lowercase: stored on profiles and used in settings. */
  id: TokenId
  network: TokenNetwork
  /** The asset code, as wallets show it. */
  code: string
  /** The issuing account, or null for the native asset. */
  issuer: string | null
  /** The token contract every transfer of this asset goes through. */
  sac: string
  /** Base units per token, as a power of ten. Every Stellar asset has 7. */
  decimals: 7
  price: TokenPrice
  display: { name: string; symbol: string }
  /**
   * The domain whose `stellar.toml` lists this asset, or null for the
   * native asset. A profile may accept only its own token when its verified
   * domain is this one (`accept.ts`).
   */
  homeDomain: string | null
  /** The balance contract's constructor limits for this token, base units. */
  balance: { maxBalance: bigint; minDeposit: bigint }
  /** The smallest direct tip the tipping contract takes, base units. */
  minTip: bigint
}

/** A registry entry on a deployment: with its balance contract, if any. */
export type ActiveToken = TokenEntry & {
  /** The balance contract that holds this token; null when none is set. */
  balanceContract: string | null
}

const UNIT = BigInt(10_000_000)

/**
 * Stellar testnet. Dollar tokens come first: where a reader holds more than
 * one accepted token, a tip is drawn in this order.
 *
 * USDC: issuer from Circle's published testnet addresses; the token
 * contract is the issuer's Stellar Asset Contract (a test derives it).
 */
const TESTNET: readonly TokenEntry[] = [
  {
    id: 'usdc',
    network: 'TESTNET',
    code: 'USDC',
    issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    sac: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    decimals: 7,
    price: { kind: 'peg', usd: 1 },
    display: { name: 'USD Coin', symbol: 'USDC' },
    homeDomain: 'centre.io',
    balance: {
      maxBalance: BigInt(200) * UNIT,
      minDeposit: UNIT,
    },
    minTip: BigInt(100_000),
  },
  {
    id: 'xlm',
    network: 'TESTNET',
    code: 'XLM',
    issuer: null,
    sac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    decimals: 7,
    price: { kind: 'oracle', feed: 'xlm-usd' },
    display: { name: 'Lumens', symbol: 'XLM' },
    homeDomain: null,
    balance: {
      maxBalance: BigInt(1_000) * UNIT,
      minDeposit: UNIT,
    },
    minTip: BigInt(1_000_000),
  },
]

/** Every entry of a network, in drawing order. LOCAL has none of its own. */
export function registryFor(network: TokenNetwork): readonly TokenEntry[] {
  return network === 'TESTNET' ? TESTNET : []
}

/**
 * The native asset on a network whose token contract is only known at run
 * time (a local network derives it from its passphrase).
 */
export function nativeEntry(network: TokenNetwork, sac: string): TokenEntry {
  const testnet = TESTNET.find((t) => t.id === 'xlm')!
  return { ...testnet, network, sac }
}

export class TokenConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TokenConfigError'
  }
}

/** The shape of a contract address. Callers that hold the SDK pass
 * `StrKey.isValidContract`, which also checks the checksum. */
export function looksLikeContractId(value: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(value)
}

const TOKEN_ID = /^[a-z][a-z0-9-]{0,23}$/

/**
 * Parses `BALANCE_CONTRACTS`: `usdc:C…,xlm:C…`. Order and spaces do not
 * matter. Throws a `TokenConfigError` that names the setting's fault and
 * never echoes more than the token id: a wrong value must stop a deployment
 * loudly, never send a deposit to the wrong contract.
 */
export function parseBalanceContracts(
  raw: string | undefined,
  options: { isContractId?: (value: string) => boolean } = {}
): Map<TokenId, string> {
  const isContractId = options.isContractId ?? looksLikeContractId
  const out = new Map<TokenId, string>()
  const text = raw?.trim()
  if (!text) return out
  const seen = new Set<string>()
  for (const part of text.split(',')) {
    const item = part.trim()
    if (!item) continue
    const at = item.indexOf(':')
    const id = at < 0 ? '' : item.slice(0, at).trim()
    const contract = at < 0 ? '' : item.slice(at + 1).trim()
    if (!TOKEN_ID.test(id)) {
      throw new TokenConfigError(
        'BALANCE_CONTRACTS: each item is <token id>:<contract id>.'
      )
    }
    if (!isContractId(contract)) {
      throw new TokenConfigError(
        `BALANCE_CONTRACTS: the value for ${id} is not a contract address.`
      )
    }
    if (out.has(id)) {
      throw new TokenConfigError(`BALANCE_CONTRACTS: ${id} is listed twice.`)
    }
    if (seen.has(contract)) {
      throw new TokenConfigError(
        `BALANCE_CONTRACTS: ${id} names a contract another token already has.`
      )
    }
    seen.add(contract)
    out.set(id, contract)
  }
  return out
}

export type TokenSettings = {
  network: TokenNetwork
  /** `BALANCE_CONTRACTS`. */
  balanceContracts?: string
  /** `TAB_CONTRACT_ID`: the one balance contract of a one-token deployment. */
  tabContractId?: string | null
  /** `TOKEN_CONTRACT_ID`: the token that one contract holds. */
  tokenContractId?: string | null
  isContractId?: (value: string) => boolean
}

/**
 * The tokens of a deployment, in drawing order, each with its balance
 * contract.
 *
 * With `BALANCE_CONTRACTS`: every registry entry, and the contract listed
 * for it. A listed token the registry does not know is an error. When the
 * single-contract settings are also present they must agree with the list.
 *
 * Without it: the single-contract settings give one token. On a network the
 * registry has no entry for (a local network), that token is the native
 * asset at `TOKEN_CONTRACT_ID`.
 */
export function activeTokens(settings: TokenSettings): ActiveToken[] {
  const entries = registryFor(settings.network)
  const listed = parseBalanceContracts(settings.balanceContracts, settings)
  const tab = settings.tabContractId?.trim() || null
  const sac = settings.tokenContractId?.trim() || null

  if (listed.size > 0) {
    for (const id of listed.keys()) {
      if (!entries.some((t) => t.id === id)) {
        throw new TokenConfigError(
          `BALANCE_CONTRACTS: ${id} is not a token of this network.`
        )
      }
    }
    if (tab) {
      const single = entries.find(
        (t) => t.sac === (sac ?? nativeSacOf(entries))
      )
      if (!single || listed.get(single.id) !== tab) {
        throw new TokenConfigError(
          'BALANCE_CONTRACTS and TAB_CONTRACT_ID name different contracts for the same token.'
        )
      }
    }
    return entries.map((t) => ({
      ...t,
      balanceContract: listed.get(t.id) ?? null,
    }))
  }

  if (entries.length === 0) {
    // A network with no entries of its own: the native asset, where set.
    return sac
      ? [{ ...nativeEntry(settings.network, sac), balanceContract: tab }]
      : []
  }
  const single = sac
    ? entries.find((t) => t.sac === sac)
    : entries.find((t) => t.issuer === null)
  if (sac && !single) {
    throw new TokenConfigError(
      'TOKEN_CONTRACT_ID is not the token contract of a registered token.'
    )
  }
  return entries.map((t) => ({
    ...t,
    balanceContract: t.id === single?.id ? tab : null,
  }))
}

function nativeSacOf(entries: readonly TokenEntry[]): string | undefined {
  return entries.find((t) => t.issuer === null)?.sac
}

/** Tokens a reader can hold a balance in: those with a balance contract. */
export function heldTokens(tokens: readonly ActiveToken[]): ActiveToken[] {
  return tokens.filter((t) => t.balanceContract !== null)
}

export function tokenById<T extends TokenEntry>(
  tokens: readonly T[],
  id: TokenId
): T | null {
  return tokens.find((t) => t.id === id) ?? null
}

export function tokenBySac<T extends TokenEntry>(
  tokens: readonly T[],
  sac: string
): T | null {
  return tokens.find((t) => t.sac === sac) ?? null
}

/** The token a balance contract holds: how an indexed event finds its token. */
export function tokenByBalanceContract(
  tokens: readonly ActiveToken[],
  contractId: string
): ActiveToken | null {
  return tokens.find((t) => t.balanceContract === contractId) ?? null
}
