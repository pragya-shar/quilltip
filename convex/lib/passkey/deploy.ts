/**
 * Bringing a verified passkey's account into existence, with the network
 * passed in (`convex/passkeyDeploy.ts` wires testnet RPC and the sponsor).
 *
 * An account counts only when its creation transaction installed exactly this
 * passkey (`checkBirth`), whoever sent it. So:
 * - no contract at the address: build the payload from the verified key and
 *   have the sponsor deploy it;
 * - a contract already there (our earlier attempt, or someone else's): find
 *   its creation and check it; anything else is a conflict and the address is
 *   never recorded as the person's.
 */
import type { xdr } from '@stellar/stellar-sdk'
import {
  checkBirth,
  deployPayload,
  type AccountCode,
  type AccountSeed,
} from './account'

export type Creation = { hash: string; ledger: number; func: xdr.HostFunction }

export type DeployChain = {
  latestLedger(): Promise<number>
  /** The ledger the account's instance was last written in, or null. */
  instanceLedger(contractId: string): Promise<number | null>
  /** Contract creations in one ledger that give `contractId`. */
  creationsOf(contractId: string, ledger: number): Promise<Creation[]>
  /** The sponsor's deploy (`sponsor.deployAccount`). */
  sponsorDeploy(payload: {
    func: string
    auth: string[]
    contractId: string
    signerKey: string
  }): Promise<{ txHash: string; ledger: number }>
}

/** The verified passkey, its stored salt, and the address they give. */
export type DeployTarget = AccountSeed & { contractId: string }

export type DeployOutcome =
  | { kind: 'deployed'; txHash: string; ledger: number }
  | { kind: 'conflict'; reason: string }
  | { kind: 'failed'; error: string; retry: boolean }

/** Signature lifetime of the deployer's entry, in ledgers. */
export const DEPLOY_AUTH_LEDGERS = 100

/**
 * Error codes that a retry cannot fix. Everything else is tried again later,
 * among them `SPONSOR_PENDING` (sent, not yet confirmed: the next attempt
 * finds the account at its address) and `SPONSOR_NOT_READY`.
 */
const PERMANENT = new Set([
  'SPONSOR_DISABLED',
  'SPONSOR_CONFIG_INVALID',
  'SPONSOR_DEPLOY_DISABLED',
  'SPONSOR_DEPLOY_REFUSED',
  'PASSKEY_CONFIG_INVALID',
  'NETWORK_NOT_ALLOWED',
])

function codeOf(error: unknown): string {
  const data = (error as { data?: unknown })?.data
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code)
  }
  if (error instanceof Error && 'code' in error) {
    return String((error as { code: unknown }).code)
  }
  return 'DEPLOY_FAILED'
}

async function existing(
  chain: DeployChain,
  target: DeployTarget,
  code: AccountCode,
  ledger: number
): Promise<DeployOutcome> {
  const creations = await chain.creationsOf(target.contractId, ledger)
  for (const c of creations) {
    const reason = checkBirth(c.func, target, code)
    if (reason === null) {
      return { kind: 'deployed', txHash: c.hash, ledger: c.ledger }
    }
    return { kind: 'conflict', reason }
  }
  // Something is at the address but its creation was not in that ledger's
  // page: only this backend holds the salt, so it is most likely ours. Not a
  // conflict: look again later.
  return { kind: 'failed', error: 'BIRTH_NOT_FOUND', retry: true }
}

export async function runAccountDeploy(
  chain: DeployChain,
  target: DeployTarget,
  code: AccountCode
): Promise<DeployOutcome> {
  const before = await chain.instanceLedger(target.contractId)
  if (before !== null) return existing(chain, target, code, before)
  try {
    const latest = await chain.latestLedger()
    const payload = await deployPayload(
      target,
      code,
      latest + DEPLOY_AUTH_LEDGERS
    )
    if (payload.contractId !== target.contractId) {
      return { kind: 'conflict', reason: 'address_mismatch' }
    }
    const sent = await chain.sponsorDeploy(payload)
    return { kind: 'deployed', txHash: sent.txHash, ledger: sent.ledger }
  } catch (error) {
    const after = await chain
      .instanceLedger(target.contractId)
      .catch(() => null)
    if (after !== null) return existing(chain, target, code, after)
    const code_ = codeOf(error)
    return {
      kind: 'failed',
      error: code_,
      retry: !PERMANENT.has(code_),
    }
  }
}
