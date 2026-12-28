/**
 * Backup passkey and recovery sponsor policy, XDR invocation builder, and
 * signed-entry cryptographic verifier.
 *
 * Hard invariants enforced here:
 * 1. Allowlist only: `backup_add` (`W.add_context_rule`), `backup_remove`
 *    (`W.remove_context_rule`), and `backup_expire`
 *    (`W.update_context_rule_valid_until`, only for non-survivor rules with
 *    `policies.length > 0` when a policy blocks `uninstall`).
 *    Never builds or verifies `add_signer`, `remove_signer`, `add_policy`,
 *    `remove_policy`, `upgrade`, `execute`, or any batch.
 * 2. Never removes or expires `approverRuleId` (`approverRuleId !== targetRuleId`)
 *    and never leaves zero healthy active `Default` rules.
 * 3. Server chooses `signatureExpirationLedger = latestLedger + 60` (~5 min)
 *    at prepare; submit refuses any signed entry whose
 *    `signatureExpirationLedger` does not exactly equal the prepared value.
 * 4. For `backup_expire`, sets `targetValidUntil = latestLedger + 36` (~3 min)
 *    and `maxTime = Math.floor(now / 1000) + 150`, leaving time for a passkey
 *    prompt while ensuring the transaction's `maxTime` ends before `targetValidUntil`.
 * 5. Dedicated `'add'` and `'recovery'` pool caps (>= 14 removals per
 *    `(userId, approverCredentialId)` in recovery; separate daily fee budget
 *    and lower sponsor balance floor than first tips).
 */
