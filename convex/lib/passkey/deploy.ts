/**
 * Bringing a verified passkey's account into existence, with the network
 * passed in (`convex/passkeyDeploy.ts` wires testnet RPC and the sponsor).
 *
 * The sponsor is the deployer (its key is private), so only the sponsor can
 * create a contract at the address. An account counts only when the
 * sponsor's own stored creation transaction installed exactly this passkey
 * (`checkBirth`). So:
 * - no contract at the address: build the payload from the verified key and
 *   have the sponsor deploy it;
 * - a contract already there: it must be our earlier attempt. Find it from
 *   the sponsor's stored transaction and check it. A contract with no stored
 *   creation of ours, or ours not matching, is a fault: it stops with a
 *   code, and the flow never adopts or replaces it.
 * - a stored deployer that is no longer the sponsor's key (a rotation before
 *   the deploy): the address can no longer be created, so it is replaced.
 * - an earlier deploy of ours that can still land: nothing is sent, and
 *   the attempt waits for it (`waiting`, until its time bound): one
 *   creation is never paid for twice while the first is on its way. A
 *   deploy this attempt sent with no answer yet waits the same way. Looks
 *   at a waiting deploy (`lookAtDeploy`) send nothing and are no attempts.
 *   One whose result is FAILED can no longer land: the attempt fails as a
 *   deploy that failed, and the next one sends.
 */
import type { xdr } from '@stellar/stellar-sdk'
import { NotQueued } from '../sponsor/policy'
import {
  checkBirth,
  deployPayload,
  type AccountCode,
  type AccountSeed,
} from './account'

export type Creation = { hash: string; ledger: number; func: xdr.HostFunction }

/**
 * How long past a deploy's time bound it still counts as able to land: one
 * ledger. The network's clock, a late close or a node behind can put its
 * last ledger a few seconds after ours.
 */
export const LAND_MARGIN_MS = 6_000

/** Our deploy landed FAILED: what the sponsor reports when it sees it. */
export const DEPLOY_TX_FAILED = 'SPONSOR_TX_FAILED'

export type DeployChain = {
  /** The ledger the account's instance was last written in, or null. */
  instanceLedger(contractId: string): Promise<number | null>
  /**
   * The sponsor's own creation of `contractId`, from the hashes it stored
   * before sending: the creation, `null` when it stored none that landed,
   * or `'unavailable'` when a stored hash is past the node's history.
   */
  ourCreation(contractId: string): Promise<Creation | null | 'unavailable'>
  /** Fallback when the node no longer has our transaction: the creations
   * of `contractId` in one ledger, every page. */
  creationsOf(contractId: string, ledger: number): Promise<Creation[]>
  /**
   * Until when (ms) a deploy of `contractId` the sponsor sent can still
   * land: sent, no result recorded yet, and its time bound (the value
   * returned) not passed by more than `LAND_MARGIN_MS`. Null when none can.
   * From the sponsor's records only: no network read.
   */
  landingUntil?(contractId: string): Promise<number | null>
  /**
   * Whether every deploy `landingUntil` counts has landed FAILED, from the
   * node's results. False when any has no result, landed, or the read
   * failed: those can still land.
   */
  landedFailed?(contractId: string): Promise<boolean>
  /** The sponsor's deploy (`sponsor.deployAccount`). */
  sponsorDeploy(payload: {
    func: string
    auth: string[]
    contractId: string
    signerKey: string
  }): Promise<{ txHash: string; ledger: number }>
}

/** The verified passkey, its stored salt and deployer, and their address. */
export type DeployTarget = AccountSeed & { contractId: string }

export type DeployOutcome =
  | { kind: 'deployed'; txHash: string; ledger: number }
  | { kind: 'conflict'; reason: string }
  | { kind: 'failed'; error: string; retry: boolean }
  /** A deploy of ours can still land, until `until` (ms): wait for it. */
  | { kind: 'waiting'; until: number }

/** A waited-for deploy whose time bound passed without landing: a new
 * attempt sends again at once. */
export const NOT_LANDED = 'DEPLOY_NOT_LANDED'

