/**
 * What the fee sponsor agrees to pay for, as pure checks (no network). Each
 * refusal has a test in `scripts/chain/sponsor-policy.test.ts`; the threat
 * list is in the pull request that added this module.
 *
 * The sponsor is the transaction source and fee payer for calls that a
 * passkey account (a contract address) authorizes with its own signature. It
 * is never a signer on a reader's account. It pays for three things only:
 * 1. a balance call on the configured Tab for the caller's own passkey
 *    account (`balanceCallArgs` builds it; nothing comes from a client);
 * 2. the birth of a passkey account: the sponsor's own creation (it is the
 *    deployer) of the allowlisted account WASM, with the allowlisted verifier
 *    and the verified passkey as its only signer (`checkDeployPayload`);
 * 3. the registration of the caller's own published article on Core, with
 *    the caller's deployed passkey account as author and no shares
 *    (`coreCallArgs`; every value is the server's own).
 */
import {
  Address,
  BASE_FEE,
  StrKey,
  hash,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { assertBackendTestnet } from '../networkGuard'

export type SponsoredCall =
  | 'open_session'
  | 'deposit'
  | 'register_key'
  | 'revoke_key'

export const SPONSORED_CALLS: readonly SponsoredCall[] = [
  'open_session',
  'deposit',
  'register_key',
  'revoke_key',
]

/**
 * Resource fee caps in stroops, checked after simulation with the real
 * signatures. A cap is a ceiling, not the price paid. Nearly all of these
 * fees is rent, and the network prices rent by the size of its live contract
 * state, so a fee moves with no change of ours. Simulated unsigned on testnet
 * on 15 December 2026, at about 3,890 stroops a KB: a first `open_session`
 * 2,451,021, a first `deposit` 2,300,267, a first `register_key` 2,298,614
 * (564,452 on an existing balance), `revoke_key` 416,103, an account deploy
 * 434,817 to 456,105 (by the length of the passkey's credential id). The
 * signed call costs more: the simulation does not run the passkey's
 * signature check. The caps leave room for the rate of 10,000 a KB that
 * applies when the state reaches its target size. Signed there by a passkey
 * that never signed before, on a local network with testnet's limits on 28
 * December 2026: a first `open_session` 7,631,666, a first `deposit`
 * 6,646,423, a `register_key` on an existing balance 3,178,253, `revoke_key`
 * 2,193,654.
 */
export const RESOURCE_FEE_CAP: Record<SponsoredCall, bigint> = {
  open_session: BigInt(8_500_000),
  deposit: BigInt(7_000_000),
  register_key: BigInt(7_000_000),
  revoke_key: BigInt(2_500_000),
}
export const DEPLOY_RESOURCE_FEE_CAP = BigInt(1_500_000)

/**
 * The cap for an article's registration on Core (`register_article`, which
 * writes a new persistent entry), with a passkey account as the author.
 * Simulated unsigned on testnet on 15 December 2026: 3,197,748 stroops with
 * no Arweave id and 3,467,055 with one. The signed envelope costs more (on
 * 7 December 2026, 2,074,327 signed against 1,805,609 simulated), because
 * the recording simulation does not run the passkey's signature check.
 */
export const REGISTER_ARTICLE_FEE_CAP = BigInt(10_000_000)

/** A call on Core the sponsor may pay for. Only an article's registration. */
export type CoreCall = 'register_article'

/**
 * What a request commits against the day's budget until its result is known:
 * the most its envelope may cost (the resource cap plus the inclusion fee),
 * never the smaller simulated fee.
 */
export function commitStroops(
  call: SponsoredCall | CoreCall | 'deploy'
): bigint {
  return feeCap(call) + BigInt(BASE_FEE)
}

/** The resource fee cap of a call kind. */
export function feeCap(call: SponsoredCall | CoreCall | 'deploy'): bigint {
  if (call === 'deploy') return DEPLOY_RESOURCE_FEE_CAP
  if (call === 'register_article') return REGISTER_ARTICLE_FEE_CAP
  return RESOURCE_FEE_CAP[call]
}

/** A readiness result counts for this long; older reads as not checked. */
export const READINESS_TTL_MS = 15 * 60_000
/** How long one caller may hold the readiness check before another may run it. */
export const READINESS_LEASE_MS = 30_000

/** A prepared request is refused after this. */
export const REQUEST_TTL_MS = 5 * 60_000
/** Signatures must expire no later than the prepared ledger plus this. */
export const SIGNATURE_EXPIRY_LEDGERS = 120
/** Sponsored calls per user (balance calls and article registrations). */
export const PER_USER_PER_HOUR = 6
export const PER_USER_PER_DAY = 20
/** Article registrations per writer, on top of the per-user limits. */
export const REGISTRATIONS_PER_HOUR = 5
export const REGISTRATIONS_PER_DAY = 20
/**
 * Prepares that replace the writer's own unclaimed prepare for the same
 * article (a cancelled prompt, a held request running out). They cost the
 * sponsor a simulation and no fee, so they count apart from the limits
 * above, but each one commits `commitStroops('register_article')`
 * (10,000,100 stroops) against the day's budget until it is claimed,
 * replaced or expired (`REQUEST_TTL_MS`, 5 minutes).
 *
 * The limits are fixed windows that start at a key's first use, so two
 * windows can meet: a burst at the end of one and the start of the next
 * counts against each once.
 *
 * The most one account holds against the budget through registrations:
 * - over one 24 h window: `REGISTRATIONS_PER_DAY` + `REPREPARES_PER_DAY` =
 *   60 requests of at most 5 minutes each: 300 minutes of one 10,000,100
 *   commitment (on average 2,083,354 stroops over the 24 h); twice that in a
 *   rolling 24 h;
 * - at one moment: `OPEN_REGISTRATIONS_PER_USER` = 2 open requests,
 *   20,000,200 stroops, whatever the windows. Without that cap the hour
 *   limits allow 35 (350,003,500 stroops), and 70 (700,007,000) when the
 *   hour and day windows end together.
 * A balance call has no re-prepare: each prepare counts against
 * `PER_USER_PER_HOUR` and `PER_USER_PER_DAY`, so 20 requests of at most
 * 7,000,100 a window; at most 6 open at once (42,000,600 stroops), 12
 * (84,001,200) when two hour windows meet.
 */
export const REPREPARES_PER_HOUR = 30
export const REPREPARES_PER_DAY = 40
/**
 * A writer's open registration requests, any article: reserved or
 * prepared and not expired, or claimed by a submit and not finished. Each
 * holds 10,000,100 stroops of the day's budget; the cap keeps one account
 * from holding the budget with many unclaimed requests.
 */
export const OPEN_REGISTRATIONS_PER_USER = 2
/** Default fee budget per UTC day for all users, in stroops (2,000 XLM). */
export const DEFAULT_DAILY_BUDGET_STROOPS = BigInt(20_000_000_000)
/** Default floor: below this the sponsor refuses and logs an alert (100 XLM). */
export const DEFAULT_MIN_BALANCE_STROOPS = BigInt(1_000_000_000)

export class SponsorRefusal extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'SponsorRefusal'
  }
}

