/**
 * Deployment state, one JSON file per contract set. It holds public data only
 * (addresses, IDs, hashes, ledgers, fees), so a rerun skips finished steps and
 * resumes where a failed run stopped.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'fs'
import { dirname } from 'path'

import type { ContractName, ContractSet } from './config'
import type { TxRecord } from './network'

export type BuildRecord = {
  commit: string
  outDir: string
  image: string
  stellarCli: string
  /** Wasm SHA-256 and size per contract. */
  wasm: Record<ContractName, { sha256: string; bytes: number }>
  /** True when a second build of the commit gave the same hashes. */
  reproduced: boolean
}

export type ContractRecord = { id: string; salt: string; tx: TxRecord | null }

export type CheckRecord = {
  name: string
  expected: string
  actual: string
  ok: boolean
}

export type SmokeRecord = {
  flow: string
  tx: TxRecord | null
  /** What the flow did, for the evidence document. */
  detail: string
}

export type DeployState = {
  version: 1
  set: ContractSet
  network: 'TESTNET' | 'LOCAL'
  passphrase: string
  commit?: string
  build?: BuildRecord
  keys?: Record<string, string>
  nativeSac?: string
  uploads?: Partial<
    Record<ContractName, { wasmHash: string; tx: TxRecord | null }>
  >
  contracts?: Partial<Record<ContractName, ContractRecord>>
  config?: { nftBaseUri: string }
  verify?: { at: string; checks: CheckRecord[]; ok: boolean }
  smoke?: Record<string, SmokeRecord>
  /** Values the smoke flows pass between steps (IDs, key IDs). Public. */
  smokeData?: Record<string, string>
  /** Names (never values) set on the set's Convex deployment. */
  convexEnv?: { at: string; names: string[] }
}

/**
 * Reads a record file of one set and network. A refusal names the file and the
 * field, never what the file holds.
 */
export function readRecord<T>(
  path: string,
  init: Pick<DeployState, 'set' | 'network'>
): T {
  let state: Partial<DeployState> | null
  try {
    state = JSON.parse(readFileSync(path, 'utf8')) as typeof state
  } catch (error) {
    throw new Error(
      `${path} ${error instanceof SyntaxError ? 'is not valid JSON' : 'could not be read'}.`
    )
  }
  for (const field of ['set', 'network'] as const)
    if (state?.[field] !== init[field])
      throw new Error(
        `${path} is not the record of set ${init.set} on ${init.network}: its field "${field}" differs.`
      )
  return state as T
}

export function loadState(
  path: string,
  init: Pick<DeployState, 'set' | 'network' | 'passphrase'>
): DeployState {
  if (!existsSync(path)) return { version: 1, ...init }
  const state = readRecord<DeployState>(path, init)
  if (state.passphrase !== init.passphrase) {
    throw new Error(`${path} was written for another network passphrase.`)
  }
  return state
}

/** Writes atomically, so an interrupted run never leaves a partial file. */
export function saveState(path: string, state: DeployState): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}