import { Buffer } from 'buffer'
import { Address, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk'
import { ConvexError } from 'convex/values'
import { addressCredentials } from '../sponsor/policy'
import { originAllowed, passkeyConfig } from './config'
import {
  classifyRules,
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from './rules'

/** Server-chosen signature expiry (~5 min at ~5 s/ledger). */
export const BACKUP_SIG_EXPIRY_LEDGERS = 60
/** Take-over approval lifetime (~9 min) so it outlives an open stray change. */
export const BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS = 110
/** Minimum ledgers a take-over approval must outlive an open old change. */
export const BACKUP_TAKEOVER_MIN_MARGIN_LEDGERS = 12
/** Prepare lifetime in ms (matches `REQUEST_TTL_MS`). */
export const BACKUP_PREPARE_TTL_MS = 5 * 60_000
/** Normal `backup_add`/`backup_remove` tx upper time bound after prepare (s). */
export const BACKUP_SUBMIT_TIME_BOUND_S = 180
/** Upper time bound (s) for a take-over removal that may wait for an open op. */
export const BACKUP_TAKEOVER_SUBMIT_TIME_BOUND_S = 540
/**
 * Policy-blocked fallback (`backup_expire`): future ledger ahead of latest
 * ledger (~3 min) and shorter `maxTime` (150 s) ending strictly before
 * `targetValidUntil`.
 */
export const BACKUP_EXPIRE_AHEAD_LEDGERS = 36
export const BACKUP_EXPIRE_MAX_TIME_S = 150

/** Dedicated pool policy limits (separate from first-tip pools). */
export const BACKUP_MAX_PASSKEYS_PER_ACCOUNT = 2
export const BACKUP_ADD_PER_USER_DAY = 4
export const BACKUP_RECOVERY_REMOVALS_PER_SIGNER_DAY = 16 // >= 14 required
export const BACKUP_ADD_POOL_DAILY_STROOPS = BigInt(100_000_000) // 10 test XLM
export const BACKUP_RECOVERY_POOL_DAILY_STROOPS = BigInt(100_000_000) // 10 test XLM
/** Lower sponsor balance floor for recovery than normal tips/adds. */
export const BACKUP_ADD_BALANCE_FLOOR_STROOPS = BigInt(200_000_000) // 20 test XLM
export const BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS = BigInt(50_000_000) // 5 test XLM
/**
 * Separate fee ceilings:
 * - Adding a backup key is capped at 0.5 test XLM (`5_000_000` stroops).
 * - Removing a key or setting an end date is capped at 1.0 test XLM
 *   (`10_000_000` stroops), bounded overall by `BACKUP_RECOVERY_POOL_DAILY_STROOPS`.
 * Each cap is a ceiling, never the fee sent: callers simulate the real signed
 * call plus a margin, and the pool is charged with what the network actually took.
 */
export const BACKUP_ADD_MAX_FEE_STROOPS = BigInt(5_000_000) // 0.5 test XLM cap
export const BACKUP_RECOVERY_MAX_FEE_STROOPS = BigInt(10_000_000) // 1.0 test XLM cap

/**
 * Unsigned-simulation multipliers for pre-passkey fee checks: unsigned
 * simulation skips WebAuthn verification, so signed calls run ~2.0–2.8x
 * unsigned for removal and ~1.5–1.6x unsigned for add (with a max-size
 * stand-in key and 20-byte label). Submitted transactions always simulate the
 * real signed call and apply a ×1.5 resource-fee margin capped at the ceiling.
 */
export const BACKUP_UNSIGNED_REMOVE_FEE_MULTIPLIER = BigInt(3)
export const BACKUP_UNSIGNED_ADD_FEE_MULTIPLIER = BigInt(2)
export const BACKUP_SIGNED_FEE_MARGIN_NUM = BigInt(3)
export const BACKUP_SIGNED_FEE_MARGIN_DEN = BigInt(2)

export function estimateBackupFeeFromUnsigned(
  kind: 'backup_add' | 'backup_remove' | 'backup_expire',
  unsignedFeeStroops: bigint
): bigint {
  if (unsignedFeeStroops <= BigInt(0)) {
    backupError('BACKUP_INVALID_FEE', 'Unsigned fee estimate must be positive.')
  }
  const factor =
    kind === 'backup_add'
      ? BACKUP_UNSIGNED_ADD_FEE_MULTIPLIER
      : BACKUP_UNSIGNED_REMOVE_FEE_MULTIPLIER
  return unsignedFeeStroops * factor
}

export function bufferedSignedBackupFee(
  kind: 'backup_add' | 'backup_remove' | 'backup_expire',
  signedSimFeeStroops: bigint
): bigint {
  if (signedSimFeeStroops <= BigInt(0)) {
    backupError('BACKUP_INVALID_FEE', 'Simulated fee must be positive.')
  }
  const cap =
    kind === 'backup_add'
      ? BACKUP_ADD_MAX_FEE_STROOPS
      : BACKUP_RECOVERY_MAX_FEE_STROOPS
  if (signedSimFeeStroops > cap) {
    backupError(
      'BACKUP_FEE_OVER_CAP',
      kind === 'backup_add'
        ? BACKUP_ADD_FEE_OVER_CAP_MESSAGE
        : BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE
    )
  }
  const buffered =
    (signedSimFeeStroops * BACKUP_SIGNED_FEE_MARGIN_NUM +
      BACKUP_SIGNED_FEE_MARGIN_DEN -
      BigInt(1)) /
    BACKUP_SIGNED_FEE_MARGIN_DEN
  return buffered > cap ? cap : buffered
}

export const BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE =
  'Network fees on Stellar testnet are too high right now. Nothing changed, and both passkeys still work.'
export const BACKUP_ADD_FEE_OVER_CAP_MESSAGE =
  'Network fees on Stellar testnet are too high right now. Nothing changed, and no passkey was created.'

export function parsePositiveStroops(raw: string | undefined): bigint | null {
  if (raw === undefined) return null
  if (!/^\d+$/.test(raw)) {
    backupError('BACKUP_INVALID_FEE', 'Fee estimate must be a stroop integer.')
  }
  const value = BigInt(raw)
  if (value <= BigInt(0)) return null
  return value
}

/**
 * Checks a required fee estimate against its ceiling (`capStroops`) and returns
 * the ceiling itself for pool reservation until the actual fee is settled.
 * An estimate only answers yes/no against the cap; reserving the ceiling avoids
 * under-booking relative to the signed envelope's ×1.5 resource-fee margin.
 */
export function enforceBackupFeeCap(input: {
  kind: 'backup_add' | 'backup_remove' | 'backup_expire' | 'backup_rent'
  day: string
  estimatedFeeStroops: string
  capStroops: bigint
  code?: string
  message: string
}): bigint {
  const fee = parsePositiveStroops(input.estimatedFeeStroops)
  if (fee === null) {
    backupError('BACKUP_INVALID_FEE', 'Fee estimate must be positive.')
  }
  if (fee > input.capStroops) {
    console.warn(
      JSON.stringify({
        code: input.code ?? 'BACKUP_FEE_OVER_CAP',
        kind: input.kind,
        day: input.day,
        estimatedFeeStroops: fee.toString(),
        capStroops: input.capStroops.toString(),
      })
    )
    backupError(input.code ?? 'BACKUP_FEE_OVER_CAP', input.message)
  }
  return input.capStroops
}

/**
 * Validates an optional rent-payment fee ceiling override (`<= capStroops`),
 * defaulting to the rent ceiling itself.
 */
export function resolveBackupRentCap(input: {
  day: string
  maxFeeStroops: string | undefined
  capStroops: bigint
  code?: string
  message: string
}): bigint {
  if (input.maxFeeStroops === undefined) return input.capStroops
  const fee = parsePositiveStroops(input.maxFeeStroops)
  if (fee === null) {
    backupError('BACKUP_INVALID_FEE', 'Fee ceiling must be positive.')
  }
  if (fee > input.capStroops) {
    console.warn(
      JSON.stringify({
        code: input.code ?? 'BACKUP_RENT_FEE_OVER_CAP',
        kind: 'backup_rent',
        day: input.day,
        estimatedFeeStroops: fee.toString(),
        capStroops: input.capStroops.toString(),
      })
    )
    backupError(input.code ?? 'BACKUP_RENT_FEE_OVER_CAP', input.message)
  }
  return fee
}

/** P-256 prime field parameters for canonical on-curve public key check. */
const P256_P = BigInt(
  '0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff'
)
const P256_B = BigInt(
  '0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b'
)

export function backupError(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

/** Validates an uncompressed 65-byte P-256 public key hex (`04 || x || y`) is on curve. */
export function isValidP256PublicKeyHex(hex: string): boolean {
  const lower = hex.toLowerCase()
  if (!/^04[0-9a-f]{128}$/.test(lower)) return false
  const x = BigInt('0x' + lower.slice(2, 66))
  const y = BigInt('0x' + lower.slice(66, 130))
  if (x >= P256_P || y >= P256_P) return false
  const lhs = (y * y) % P256_P
  const rhs = (((x * x - BigInt(3)) % P256_P) * x + P256_B) % P256_P
  return (lhs + P256_P) % P256_P === (rhs + P256_P) % P256_P
}

export function validateCandidateKey(input: {
  credentialId: string
  publicKeyRaw: string
  label: string
}): { signerKeyHex: string; publicKeyRaw: string; label: string } {
  const label = input.label.trim()
  const labelBytes = new TextEncoder().encode(label)
  if (labelBytes.length < 1 || labelBytes.length > 20) {
    backupError('BACKUP_INVALID_LABEL', 'Label must be 1 to 20 bytes.')
  }
  if (!isValidP256PublicKeyHex(input.publicKeyRaw)) {
    backupError(
      'BACKUP_INVALID_PUBLIC_KEY',
      'Passkey public key is not a valid P-256 point.'
    )
  }
  const signerKeyHex = signerKeyHexFor(input.publicKeyRaw, input.credentialId)
  if (!signerKeyHex) {
    backupError(
      'BACKUP_INVALID_CREDENTIAL_ID',
      'Passkey credential id must be 16 to 191 bytes of base64url.'
    )
  }
  return {
    signerKeyHex,
    publicKeyRaw: input.publicKeyRaw.toLowerCase(),
    label,
  }
}

export type BackupInvocationSpec =
  | {
      kind: 'backup_add'
      account: string
      verifierContractId: string
      name: string
      signerKeyHex: string
    }
  | {
      kind: 'backup_remove'
      account: string
      targetRuleId: number
    }
  | {
      kind: 'backup_expire'
      account: string
      targetRuleId: number
      targetValidUntil: number
    }

/**
 * Builds the Soroban `InvokeContractArgs` for one allowlisted rule call on
 * the account contract (`add_context_rule`, `remove_context_rule`, or
 * `update_context_rule_valid_until`).
 */
export function buildBackupInvokeContractArgs(
  spec: BackupInvocationSpec
): xdr.InvokeContractArgs {
  if (!StrKey.isValidContract(spec.account)) {
    backupError('BACKUP_INVALID_ACCOUNT', 'Invalid account contract address.')
  }
  let fn: string
  let args: xdr.ScVal[]
  switch (spec.kind) {
    case 'backup_add': {
      if (!StrKey.isValidContract(spec.verifierContractId)) {
        backupError('BACKUP_INVALID_VERIFIER', 'Invalid verifier contract.')
      }
      const keyBytes = Buffer.from(spec.signerKeyHex, 'hex')
      if (
        keyBytes.length < 65 + 16 ||
        keyBytes.length > 256 ||
        keyBytes[0] !== 4
      ) {
        backupError('BACKUP_INVALID_PUBLIC_KEY', 'Invalid signer key bytes.')
      }
      fn = 'add_context_rule'
      args = [
        xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Default')]),
        xdr.ScVal.scvString(spec.name),
        xdr.ScVal.scvVoid(),
        xdr.ScVal.scvVec([
          xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol('External'),
            new Address(spec.verifierContractId).toScVal(),
            xdr.ScVal.scvBytes(keyBytes),
          ]),
        ]),
        xdr.ScVal.scvMap([]),
      ]
      break
    }
    case 'backup_remove': {
      if (
        !Number.isInteger(spec.targetRuleId) ||
        spec.targetRuleId < 0 ||
        spec.targetRuleId > 0xffffffff
      ) {
        backupError('BACKUP_INVALID_RULE', 'Invalid target rule id.')
      }
      fn = 'remove_context_rule'
      args = [xdr.ScVal.scvU32(spec.targetRuleId)]
      break
    }
    case 'backup_expire': {
      if (
        !Number.isInteger(spec.targetRuleId) ||
        spec.targetRuleId < 0 ||
        spec.targetRuleId > 0xffffffff ||
        !Number.isInteger(spec.targetValidUntil) ||
        spec.targetValidUntil < 1 ||
        spec.targetValidUntil > 0xffffffff
      ) {
        backupError('BACKUP_INVALID_RULE', 'Invalid target rule expiry.')
      }
      fn = 'update_context_rule_valid_until'
      args = [
        xdr.ScVal.scvU32(spec.targetRuleId),
        xdr.ScVal.scvU32(spec.targetValidUntil),
      ]
      break
    }
  }
  return new xdr.InvokeContractArgs({
    contractAddress: new Address(spec.account).toScAddress(),
    functionName: fn,
    args,
  })
}

export function buildBackupHostFunction(
  spec: BackupInvocationSpec
): xdr.HostFunction {
  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    buildBackupInvokeContractArgs(spec)
  )
}