/**
 * The node did not queue the envelope, for a reason that is not its content:
 * its sequence number is not the next one (`txBadSeq`), or the node takes
 * nothing more from this source now (`TRY_AGAIN_LATER`, such as another
 * transaction of it waiting for the same ledger). No fee is charged.
 */
export class NotQueued extends SponsorRefusal {}

export function refuse(code: string, message: string): never {
  throw new SponsorRefusal(code, message)
}

// ----- Configuration -----

type EnvLike = Record<string, string | undefined>

export type SponsorConfig = {
  tabContractId: string
  tokenContractId: string
  dailyBudgetStroops: bigint
  minBalanceStroops: bigint
  accountWasmHash: string | null
  /** The WebAuthn verifier contract an account's one signer must name. */
  accountVerifier: string | null
  /** The sponsor's public address: the secret must derive exactly this. */
  publicKey: string
}

function stroopsSetting(env: EnvLike, name: string, fallback: bigint): bigint {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  if (!/^[1-9][0-9]{0,18}$/.test(raw)) {
    refuse(
      'SPONSOR_CONFIG_INVALID',
      `${name} is not a whole number of stroops.`
    )
  }
  return BigInt(raw)
}

/** Global emergency stop for every sponsored transaction sending. Reading,
 * reconciling, and reopening still proceed while this stop is active. */
