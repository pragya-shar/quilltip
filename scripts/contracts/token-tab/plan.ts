/**
 * The plan for a balance contract that holds one more token: what is
 * deployed, with which constructor values, and what the read-back must show.
 * Pure: no network, no key store, no file. `deploy-token-tab.ts` runs it.
 *
 * A balance contract holds exactly one token, named in its constructor. A
 * set's first balance contract comes from the main deployment tool; every
 * further token gets its own instance of the code that first contract runs
 * now, with the same roles, treasury and acceptor key, and the limits of the
 * token's registry entry. The code is named by the operator (`--wasm-hash`)
 * and checked against the live first contract; the set's recorded upload is
 * never used, because the first contract may have been upgraded since.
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
import {
  amount,
  commitHash,
  exactly,
  fieldsOf,
  fit,
  integer,
  listOf,
  publicAddress,
  type Shape,
} from '../deploy-v2/replies'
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

/** A code hash as the Stellar CLI takes it: 64 lowercase hex digits. */
export function isWasmHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

/**
 * Builds the plan from the set's deployment record and the code hash the
 * operator named. Refuses when the hash is missing or malformed, when the
 * set is not fully deployed, when the record's first balance contract is not
 * the one the operator named (`--live-tab`), or when the token is the one the set's first
 * balance contract already holds.
 */
export function planTokenTab(input: {
  state: DeployState
  token: TokenEntry
  wasmHash: string
  /** The set's live XLM balance contract, as the operator named it. */
  liveTab: string
}): TokenTabPlan {
  const { state, token, wasmHash, liveTab } = input
  if (typeof wasmHash !== 'string' || !isWasmHash(wasmHash)) {
    throw new TokenTabPlanError(
      'The code to deploy must be named with --wasm-hash: the 64-digit hash of the code the live XLM balance contract runs.'
    )
  }
  const keys = state.keys
  const first = state.contracts?.tab?.id
  const commit = state.build?.commit ?? state.commit
  if (!keys || !state.nativeSac || !first || !commit) {
    throw new TokenTabPlanError(
      `Set ${state.set} is not fully deployed: run the main deployment first.`
    )
  }
  // It is copied into the new record, so it is checked and never shown.
  if (commitHash(commit) === undefined) {
    throw new TokenTabPlanError(
      `The record of set ${state.set} holds no full commit hash in ${state.build?.commit ? 'build.commit' : 'commit'}. Nothing was deployed.`
    )
  }
  if (first !== liveTab) {
    throw new TokenTabPlanError(
      `--live-tab is not the XLM balance contract in the record of set ${state.set} (contracts.tab.id). Nothing was deployed.`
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
    // Checked before it is printed or deployed, and never printed if wrong.
    if (!value || !StrKey.isValidEd25519PublicKey(value)) {
      throw new TokenTabPlanError(
        `The record of set ${state.set} holds no public address for ${name}. Nothing was deployed.`
      )
    }
    return value
  }
  const acceptor = need('acceptor')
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

/**
 * A new balance contract's code must live at least this many ledgers
 * (about 116 days at 5 seconds), so it does not expire soon after a deposit.
 */
export const MIN_CODE_LEDGERS_LEFT = 2_000_000

/**
 * What the network says about the set's first balance contract: the code
 * hash its instance runs, and how long that code lives. A read that failed
 * carries its error.
 */
export type LiveTabCode =
  | {
      ok: true
      contractId: string
      wasmHash: string
      codeLiveUntil: number
      latestLedger: number
    }
  | { ok: false; contractId: string; error: string }

/**
 * The check before any deploy step: the named hash is the code the live
 * first balance contract runs, and that code lives more than
 * `MIN_CODE_LEDGERS_LEFT` ledgers. Returns the lines a dry run prints;
 * throws on a failed read, a mismatch or a short lifetime. A failed read is
 * a refusal, never a pass.
 */
export function checkLiveTabCode(
  plan: Pick<TokenTabPlan, 'wasmHash' | 'first'>,
  live: LiveTabCode
): string[] {
  const first = plan.first.contractId
  if (live.contractId !== first) {
    throw new TokenTabPlanError(
      `The code was read from ${live.contractId}, not from the set's XLM balance contract ${first}. Nothing was deployed.`
    )
  }
  if (!live.ok) {
    throw new TokenTabPlanError(
      `Could not read the code of the XLM balance contract ${first}: ${live.error}. Nothing was deployed.`
    )
  }
  if (live.wasmHash !== plan.wasmHash) {
    throw new TokenTabPlanError(
      `--wasm-hash ${plan.wasmHash} is not the code the XLM balance contract ${first} runs (${live.wasmHash}). Nothing was deployed.`
    )
  }
  const left = live.codeLiveUntil - live.latestLedger
  if (!(left > MIN_CODE_LEDGERS_LEFT)) {
    throw new TokenTabPlanError(
      `The code ${plan.wasmHash} lives ${left} more ledgers (until ledger ${live.codeLiveUntil}); more than ${MIN_CODE_LEDGERS_LEFT} are needed. Extend it first. Nothing was deployed.`
    )
  }
  return [
    `code to deploy: ${plan.wasmHash}`,
    `compared with the XLM balance contract ${first}: it runs the same code`,
    `code lives ${left} more ledgers (until ledger ${live.codeLiveUntil}, latest ${live.latestLedger})`,
  ]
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

/**
 * What the output says about the fee. The rate is a constant in the contract code:
 * no constructor argument sets it, and no read of a balance contract answers
 * it, so the line says so and prints no rate.
 */
export function feeLine(plan: Pick<TokenTabPlan, 'wasmHash'>): string {
  return `fee rate: set by the contract code ${plan.wasmHash}, not by an argument; a balance contract has no read that answers it, so it cannot be shown here`
}

/** What the token contract must answer before anything is deployed for it. */
export function tokenContractChecks(
  token: TokenEntry,
  read: { decimals: unknown; name: unknown }
): CheckRecord[] {
  const expectedName = token.issuer ? `${token.code}:${token.issuer}` : 'native'
  return [
    record(
      `${token.id}.decimals`,
      token.decimals,
      integer(0, 255),
      read.decimals
    ),
    record(`${token.id}.name`, expectedName, exactly(expectedName), read.name),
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
    fieldsOf({
      acceptor_keys: listOf(exactly(plan.acceptorKeyHex)),
      max_balance: amount,
      min_deposit: amount,
      token: publicAddress,
      treasury: publicAddress,
    }),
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

/**
 * One check. `actual` comes from outside: only what fits `shape` is kept, so
 * a check can be stored and shown.
 */
export function record(
  name: string,
  expected: unknown,
  shape: Shape,
  actual: unknown
): CheckRecord {
  const e = canonical(expected)
  const a = canonical(fit(shape, actual))
  return { name, expected: e, actual: a, ok: e === a }
}

/** One deployed token balance contract. Public data only. */
export type TokenTabRecord = {
  tokenId: TokenId
  tokenContract: string
  id: string
  salt: string
  /** The code the contract's own instance runs; null when not read. */
  wasmHash: string | null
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
