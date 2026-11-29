/**
 * The plan for a balance contract that holds one more token: what is
 * deployed, with which constructor values, and what the read-back must show.
 * Pure: no network, no key store, no file. `deploy-token-tab.ts` runs it.
 *
 * A balance contract holds exactly one token, named in its constructor. A
 * set's first balance contract comes from the main deployment tool; every
 * further token gets its own instance of the same uploaded Wasm, with the
 * same roles, treasury and acceptor key, and the limits of the token's
 * registry entry.
 */
import { createHash } from 'crypto'

import { StrKey } from '@stellar/stellar-sdk'

import {
  heldTokens,
  type ActiveToken,
  type TokenEntry,
  type TokenId,
} from '../../../lib/tokens/registry'
import type { ContractSet } from '../deploy-v2/config'
import type { CheckRecord, DeployState } from '../deploy-v2/state'
import type { TxRecord } from '../deploy-v2/network'

export class TokenTabPlanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TokenTabPlanError'
  }
}

export type TokenTabPlan = {
  set: ContractSet
  token: TokenEntry
  wasmHash: string
  commit: string
  salt: string
  /** Role holders and the treasury, as G addresses; the acceptor as hex. */
  roles: {
    admin: string
    pauser: string
    upgrader: string
    settler: string
    treasury: string
  }
  acceptorKeyHex: string
  /** The set's first balance contract and the token it holds. */
  first: { contractId: string; tokenContract: string }
}

/**
 * Deterministic and different per token, so a rerun after a lost record
 * finds the same contract, and two tokens never share an address.
 */
export function tokenTabSalt(
  set: ContractSet,
  tokenId: TokenId,
  commit: string
): string {
  return createHash('sha256')
    .update(`quilltip-v2:${set}:tab:${tokenId}:${commit}`)
    .digest('hex')
}

/**
 * Builds the plan from the set's deployment record. Refuses when the set is
 * not fully deployed, or when the token is the one the set's first balance
 * contract already holds.
 */
export function planTokenTab(input: {
  state: DeployState
  token: TokenEntry
}): TokenTabPlan {
  const { state, token } = input
  const keys = state.keys
  const wasmHash = state.uploads?.tab?.wasmHash
  const first = state.contracts?.tab?.id
  const commit = state.build?.commit ?? state.commit
  if (!keys || !state.nativeSac || !wasmHash || !first || !commit) {
    throw new TokenTabPlanError(
      `Set ${state.set} is not fully deployed: run the main deployment first.`
    )
  }
  if (token.network !== state.network) {
    throw new TokenTabPlanError(
      `${token.id} is a ${token.network} token; set ${state.set} is on ${state.network}.`
    )
  }
  if (token.sac === state.nativeSac) {
    throw new TokenTabPlanError(
      `${token.id} is the token of the set's first balance contract (${first}).`
    )
  }
  const need = (name: string) => {
    const value = keys[name]
    if (!value) throw new TokenTabPlanError(`Key ${name} is missing.`)
    return value
  }
  const acceptor = need('acceptor')
  if (!StrKey.isValidEd25519PublicKey(acceptor)) {
    throw new TokenTabPlanError('The acceptor key is not a public key.')
  }
  return {
    set: state.set,
    token,
    wasmHash,
    commit,
    salt: tokenTabSalt(state.set, token.id, commit),
    roles: {
      admin: need('admin'),
      pauser: need('pauser'),
      upgrader: need('upgrader'),
      settler: need('settler'),
      treasury: need('treasury'),
    },
    acceptorKeyHex: Buffer.from(
      StrKey.decodeEd25519PublicKey(acceptor)
    ).toString('hex'),
    first: { contractId: first, tokenContract: state.nativeSac },
  }
}

/** The constructor arguments, as the Stellar CLI takes them. */
export function constructorArgs(plan: TokenTabPlan): string[] {
  return [
    '--admin',
    plan.roles.admin,
    '--pauser',
    plan.roles.pauser,
    '--upgrader',
    plan.roles.upgrader,
    '--settler',
    plan.roles.settler,
    '--token',
    plan.token.sac,
    '--treasury',
    plan.roles.treasury,
    '--max_balance',
    plan.token.balance.maxBalance.toString(),
    '--min_deposit',
    plan.token.balance.minDeposit.toString(),
    '--acceptor_key',
    plan.acceptorKeyHex,
  ]
}

/** What the token contract must answer before anything is deployed for it. */
export function tokenContractChecks(
  token: TokenEntry,
  read: { decimals: unknown; name: unknown }
): CheckRecord[] {
  const expectedName = token.issuer ? `${token.code}:${token.issuer}` : 'native'
  return [
    record(`${token.id}.decimals`, token.decimals, read.decimals),
    record(`${token.id}.name`, expectedName, read.name),
  ]
}

/** What the new balance contract's `config()` must answer. */
export function configCheck(plan: TokenTabPlan, config: unknown): CheckRecord {
  return record(
    `tab(${plan.token.id}).config`,
    {
      acceptor_keys: [plan.acceptorKeyHex],
      max_balance: plan.token.balance.maxBalance.toString(),
      min_deposit: plan.token.balance.minDeposit.toString(),
      token: plan.token.sac,
      treasury: plan.roles.treasury,
    },
    config
  )
}

/** JSON with object keys sorted, so key order never decides a comparison. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => (a < b ? -1 : 1)
    )
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function record(
  name: string,
  expected: unknown,
  actual: unknown
): CheckRecord {
  const e = canonical(expected)
  const a = canonical(actual)
  return { name, expected: e, actual: a, ok: e === a }
}

/** One deployed token balance contract. Public data only. */
export type TokenTabRecord = {
  tokenId: TokenId
  tokenContract: string
  id: string
  salt: string
  wasmHash: string
  commit: string
  tx: TxRecord | null
  verify: { at: string; checks: CheckRecord[]; ok: boolean }
}

/** The record file, one per set: `token-tabs.json` beside the set's state. */
export type TokenTabsState = {
  version: 1
  set: ContractSet
  network: DeployState['network']
  tokens: Record<TokenId, TokenTabRecord>
}

/**
 * The `BALANCE_CONTRACTS` value for the set: the first balance contract and
 * every recorded token contract, in the registry's order. Only tokens whose
 * read-back passed are listed, so a setting never names an unchecked
 * contract. Addresses only; nothing here is secret.
 */
export function balanceContractsValue(input: {
  registry: readonly TokenEntry[]
  first: { contractId: string; tokenContract: string }
  recorded: TokenTabsState['tokens']
}): string {
  const parts: string[] = []
  for (const token of input.registry) {
    if (token.sac === input.first.tokenContract) {
      parts.push(`${token.id}:${input.first.contractId}`)
      continue
    }
    const rec = input.recorded[token.id]
    if (rec && rec.verify.ok && rec.tokenContract === token.sac) {
      parts.push(`${token.id}:${rec.id}`)
    }
  }
  return parts.join(',')
}

/** The tokens of a deployment that hold a balance, for a final summary. */
export function summary(tokens: readonly ActiveToken[]): string[] {
  return heldTokens(tokens).map(
    (t) => `${t.id}: token ${t.sac}, balance contract ${t.balanceContract}`
  )
}