export function sponsorSendingStopped(env: EnvLike = process.env): boolean {
  return env.SPONSOR_SEND_STOP?.trim() === 'true'
}

/** True only when `SPONSOR_ENABLED=true` and `SPONSOR_SEND_STOP` is not set. */
export function sponsorEnabled(env: EnvLike = process.env): boolean {
  return !sponsorSendingStopped(env) && env.SPONSOR_ENABLED?.trim() === 'true'
}

/**
 * The guarded settings, in order: testnet only, global send stop, then
 * `SPONSOR_ENABLED=true`, then the contracts. The secret is read separately
 * (`sponsorSecret`), and only after this passed.
 */
export function sponsorConfig(env: EnvLike = process.env): SponsorConfig {
  assertBackendTestnet(env)
  if (sponsorSendingStopped(env)) {
    refuse('SPONSOR_SENDING_STOPPED', 'All sponsored sending is stopped.')
  }
  if (env.SPONSOR_ENABLED?.trim() !== 'true') {
    refuse('SPONSOR_DISABLED', 'The fee sponsor is off.')
  }
  const tab = env.TAB_CONTRACT_ID?.trim() ?? ''
  const token = env.TOKEN_CONTRACT_ID?.trim() ?? ''
  if (!StrKey.isValidContract(tab) || !StrKey.isValidContract(token)) {
    refuse(
      'SPONSOR_CONFIG_INVALID',
      'TAB_CONTRACT_ID and TOKEN_CONTRACT_ID must be contract addresses.'
    )
  }
  // Required: without the allowlist the sponsor would pay for readers whose
  // account code is unknown, and deploys could not be checked.
  const wasm = env.SPONSOR_ACCOUNT_WASM_HASH?.trim().toLowerCase() ?? ''
  if (!/^[0-9a-f]{64}$/.test(wasm)) {
    refuse('SPONSOR_CONFIG_INVALID', 'SPONSOR_ACCOUNT_WASM_HASH is not a hash.')
  }
  const verifier = env.SPONSOR_ACCOUNT_VERIFIER?.trim() ?? ''
  if (!StrKey.isValidContract(verifier)) {
    refuse(
      'SPONSOR_CONFIG_INVALID',
      'SPONSOR_ACCOUNT_VERIFIER is not a contract address.'
    )
  }
  const publicKey = env.SPONSOR_PUBLIC_KEY?.trim() ?? ''
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    refuse(
      'SPONSOR_CONFIG_INVALID',
      'SPONSOR_PUBLIC_KEY is not an account address.'
    )
  }
  return {
    tabContractId: tab,
    tokenContractId: token,
    dailyBudgetStroops: stroopsSetting(
      env,
      'SPONSOR_DAILY_BUDGET_STROOPS',
      DEFAULT_DAILY_BUDGET_STROOPS
    ),
    minBalanceStroops: stroopsSetting(
      env,
      'SPONSOR_MIN_BALANCE_STROOPS',
      DEFAULT_MIN_BALANCE_STROOPS
    ),
    accountWasmHash: wasm,
    accountVerifier: verifier,
    publicKey,
  }
}

/** Reads `SPONSOR_SECRET`. Call only after `sponsorConfig` passed. Never log it. */
export function sponsorSecret(env: EnvLike = process.env): string {
  const secret = env.SPONSOR_SECRET?.trim()
  if (!secret || !StrKey.isValidEd25519SecretSeed(secret)) {
    refuse(
      'SPONSOR_UNAVAILABLE',
      'SPONSOR_SECRET is not a valid Stellar secret.'
    )
  }
  return secret
}

// ----- Balance calls -----

// An absent switch leaves existing accounts on the original route. During
// cutover and rollback, hold stops both routes. Lookups and evidence checks
// must still understand either call, irrespective of today's switch.
export function fundingMode(env: EnvLike = process.env) {
  const mode = env.CHECKED_TAB_FUNDING?.trim()
  if (mode === undefined || mode === 'false') return 'legacy'
  return mode === 'true' ? 'checked' : 'hold'
}

export type FundingCheck = {
  expectedUnlock: number
  reference: string
  lastValid: number
}