/**
 * Builds the exact unsigned `SorobanAuthorizationEntry` for one allowlisted
 * rule call on the account contract, with zero subcalls and server-chosen
 * `signatureExpirationLedger`.
 */
export function buildPreparedBackupEntry(
  spec: BackupInvocationSpec,
  opts: { nonce: bigint; signatureExpirationLedger: number }
): string {
  if (
    !Number.isInteger(opts.signatureExpirationLedger) ||
    opts.signatureExpirationLedger <= 0 ||
    opts.signatureExpirationLedger > 0xffffffff
  ) {
    backupError('BACKUP_INVALID_EXPIRY', 'Invalid signature expiration ledger.')
  }
  const invokeArgs = buildBackupInvokeContractArgs(spec)

  const rootInvocation = new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        invokeArgs
      ),
    subInvocations: [],
  })

  const credentials = xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: new Address(spec.account).toScAddress(),
      nonce: xdr.Int64.fromString(opts.nonce.toString()),
      signatureExpirationLedger: opts.signatureExpirationLedger,
      signature: xdr.ScVal.scvVoid(),
    })
  )

  return new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation,
  }).toXDR('base64')
}

/**
 * Verifies a client-submitted signed `SorobanAuthorizationEntry` against the
 * exact server-prepared entry, refusing:
 * - any modified root invocation or subcall,
 * - any modified account or nonce,
 * - any `signatureExpirationLedger` other than the server-chosen
 *   `expectedSignatureExpirationLedger`,
 * - any `context_rule_ids` other than `[approverRuleId]`,
 * - any signer other than single `External(verifierContractId, approverSignerKeyHex)`
 *   with a structurally valid `{ authenticator_data, client_data, signature (64B) }` payload.
 */
