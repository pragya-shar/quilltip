/**
 * The tokens of this deployment, for the ledger: the registry
 * (`lib/tokens/registry.ts`) read with the backend's own settings.
 *
 * A reader holds a balance per token, each in that token's balance
 * contract. Every ledger row already names its contract (`tabContractId`),
 * so a row's token is the token of its contract: rows written before a
 * second contract existed read as the first contract's token with no data
 * step.
 *
 * Settings: `BALANCE_CONTRACTS` lists one contract per token, and is valid
 * only beside a contract of the deployment's own (`TAB_CONTRACT_ID`), whose
 * token the unnamed cents of a writer's row are in. Without the list,
 * `TAB_CONTRACT_ID` and `TOKEN_CONTRACT_ID` describe one token. That token
 * is priced and limited as XLM unless its token contract is a registered
 * token's, exactly as the ledger treated it before tokens: a deployment or
 * a test with one balance contract changes in nothing.
 *
 * Nothing here reads the network. The network guard runs first
 * (`readChainEnv`).
 */
import { ConvexError } from 'convex/values'
import { StrKey } from '@stellar/stellar-sdk'
import {
  TokenConfigError,
  activeTokens,
  nativeEntry,
  registryFor,
  tokenById,
  type ActiveToken,
  type TokenId,
  type TokenNetwork,
} from '../../../lib/tokens/registry'
import { readChainEnv } from './env'

type EnvLike = Record<string, string | undefined>

/** A token this deployment holds balances in. */
export type HeldToken = ActiveToken & { balanceContract: string }

function invalid(message: string): never {
  throw new ConvexError({ code: 'CHAIN_CONFIG_INVALID', message })
}

/**
 * Every token of the deployment, in drawing order, each with its balance
 * contract (null when it has none). Throws `CHAIN_CONFIG_INVALID` when the
 * settings name an unknown token, a malformed contract, or disagree, and for
 * a list with no contract of the deployment's own.
 */
export function deploymentTokens(env: EnvLike = process.env): ActiveToken[] {
  const chain = readChainEnv(env)
  const listed = env.BALANCE_CONTRACTS?.trim()
  if (listed && !chain.tabContractId)
    invalid('BALANCE_CONTRACTS is set and TAB_CONTRACT_ID is not.')
  const registry = registryFor(chain.network)
  // One contract, and a token contract the registry does not know: the
  // native asset at that contract, as before tokens.
  if (
    !listed &&
    chain.tokenContractId &&
    !registry.some((t) => t.sac === chain.tokenContractId)
  ) {
    return [
      {
        ...nativeEntry(chain.network, chain.tokenContractId),
        balanceContract: chain.tabContractId,
      },
    ]
  }
  try {
    return activeTokens({
      network: chain.network,
      balanceContracts: listed,
      tabContractId: chain.tabContractId,
      tokenContractId: chain.tokenContractId,
      isContractId: StrKey.isValidContract,
    })
  } catch (error) {
    if (error instanceof TokenConfigError) invalid(error.message)
    throw error
  }
}

const isHeld = (t: ActiveToken): t is HeldToken => t.balanceContract !== null

/** The tokens a reader can hold a balance in. */
export function heldDeploymentTokens(env: EnvLike = process.env): HeldToken[] {
  return deploymentTokens(env).filter(isHeld)
}

/**
 * Every balance contract of the deployment. Throws on a malformed list, as
 * `deploymentTokens` does; `extraBalanceContracts` does not.
 */
export function balanceContractIds(env: EnvLike = process.env): string[] {
  return heldDeploymentTokens(env).map((t) => t.balanceContract)
}

/** Runs `read`; null when the settings cannot be read as a list. */
function contained<V>(read: () => V): V | null {
  try {
    return read()
  } catch (error) {
    if (
      error instanceof ConvexError &&
      (error.data as { code?: string }).code === 'CHAIN_CONFIG_INVALID'
    ) {
      return null
    }
    throw error
  }
}

/**
 * The balance contracts the deployment follows beside `TAB_CONTRACT_ID`,
 * and whether `BALANCE_CONTRACTS` is valid. The indexer, the settler and the
 * reconciliation give each of these its own cycle, after the one of
 * `TAB_CONTRACT_ID`.
 *
 * It throws for no value of the list: a list that is malformed, partial or
 * at odds with `TAB_CONTRACT_ID` lists nothing, and `TAB_CONTRACT_ID` goes
 * on from its own setting. `listed` is false when the setting is absent.
 */
export function extraBalanceContracts(env: EnvLike = process.env): {
  contracts: string[]
  listed: boolean
  valid: boolean
} {
  const { tabContractId } = readChainEnv(env)
  if (!env.BALANCE_CONTRACTS?.trim()) {
    return { contracts: [], listed: false, valid: true }
  }
  const ids = contained(() => balanceContractIds(env))
  return {
    contracts:
      ids && tabContractId ? ids.filter((id) => id !== tabContractId) : [],
    listed: true,
    valid: ids !== null,
  }
}

/**
 * The balance contract a call names, where it is one beside
 * `TAB_CONTRACT_ID`; null for `TAB_CONTRACT_ID`, named or not. Throws for a
 * contract that `BALANCE_CONTRACTS` does not list.
 */
export function namedExtraContract(
  named: string | undefined,
  env: EnvLike = process.env
): string | null {
  if (named === undefined || named === readChainEnv(env).tabContractId) {
    return null
  }
  if (!extraBalanceContracts(env).contracts.includes(named)) {
    throw new ConvexError({
      code: 'BALANCE_CONTRACT_NOT_LISTED',
      message: 'The deployment does not list this balance contract.',
    })
  }
  return named
}