export type BalanceCallSpec = {
  /** Present only on a reviewed, positive transfer. */
  funding?: FundingCheck
  call: SponsoredCall
  tabContractId: string
  tokenContractId: string
  /** The caller's own passkey account. */
  reader: string
  /** Stroops deposited; 0 when none. */
  amount: bigint
  key: { publicKey: string; validUntil: number; spendLimit: bigint } | null
  /** `revoke_key` only. */
  keyId: number | null
}

const addr = (a: string) => new Address(a).toScVal()
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })
const bytes32 = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'))

/** Checks the shape of a spec before anything is built from it. */
export function checkSpec(spec: BalanceCallSpec): void {
  if (!SPONSORED_CALLS.includes(spec.call)) {
    refuse('SPONSOR_CALL_NOT_ALLOWED', 'That call is not sponsored.')
  }
  if (!StrKey.isValidContract(spec.reader)) {
    refuse('SPONSOR_READER_NOT_PASSKEY', 'Only a passkey account is sponsored.')
  }
  if (spec.amount < BigInt(0)) refuse('SPONSOR_INVALID', 'Invalid amount.')
  const check = spec.funding
  if (check) {
    if (
      spec.amount <= BigInt(0) ||
      spec.keyId !== null ||
      !Number.isInteger(check.expectedUnlock) ||
      check.expectedUnlock < 0 ||
      check.expectedUnlock > 0xffffffff ||
      !Number.isInteger(check.lastValid) ||
      check.lastValid <= 0 ||
      check.lastValid > 0xffffffff ||
      !/^[0-9a-f]{64}$/.test(check.reference) ||
      parseInt(check.reference.slice(0, 8), 16) !== check.lastValid ||
      /^0+$/.test(check.reference.slice(8)) ||
      (spec.key && spec.key.spendLimit > spec.amount)
    )
      refuse('SPONSOR_INVALID', 'A deposit needs a matching funding review.')
  }
  const needsKey = spec.call === 'open_session' || spec.call === 'register_key'
  if (needsKey !== (spec.key !== null)) {
    refuse('SPONSOR_INVALID', 'The device key does not fit this call.')
  }
  if (spec.key) {
    if (
      !/^[0-9a-f]{64}$/.test(spec.key.publicKey) ||
      /^0+$/.test(spec.key.publicKey)
    ) {
      refuse('SPONSOR_INVALID', 'Invalid device key.')
    }
    if (!Number.isInteger(spec.key.validUntil) || spec.key.validUntil <= 0) {
      refuse('SPONSOR_INVALID', 'Invalid key expiry ledger.')
    }
    if (spec.key.spendLimit <= BigInt(0)) {
      refuse('SPONSOR_INVALID', 'The cap must be above zero.')
    }
  }
  if (spec.call === 'deposit' && spec.amount === BigInt(0)) {
    refuse('SPONSOR_INVALID', 'A deposit needs an amount.')
  }
  if (
    (spec.call === 'register_key' || spec.call === 'revoke_key') &&
    spec.amount !== BigInt(0)
  ) {
    refuse('SPONSOR_INVALID', 'This call moves no money.')
  }
  if (
    spec.call === 'revoke_key' &&
    (spec.keyId === null || !Number.isInteger(spec.keyId) || spec.keyId < 0)
  ) {
    refuse('SPONSOR_INVALID', 'Invalid key id.')
  }
}

/** The Tab invocation for a spec: the only way a sponsored call is built. */
export function balanceCallArgs(spec: BalanceCallSpec): {
  contract: string
  function: SponsoredCall | 'open_session_checked' | 'deposit_checked'
  args: xdr.ScVal[]
} {
  checkSpec(spec)
  const reader = addr(spec.reader)
  const key = spec.key
  let args: xdr.ScVal[]
  switch (spec.call) {
    case 'open_session':
      args = [
        reader,
        i128(spec.amount),
        bytes32(key!.publicKey),
        u32(key!.validUntil),
        i128(key!.spendLimit),
      ]
      break
    case 'deposit':
      args = [reader, i128(spec.amount)]
      break
    case 'register_key':
      args = [
        reader,
        bytes32(key!.publicKey),
        u32(key!.validUntil),
        i128(key!.spendLimit),
      ]
      break
    case 'revoke_key':
      args = [reader, u32(spec.keyId!)]
      break
  }
  if (spec.funding) {
    const { expectedUnlock, reference, lastValid } = spec.funding
    args.push(u32(expectedUnlock), bytes32(reference), u32(lastValid))
    return {
      contract: spec.tabContractId,
      function:
        spec.call === 'deposit' ? 'deposit_checked' : 'open_session_checked',
      args,
    }
  }
  return { contract: spec.tabContractId, function: spec.call, args }
}