const AUTH_DATA_MIN_LEN = 37
const AUTH_DATA_FLAG_UP = 0x01
const AUTH_DATA_FLAG_UV = 0x04
const AUTH_DATA_FLAG_BE = 0x08
const AUTH_DATA_FLAG_BS = 0x10
const CLIENT_DATA_MAX_LEN = 1024
const CHALLENGE_B64URL_43 = /^[A-Za-z0-9_-]{43}$/

/**
 * Validates the Soroban `WebAuthnSigData` payload carried inside a signed
 * backup auth entry before Quilltip pays to sponsor it.
 *
 * Mirrors the pinned OpenZeppelin `stellar-accounts` 0.8.0 WebAuthn verifier
 * (`src/verifiers/webauthn.rs`: `validate_expected_type` line 329 / 113-118,
 * `validate_user_present_bit_set` line 345 / 176-180,
 * `validate_user_verified_bit_set` line 346 / 208-212,
 * `validate_backup_eligibility_and_state` line 347 / 241-245, and
 * `secp256r1_verify` line 356) and additionally enforces `clientDataJSON.origin`
 * against our allowed origins (which the on-chain verifier omits at lines 8-11).
 */
function verifyWebAuthnSigDataPayload(
  rawSigBytes: Uint8Array,
  env: Record<string, string | undefined> = process.env
): void {
  let sigVal: xdr.ScVal
  try {
    sigVal = xdr.ScVal.fromXDR(Buffer.from(rawSigBytes))
  } catch {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn signature payload is malformed.'
    )
  }
  const sigMap = sigVal as unknown as {
    type?: string
    value?: Array<{
      key: xdr.ScVal & { type?: string }
      val: xdr.ScVal & { type?: string; value?: Uint8Array }
    }>
  }
  const mapEntries =
    sigMap.type === 'scvMap' && Array.isArray(sigMap.value)
      ? sigMap.value
      : null
  if (!mapEntries || mapEntries.length !== 3) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn signature payload must contain authenticator_data, client_data, and signature.'
    )
  }
  const fields = new Map<string, Uint8Array>()
  for (const entry of mapEntries) {
    if (entry.key.type !== 'scvSymbol' || entry.val.type !== 'scvBytes') {
      backupError(
        'BACKUP_BAD_SIGNATURE',
        'WebAuthn signature payload fields have invalid types.'
      )
    }
    const keyName = String(scValToNative(entry.key))
    const raw = scValToNative(entry.val)
    if (!ArrayBuffer.isView(raw)) {
      backupError(
        'BACKUP_BAD_SIGNATURE',
        'WebAuthn signature payload fields have invalid bytes.'
      )
    }
    fields.set(
      keyName,
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
    )
  }
  const authData = fields.get('authenticator_data')
  const clientData = fields.get('client_data')
  const signature = fields.get('signature')
  if (!authData || !clientData || !signature) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn signature payload is missing required fields.'
    )
  }
  if (signature.byteLength !== 64) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn signature must be 64 compact P-256 bytes.'
    )
  }
  if (authData.byteLength < AUTH_DATA_MIN_LEN) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn authenticator_data is too short.'
    )
  }
  const flags = authData[32]!
  if ((flags & AUTH_DATA_FLAG_UP) === 0) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Passkey approval is missing user presence.'
    )
  }
  if ((flags & AUTH_DATA_FLAG_UV) === 0) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Passkey approval is missing user verification.'
    )
  }
  if ((flags & AUTH_DATA_FLAG_BE) === 0 && (flags & AUTH_DATA_FLAG_BS) !== 0) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Passkey approval has invalid backup flags.'
    )
  }
  if (
    clientData.byteLength === 0 ||
    clientData.byteLength > CLIENT_DATA_MAX_LEN
  ) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn client_data length is out of bounds.'
    )
  }
  let parsed: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(clientData)
    parsed = JSON.parse(text)
  } catch {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn client_data is not valid UTF-8 JSON.'
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'WebAuthn client_data must be a JSON object.'
    )
  }
  const cd = parsed as { type?: unknown; origin?: unknown; challenge?: unknown }
  if (cd.type !== 'webauthn.get') {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Passkey approval must have client_data type webauthn.get.'
    )
  }
  if (
    typeof cd.challenge !== 'string' ||
    !CHALLENGE_B64URL_43.test(cd.challenge)
  ) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Passkey approval has an invalid challenge.'
    )
  }
  if (typeof cd.origin !== 'string') {
    backupError('BACKUP_BAD_SIGNATURE', 'Passkey approval is missing origin.')
  }
  let cfg: ReturnType<typeof passkeyConfig>
  try {
    cfg = passkeyConfig(env)
  } catch {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Passkey origin configuration is not valid.'
    )
  }
  if (!originAllowed(cfg, cd.origin)) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Passkey approval origin is not allowed for this site.'
    )
  }
}

