/**
 * The state of each balance contract, and whether each token's tips can be
 * offered now. Pure rules; nothing here reads the database or the network.
 *
 * A deployment holds one balance contract per token. Each has its own
 * acceptor keys, `settler` role holders and pause state, and each holds
 * exactly one token contract. So:
 *
 * - A refresh reads every balance contract the settings list
 *   (`refreshTargets`), and stores what it read per contract
 *   (`mergeContractRead`). A read that failed keeps the previous values, and
 *   they stop counting once they are old (`TAB_STATE_MAX_AGE_MS`), as for
 *   the single contract before tokens.
 * - A contract's own `config().token` must be the token contract the
 *   registry lists for that token (`contractTokenCheck`). A setting that
 *   points a token at another token's balance contract is then never ready:
 *   no deposit and no tip goes to it.
 * - Readiness is per token (`tokenReadiness`). It is the one rule of
 *   `evaluateTabReadiness`, applied to the token's own contract and state,
 *   plus the token check. One token that is not ready does not stop
 *   another.
 * - The indexer follows every balance contract (`indexedTabContracts`), and
 *   an event belongs to the token of the contract that emitted it.
 *
 * For a deployment with one balance contract, the row `chainConfig` already
 * keeps reads as that contract's state (`stateFromChainConfig`), and the
 * token's readiness is exactly what `evaluateTabReadiness` gives today (a
 * test compares).
 */
import type { Doc } from '../../_generated/dataModel'
import type { TokenId } from '../../../lib/tokens/registry'
import { readChainEnv } from './env'
import {
  TAB_READINESS_CAUSES,
  evaluateTabReadiness,
  type TabReadinessCause,
} from './tabReadiness'
import { heldDeploymentTokens, type HeldToken } from './tokens'

type EnvLike = Record<string, string | undefined>

/** One balance contract's cached state (a `tabContractStates` row). */
export type TabContractState = {
  network: 'TESTNET' | 'MAINNET'
  chainEpoch: string
  tabContractId: string
  tokenContractId?: string
  acceptorKeys?: string[]
  settlers?: string[]
  paused?: boolean
  stateReadAt?: number
  refreshedAt: number
  lastError?: string
}

/** A balance contract a refresh reads, and the token it must hold. */
export type RefreshTarget = {
  tokenId: TokenId
  tabContractId: string
  /** The registry's token contract for this token. */
  tokenContractId: string
}

/** Every balance contract of the deployment, in the registry's order. */
export function refreshTargets(env: EnvLike = process.env): RefreshTarget[] {
  return heldDeploymentTokens(env).map((token) => ({
    tokenId: token.id,
    tabContractId: token.balanceContract,
    tokenContractId: token.sac,
  }))
}

/** What one refresh read from one balance contract; undefined: that read failed. */
export type ContractRead = {
  tokenContractId?: string
  acceptorKeys?: string[]
  settlers?: string[]
  paused?: boolean
  /** The errors of the reads that failed, joined; never a secret. */
  lastError?: string
}

/**
 * The state to store after a refresh of one contract.
 *
 * - A part that was read replaces the previous one. A part whose read
 *   failed keeps its previous value.
 * - `stateReadAt` moves only when every part was read in this refresh, so
 *   a mix of fresh and kept values never counts as freshly read.
 * - A previous state of another epoch or network is dropped whole: values
 *   read for another contract set never count.
 */
export function mergeContractRead(
  previous: TabContractState | null,
  target: Pick<RefreshTarget, 'tabContractId'>,
  chain: { network: TabContractState['network']; chainEpoch: string },
  read: ContractRead,
  now: number
): TabContractState {
  const kept =
    previous &&
    previous.network === chain.network &&
    previous.chainEpoch === chain.chainEpoch &&
    previous.tabContractId === target.tabContractId
      ? previous
      : null
  const complete =
    read.tokenContractId !== undefined &&
    read.acceptorKeys !== undefined &&
    read.settlers !== undefined &&
    read.paused !== undefined
  const part = <
    K extends 'tokenContractId' | 'acceptorKeys' | 'settlers' | 'paused',
  >(
    key: K
  ): Pick<TabContractState, K> | Record<string, never> => {
    const value = read[key] !== undefined ? read[key] : kept?.[key]
    return value === undefined
      ? {}
      : ({ [key]: value } as Pick<TabContractState, K>)
  }
  const stateReadAt = complete ? now : kept?.stateReadAt
  return {
    network: chain.network,
    chainEpoch: chain.chainEpoch,
    tabContractId: target.tabContractId,
    ...part('tokenContractId'),
    ...part('acceptorKeys'),
    ...part('settlers'),
    ...part('paused'),
    ...(stateReadAt === undefined ? {} : { stateReadAt }),
    refreshedAt: now,
    ...(read.lastError === undefined ? {} : { lastError: read.lastError }),
  }
}

/**
 * The single contract's state, from the row `chainConfig` already keeps.
 * Its token is taken as the configured one (`token`, the deployment's
 * default token): before tokens the refresh did not read `config().token`,
 * and a deployment with one contract keeps that meaning. Null when the row
 * has no balance contract.
 */