export function contractFn(
  contract: string,
  fn: string,
  args: xdr.ScVal[]
): xdr.SorobanAuthorizedFunction {
  return xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(contract).toScAddress(),
      functionName: fn,
      args,
    } as never)
  )
}

const b64 = (v: { toXDR(format: 'base64'): string }) => v.toXDR('base64')

type CredentialsUnion = { type: string; value: xdr.SorobanAddressCredentials }

/** The address credentials of an entry, or null for source-account credentials. */
export function addressCredentials(
  entry: xdr.SorobanAuthorizationEntry
): xdr.SorobanAddressCredentials | null {
  const creds = entry.credentials as unknown as CredentialsUnion
  if (
    creds.type === 'sorobanCredentialsAddress' ||
    creds.type === 'sorobanCredentialsAddressV2'
  ) {
    return creds.value
  }
  if (creds.type === 'sorobanCredentialsSourceAccount') return null
  refuse(
    'SPONSOR_AUTH_REFUSED',
    `Credentials of type ${creds.type} are not sponsored.`
  )
}

function countInvocations(inv: xdr.SorobanAuthorizedInvocation): number {
  return 1 + inv.subInvocations.reduce((n, s) => n + countInvocations(s), 0)
}

/**
 * Checks the auth entries a recording simulation returned for a balance call:
 * exactly one entry; address credentials for the reader; the root invocation
 * exactly the call that was built; and, when money moves, exactly one nested
 * invocation, the token transfer from the reader to the Tab of exactly the
 * amount. Returns how many contexts the passkey signs.
 */
export function checkRecordedAuth(
  entries: xdr.SorobanAuthorizationEntry[],
  spec: BalanceCallSpec
): { contexts: number } {
  if (entries.length !== 1) {
    refuse(
      'SPONSOR_AUTH_REFUSED',
      `Expected one auth entry, got ${entries.length}.`
    )
  }
  const entry = entries[0]!
  const creds = addressCredentials(entry)
  if (!creds) {
    refuse(
      'SPONSOR_AUTH_REFUSED',
      'Source-account credentials are never sponsored.'
    )
  }
  if (Address.fromScAddress(creds.address).toString() !== spec.reader) {
    refuse('SPONSOR_AUTH_REFUSED', 'The auth entry is for another address.')
  }
  const built = balanceCallArgs(spec)
  const root = entry.rootInvocation
  if (
    b64(root.function) !==
    b64(contractFn(built.contract, built.function, built.args))
  ) {
    refuse(
      'SPONSOR_AUTH_REFUSED',
      'The authorized call is not the one prepared.'
    )
  }
  const subs = root.subInvocations
  if (spec.amount === BigInt(0)) {
    if (subs.length !== 0)
      refuse('SPONSOR_AUTH_REFUSED', 'Unexpected nested call.')
  } else {
    if (subs.length !== 1) {
      refuse('SPONSOR_AUTH_REFUSED', 'Expected exactly one nested transfer.')
    }
    const transfer = contractFn(spec.tokenContractId, 'transfer', [
      addr(spec.reader),
      addr(spec.tabContractId),
      i128(spec.amount),
    ])
    if (
      b64(subs[0]!.function) !== b64(transfer) ||
      subs[0]!.subInvocations.length !== 0
    ) {
      refuse(
        'SPONSOR_AUTH_REFUSED',
        'The nested call is not the expected transfer.'
      )
    }
  }
  return { contexts: countInvocations(root) }
}

/**
 * Checks that signed entries are the prepared ones: the same credentials
 * type, address, nonce and invocation tree. Only the signature and its expiry
 * may differ, and the expiry may not pass `maxExpiration`.
 */