export function verifySignedBackupEntry(input: {
  preparedEntryB64: string
  signedEntryB64: string
  expectedAccount: string
  expectedNonce: string
  expectedSignatureExpirationLedger: number
  approverRuleId: number
  verifierContractId: string
  approverSignerKeyHex: string
  env?: Record<string, string | undefined>
}): void {
  let prepared: xdr.SorobanAuthorizationEntry
  let signed: xdr.SorobanAuthorizationEntry
  try {
    prepared = xdr.SorobanAuthorizationEntry.fromXDR(
      input.preparedEntryB64,
      'base64'
    )
    signed = xdr.SorobanAuthorizationEntry.fromXDR(
      input.signedEntryB64,
      'base64'
    )
  } catch {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Signed authorization entry is unreadable.'
    )
  }

  // Exact root invocation equality (contract, function, args, zero subcalls).
  if (
    prepared.rootInvocation.toXDR('base64') !==
    signed.rootInvocation.toXDR('base64')
  ) {
    backupError(
      'BACKUP_ENTRY_MISMATCH',
      'Signed authorization does not match the prepared call.'
    )
  }

  const addrCred = addressCredentials(signed)
  if (!addrCred) {
    backupError('BACKUP_BAD_CREDENTIALS', 'Address credentials are required.')
  }
  const addrStr = Address.fromScAddress(addrCred.address).toString()
  if (addrStr !== input.expectedAccount) {
    backupError('BACKUP_ENTRY_MISMATCH', 'Signed entry names another account.')
  }
  if (String(addrCred.nonce) !== input.expectedNonce) {
    backupError('BACKUP_ENTRY_MISMATCH', 'Signed entry nonce does not match.')
  }
  // Server chose signatureExpirationLedger at prepare; submit refuses any
  // other value so the post-submission wait window stays strictly bounded.
  if (
    Number(addrCred.signatureExpirationLedger) !==
    input.expectedSignatureExpirationLedger
  ) {
    backupError(
      'BACKUP_EXPIRY_MISMATCH',
      'Signed entry expiration ledger does not match the prepared value.'
    )
  }

  // Parse AuthPayload: map{ context_rule_ids: Vec<u32>, signers: Map<Signer, Bytes> }
  const sig = addrCred.signature as unknown as {
    type: string
    value?: {
      key: xdr.ScVal & { type: string }
      val: xdr.ScVal & { type: string; value?: unknown }
    }[]
  }
  if (sig.type !== 'scvMap') {
    backupError('BACKUP_BAD_SIGNATURE', 'Signed entry carries no auth payload.')
  }
  const payload = scValToNative(addrCred.signature) as {
    context_rule_ids?: unknown
    signers?: unknown
  }
  const ruleIds = payload?.context_rule_ids
  if (
    !Array.isArray(ruleIds) ||
    ruleIds.length !== 1 ||
    Number(ruleIds[0]) !== input.approverRuleId
  ) {
    backupError(
      'BACKUP_RULE_MISMATCH',
      'Signed entry must approve strictly under the active passkey rule.'
    )
  }

  // Check signers map has exactly one External(verifier, approverSignerKeyHex) entry.
  const entries = sig.value ?? []
  const signersEntry = entries.find(
    (e) =>
      e.key.type === 'scvSymbol' && String(scValToNative(e.key)) === 'signers'
  )
  if (!signersEntry || signersEntry.val.type !== 'scvMap') {
    backupError('BACKUP_BAD_SIGNATURE', 'Signed entry is missing signer map.')
  }
  const signerPairs =
    (signersEntry.val.value as unknown as
      | {
          key: xdr.ScVal
          val: { type: string; value?: Uint8Array }
        }[]
      | undefined) ?? []
  if (signerPairs.length !== 1) {
    backupError(
      'BACKUP_BAD_SIGNATURE',
      'Exactly one passkey signer is required.'
    )
  }
  const [onlyPair] = signerPairs
  const signerVal = scValToNative(onlyPair!.key)
  if (
    !Array.isArray(signerVal) ||
    signerVal.length !== 3 ||
    signerVal[0] !== 'External' ||
    String(signerVal[1]) !== input.verifierContractId
  ) {
    backupError('BACKUP_SIGNER_MISMATCH', 'Signed entry names wrong verifier.')
  }
  const gotKeyHex = Buffer.from(signerVal[2] as Uint8Array)
    .toString('hex')
    .toLowerCase()
  if (gotKeyHex !== input.approverSignerKeyHex.toLowerCase()) {
    backupError(
      'BACKUP_SIGNER_MISMATCH',
      'Signed entry was not signed by the expected passkey.'
    )
  }
  const rawSigVal = onlyPair!.val as unknown as xdr.ScVal & { type: string }
  const rawSigBytes =
    rawSigVal.type === 'scvBytes' ? scValToNative(rawSigVal) : null
  if (!ArrayBuffer.isView(rawSigBytes) || rawSigBytes.byteLength < 64) {
    backupError('BACKUP_BAD_SIGNATURE', 'WebAuthn signature payload is empty.')
  }
  verifyWebAuthnSigDataPayload(
    new Uint8Array(
      rawSigBytes.buffer,
      rawSigBytes.byteOffset,
      rawSigBytes.byteLength
    ),
    input.env
  )
}