/**
 * The token of `TAB_CONTRACT_ID`: what a request that names no token means,
 * so callers from before tokens keep their meaning. Null when the
 * deployment has no balance contract of its own.
 */
export function defaultToken(env: EnvLike = process.env): HeldToken | null {
  const chain = readChainEnv(env)
  if (!chain.tabContractId) return null
  return (
    heldDeploymentTokens(env).find(
      (t) => t.balanceContract === chain.tabContractId
    ) ?? null
  )
}

/**
 * The token contract of the deployment's own balance contract
 * (`TAB_CONTRACT_ID`): the token of `defaultToken`. Cents that a writer's
 * row names no token for are of this one (`lib/lifetimeEarnings.ts`). Null
 * when the deployment has no balance contract of its own.
 *
 * It answers from its own two settings and never reads `BALANCE_CONTRACTS`,
 * so a malformed list stops no settlement and no claim of that contract.
 */
export function primaryToken(env: EnvLike = process.env): string | null {
  const chain = readChainEnv(env)
  if (!chain.tabContractId) return null
  return (
    chain.tokenContractId ??
    registryFor(chain.network).find((t) => t.issuer === null)?.sac ??
    null
  )
}

/**
 * True when the deployment holds balances in more than one token. A
 * malformed list lists nothing, as for an event (`listedBalanceContract`).
 */
export function holdsSeveralTokens(env: EnvLike = process.env): boolean {
  try {
    return heldDeploymentTokens(env).length > 1
  } catch (error) {
    if (
      error instanceof ConvexError &&
      (error.data as { code?: string }).code === 'CHAIN_CONFIG_INVALID'
    ) {
      return false
    }
    throw error
  }
}

/**
 * The token of a ledger row, by the contract the row names. Null for a row
 * of a contract this deployment no longer lists: such a row is of no token
 * and takes part in nothing.
 */
export function tokenOfRow(
  tokens: readonly ActiveToken[],
  row: { tabContractId: string }
): HeldToken | null {
  const token = tokens.find((t) => t.balanceContract === row.tabContractId)
  return token && isHeld(token) ? token : null
}

/**
 * A balance contract of this deployment and the token it holds, or null for
 * a contract the deployment does not list. An event's token comes from here,
 * by the contract the event names.
 *
 * `TAB_CONTRACT_ID` answers from its own two settings and never reads
 * `BALANCE_CONTRACTS`, so a malformed list stops no event of that contract.
 * Its token is null while `TOKEN_CONTRACT_ID` is unset. For any other
 * contract a malformed list lists nothing.
 */
export function listedBalanceContract(
  contractId: string,
  env: EnvLike = process.env
): { tokenContractId: string | null } | null {
  const chain = readChainEnv(env)
  if (contractId === chain.tabContractId) {
    return { tokenContractId: chain.tokenContractId }
  }
  const tokens = contained(() => deploymentTokens(env))
  if (!tokens) return null
  const token = tokenOfRow(tokens, { tabContractId: contractId })
  return token && { tokenContractId: token.sac }
}

/** The asset codes a tip's exact amount can be in. */
export type TipTokenCode = 'XLM' | 'USDC'

/**
 * The asset code of a token contract a ledger row names, or null for one
 * nobody here knows: its amount must never read as an amount of XLM. No
 * setting is read, so none can change or stop a label.
 *
 * - A contract of the registry has the registry's code.
 * - `own`, the deployment's own token contract as the caller read it, is
 *   the native asset where the registry does not list it, as on a local
 *   network (`deploymentTokens` accepts no other).
 * - A row that names no token is from a deployment of one token: XLM.
 */
export function tokenCodeOf(
  network: TokenNetwork | 'MAINNET',
  tokenContractId: string | undefined,
  own: string | null
): TipTokenCode | null {
  if (tokenContractId === undefined) return 'XLM'
  const known = network === 'MAINNET' ? [] : registryFor(network)
  const code = known.find((t) => t.sac === tokenContractId)?.code
  if (code === 'XLM' || code === 'USDC') return code
  return tokenContractId === own ? 'XLM' : null
}

/**
 * The token a tip request is in: the named one, or the default. Refuses a
 * token the registry does not know (`TAB_TOKEN_UNKNOWN`) and one with no
 * balance contract here (`TAB_TOKEN_UNAVAILABLE`).
 *
 * Call it first, before any other read: a request is in a token of this
 * server's own registry or it is refused, and nothing a client sends is
 * ever used as a token, a contract or a price.
 */
export function requireTipToken(
  tokenId: TokenId | undefined,
  env: EnvLike = process.env
): HeldToken {
  const tokens = deploymentTokens(env)
  if (tokenId === undefined) {
    const token = defaultToken(env)
    if (token) return token
    throw new ConvexError({
      code: 'CHAIN_CONFIG_MISSING',
      message: 'TAB_CONTRACT_ID is not set.',
    })
  }
  const token = tokenById(tokens, tokenId)
  if (!token) {
    throw new ConvexError({
      code: 'TAB_TOKEN_UNKNOWN',
      message: 'This token is not known here.',
    })
  }
  if (!isHeld(token)) {
    throw new ConvexError({
      code: 'TAB_TOKEN_UNAVAILABLE',
      message: 'Balances in this token are not available here.',
    })
  }
  return token
}