export function checkSignedMatchesPrepared(
  prepared: string[],
  signed: string[],
  maxExpiration: number
): xdr.SorobanAuthorizationEntry[] {
  if (prepared.length !== signed.length) {
    refuse(
      'SPONSOR_SIGNED_MISMATCH',
      'The signed entries do not match the request.'
    )
  }
  return signed.map((s, i) => {
    let entry: xdr.SorobanAuthorizationEntry
    try {
      entry = xdr.SorobanAuthorizationEntry.fromXDR(s, 'base64')
    } catch {
      refuse('SPONSOR_SIGNED_MISMATCH', 'A signed entry is not valid XDR.')
    }
    const before = xdr.SorobanAuthorizationEntry.fromXDR(prepared[i]!, 'base64')
    const a = addressCredentials(before)
    const b = addressCredentials(entry)
    if (!a || !b) {
      refuse(
        'SPONSOR_SIGNED_MISMATCH',
        'Source-account credentials are never sponsored.'
      )
    }
    const typeA = (before.credentials as unknown as CredentialsUnion).type
    const typeB = (entry.credentials as unknown as CredentialsUnion).type
    if (
      typeA !== typeB ||
      b64(a.address) !== b64(b.address) ||
      String(a.nonce) !== String(b.nonce) ||
      b64(before.rootInvocation) !== b64(entry.rootInvocation)
    ) {
      refuse(
        'SPONSOR_SIGNED_MISMATCH',
        'The signed entries do not match the request.'
      )
    }
    const expiry = Number(b.signatureExpirationLedger)
    if (!Number.isInteger(expiry) || expiry <= 0 || expiry > maxExpiration) {
      refuse('SPONSOR_SIGNED_MISMATCH', 'The signature expiry is out of range.')
    }
    // An entry left unsigned (a library that signs only V1 credentials leaves
    // an address-V2 entry's signature empty) is refused here, before any
    // simulation or fee.
    if ((b.signature as unknown as { type: string }).type === 'scvVoid') {
      refuse('SPONSOR_SIGNED_MISMATCH', 'A signed entry carries no signature.')
    }
    return entry
  })
}

export function checkResourceFee(
  call: SponsoredCall | CoreCall | 'deploy',
  resourceFee: bigint
): void {
  const cap = feeCap(call)
  if (resourceFee > cap) {
    refuse(
      'SPONSOR_FEE_OVER_CAP',
      `The fee ${resourceFee} is over the cap ${cap}.`
    )
  }
}

// ----- Account birth -----

/** The contract address a contract-id preimage gives on a network. */
export function contractIdFor(
  preimage: xdr.ContractIdPreimage,
  passphrase: string
): string {
  const id = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(passphrase)),
      contractIdPreimage: preimage,
    } as never)
  )
  return StrKey.encodeContract(hash(Buffer.from(id.toXDR())))
}

type Union<T> = { type: string; value: T }

/** A P-256 public key in uncompressed form: 0x04, then X and Y. */
const P256_KEY_BYTES = 65
/** WebAuthn credential ids are 16 to 1023 bytes. */
const MIN_CREDENTIAL_ID_BYTES = 16
const MAX_CREDENTIAL_ID_BYTES = 1023

/**
 * The constructor arguments a passkey account must be born with (the kit's
 * `buildDeployTransaction`): exactly one signer,
 * `External(verifier, signerKey)`, and no policies. `signerKey` is the
 * verified public key followed by the credential id.
 */
export function accountConstructorArgs(
  verifier: string,
  signerKey: Buffer
): xdr.ScVal[] {
  const signer = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('External'),
    new Address(verifier).toScVal(),
    xdr.ScVal.scvBytes(signerKey),
  ])
  return [xdr.ScVal.scvVec([signer]), xdr.ScVal.scvMap([])]
}

/**
 * Reads the verified signer key (hex: the 65-byte uncompressed P-256 public
 * key, then the credential id). The address is the sponsor's own creation
 * at `expectedContractId`; the salt in it is the caller's, and only the
 * sponsor can create at that address.
 */
function signerKeyBytes(hex: string): Buffer {
  const min = (P256_KEY_BYTES + MIN_CREDENTIAL_ID_BYTES) * 2
  const max = (P256_KEY_BYTES + MAX_CREDENTIAL_ID_BYTES) * 2
  if (
    !/^(?:[0-9a-f]{2})+$/.test(hex) ||
    hex.length < min ||
    hex.length > max ||
    !hex.startsWith('04')
  ) {
    refuse('SPONSOR_DEPLOY_REFUSED', 'The signer key is not a passkey key.')
  }
  return Buffer.from(hex, 'hex')
}