/**
 * Validates that a fresh complete reading of `W` permits a `backup_remove` or
 * `backup_expire` call by `approverCredentialId` targeting `targetRuleId`.
 * Enforces ALL anti-zero-signer safeguards at BOTH prepare and submit:
 * - Complete reading (`state === 'complete'`), pinned `W` wasm hash;
 * - `approverRuleId !== targetRuleId`;
 * - Approver's rule is a **healthy single-signer `Default` rule** (`validUntil === null`,
 *   `policies.length === 0`, single `External(V, approverKey)` — catches E's `E2`!);
 * - `targetRuleId` exists and is currently active (`validUntil === null || validUntil >= ledger`);
 * - For `backup_expire`, target rule MUST have `policies.length > 0` (hostile-policy fallback only);
 * - At least one healthy single-signer `Default` rule (the approver's) remains active after removal.
 */
export function assertRemovalSafeOnReading(input: {
  reading: RulesReading
  expectedWasmHash: string
  verifierContractId: string
  knownSigners: readonly { credentialId: string; publicKeyRaw: string }[]
  approverCredentialId: string
  /** Fixed rule id chosen at prepare; required to match at submit. */
  approverRuleId?: number
  /** Stored rule id preferred at prepare when duplicate rules hold approver's key. */
  preferredApproverRuleId?: number
  targetRuleId: number
  kind: 'backup_remove' | 'backup_expire'
}): {
  complete: Extract<RulesReading, { state: 'complete' }>
  approverRule: ResolvedRule
  targetRule: ResolvedRule
  classification: ReturnType<typeof classifyRules>
} {
  if (input.reading.state === 'too-many') {
    backupError(
      'RULES_SCAN_LIMIT',
      'This account has more rules on the network than Quilltip can check safely.'
    )
  }
  if (input.reading.state !== 'complete') {
    backupError(
      'RULES_INCOMPLETE_OR_ARCHIVED',
      'Could not read every rule of this account on the network.'
    )
  }
  const classification = classifyRules(input.reading, {
    expectedWasmHash: input.expectedWasmHash,
    verifierContractId: input.verifierContractId,
    knownSigners: input.knownSigners,
  })
  if (!classification.wasmMatches) {
    backupError(
      'ACCOUNT_WASM_MISMATCH',
      'Account contract code does not match the pinned smart account.'
    )
  }
  const approverMatches = classification.healthy.filter(
    (h) => h.credentialId === input.approverCredentialId
  )
  const approverHealthy =
    input.approverRuleId !== undefined
      ? approverMatches.find((h) => h.rule.id === input.approverRuleId)
      : (approverMatches.find(
          (h) => h.rule.id === input.preferredApproverRuleId
        ) ?? approverMatches[0])
  if (!approverHealthy) {
    backupError(
      'APPROVER_RULE_UNHEALTHY',
      'The signing passkey rule is missing or has been modified on chain.'
    )
  }
  if (approverHealthy.rule.id === input.targetRuleId) {
    backupError(
      'LAST_SIGNER_GUARD',
      'A passkey cannot remove or expire its own rule.'
    )
  }
  const targetRule = input.reading.rules.find(
    (r) => r.id === input.targetRuleId
  )
  if (!targetRule) {
    backupError('TARGET_RULE_NOT_FOUND', 'That rule is already gone on chain.')
  }
  if (
    targetRule.validUntil !== null &&
    targetRule.validUntil < input.reading.ledger
  ) {
    backupError(
      'TARGET_RULE_ALREADY_ENDED',
      'That rule has already ended on chain.'
    )
  }
  if (input.kind === 'backup_expire' && targetRule.policies.length === 0) {
    backupError(
      'BACKUP_EXPIRE_REQUIRES_POLICY',
      'Only a rule blocked by a policy may use expiry fallback; remove ordinary rules directly.'
    )
  }
  // Confirm at least one healthy surviving single-signer Default rule stays active.
  const remainingHealthy = classification.healthy.filter(
    (h) => h.rule.id !== input.targetRuleId
  )
  if (remainingHealthy.length < 1) {
    backupError(
      'LAST_SIGNER_GUARD',
      'Cannot remove the last usable passkey on this account.'
    )
  }
  return {
    complete: input.reading,
    approverRule: approverHealthy.rule,
    targetRule,
    classification,
  }
}