/** The node did not queue the deploy (`NotQueued`), for a reason that is not
 * the deploy's: the same attempt sends it again (`passkeyDeploy.deploy`). */
export const NOT_QUEUED = 'DEPLOY_NOT_QUEUED'

/** A contract at our address that the sponsor's records do not explain. */
export const NOT_OUR_CREATION = 'NOT_OUR_CREATION'
/** Our own stored creation, not matching this passkey and the settings. */
export const OUR_CREATION_DIFFERS = 'OUR_CREATION_DIFFERS'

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
  NOT_OUR_CREATION,
  OUR_CREATION_DIFFERS,
])

/** Whether a later attempt can do better than one that failed for `code`. */
export const canPass = (code = '') => !PERMANENT.has(code)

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
  const ours = await chain.ourCreation(target.contractId)
  if (ours === null) {
    // Only the sponsor can create here, and it stored no creation that
    // landed: never adopted, never replaced automatically.
    return { kind: 'failed', error: NOT_OUR_CREATION, retry: false }
  }
  if (ours !== 'unavailable') {
    // Our own creation that does not match this passkey and the current
    // settings (they changed after the send, or a fault of ours): a fault
    // that stops, never a replacement of an address holding our account.
    return checkBirth(ours.func, target, code) === null
      ? { kind: 'deployed', txHash: ours.hash, ledger: ours.ledger }
      : { kind: 'failed', error: OUR_CREATION_DIFFERS, retry: false }
  }
  // Our transaction is past the node's history: find it in the ledger the
  // instance was written in, every page, and accept only an exact birth.
  for (const c of await chain.creationsOf(target.contractId, ledger)) {
    if (checkBirth(c.func, target, code) === null) {
      return { kind: 'deployed', txHash: c.hash, ledger: c.ledger }
    }
  }
  return { kind: 'failed', error: NOT_OUR_CREATION, retry: false }
}

export async function runAccountDeploy(
  chain: DeployChain,
  target: DeployTarget,
  code: AccountCode
): Promise<DeployOutcome> {
  const before = await chain.instanceLedger(target.contractId)
  if (before !== null) return existing(chain, target, code, before)
  if (target.deployer !== code.deployer) {
    // The sponsor's key changed before the deploy: only the old key could
    // create at this address. A new salt and the new key give another.
    return { kind: 'conflict', reason: 'deployer_changed' }
  }
  const landing = await chain.landingUntil?.(target.contractId)
  // An earlier deploy that landed FAILED is no reason to wait: send again.
  if (landing && !(await chain.landedFailed?.(target.contractId))) {
    return { kind: 'waiting', until: landing }
  }
  try {
    const payload = deployPayload(target, code)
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
    // Sent with no answer yet (the answer was lost, or the request that
    // ran it stopped waiting): it can still land.
    const landing = await chain
      .landingUntil?.(target.contractId)
      .catch(() => null)
    if (landing) return { kind: 'waiting', until: landing }
    const code_ = error instanceof NotQueued ? NOT_QUEUED : codeOf(error)
    return {
      kind: 'failed',
      error: code_,
      retry: canPass(code_),
    }
  }
}

/**
 * One look at a deploy an attempt waits for: it sends nothing. Landed: the
 * creation is checked as any found at the address (`existing`). Landed
 * FAILED: the attempt failed, as when the sponsor sees it, and is retried as
 * such. Still able to land: waiting again. Its time bound passed with
 * nothing at the address: a new attempt sends again (`NOT_LANDED`).
 */
export async function lookAtDeploy(
  chain: DeployChain,
  target: DeployTarget,
  code: AccountCode
): Promise<DeployOutcome> {
  const ledger = await chain.instanceLedger(target.contractId)
  if (ledger !== null) return existing(chain, target, code, ledger)
  const landing = await chain.landingUntil?.(target.contractId)
  if (!landing) return { kind: 'failed', error: NOT_LANDED, retry: true }
  if (await chain.landedFailed?.(target.contractId)) {
    return { kind: 'failed', error: DEPLOY_TX_FAILED, retry: true }
  }
  return { kind: 'waiting', until: landing }
}
