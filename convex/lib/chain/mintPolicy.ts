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
 * The guarded settings, or why the worker is off. The switch is the first
 * setting read, and only the exact text `true` turns the worker on. While it
 * is off no other setting is read, so a wrong one cannot throw. Then come the
 * testnet guard and the contract IDs (`readChainEnv`). The action reads the
 * minter secret, and only after this passed.
 */
export function autoMintConfig(
  env: EnvLike = process.env
): { enabled: false; reason: string } | { enabled: true; chain: MintChain } {
  if (env.NFT_AUTO_MINT_ENABLED !== 'true') {
    return { enabled: false, reason: 'NFT_AUTO_MINT_ENABLED is not true' }
  }
  const chain = readChainEnv(env)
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
/**
 * Signed envelopes per job, at most, so one article can cost at most this
 * many times `MINT_ENVELOPE_CEILING`.
 */
export const MAX_MINT_ENVELOPES = 3
/** Wait after a refusal, a failed transaction or a retryable hold. */
export const MINT_RETRY_MS = 10 * 60_000
/** Jobs one run tries while none of them yields an envelope. */
export const MINT_TRIES = 5
/** How many of those tries holds whose wait is over take before queued jobs. */
export const HOLD_TURNS = 2

export const MINTER_LEASE_TTL_MS = 5 * 60_000

/** Rows read per feed, mark and run. */
export const FEED_PAGE = 200
/**
 * A feed's second read stays this far behind the clock. A row that was
 * committed behind the first read is stored by then.
 */
export const FEED_SWEEP_DELAY_MS = 15 * 60_000
/** Where a feed starts on its first run with the switch on: every row. */
export const FEED_START = { at: 0, tie: 0 }
/** `counting` rows checked again on each run, the ones checked longest ago. */
export const SLOW_CHECKS = 20
/** Checks listed at a time. Each one is its own transaction. */
export const CHECK_PAGE = 50
/** A run starts no new check after this long. */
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