/**
 * Checks a passkey account's deploy payload (`{ func, auth }`, built by the
 * server from a verified passkey): a `CreateContractV2` whose deployer is the
 * sponsor itself (`deployer`, its public key) with the allowlisted account
 * WASM, giving `expectedContractId`. Its constructor must install exactly one
 * signer (the allowlisted verifier and the verified `signerKey`) and no
 * policies. Its one auth entry must be the sponsor's source-account
 * authorization of exactly that creation, with no sub-calls. A deployer only
 * the sponsor holds means nobody else can create a contract at the address.
 */
export function checkDeployPayload(args: {
  func: string
  auth: string[]
  wasmHash: string
  deployer: string
  verifier: string
  signerKey: string
  expectedContractId: string
  passphrase: string
}): { func: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] } {
  let func: xdr.HostFunction
  let auth: xdr.SorobanAuthorizationEntry[]
  try {
    func = xdr.HostFunction.fromXDR(args.func, 'base64')
    auth = args.auth.map((a) =>
      xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64')
    )
  } catch {
    refuse('SPONSOR_DEPLOY_REFUSED', 'The deploy payload is not valid XDR.')
  }
  const hf = func as unknown as Union<xdr.CreateContractArgsV2>
  if (hf.type !== 'hostFunctionTypeCreateContractV2') {
    refuse('SPONSOR_DEPLOY_REFUSED', 'Only a contract creation is sponsored.')
  }
  const create = hf.value
  // The WASM hash is a fixed 32-byte opaque: its XDR is the bytes themselves.
  const exe = create.executable as unknown as Union<{ toXDR(): Uint8Array }>
  if (
    exe.type !== 'contractExecutableWasm' ||
    Buffer.from(exe.value.toXDR()).toString('hex') !== args.wasmHash
  ) {
    refuse('SPONSOR_DEPLOY_REFUSED', 'That account code is not allowlisted.')
  }
  const pre =
    create.contractIdPreimage as unknown as Union<xdr.ContractIdPreimageFromAddress>
  if (
    pre.type !== 'contractIdPreimageFromAddress' ||
    Address.fromScAddress(pre.value.address).toString() !== args.deployer
  ) {
    refuse('SPONSOR_DEPLOY_REFUSED', 'That deployer is not allowlisted.')
  }
  if (
    contractIdFor(create.contractIdPreimage, args.passphrase) !==
    args.expectedContractId
  ) {
    refuse(
      'SPONSOR_DEPLOY_REFUSED',
      'The payload does not create the expected account.'
    )
  }
  // The deployer is the sponsor, but code and address alone still do not
  // make an account the person's: its only signer must be the passkey that
  // was verified.
  const signerKey = signerKeyBytes(args.signerKey)
  const expectedArgs = accountConstructorArgs(args.verifier, signerKey)
  const gotArgs = create.constructorArgs
  if (
    gotArgs.length !== expectedArgs.length ||
    gotArgs.some((a, i) => b64(a) !== b64(expectedArgs[i]!))
  ) {
    refuse(
      'SPONSOR_DEPLOY_REFUSED',
      'The account is not born with exactly the verified passkey as signer.'
    )
  }
  if (auth.length !== 1) {
    refuse(
      'SPONSOR_DEPLOY_REFUSED',
      'Expected one auth entry, from the sponsor as the source.'
    )
  }
  // The deployer is the sponsor, the transaction's source: it authorizes its
  // own creation with source-account credentials. Address credentials (for
  // a deployer that signs apart, as the kit's public one did) are refused.
  const kind = (auth[0]!.credentials as unknown as { type: string }).type
  if (kind !== 'sorobanCredentialsSourceAccount') {
    refuse(
      'SPONSOR_DEPLOY_REFUSED',
      'Only the sponsor, as the source, may authorize the creation.'
    )
  }
  const root = auth[0]!.rootInvocation
  const fn = root.function as unknown as Union<xdr.CreateContractArgsV2>
  if (
    fn.type !== 'sorobanAuthorizedFunctionTypeCreateContractV2HostFn' ||
    b64(fn.value) !== b64(create) ||
    root.subInvocations.length !== 0
  ) {
    refuse('SPONSOR_DEPLOY_REFUSED', 'The deployer authorized something else.')
  }
  return { func, auth }
}

