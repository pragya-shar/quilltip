/**
 * Settings of the automatic collectible (docs/architecture/v2/06-app-integration.md,
 * section 6.3). The store (`convex/nftAutoMintStore.ts`), the worker
 * (`mintWorker.ts`) and the action (`convex/nftAutoMint.ts`) share them.
 */
import { StrKey } from '@stellar/stellar-sdk'
import type { Doc } from '../../_generated/dataModel'
import type { NftAutoMintHeldReason } from '../../schema/nftAutoMints'
import { readChainEnv, type ChainEnv } from './env'
import { bytesToHex } from './ids'
import { acceptorKeyOf, settlerAddressOf } from './tabReadiness'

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
 * Whether `NFT_MINTER_SECRET`, as it is now, is the secret of `address`. A key
 * that a run still holds in memory is no setting.
 */
export function isMinter(address: string, env: EnvLike = process.env): boolean {
  const minter = settlerAddressOf(env.NFT_MINTER_SECRET)
  return minter.status === 'ok' && minter.value === address
}

/** Every setting that names a key this deployment signs with, but the minter. */
const SIGNER_SETTINGS = [
  'TAB_SETTLER_SECRET',
  'TAB_ACCEPTOR_SECRET',
  'SPONSOR_SECRET',
  'SPONSOR_PUBLIC_KEY',
  'PRACTICE_TREASURY_SECRET',
  'PRACTICE_TREASURY_PUBLIC_KEY',
] as const

/** The public key (hex) of a Stellar address, or of a secret. */
export function publicKeyOf(value: string | undefined) {
  const text = value?.trim()
  return text && StrKey.isValidEd25519PublicKey(text)
    ? {
        status: 'ok' as const,
        value: bytesToHex(StrKey.decodeEd25519PublicKey(text)),
      }
    : acceptorKeyOf(text)
}

/**
 * The first signing setting that rules the minter's address out: it has the
 * same key, or it has a value that is no key and cannot be compared. The
 * settings are read and the keys derived in memory on each call. The answer
 * names the setting, never a value.
 */
export function signerConflict(
  minter: string,
  env: EnvLike = process.env
): { setting: string; malformed: boolean } | null {
  const key = publicKeyOf(minter)
  for (const setting of SIGNER_SETTINGS) {
    const signer = publicKeyOf(env[setting])
    if (signer.status === 'malformed') return { setting, malformed: true }
    if (
      signer.status === 'ok' &&
      key.status === 'ok' &&
      signer.value === key.value
    ) {
      return { setting, malformed: false }
    }
  }
  return null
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
/**
 * A ledger's worth of time for authorization and submission. With less time
 * left until its time bound, an envelope is neither signed, stored nor sent.
 */
export const MINT_SEND_MARGIN_SECONDS = 5
/**
 * Envelopes authorized for sending per job, at most, so one article can cost at
 * most this many times `MINT_ENVELOPE_CEILING`. An envelope that was never
 * authorized cannot be sent and does not count.
 */
export const MAX_MINT_ENVELOPES = 3
/** Wait after a refusal, a failed transaction or a retryable hold. */
export const MINT_RETRY_MS = 10 * 60_000
/** A confirmed mint whose event has not arrived after this long is reported. */
export const MINT_EVENT_WAIT_MS = 60 * 60_000
/** Jobs one run tries while none of them yields an envelope. */
export const MINT_TRIES = 5
/** How many of those tries holds whose wait is over take before queued jobs. */
export const HOLD_TURNS = 2

export const MINTER_LEASE_TTL_MS = 5 * 60_000

/** Rows read per feed, position and run. */
export const FEED_PAGE = 200
/**
 * The second read of the settled receipts stays this far behind the clock. A
 * row that was committed behind the first read is stored by then.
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

/** The end of the job's wait (ms): its own, or the one after a failed mint. */
export function waitEnd(job: NftAutoMint): number {
  return Math.max(job.retryAt, job.failedUntil ?? 0)
}

/** Whether the worker may take the next step of a job that has no envelope. */
export function mayStep(job: NftAutoMint, now: number): boolean {
  if (job.sequenceOpen || waitEnd(job) > now) return false
  return job.state === 'queued' || (job.state === 'held' && job.retryAt > 0)
}

/** One JSON line for operators. Never given a secret. */
export function mintAlert(code: string, details: Record<string, unknown>) {
  console.error(JSON.stringify({ code, ...details }))
}
