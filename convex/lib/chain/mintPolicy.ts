/**
 * Settings of the automatic collectible (docs/architecture/v2/06-app-integration.md,
 * section 6.3). The store (`convex/nftAutoMintStore.ts`), the worker
 * (`mintWorker.ts`) and the action (`convex/nftAutoMint.ts`) share them.
 */
import type { Doc } from '../../_generated/dataModel'
import type { NftAutoMintHeldReason } from '../../schema/nftAutoMints'
import { readChainEnv, type ChainEnv } from './env'

type EnvLike = Record<string, string | undefined>

export type NftAutoMint = Doc<'nftAutoMints'>

export type MintChain = ChainEnv & {
  coreContractId: string
  tabContractId: string
  nftContractId: string
}

/**
 * The guarded settings, or why the worker is off. Order of checks: the
 * testnet guard (through `readChainEnv`), then the switch, then the contract
 * IDs. The minter secret is read by the action, and only after this passed.
 */
export function autoMintConfig(
  env: EnvLike = process.env
): { enabled: false; reason: string } | { enabled: true; chain: MintChain } {
  const chain = readChainEnv(env)
  if (env.NFT_AUTO_MINT_ENABLED?.trim() !== 'true') {
    return { enabled: false, reason: 'NFT_AUTO_MINT_ENABLED is not true' }
  }
  const { coreContractId, tabContractId, nftContractId } = chain
  if (!coreContractId || !tabContractId || !nftContractId) {
    return { enabled: false, reason: 'A contract ID is not set' }
  }
  return {
    enabled: true,
    chain: { ...chain, coreContractId, tabContractId, nftContractId },
  }
}

/**
 * Highest total fee of one `mint_eligible` envelope, in stroops. An upper
 * bound chosen before any testnet charge was measured.
 */
export const MINT_ENVELOPE_CEILING = BigInt(5_000_000)
/** The minter account's minimum balance (1 XLM), never spent on fees. */
export const MINTER_RESERVE = BigInt(10_000_000)
/** Below this balance no envelope is prepared. */
export const MINTER_FLOOR = MINT_ENVELOPE_CEILING + MINTER_RESERVE
export const MINT_INCLUSION_FEE = '10000'
/** An envelope's life after the ledger close time it is signed at. */
export const MINT_ENVELOPE_SECONDS = 60
/** Leave a ledger's worth of time for authorization and submission. */
export const MINT_SEND_MARGIN_SECONDS = 5
/** Signed envelopes per job, at most. */
export const MAX_MINT_ENVELOPES = 3
/** Wait before a refused simulation or a retryable hold is tried again. */
export const MINT_RETRY_MS = 10 * 60_000
/** Jobs one run tries while none of them yields an envelope. */
export const MINT_TRIES = 5

export const MINTER_LEASE_TTL_MS = 5 * 60_000

/** Rows read per feed and run. */
export const FEED_PAGE = 200
/** Read again on each run that does not continue a full page. */
export const TAB_FEED_OVERLAP_MS = 15 * 60_000
export const CORE_FEED_OVERLAP_LEDGERS = 120
/** Where a feed starts on its first run with the switch on: every row. */
export const FEED_START = { at: 0, tie: 0 }
/** `counting` rows checked again on each run, the ones checked longest ago. */
export const SLOW_CHECKS = 20
/** Jobs one check call takes, at most. */
export const CHECK_BATCH = 50
/**
 * A check call starts no new job after this many documents read. Convex allows
 * 4,096 `db.get` and `db.query` calls in one mutation. A job's receipts are one
 * query and each of their accounts is one get, so the jobs before the last one
 * make fewer than 1,000 gets, the last one at most 2,000, and the other
 * queries are about five for each of `CHECK_BATCH` jobs.
 */
export const CHECK_READ_BUDGET = 2_000
/** A run starts no new check call after this long. */
export const CHECK_RUN_MS = 2 * 60_000

/** Holds that are tried again after `MINT_RETRY_MS`. */
const RETRYABLE_HOLDS: readonly NftAutoMintHeldReason[] = [
  'paused',
  'restore_required',
  'minter_low',
  'fee_ceiling',
]

/** When a new hold may be tried again (ms); 0 when it waits for an operator. */
export function holdRetryAt(
  reason: NftAutoMintHeldReason,
  now: number
): number {
  return RETRYABLE_HOLDS.includes(reason) ? now + MINT_RETRY_MS : 0
}

/** Whether the worker may take the next step of a job that has no envelope. */
export function mayStep(job: NftAutoMint, now: number): boolean {
  if (job.sequenceOpen || job.retryAt > now) return false
  return job.state === 'queued' || (job.state === 'held' && job.retryAt > 0)
}

/** One JSON line for operators. Never given a secret. */
export function mintAlert(code: string, details: Record<string, unknown>) {
  console.error(JSON.stringify({ code, ...details }))
}