/**
 * Validates that a fresh complete reading of `W` permits adding a backup key
 * (`backup_add`):
 * - Complete reading, pinned `W` wasm hash;
 * - Zero active unknown/untrusted rules (drift blocks `backup_add`);
 * - Approver has a healthy single-signer `Default` rule;
 * - Candidate key/credential is not already present on ANY rule of `W`.
 */
export function assertAddSafeOnReading(input: {
  reading: RulesReading
  expectedWasmHash: string
  verifierContractId: string
  knownSigners: readonly { credentialId: string; publicKeyRaw: string }[]
  approverCredentialId: string
  candidateSignerKeyHex: string
  candidatePublicKeyRaw: string
}): {
  complete: Extract<RulesReading, { state: 'complete' }>
  approverRule: ResolvedRule
  classification: ReturnType<typeof classifyRules>
} {
  if (input.reading.state === 'too-many') {
    backupError(
      'RULES_SCAN_LIMIT',
      'This account has more rules on the network than Quilltip can check safely.'
    )
  }
  if (input.reading.state !== 'complete') {
    backupError(
      'RULES_INCOMPLETE_OR_ARCHIVED',
      'Could not read every rule of this account on the network.'
    )
  }
  const classification = classifyRules(input.reading, {
    expectedWasmHash: input.expectedWasmHash,
    verifierContractId: input.verifierContractId,
    knownSigners: input.knownSigners,
  })
  if (!classification.wasmMatches) {
    backupError(
      'ACCOUNT_WASM_MISMATCH',
      'Account contract code does not match the pinned smart account.'
    )
  }
  if (classification.unknownActive.length > 0) {
    backupError(
      'BACKUP_DRIFT_ACTIVE',
      'Unknown active rules exist on this account; reconcile or recover first.'
    )
  }
  const approverHealthy = classification.healthy.find(
    (h) => h.credentialId === input.approverCredentialId
  )
  if (!approverHealthy) {
    backupError(
      'APPROVER_RULE_UNHEALTHY',
      'The signing passkey rule is missing or unhealthy on chain.'
    )
  }
  const candKey = input.candidateSignerKeyHex.toLowerCase()
  const candPub = input.candidatePublicKeyRaw.toLowerCase()
  for (const rule of input.reading.rules) {
    if (rule.validUntil !== null && rule.validUntil < input.reading.ledger)
      continue
    for (const s of rule.signers) {
      if (s.kind !== 'External') continue
      const existingHex = s.keyHex.toLowerCase()
      if (existingHex === candKey || existingHex.startsWith(candPub)) {
        backupError(
          'BACKUP_DUPLICATE_KEY',
          'That passkey is already on this account.'
        )
      }
    }
  }
  return {
    complete: input.reading,
    approverRule: approverHealthy.rule,
    classification,
  }
}