// ----- An article's registration on Core -----

/**
 * An article's registration for tips, paid by the sponsor. Every value comes
 * from the server (the article's anchor and the author's deployed passkey
 * account); shares are always none for a passkey writer.
 */
export type CoreCallSpec = {
  call: CoreCall
  coreContractId: string
  /** The author's own deployed passkey account (C…), the one signer. */
  reader: string
  /** `article_ref`, 32 bytes hex. */
  articleRef: string
  /** `content_hash`, 32 bytes hex. */
  contentHash: string
  /** `arweave_id`, 32 bytes hex, or null. */
  arweaveId: string | null
}

/** A call the sponsor runs: a balance call or an article's registration. */
export type SponsoredCallSpec = BalanceCallSpec | CoreCallSpec

const HEX32 = /^[0-9a-f]{64}$/

/** Refuses a registration spec that is not exactly the allowed shape. */
export function checkCoreSpec(spec: CoreCallSpec): void {
  if (spec.call !== 'register_article') {
    refuse('SPONSOR_INVALID', 'Unknown call.')
  }
  if (
    !StrKey.isValidContract(spec.coreContractId) ||
    !StrKey.isValidContract(spec.reader) ||
    !HEX32.test(spec.articleRef) ||
    !HEX32.test(spec.contentHash) ||
    (spec.arweaveId !== null && !HEX32.test(spec.arweaveId))
  ) {
    refuse('SPONSOR_INVALID', 'Invalid registration.')
  }
}

/** The Core call for a registration: no shares, ever. */
export function coreCallArgs(spec: CoreCallSpec): {
  contract: string
  function: CoreCall
  args: xdr.ScVal[]
} {
  checkCoreSpec(spec)
  return {
    contract: spec.coreContractId,
    function: 'register_article',
    args: [
      addr(spec.reader),
      bytes32(spec.articleRef),
      bytes32(spec.contentHash),
      spec.arweaveId === null ? xdr.ScVal.scvVoid() : bytes32(spec.arweaveId),
      xdr.ScVal.scvVec([]),
    ],
  }
}

/** The contract call for any sponsored spec. */
export function sponsoredCallArgs(spec: SponsoredCallSpec): {
  contract: string
  function: string
  args: xdr.ScVal[]
} {
  return spec.call === 'register_article'
    ? coreCallArgs(spec)
    : balanceCallArgs(spec)
}

/**
 * The auth a registration may ask for: one entry, for the author, whose root
 * is exactly the built call, with nothing nested.
 */
export function checkRecordedCoreAuth(
  entries: xdr.SorobanAuthorizationEntry[],
  spec: CoreCallSpec
): { contexts: number } {
  if (entries.length !== 1) {
    refuse(
      'SPONSOR_AUTH_REFUSED',
      `Expected one auth entry, got ${entries.length}.`
    )
  }
  const entry = entries[0]!
  const creds = addressCredentials(entry)
  if (!creds) {
    refuse(
      'SPONSOR_AUTH_REFUSED',
      'Source-account credentials are never sponsored.'
    )
  }
  if (Address.fromScAddress(creds.address).toString() !== spec.reader) {
    refuse('SPONSOR_AUTH_REFUSED', 'The auth entry is for another address.')
  }
  const built = coreCallArgs(spec)
  const root = entry.rootInvocation
  if (
    b64(root.function) !==
    b64(contractFn(built.contract, built.function, built.args))
  ) {
    refuse(
      'SPONSOR_AUTH_REFUSED',
      'The authorized call is not the one prepared.'
    )
  }
  if (root.subInvocations.length !== 0) {
    refuse('SPONSOR_AUTH_REFUSED', 'Unexpected nested call.')
  }
  return { contexts: 1 }
}

/** The recorded-auth check for any sponsored spec. */
export function checkRecordedAuthFor(
  entries: xdr.SorobanAuthorizationEntry[],
  spec: SponsoredCallSpec
): { contexts: number } {
  return spec.call === 'register_article'
    ? checkRecordedCoreAuth(entries, spec)
    : checkRecordedAuth(entries, spec)
}