export function stateFromChainConfig(
  config: Doc<'chainConfig'> | null,
  token: Pick<HeldToken, 'sac'>
): TabContractState | null {
  if (!config || !config.tabContractId) return null
  return {
    network: config.network,
    chainEpoch: config.chainEpoch,
    tabContractId: config.tabContractId,
    tokenContractId: token.sac,
    ...(config.tabAcceptorKeys === undefined
      ? {}
      : { acceptorKeys: config.tabAcceptorKeys }),
    ...(config.tabSettlers === undefined
      ? {}
      : { settlers: config.tabSettlers }),
    ...(config.paused.tab === undefined ? {} : { paused: config.paused.tab }),
    ...(config.tabStateReadAt === undefined
      ? {}
      : { stateReadAt: config.tabStateReadAt }),
    refreshedAt: config.refreshedAt,
  }
}

/**
 * Whether a balance contract holds the token the registry lists for it.
 * `unread`: its `config().token` was never read, so nothing is known.
 */
export function contractTokenCheck(
  state: Pick<TabContractState, 'tokenContractId'> | null,
  token: Pick<HeldToken, 'sac'>
): 'ok' | 'unread' | 'mismatch' {
  if (!state || state.tokenContractId === undefined) return 'unread'
  return state.tokenContractId === token.sac ? 'ok' : 'mismatch'
}

/** The causes of `evaluateTabReadiness`, and the token check's own. */
export const TOKEN_READINESS_CAUSES = [
  ...TAB_READINESS_CAUSES,
  'token_mismatch',
] as const
export type TokenReadinessCause = TabReadinessCause | 'token_mismatch'

export type TokenReadiness = {
  tokenId: TokenId
  tabContractId: string
  ready: boolean
  /** In check order. Only operators and the logs see causes. */
  causes: TokenReadinessCause[]
}

/**
 * Whether tips in one token can be offered now: `evaluateTabReadiness` on
 * the token's own contract and its cached state, then the token check.
 *
 * - No state, or a state of another contract: `config_missing`.
 * - A state whose token was never read counts as incomplete:
 *   `config_missing`. One whose token is another token's contract:
 *   `token_mismatch`.
 */
export function tokenReadiness(
  env: EnvLike,
  token: HeldToken,
  state: TabContractState | null
): TokenReadiness {
  const own =
    state && state.tabContractId === token.balanceContract ? state : null
  // The existing rule reads the contract from the settings and the state
  // from a `chainConfig` row: give it this token's contract and state.
  const base = evaluateTabReadiness(
    { ...env, TAB_CONTRACT_ID: token.balanceContract },
    own ? asChainConfig(own) : null
  )
  const causes: TokenReadinessCause[] = [...base.causes]
  const check = contractTokenCheck(own, token)
  if (check === 'unread' && !causes.includes('config_missing')) {
    causes.push('config_missing')
  }
  if (check === 'mismatch') causes.push('token_mismatch')
  causes.sort(
    (a, b) =>
      TOKEN_READINESS_CAUSES.indexOf(a) - TOKEN_READINESS_CAUSES.indexOf(b)
  )
  return {
    tokenId: token.id,
    tabContractId: token.balanceContract,
    ready: causes.length === 0,
    causes,
  }
}

/** A contract's state in the shape the existing readiness rule reads. */
function asChainConfig(state: TabContractState): Doc<'chainConfig'> {
  return {
    network: state.network,
    chainEpoch: state.chainEpoch,
    tabContractId: state.tabContractId,
    tabAcceptorKeys: state.acceptorKeys,
    tabSettlers: state.settlers,
    tabStateReadAt: state.stateReadAt,
    paused: { tab: state.paused },
    refreshedAt: state.refreshedAt,
  } as Doc<'chainConfig'>
}

/**
 * The readiness of every token the deployment holds balances in, in the
 * registry's order. `states` are the cached rows; a token with no row of
 * its contract, epoch and network is not ready.
 */
export function readinessByToken(
  env: EnvLike,
  states: readonly TabContractState[]
): TokenReadiness[] {
  const chain = readChainEnv(env)
  return heldDeploymentTokens(env).map((token) =>
    tokenReadiness(
      env,
      token,
      states.find(
        (state) =>
          state.tabContractId === token.balanceContract &&
          state.network === chain.network &&
          state.chainEpoch === chain.chainEpoch
      ) ?? null
    )
  )
}

/** A balance contract the indexer follows, and the token of its events. */
export type IndexedTabContract = { tokenId: TokenId; contractId: string }

/** Every balance contract the indexer follows, in the registry's order. */
export function indexedTabContracts(
  env: EnvLike = process.env
): IndexedTabContract[] {
  return heldDeploymentTokens(env).map((token) => ({
    tokenId: token.id,
    contractId: token.balanceContract,
  }))
}

/**
 * The token of an event, by the contract that emitted it. Null for any
 * other contract: such an event is not a balance event of this deployment
 * and moves nothing.
 */
export function tokenOfEvent(
  contracts: readonly IndexedTabContract[],
  contractId: string
): TokenId | null {
  return contracts.find((c) => c.contractId === contractId)?.tokenId ?? null
}