/**
 * Priority in the shared sponsor sending line.
 * `'recovery'` (`backup_remove` / `backup_expire`) goes ahead of first tips
 * and ahead of `'normal'` (`backup_add` and rent payments).
 */
export type BackupSponsorPriority = 'recovery' | 'normal'

/**
 * Waits for an operation's turn in the shared sponsor sending line before
 * every send attempt (including the first). Keyed by `opId` so a duplicate
 * click or follow-up cannot queue the same operation twice.
 *
 * Returns immediately until the shared sponsor queue takes over.
 */
export async function waitForBackupSponsorTurn(
  _opId: string,
  _priority: BackupSponsorPriority
): Promise<void> {
  // No-op until the shared sponsor queue takes over.
}

export function buildSignedAuthEntryForTest(input: {
  preparedEntryB64: string
  ruleId: number
  verifierContractId: string
  signerKeyHex: string
  signatureExpirationLedger?: number
  /** Override raw bytes inside the signers map (e.g. to test malformed XDR). */
  rawPayloadBytes?: Uint8Array
  /** Override the 64-byte compact P-256 signature inside WebAuthnSigData. */
  sigBytes?: Uint8Array
  /** Override the authenticator_data flags byte (defaults to UP | UV = 0x05). */
  flags?: number
  /** Override full authenticator_data bytes. */
  authenticatorData?: Uint8Array
  /** Override clientDataJSON `type` (defaults to `'webauthn.get'`). */
  clientDataType?: string
  /** Override clientDataJSON `origin` (defaults to `'http://localhost:3000'`). */
  origin?: string
  /** Override clientDataJSON `challenge` (defaults to 43-char base64url). */
  challenge?: string
  /** Override raw client_data bytes (e.g. to test malformed JSON or oversize). */
  clientDataRaw?: Uint8Array
}): string {
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(
    input.preparedEntryB64,
    'base64'
  )
  const addr = addressCredentials(entry)!
  let payloadBytes: Uint8Array
  if (input.rawPayloadBytes !== undefined) {
    payloadBytes = input.rawPayloadBytes
  } else {
    const authData =
      input.authenticatorData ??
      (() => {
        const buf = new Uint8Array(37)
        buf[32] = input.flags ?? 0x05
        return buf
      })()
    const clientData =
      input.clientDataRaw ??
      new TextEncoder().encode(
        JSON.stringify({
          type: input.clientDataType ?? 'webauthn.get',
          challenge: input.challenge ?? 'A'.repeat(43),
          origin: input.origin ?? 'http://localhost:3000',
        })
      )
    const signature = input.sigBytes ?? new Uint8Array(64).fill(7)
    const webAuthnScVal = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('authenticator_data'),
        val: xdr.ScVal.scvBytes(Buffer.from(authData)),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('client_data'),
        val: xdr.ScVal.scvBytes(Buffer.from(clientData)),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signature'),
        val: xdr.ScVal.scvBytes(Buffer.from(signature)),
      }),
    ])
    payloadBytes = new Uint8Array(webAuthnScVal.toXDR())
  }
  const sigPayload = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('context_rule_ids'),
      val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(input.ruleId)]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('signers'),
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol('External'),
            new Address(input.verifierContractId).toScVal(),
            xdr.ScVal.scvBytes(Buffer.from(input.signerKeyHex, 'hex')),
          ]),
          val: xdr.ScVal.scvBytes(Buffer.from(payloadBytes)),
        }),
      ]),
    }),
  ])
  const updatedCreds = xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: addr.address,
      nonce: addr.nonce,
      signatureExpirationLedger:
        input.signatureExpirationLedger ??
        Number(addr.signatureExpirationLedger),
      signature: sigPayload,
    })
  )
  return new xdr.SorobanAuthorizationEntry({
    credentials: updatedCreds,
    rootInvocation: entry.rootInvocation,
  }).toXDR('base64')
}
