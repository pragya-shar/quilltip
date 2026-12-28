/**
 * Orchestration helpers for Step 1 public backup passkey endpoints
 * (`convex/passkeyBackupPublic.ts`).
 *
 * Parameterized by `BackupPublicChainDeps` so `convex/passkeyBackupPublic.ts`
 * calls live `internal.passkeyBackup.*` actions while tests exercise the exact
 * public auth, fresh-session, opaque-handle, WebAuthn, policy-fallback,
 * strict single-key verification, and error-scrubbing flows against real `convex-test` storage.
 */
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import { ConvexError } from 'convex/values'
import {
  groupBackupCode,
  type BackupActionContext,
  type BackupAnswer,
  type BackupClosedState,
  type BackupUnfinishedVariant,
} from '../../../lib/passkey/backupAnswers'
import type { Id } from '../../_generated/dataModel'
import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import {
  BACKUP_EXPIRE_AHEAD_LEDGERS,
  BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS,
} from './backupSponsor'
import {
  PasskeyConfigError,
  RP_NAME,
  originAllowed,
  passkeyConfig,
  rpIdFor,
} from './config'
import { classifyRules, signerKeyHexFor, type RulesReading } from './rules'
import {
  CHALLENGE_TTL_MS,
  COSE_ES256,
  PasskeyRefusal,
  WEBAUTHN_TIMEOUT_MS,
  checkAssertion,
  checkRegistration,
  newChallenge,
  parseResponse,
} from './webauthn'

const enc = new TextEncoder()
const PROVE_KEY_LABEL = 'quilltip passkey backup prove v1\n'
const CONFIRM_KEY_LABEL = 'quilltip passkey session confirm v1\n'
const ENROLLMENT_HANDLE_LABEL = 'quilltip passkey backup userHandle v1\n'
const NEUTRAL_ON_CHAIN_RULE_NAME = 'backup'

async function deriveEnrollmentUserHandle(challenge: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(ENROLLMENT_HANDLE_LABEL + challenge)
  )
  return isoBase64URL.fromBuffer(new Uint8Array(digest))
}

const INSPECT_PER_MIN = 12
const PREVIEW_PER_10_MIN = 12
const PREVIEW_CONT_PER_10_MIN = 60
const PREPARE_PER_10_MIN = 12
const PREPARE_CONT_PER_10_MIN = 60
const ADD_START_PER_10_MIN = 6
const ADD_START_PER_DAY = 20
const PROVE_PER_10_MIN = 4
const CONFIRM_PER_10_MIN = 6
const ONE_MINUTE_MS = 60_000
const TEN_MINUTES_MS = 10 * 60_000
const ONE_DAY_MS = 24 * 60 * 60_000

export type PublicRemovalReasonInput =
  | { kind: 'lost'; passkeyId: string }
  | { kind: 'replace'; passkeyId: string }
  | { kind: 'stray' }
  | { kind: 'continue' }

export type ChainReadResult = {
  reading: RulesReading
  verifierContractId: string
  expectedWasmHash: string
  sponsorBalanceStroops?: string
}

export type EstimateAddFeesResult =
  | {
      ok: true
      estimatedAddFeeStroops: string
      estimatedRentFeeStroops: string
      estimatedRemovalFeeStroops: string
      unsignedAddStroops: string
      unsignedRemoveStroops: string
      sponsorBalanceStroops: string
      removalProbeRuleId: number
    }
  | { ok: false; code: string; detail: string }

export type EstimateRemovalFeeResult =
  | {
      ok: true
      estimatedFeeStroops: string
      unsignedFeeStroops: string
      sponsorBalanceStroops: string
    }
  | { ok: false; code: string; detail: string }

export type SubmitBackupActionResult =
  | {
      ok: true
      txHash: string
      feeStroops: string
    }
  | {
      ok: false
      stage: string
      code: string
      detail?: string
      queued?: boolean
      txHash?: string
      feeStroops?: string
      estimatedFeeStroops?: string
    }

export type BackupPublicChainDeps = {
  readAccountRules(input: {
    account: string
    includeSponsorBalance?: boolean
  }): Promise<ChainReadResult>
  estimateAddFees(userId: Id<'users'>): Promise<EstimateAddFeesResult>
  estimateRemovalFee(input: {
    userId: Id<'users'>
    kind: 'backup_remove' | 'backup_expire'
    targetRuleId: number
    targetValidUntil?: number
  }): Promise<EstimateRemovalFeeResult>
  submitSignedAdd(input: {
    opId: Id<'passkeyBackupOps'>
    userId: Id<'users'>
    sessionId: Id<'authSessions'>
    account: string
    name: string
    signerKeyHex: string
    maxTime: number
    signedEntryB64: string
  }): Promise<SubmitBackupActionResult>
  submitSignedRemoval(input: {
    opId: Id<'passkeyBackupOps'>
    userId: Id<'users'>
    sessionId: Id<'authSessions'>
    account: string
    kind: 'backup_remove' | 'backup_expire'
    targetRuleId: number
    targetValidUntil?: number
    maxTime: number
    signedEntryB64: string
  }): Promise<SubmitBackupActionResult>
  reconcileDrift(userId: Id<'users'>): Promise<{ state: string }>
  scheduleRentRenewal(userId: Id<'users'>): Promise<void>
  recordConfirmation(input: {
    userId: Id<'users'>
    sessionId: Id<'authSessions'>
  }): Promise<void>
  logDetail(line: {
    source: string
    code: string
    detail: string
  }): Promise<void>
  now(): number
  randomNonce(): string
  env(): Record<string, string | undefined>
}

export function defaultChainDeps(ctx: ActionCtx): BackupPublicChainDeps {
  return {
    readAccountRules: (input) =>
      ctx.runAction(internal.passkeyBackup.readAccountRulesAction, input),
    estimateAddFees: (userId) =>
      ctx.runAction(internal.passkeyBackup.estimateBackupAddFees, { userId }),
    estimateRemovalFee: (input) =>
      ctx.runAction(internal.passkeyBackup.estimateBackupRemovalFee, input),
    submitSignedAdd: (input) =>
      ctx.runAction(internal.passkeyBackup.submitSignedBackupAdd, input),
    submitSignedRemoval: (input) =>
      ctx.runAction(internal.passkeyBackup.submitSignedBackupRemoval, input),
    reconcileDrift: (userId) =>
      ctx.runAction(internal.passkeyBackup.reconcileDriftAction, { userId }),
    scheduleRentRenewal: async (userId) => {
      await ctx.scheduler.runAfter(
        0,
        internal.passkeyBackup.renewAccountBackupRentIfDue,
        { userId }
      )
    },
    recordConfirmation: async (input) => {
      await ctx.runMutation(internal.confirm.recordConfirmation, input)
    },
    logDetail: async (line) => {
      await ctx.scheduler.runAfter(0, internal.sponsorStore.logDetail, line)
    },
    now: () => Date.now(),
    randomNonce: () => {
      const buf = new Uint8Array(8)
      crypto.getRandomValues(buf)
      buf[0] = buf[0]! & 0x7f
      let val = BigInt(0)
      for (const b of buf) val = (val << BigInt(8)) | BigInt(b)
      return (val === BigInt(0) ? BigInt(1) : val).toString()
    },
    env: () => process.env,
  }
}

/**
 * Strict surviving-key check: returns `'only_stay_key'` ONLY when a fresh `complete`
 * reading in this same answer proves `wasmMatches` and every non-ended rule
 * has 1 signer, `External`, the pinned verifier, the staying 65-byte public
 * key, and NO policy. Returns `'other_rule_active'` if the reading was
 * complete and any rule differs, or `'chain_unreadable'` if the chain could
 * not be read completely.
 */
export function unfinishedVariantFromReading(
  reading: RulesReading | null,
  opts: {
    expectedWasmHash: string
    verifierContractId: string
    stayingPublicKeyRaw: string
  }
): BackupUnfinishedVariant {
  if (!reading || reading.state !== 'complete') return 'chain_unreadable'
  if (reading.wasm.toLowerCase() !== opts.expectedWasmHash.toLowerCase()) {
    return 'other_rule_active'
  }
  const stayPub65 = opts.stayingPublicKeyRaw.toLowerCase().slice(0, 130)
  if (stayPub65.length !== 130) return 'other_rule_active'
  const active = reading.rules.filter(
    (r) => r.validUntil === null || r.validUntil >= reading.ledger
  )
  if (active.length === 0) return 'other_rule_active'
  const onlyStayKey = active.every(
    (r) =>
      r.policies.length === 0 &&
      r.signers.length === 1 &&
      r.signers[0]?.kind === 'External' &&
      r.signers[0].verifier === opts.verifierContractId &&
      r.signers[0].keyHex.slice(0, 130).toLowerCase() === stayPub65
  )
  return onlyStayKey ? 'only_stay_key' : 'other_rule_active'
}

export function extractErrorCode(error: unknown): {
  code: string | null
  detail: string
} {
  if (error instanceof PasskeyRefusal) {
    return { code: error.code, detail: error.message }
  }
  if (error instanceof ConvexError) {
    if (typeof error.data === 'string') {
      return { code: error.data, detail: error.data }
    }
    if (error.data && typeof error.data === 'object' && 'code' in error.data) {
      const code = String((error.data as { code: unknown }).code)
      const msg =
        'message' in error.data
          ? String((error.data as { message: unknown }).message)
          : code
      return { code, detail: msg }
    }
  }
  const detail = error instanceof Error ? error.message : String(error)
  return { code: null, detail: detail.slice(0, 500) }
}

type CallerContextOk = {
  ok: true
  userId: Id<'users'>
  sessionId: Id<'authSessions'>
  parentId: Id<'passkeyCredentials'>
  account: string
  network: string
  wasmHash: string
  addEnabled: boolean
  surfaceOpen: boolean
  freshSession: boolean
  latestConfirmationAt: number | null
  approver: {
    credentialId: string
    publicKey: string
    publicKeyRaw: string
    userHandle: string
    ruleId: number
    proven: boolean
    counter: number
  }
  unprovenTarget: {
    credentialId: string
    publicKey: string
    publicKeyRaw: string
    userHandle: string
    counter: number
    ruleId: number
  } | null
  passkeys: Array<{
    id: string
    credentialId: string
    publicKeyRaw: string
    ruleId: number
    here: boolean
    tested: boolean
    addedAt: number
  }>
  allPasskeyHandles: Array<{
    id: string
    credentialId: string
    publicKeyRaw: string
  }>
  excludeCredentialIds: string[]
  guard: {
    intakeState: 'open' | 'closed_recovery' | 'closed_drift'
    landedRemovalsInRecovery: number
    closedByRecoveryId?: string
    recoveryTargetRuleIds?: number[]
    recoveryDeferredRuleIds?: number[]
    recoveryReason?:
      | { kind: 'lost'; lostCredentialId: string }
      | { kind: 'stray' }
      | { kind: 'replace'; replaceCredentialId: string }
  } | null
  closed: BackupClosedState | null
  hasInFlightOp: boolean
  canTakeOverStray: boolean
}

type CallerContextResult =
  | CallerContextOk
  | {
      ok: false
      code: 'BACKUP_NO_ACCOUNT' | 'SESSION_RETIRED' | 'BACKUP_SIGNER_RETIRED'
    }

async function loadCaller(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  now: number
): Promise<CallerContextResult | { ok: false; code: 'NOT_SIGNED_IN' }> {
  if (!identity) return { ok: false, code: 'NOT_SIGNED_IN' }
  return (await ctx.runQuery(
    internal.passkeyBackupStore.readPublicCallerContext,
    {
      userId: identity.userId,
      sessionId: identity.sessionId,
      now,
    }
  )) as CallerContextResult
}

function resolveRemovalReason(
  caller: CallerContextOk,
  input: PublicRemovalReasonInput
):
  | {
      ok: true
      reason:
        | { kind: 'lost'; lostCredentialId: string }
        | { kind: 'replace'; replaceCredentialId: string }
        | { kind: 'stray' }
      context: BackupActionContext
    }
  | { ok: false; code: string } {
  if (input.kind === 'stray') {
    return { ok: true, reason: { kind: 'stray' }, context: 'stray' }
  }
  if (input.kind === 'continue') {
    if (
      caller.guard?.intakeState === 'closed_recovery' &&
      caller.guard.recoveryReason
    ) {
      return {
        ok: true,
        reason: caller.guard.recoveryReason,
        context: caller.guard.recoveryReason.kind,
      }
    }
    if (
      caller.guard?.intakeState === 'closed_drift' ||
      caller.guard?.intakeState === 'closed_recovery'
    ) {
      return { ok: true, reason: { kind: 'stray' }, context: 'stray' }
    }
    return { ok: false, code: 'BACKUP_NOTHING_TO_REMOVE' }
  }
  const found =
    caller.passkeys.find((p) => p.id === input.passkeyId) ??
    caller.allPasskeyHandles.find((p) => p.id === input.passkeyId)
  if (!found) {
    return {
      ok: false,
      code:
        input.kind === 'lost'
          ? 'BACKUP_UNKNOWN_LOST_KEY'
          : 'BACKUP_REPLACE_REQUIRES_KNOWN_KEY',
    }
  }
  if (input.kind === 'lost') {
    return {
      ok: true,
      reason: { kind: 'lost', lostCredentialId: found.credentialId },
      context: 'lost',
    }
  }
  return {
    ok: true,
    reason: { kind: 'replace', replaceCredentialId: found.credentialId },
    context: 'replace',
  }
}

async function mapFailure(
  deps: BackupPublicChainDeps,
  source: string,
  error: unknown,
  opts: Parameters<typeof groupBackupCode>[1] = {}
): Promise<BackupAnswer | null> {
  const { code, detail } = extractErrorCode(error)
  await deps.logDetail({
    source,
    code: code ?? 'unclassified',
    detail,
  })
  return code ? groupBackupCode(code, opts) : null
}

// ---------------------------------------------------------------------------
// Dedicated HMAC proof token for testing an added_unproven passkey
// ---------------------------------------------------------------------------

type ProvePayload = {
  v: 1
  p: 'backupProve'
  u: string
  s: string
  c: string
  o: string
  r: string
  e: number
  n: string
}

async function proveMacKey(
  env: Record<string, string | undefined>
): Promise<CryptoKey> {
  const secret = env.JWT_PRIVATE_KEY
  if (!secret) throw new PasskeyConfigError('JWT_PRIVATE_KEY is not set.')
  const raw = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(PROVE_KEY_LABEL + secret)
  )
  return crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

async function proveChallengeOf(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(token))
  return isoBase64URL.fromBuffer(new Uint8Array(digest))
}

export async function issueProveToken(
  env: Record<string, string | undefined>,
  input: {
    userId: string
    sessionId: string
    credentialId: string
    origin: string
    rpId: string
    now: number
  }
): Promise<{ token: string; challenge: string; expiresAt: number }> {
  const nonce = new Uint8Array(16)
  crypto.getRandomValues(nonce)
  const payload: ProvePayload = {
    v: 1,
    p: 'backupProve',
    u: input.userId,
    s: input.sessionId,
    c: input.credentialId,
    o: input.origin,
    r: input.rpId,
    e: input.now + CHALLENGE_TTL_MS,
    n: isoBase64URL.fromBuffer(nonce),
  }
  const body = isoBase64URL.fromUTF8String(JSON.stringify(payload))
  const mac = await crypto.subtle.sign(
    'HMAC',
    await proveMacKey(env),
    enc.encode(body)
  )
  const token = `${body}.${isoBase64URL.fromBuffer(new Uint8Array(mac))}`
  return {
    token,
    challenge: await proveChallengeOf(token),
    expiresAt: payload.e,
  }
}

export async function openProveToken(
  env: Record<string, string | undefined>,
  token: string,
  expected: {
    userId: string
    sessionId: string
    credentialId: string
    now: number
  }
): Promise<{
  origin: string
  rpId: string
  challenge: string
  expiresAt: number
}> {
  const fail = () =>
    new PasskeyRefusal('BACKUP_PROOF_INVALID', 'Proof challenge is not valid.')
  const parts = token.split('.')
  if (
    parts.length !== 2 ||
    !isoBase64URL.isBase64URL(parts[0]!) ||
    !isoBase64URL.isBase64URL(parts[1]!) ||
    token.length > 2600
  ) {
    throw fail()
  }
  const [body, mac] = parts as [string, string]
  const ok = await crypto.subtle.verify(
    'HMAC',
    await proveMacKey(env),
    isoBase64URL.toBuffer(mac),
    enc.encode(body)
  )
  if (!ok) throw fail()
  let payload: ProvePayload
  try {
    payload = JSON.parse(isoBase64URL.toUTF8String(body)) as ProvePayload
  } catch {
    throw fail()
  }
  if (
    payload.v !== 1 ||
    payload.p !== 'backupProve' ||
    payload.u !== expected.userId ||
    payload.s !== expected.sessionId ||
    payload.c !== expected.credentialId ||
    typeof payload.o !== 'string' ||
    typeof payload.r !== 'string' ||
    !Number.isFinite(payload.e)
  ) {
    throw fail()
  }
  if (expected.now >= payload.e) {
    throw new PasskeyRefusal('BACKUP_OP_EXPIRED', 'Proof challenge expired.')
  }
  return {
    origin: payload.o,
    rpId: payload.r,
    challenge: await proveChallengeOf(token),
    expiresAt: payload.e,
  }
}

// ---------------------------------------------------------------------------
// 1. Inspect & reconcile (called when sheet opens on a closed account or refresh)
// ---------------------------------------------------------------------------

export async function runInspectAccount(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      reconciled: boolean
      onlyStayKeyVerified: boolean
      hasUnknownActive: boolean
      canTakeOverStray: boolean
      answer: BackupAnswer | null
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return { ok: false, answer: groupBackupCode(caller.code) }
  }
  if (!caller.surfaceOpen) {
    return { ok: false, answer: groupBackupCode('BACKUP_OFF') }
  }
  const allowed = await ctx.runMutation(
    internal.passkeyBackupStore.consumeBackupPublicLimit,
    {
      key: `backup-inspect:${caller.userId}`,
      max: INSPECT_PER_MIN,
      windowMs: ONE_MINUTE_MS,
      now,
    }
  )
  if (!allowed) {
    return {
      ok: false,
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    }
  }

  let reconciled = false
  let driftState: string | null = null
  if (caller.closed !== null) {
    try {
      const rec = await deps.reconcileDrift(caller.userId)
      driftState = rec.state
      reconciled = rec.state === 'drift_reopened'
    } catch (error) {
      await deps.logDetail({
        source: 'passkeyBackupPublic.inspectAccount',
        code: extractErrorCode(error).code ?? 'reconcile_failed',
        detail: extractErrorCode(error).detail,
      })
    }
  }

  const freshCaller = await loadCaller(ctx, identity, deps.now())
  if (!freshCaller.ok) {
    return { ok: false, answer: groupBackupCode(freshCaller.code) }
  }

  let chainRead: ChainReadResult | null = null
  try {
    chainRead = await deps.readAccountRules({ account: freshCaller.account })
  } catch (error) {
    await deps.logDetail({
      source: 'passkeyBackupPublic.inspectAccount',
      code: extractErrorCode(error).code ?? 'read_rules_failed',
      detail: extractErrorCode(error).detail,
    })
  }

  const expectedWasm = freshCaller.wasmHash || chainRead?.expectedWasmHash || ''
  const variant = chainRead
    ? unfinishedVariantFromReading(chainRead.reading, {
        expectedWasmHash: expectedWasm,
        verifierContractId: chainRead.verifierContractId,
        stayingPublicKeyRaw: freshCaller.approver.publicKeyRaw,
      })
    : 'chain_unreadable'
  const onlyStayKeyVerified = variant === 'only_stay_key'

  let hasUnknownActive = false
  if (chainRead && chainRead.reading.state === 'complete') {
    const cls = classifyRules(chainRead.reading, {
      expectedWasmHash: expectedWasm,
      verifierContractId: chainRead.verifierContractId,
      knownSigners: freshCaller.passkeys.map((p) => ({
        credentialId: p.credentialId,
        publicKeyRaw: p.publicKeyRaw,
      })),
    })
    hasUnknownActive = cls.unknownActive.length > 0
  }

  // Quietly trigger background 90-day rent renewal when healthy with a backup.
  if (
    freshCaller.closed === null &&
    freshCaller.passkeys.length >= 2 &&
    chainRead?.reading.state === 'complete'
  ) {
    await deps.scheduleRentRenewal(freshCaller.userId).catch(() => undefined)
  }

  if (chainRead?.reading.state === 'too-many') {
    return {
      ok: true,
      reconciled,
      onlyStayKeyVerified: false,
      hasUnknownActive,
      canTakeOverStray: freshCaller.canTakeOverStray,
      answer: { kind: 'cannot_here', reason: 'too_many_rules' },
    }
  }
  if (reconciled || driftState === 'drift_reopened') {
    return {
      ok: true,
      reconciled: true,
      onlyStayKeyVerified,
      hasUnknownActive,
      canTakeOverStray: false,
      answer: { kind: 'done', action: 'remove', onlyStayKeyVerified },
    }
  }
  if (freshCaller.hasInFlightOp) {
    return {
      ok: true,
      reconciled,
      onlyStayKeyVerified,
      hasUnknownActive,
      canTakeOverStray: freshCaller.canTakeOverStray,
      answer: { kind: 'waiting' },
    }
  }
  if (freshCaller.closed) {
    return {
      ok: true,
      reconciled,
      onlyStayKeyVerified,
      hasUnknownActive,
      canTakeOverStray: freshCaller.canTakeOverStray,
      answer:
        freshCaller.closed.mode === 'wait' &&
        freshCaller.closed.cause === 'removal'
          ? { kind: 'waiting' }
          : {
              kind: 'unfinished_removal',
              variant,
              costReason: false,
              cause: freshCaller.closed.cause,
              mode: freshCaller.closed.mode,
            },
    }
  }
  return {
    ok: true,
    reconciled,
    onlyStayKeyVerified,
    hasUnknownActive,
    canTakeOverStray: false,
    answer: null,
  }
}

// ---------------------------------------------------------------------------
// 2. Journey 1A: Add a backup passkey (signed-in flow, no /you/pair in Step 1)
// ---------------------------------------------------------------------------

export async function runStartAddBackup(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  origin: string,
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      enrollmentId: Id<'passkeyBackupEnrollments'>
      expiresAt: number
      options: {
        challenge: string
        rp: { name: string; id: string }
        user: { id: string; name: string; displayName: string }
        pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>
        timeout: number
        attestation: 'none'
        authenticatorSelection: {
          residentKey: 'required'
          userVerification: 'required'
        }
        excludeCredentials: Array<{ id: string; type: 'public-key' }>
      }
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return {
      ok: false,
      answer: groupBackupCode(caller.code, { context: 'add' }),
    }
  }
  if (!caller.addEnabled) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  // Stale sign-in (> 10 min) gets its own distinct fresh_required answer,
  // never conflated with SESSION_RETIRED. Checked at add start only.
  if (!caller.freshSession) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_FRESH_SIGN_IN_REQUIRED', {
        context: 'add',
      }),
    }
  }
  if (caller.closed !== null) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_DRIFT_ACTIVE', { context: 'add' }),
    }
  }
  if (caller.passkeys.length >= 2) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_MAX_KEYS_REACHED', { context: 'add' }),
    }
  }

  let rpId: string
  try {
    const cfg = passkeyConfig(deps.env())
    if (!originAllowed(cfg, origin)) {
      await deps.logDetail({
        source: 'passkeyBackupPublic.startAddBackup',
        code: 'ORIGIN_NOT_ALLOWED',
        detail: `Disallowed origin: ${origin}`,
      })
      return { ok: false, answer: groupBackupCode('BACKUP_INVALID_ACCOUNT') }
    }
    rpId = rpIdFor(cfg, origin)
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.startAddBackup',
        error,
        { context: 'add' }
      ),
    }
  }

  const [burstOk, dayOk] = await Promise.all([
    ctx.runMutation(internal.passkeyBackupStore.consumeBackupPublicLimit, {
      key: `backup-add-start-10m:${caller.userId}`,
      max: ADD_START_PER_10_MIN,
      windowMs: TEN_MINUTES_MS,
      now,
    }),
    ctx.runMutation(internal.passkeyBackupStore.consumeBackupPublicLimit, {
      key: `backup-add-start-day:${caller.userId}`,
      max: ADD_START_PER_DAY,
      windowMs: ONE_DAY_MS,
      now,
    }),
  ])
  if (!burstOk || !dayOk) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_RATE_LIMITED', { context: 'add' }),
    }
  }

  let est: EstimateAddFeesResult
  try {
    est = await deps.estimateAddFees(caller.userId)
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.startAddBackup',
        error,
        { context: 'add' }
      ),
    }
  }
  if (!est.ok) {
    await deps.logDetail({
      source: 'passkeyBackupPublic.startAddBackup',
      code: est.code,
      detail: est.detail,
    })
    return {
      ok: false,
      answer: groupBackupCode(est.code, { context: 'add' }),
    }
  }

  await ctx.runMutation(internal.passkeyBackupStore.cancelBackupEnrollment, {
    userId: caller.userId,
    now,
  })

  const challenge = newChallenge()
  const userHandle = await deriveEnrollmentUserHandle(challenge)
  try {
    const begun = await ctx.runMutation(
      internal.passkeyBackupStore.beginEnrollment,
      {
        userId: caller.userId,
        sessionId: caller.sessionId,
        challenge,
        origin,
        rpId,
        estimatedAddFeeStroops: est.estimatedAddFeeStroops,
        estimatedRentFeeStroops: est.estimatedRentFeeStroops,
        estimatedRemovalFeeStroops: est.estimatedRemovalFeeStroops,
        sponsorBalanceStroops: est.sponsorBalanceStroops,
        now,
      }
    )
    return {
      ok: true,
      enrollmentId: begun.enrollmentId,
      expiresAt: now + TEN_MINUTES_MS,
      options: {
        challenge,
        rp: { name: RP_NAME, id: rpId },
        user: {
          id: userHandle,
          name: 'Quilltip backup passkey',
          displayName: 'Quilltip backup passkey',
        },
        pubKeyCredParams: [{ type: 'public-key', alg: COSE_ES256 }],
        timeout: WEBAUTHN_TIMEOUT_MS,
        attestation: 'none',
        authenticatorSelection: {
          residentKey: 'required',
          userVerification: 'required',
        },
        excludeCredentials: caller.excludeCredentialIds.map((id) => ({
          id,
          type: 'public-key' as const,
        })),
      },
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.startAddBackup',
        error,
        { context: 'add' }
      ),
    }
  }
}

export async function runSubmitAddCandidate(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  input: {
    enrollmentId: Id<'passkeyBackupEnrollments'>
    responseJson: string
  },
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      proofChallenge: string
      rpId: string
      credentialId: string
      timeout: number
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  // Live initiator session only (does NOT re-reject on the 10-min sign-in age).
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return {
      ok: false,
      answer: groupBackupCode(caller.code, { context: 'add' }),
    }
  }
  if (!caller.addEnabled) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  const enrollment = await ctx.runQuery(
    internal.passkeyBackupStore.readEnrollmentForSession,
    {
      enrollmentId: input.enrollmentId,
      userId: caller.userId,
      sessionId: caller.sessionId,
    }
  )
  if (!enrollment || enrollment.stage !== 'awaiting_candidate') {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_ENROLLMENT_INVALID', { context: 'add' }),
    }
  }
  if (now >= enrollment.expiresAt) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_ENROLLMENT_EXPIRED', { context: 'add' }),
    }
  }

  try {
    const response = parseResponse<RegistrationResponseJSON>(input.responseJson)
    const verified = await checkRegistration(response, {
      challenge: enrollment.challenge,
      origin: enrollment.origin,
      rpId: enrollment.rpId,
    })
    const proofChallenge = newChallenge()
    const userHandle = await deriveEnrollmentUserHandle(enrollment.challenge)
    const issued = await ctx.runMutation(
      internal.passkeyBackupStore.submitCandidateAndIssueProof,
      {
        enrollmentId: enrollment._id,
        candidate: {
          credentialId: verified.credentialId,
          publicKey: verified.publicKey,
          publicKeyRaw: verified.publicKeyRaw,
          userHandle,
          label: NEUTRAL_ON_CHAIN_RULE_NAME,
          counter: verified.counter,
          backupEligible: verified.backupEligible,
          backedUp: verified.backedUp,
          aaguid: verified.aaguid,
          ...(verified.transports ? { transports: verified.transports } : {}),
        },
        proofChallenge,
        now,
      }
    )
    return {
      ok: true,
      proofChallenge: issued.proofChallenge,
      rpId: enrollment.rpId,
      credentialId: verified.credentialId,
      timeout: WEBAUTHN_TIMEOUT_MS,
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.submitAddCandidate',
        error,
        { context: 'add' }
      ),
    }
  }
}

export async function runCompleteAddProofAndPrepare(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  input: {
    enrollmentId: Id<'passkeyBackupEnrollments'>
    responseJson?: string
  },
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      opId: Id<'passkeyBackupOps'>
      account: string
      network: string
      verifierContractId: string
      approverRuleId: number
      approverCredentialId: string
      approverPublicKey: string
      preparedEntryB64: string
      preparedLedger: number
      signatureExpirationLedger: number
      maxTime: number
      targetName: string
      targetSignerKeyHex: string
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  // Live initiator session is enough here (no 10-min sign-in age check)
  // because K1 is about to perform a live UV=required passkey approval.
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return {
      ok: false,
      answer: groupBackupCode(caller.code, { context: 'add' }),
    }
  }
  if (!caller.addEnabled) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  const enrollment = await ctx.runQuery(
    internal.passkeyBackupStore.readEnrollmentForSession,
    {
      enrollmentId: input.enrollmentId,
      userId: caller.userId,
      sessionId: caller.sessionId,
    }
  )
  if (
    !enrollment ||
    !enrollment.candidate ||
    (enrollment.stage !== 'awaiting_proof' && enrollment.stage !== 'verified')
  ) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_ENROLLMENT_INVALID', { context: 'add' }),
    }
  }
  if (now >= enrollment.expiresAt) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_ENROLLMENT_EXPIRED', { context: 'add' }),
    }
  }

  try {
    if (enrollment.stage === 'awaiting_proof') {
      if (!enrollment.proofChallenge || !input.responseJson) {
        return {
          ok: false,
          answer: groupBackupCode('BACKUP_PROOF_INVALID', { context: 'add' }),
        }
      }
      const response = parseResponse<AuthenticationResponseJSON>(
        input.responseJson
      )
      await checkAssertion(
        response,
        {
          challenge: enrollment.proofChallenge,
          origin: enrollment.origin,
          rpId: enrollment.rpId,
        },
        {
          credentialId: enrollment.candidate.credentialId,
          publicKey: enrollment.candidate.publicKey,
          counter: enrollment.candidate.counter,
          userHandle: enrollment.candidate.userHandle,
        }
      )
      await ctx.runMutation(
        internal.passkeyBackupStore.completeCandidateProof,
        {
          enrollmentId: enrollment._id,
          proofChallenge: enrollment.proofChallenge,
          credentialId: enrollment.candidate.credentialId,
          now,
        }
      )
    }

    const [chainRead, est] = await Promise.all([
      deps.readAccountRules({ account: caller.account }),
      deps.estimateAddFees(caller.userId),
    ])
    if (!est.ok) {
      await deps.logDetail({
        source: 'passkeyBackupPublic.completeAddProofAndPrepare',
        code: est.code,
        detail: est.detail,
      })
      return {
        ok: false,
        answer: groupBackupCode(est.code, { context: 'add' }),
      }
    }

    const prepared = await ctx.runMutation(
      internal.passkeyBackupStore.prepareBackupAdd,
      {
        userId: caller.userId,
        sessionId: caller.sessionId,
        enrollmentId: enrollment._id,
        verifierContractId: chainRead.verifierContractId,
        expectedWasmHash: chainRead.expectedWasmHash,
        nonce: deps.randomNonce(),
        reading: chainRead.reading,
        estimatedFeeStroops: est.estimatedAddFeeStroops,
        estimatedRentFeeStroops: est.estimatedRentFeeStroops,
        estimatedRemovalFeeStroops: est.estimatedRemovalFeeStroops,
        sponsorBalanceStroops: est.sponsorBalanceStroops,
        now,
      }
    )

    const targetSignerKeyHex = signerKeyHexFor(
      enrollment.candidate.publicKeyRaw,
      enrollment.candidate.credentialId
    )
    if (!targetSignerKeyHex) {
      return {
        ok: false,
        answer: groupBackupCode('BACKUP_INVALID_PUBLIC_KEY', {
          context: 'add',
        }),
      }
    }

    const preparedLedger =
      chainRead.reading.state === 'complete'
        ? chainRead.reading.ledger
        : prepared.signatureExpirationLedger - 60

    return {
      ok: true,
      opId: prepared.opId,
      account: prepared.account,
      network: caller.network,
      verifierContractId: chainRead.verifierContractId,
      approverRuleId: prepared.approverRuleId,
      approverCredentialId: caller.approver.credentialId,
      approverPublicKey: caller.approver.publicKeyRaw,
      preparedEntryB64: prepared.preparedEntryB64,
      preparedLedger,
      signatureExpirationLedger: prepared.signatureExpirationLedger,
      maxTime: prepared.maxTime,
      targetName: enrollment.candidate.label,
      targetSignerKeyHex,
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.completeAddProofAndPrepare',
        error,
        { context: 'add' }
      ),
    }
  }
}

export async function runSubmitAdd(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  input: { opId: Id<'passkeyBackupOps'>; signedEntryB64: string },
  deps: BackupPublicChainDeps
): Promise<{ ok: boolean; answer: BackupAnswer | null; txHash?: string }> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return {
      ok: false,
      answer: groupBackupCode(caller.code, { context: 'add' }),
    }
  }
  if (!caller.addEnabled) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  const op = await ctx.runQuery(internal.passkeyBackupStore.readOpForSession, {
    opId: input.opId,
    userId: caller.userId,
    sessionId: caller.sessionId,
  })
  if (!op || op.kind !== 'backup_add' || !op.addCandidate) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_BAD_STATE', { context: 'add' }),
    }
  }
  const signerKeyHex = signerKeyHexFor(
    op.addCandidate.publicKeyRaw,
    op.addCandidate.credentialId
  )
  if (!signerKeyHex) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_INVALID_PUBLIC_KEY', { context: 'add' }),
    }
  }
  try {
    const res = await deps.submitSignedAdd({
      opId: op._id,
      userId: caller.userId,
      sessionId: caller.sessionId,
      account: op.account,
      name: op.addCandidate.label,
      signerKeyHex,
      maxTime: op.maxTime,
      signedEntryB64: input.signedEntryB64,
    })
    if (res.ok) {
      return {
        ok: true,
        txHash: res.txHash,
        answer: { kind: 'done', action: 'add', onlyStayKeyVerified: false },
      }
    }
    if (res.stage === 'pending') {
      return {
        ok: true,
        ...(res.txHash ? { txHash: res.txHash } : {}),
        answer: { kind: 'waiting' },
      }
    }
    await deps.logDetail({
      source: 'passkeyBackupPublic.submitAdd',
      code: res.code,
      detail: res.detail ?? res.code,
    })
    return {
      ok: false,
      answer: groupBackupCode(res.code, { context: 'add' }),
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(deps, 'passkeyBackupPublic.submitAdd', error, {
        context: 'add',
      }),
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Journey 2: Lost phone / replace / stray / take-over
// ---------------------------------------------------------------------------

export async function runPreviewRemoval(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  reasonInput: PublicRemovalReasonInput,
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      recoveryId: string
      answer: Extract<BackupAnswer, { kind: 'next_step' }>
      targetCount: number
      isTakeover: boolean
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return { ok: false, answer: groupBackupCode(caller.code) }
  }
  if (!caller.surfaceOpen) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', {
        context: reasonInput.kind === 'continue' ? 'stray' : reasonInput.kind,
      }),
    }
  }
  const resolved = resolveRemovalReason(caller, reasonInput)
  if (!resolved.ok) {
    return {
      ok: false,
      answer: groupBackupCode(resolved.code, {
        context: reasonInput.kind === 'continue' ? 'stray' : reasonInput.kind,
      }),
    }
  }
  const isContinuation = Boolean(
    caller.guard?.intakeState === 'closed_recovery' &&
    caller.guard.landedRemovalsInRecovery > 0 &&
    !(
      caller.guard.recoveryReason?.kind === 'stray' &&
      resolved.reason.kind === 'lost'
    )
  )
  const previewAllowed = await ctx.runMutation(
    internal.passkeyBackupStore.consumeBackupPublicLimit,
    {
      key: `${isContinuation ? 'backup-preview-cont' : 'backup-preview'}:${caller.userId}`,
      max: isContinuation ? PREVIEW_CONT_PER_10_MIN : PREVIEW_PER_10_MIN,
      windowMs: TEN_MINUTES_MS,
      now,
    }
  )
  if (!previewAllowed) {
    return {
      ok: false,
      answer:
        caller.closed !== null
          ? {
              kind: 'unfinished_removal',
              variant: 'chain_unreadable',
              costReason: false,
              cause: caller.closed.cause,
              mode: caller.closed.mode,
            }
          : {
              kind: 'retry_later',
              context: resolved.context,
              lostStillWorks: resolved.context === 'lost',
            },
    }
  }

  let chainRead: ChainReadResult
  try {
    chainRead = await deps.readAccountRules({ account: caller.account })
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.previewRemoval',
        error,
        {
          context: resolved.context,
          accountClosed: caller.closed !== null,
          closedCause: caller.closed?.cause,
          closedMode: caller.closed?.mode,
        }
      ),
    }
  }

  const expectedWasm = caller.wasmHash || chainRead.expectedWasmHash
  const variant = unfinishedVariantFromReading(chainRead.reading, {
    expectedWasmHash: expectedWasm,
    verifierContractId: chainRead.verifierContractId,
    stayingPublicKeyRaw: caller.approver.publicKeyRaw,
  })

  try {
    const plan = await ctx.runQuery(
      internal.passkeyBackupStore.planRemovalPreview,
      {
        userId: caller.userId,
        sessionId: caller.sessionId,
        reason: resolved.reason,
        verifierContractId: chainRead.verifierContractId,
        expectedWasmHash: chainRead.expectedWasmHash,
        reading: chainRead.reading,
        now,
      }
    )

    if (plan.totalToday <= plan.doneCount) {
      return {
        ok: false,
        answer: groupBackupCode('BACKUP_POOL_EXHAUSTED', {
          context: resolved.context,
          accountClosed: caller.closed !== null,
          closedCause: caller.closed?.cause,
          closedMode: caller.closed?.mode,
          unfinishedVariant: variant,
        }),
      }
    }

    // Probe unsigned removal simulation if the next rule has a policy so the
    // preview accurately indicates whether the next step sets a short end date.
    let nextUsesEndDate = false
    if (plan.nextHasPolicy) {
      const probe = await deps
        .estimateRemovalFee({
          userId: caller.userId,
          kind: 'backup_remove',
          targetRuleId: plan.nextTargetRuleId,
        })
        .catch(() => null)
      if (probe && !probe.ok && probe.code === 'BACKUP_SIM_FAILED') {
        nextUsesEndDate = true
      }
    }

    return {
      ok: true,
      recoveryId: plan.recoveryId,
      targetCount: plan.orderedTargetRuleIds.length,
      isTakeover: plan.isTakeover,
      answer: {
        kind: 'next_step',
        doneCount: plan.doneCount,
        totalToday: plan.totalToday,
        remainingTomorrow: plan.remainingTomorrow,
        nextUsesEndDate,
      },
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.previewRemoval',
        error,
        {
          context: resolved.context,
          accountClosed: caller.closed !== null,
          closedCause: caller.closed?.cause,
          closedMode: caller.closed?.mode,
          unfinishedVariant: variant,
        }
      ),
    }
  }
}

export async function runPrepareRemoval(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  input: {
    reason: PublicRemovalReasonInput
  },
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      opId: Id<'passkeyBackupOps'>
      recoveryId: string
      kind: 'backup_remove' | 'backup_expire'
      account: string
      network: string
      verifierContractId: string
      approverRuleId: number
      approverCredentialId: string
      approverPublicKey: string
      targetRuleId: number
      targetValidUntil?: number
      preparedEntryB64: string
      preparedLedger: number
      signatureExpirationLedger: number
      maxTime: number
      step: Extract<BackupAnswer, { kind: 'next_step' }>
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return { ok: false, answer: groupBackupCode(caller.code) }
  }
  if (!caller.surfaceOpen) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', {
        context: input.reason.kind === 'continue' ? 'stray' : input.reason.kind,
      }),
    }
  }
  const resolved = resolveRemovalReason(caller, input.reason)
  if (!resolved.ok) {
    return {
      ok: false,
      answer: groupBackupCode(resolved.code, {
        context: input.reason.kind === 'continue' ? 'stray' : input.reason.kind,
      }),
    }
  }
  const isContinuation = Boolean(
    caller.guard?.intakeState === 'closed_recovery' &&
    caller.guard.landedRemovalsInRecovery > 0 &&
    !(
      caller.guard.recoveryReason?.kind === 'stray' &&
      resolved.reason.kind === 'lost'
    )
  )
  const prepareAllowed = await ctx.runMutation(
    internal.passkeyBackupStore.consumeBackupPublicLimit,
    {
      key: `${isContinuation ? 'backup-prepare-cont' : 'backup-prepare'}:${caller.userId}`,
      max: isContinuation ? PREPARE_CONT_PER_10_MIN : PREPARE_PER_10_MIN,
      windowMs: TEN_MINUTES_MS,
      now,
    }
  )
  if (!prepareAllowed) {
    return {
      ok: false,
      answer:
        caller.closed !== null
          ? {
              kind: 'unfinished_removal',
              variant: 'chain_unreadable',
              costReason: false,
              cause: caller.closed.cause,
              mode: caller.closed.mode,
            }
          : {
              kind: 'retry_later',
              context: resolved.context,
              lostStillWorks: resolved.context === 'lost',
            },
    }
  }

  let chainRead: ChainReadResult
  try {
    chainRead = await deps.readAccountRules({ account: caller.account })
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.prepareRemoval',
        error,
        {
          context: resolved.context,
          accountClosed: caller.closed !== null,
          closedCause: caller.closed?.cause,
          closedMode: caller.closed?.mode,
        }
      ),
    }
  }

  const expectedWasm = caller.wasmHash || chainRead.expectedWasmHash
  const variant = unfinishedVariantFromReading(chainRead.reading, {
    expectedWasmHash: expectedWasm,
    verifierContractId: chainRead.verifierContractId,
    stayingPublicKeyRaw: caller.approver.publicKeyRaw,
  })

  try {
    const plan = await ctx.runQuery(
      internal.passkeyBackupStore.planRemovalPreview,
      {
        userId: caller.userId,
        sessionId: caller.sessionId,
        reason: resolved.reason,
        verifierContractId: chainRead.verifierContractId,
        expectedWasmHash: chainRead.expectedWasmHash,
        reading: chainRead.reading,
        now,
      }
    )

    let kind: 'backup_remove' | 'backup_expire' = 'backup_remove'
    let est = await deps.estimateRemovalFee({
      userId: caller.userId,
      kind: 'backup_remove',
      targetRuleId: plan.nextTargetRuleId,
    })

    // A rule whose policy blocks `remove_context_rule` fails
    // unsigned simulation with BACKUP_SIM_FAILED; switch automatically to
    // `backup_expire` (setting a short end date) without making the user retry.
    if (!est.ok && est.code === 'BACKUP_SIM_FAILED' && plan.nextHasPolicy) {
      kind = 'backup_expire'
      const targetValidUntil = plan.isTakeover
        ? plan.ledger + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
        : plan.ledger + BACKUP_EXPIRE_AHEAD_LEDGERS
      est = await deps.estimateRemovalFee({
        userId: caller.userId,
        kind: 'backup_expire',
        targetRuleId: plan.nextTargetRuleId,
        targetValidUntil,
      })
    }

    if (!est.ok) {
      await deps.logDetail({
        source: 'passkeyBackupPublic.prepareRemoval',
        code: est.code,
        detail: est.detail,
      })
      return {
        ok: false,
        answer: groupBackupCode(est.code, {
          context: resolved.context,
          accountClosed: caller.closed !== null,
          closedCause: caller.closed?.cause,
          closedMode: caller.closed?.mode,
          unfinishedVariant: variant,
        }),
      }
    }

    // Always derive recoveryId server-side from plan.recoveryId (never from
    // client input) so continuation ops strictly match guard.closedByRecoveryId.
    const recoveryId = plan.recoveryId
    const prepared = await ctx.runMutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId: caller.userId,
        sessionId: caller.sessionId,
        recoveryId,
        kind,
        targetRuleId: plan.nextTargetRuleId,
        reason: resolved.reason,
        verifierContractId: chainRead.verifierContractId,
        expectedWasmHash: chainRead.expectedWasmHash,
        nonce: deps.randomNonce(),
        reading: chainRead.reading,
        estimatedFeeStroops: est.estimatedFeeStroops,
        sponsorBalanceStroops: est.sponsorBalanceStroops,
        now,
      }
    )

    return {
      ok: true,
      opId: prepared.opId,
      recoveryId,
      kind,
      account: prepared.account,
      network: caller.network,
      verifierContractId: chainRead.verifierContractId,
      approverRuleId: prepared.approverRuleId,
      approverCredentialId: caller.approver.credentialId,
      approverPublicKey: caller.approver.publicKeyRaw,
      targetRuleId: prepared.targetRuleId,
      ...(prepared.targetValidUntil !== undefined
        ? { targetValidUntil: prepared.targetValidUntil }
        : {}),
      preparedEntryB64: prepared.preparedEntryB64,
      preparedLedger: plan.ledger,
      signatureExpirationLedger: prepared.signatureExpirationLedger,
      maxTime: prepared.maxTime,
      step: {
        kind: 'next_step',
        doneCount: plan.doneCount,
        totalToday: plan.doneCount + prepared.promptsTodayCount,
        remainingTomorrow: prepared.deferredCount,
        nextUsesEndDate: kind === 'backup_expire',
      },
    }
  } catch (error) {
    const code = extractErrorCode(error).code
    if (code === 'TARGET_RULE_ALREADY_ENDED' && caller.closed !== null) {
      await deps.reconcileDrift(caller.userId).catch(() => undefined)
    }
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.prepareRemoval',
        error,
        {
          context: resolved.context,
          accountClosed: caller.closed !== null,
          closedCause: caller.closed?.cause,
          closedMode: caller.closed?.mode,
          unfinishedVariant: variant,
        }
      ),
    }
  }
}

export async function runSubmitRemoval(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  input: { opId: Id<'passkeyBackupOps'>; signedEntryB64: string },
  deps: BackupPublicChainDeps
): Promise<{ ok: boolean; answer: BackupAnswer | null; txHash?: string }> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return { ok: false, answer: groupBackupCode(caller.code) }
  }
  if (!caller.surfaceOpen) {
    return { ok: false, answer: groupBackupCode('BACKUP_OFF') }
  }
  const op = await ctx.runQuery(internal.passkeyBackupStore.readOpForSession, {
    opId: input.opId,
    userId: caller.userId,
    sessionId: caller.sessionId,
  })
  if (
    !op ||
    (op.kind !== 'backup_remove' && op.kind !== 'backup_expire') ||
    op.targetRuleId === undefined
  ) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_BAD_STATE', {
        context: caller.closed ? 'lost' : 'replace',
      }),
    }
  }
  const context: BackupActionContext = op.reason?.kind ?? 'lost'

  try {
    const res = await deps.submitSignedRemoval({
      opId: op._id,
      userId: caller.userId,
      sessionId: caller.sessionId,
      account: op.account,
      kind: op.kind,
      targetRuleId: op.targetRuleId,
      ...(op.targetValidUntil !== undefined
        ? { targetValidUntil: op.targetValidUntil }
        : {}),
      maxTime: op.maxTime,
      signedEntryB64: input.signedEntryB64,
    })

    if (res.ok) {
      const afterCaller = await loadCaller(ctx, identity, deps.now())
      if (!afterCaller.ok) {
        return {
          ok: true,
          txHash: res.txHash,
          answer: { kind: 'waiting' },
        }
      }
      if (afterCaller.closed === null) {
        // Reopened! Perform strict fresh-read check for onlyStayKeyVerified.
        let onlyStayKeyVerified = false
        try {
          const fresh = await deps.readAccountRules({
            account: afterCaller.account,
          })
          onlyStayKeyVerified =
            unfinishedVariantFromReading(fresh.reading, {
              expectedWasmHash: afterCaller.wasmHash || fresh.expectedWasmHash,
              verifierContractId: fresh.verifierContractId,
              stayingPublicKeyRaw: afterCaller.approver.publicKeyRaw,
            }) === 'only_stay_key'
        } catch {
          onlyStayKeyVerified = false
        }
        return {
          ok: true,
          txHash: res.txHash,
          answer: { kind: 'done', action: 'remove', onlyStayKeyVerified },
        }
      }
      if (afterCaller.closed.mode === 'wait') {
        return {
          ok: true,
          txHash: res.txHash,
          answer: { kind: 'waiting' },
        }
      }
      const guard = afterCaller.guard
      const doneCount = guard?.landedRemovalsInRecovery ?? 1
      const totalTargets = guard?.recoveryTargetRuleIds?.length ?? doneCount + 1
      const remainingTomorrow = guard?.recoveryDeferredRuleIds?.length ?? 0
      const totalToday = Math.max(
        doneCount + 1,
        totalTargets - remainingTomorrow
      )
      return {
        ok: true,
        txHash: res.txHash,
        answer: {
          kind: 'next_step',
          doneCount,
          totalToday,
          remainingTomorrow,
          nextUsesEndDate: false,
        },
      }
    }

    if (res.stage === 'pending') {
      return {
        ok: true,
        ...(res.txHash ? { txHash: res.txHash } : {}),
        answer: { kind: 'waiting' },
      }
    }

    await deps.logDetail({
      source: 'passkeyBackupPublic.submitRemoval',
      code: res.code,
      detail: res.detail ?? res.code,
    })

    if (res.code === 'TARGET_RULE_ALREADY_ENDED') {
      await deps.reconcileDrift(caller.userId).catch(() => undefined)
    }

    const afterCaller = await loadCaller(ctx, identity, deps.now())
    const closedNow = afterCaller.ok ? afterCaller.closed : caller.closed
    let variant: BackupUnfinishedVariant = 'chain_unreadable'
    if (closedNow !== null) {
      try {
        const fresh = await deps.readAccountRules({ account: op.account })
        variant = unfinishedVariantFromReading(fresh.reading, {
          expectedWasmHash: caller.wasmHash || fresh.expectedWasmHash,
          verifierContractId: fresh.verifierContractId,
          stayingPublicKeyRaw: caller.approver.publicKeyRaw,
        })
      } catch {
        variant = 'chain_unreadable'
      }
    }

    return {
      ok: false,
      answer: groupBackupCode(res.code, {
        context,
        accountClosed: closedNow !== null,
        closedCause: closedNow?.cause,
        closedMode: closedNow?.mode,
        unfinishedVariant: variant,
      }),
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.submitRemoval',
        error,
        {
          context,
          accountClosed: caller.closed !== null,
          closedCause: caller.closed?.cause,
          closedMode: caller.closed?.mode,
        }
      ),
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Prove an `added_unproven` backup passkey directly from the sheet
// ---------------------------------------------------------------------------

export async function runBeginProveBackup(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  origin: string,
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      token: string
      challenge: string
      rpId: string
      credentialId: string
      timeout: number
      expiresAt: number
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return { ok: false, answer: groupBackupCode(caller.code) }
  }
  if (!caller.surfaceOpen) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  const target = caller.unprovenTarget
  if (!target) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_BAD_STATE', { context: 'add' }),
    }
  }
  const allowed = await ctx.runMutation(
    internal.passkeyBackupStore.consumeBackupPublicLimit,
    {
      key: `backup-prove:${caller.userId}`,
      max: PROVE_PER_10_MIN,
      windowMs: TEN_MINUTES_MS,
      now,
    }
  )
  if (!allowed) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_RATE_LIMITED', { context: 'add' }),
    }
  }
  try {
    const cfg = passkeyConfig(deps.env())
    if (!originAllowed(cfg, origin)) {
      return { ok: false, answer: groupBackupCode('BACKUP_INVALID_ACCOUNT') }
    }
    const rpId = rpIdFor(cfg, origin)
    const issued = await issueProveToken(deps.env(), {
      userId: String(caller.userId),
      sessionId: String(caller.sessionId),
      credentialId: target.credentialId,
      origin,
      rpId,
      now,
    })
    return {
      ok: true,
      token: issued.token,
      challenge: issued.challenge,
      rpId,
      credentialId: target.credentialId,
      timeout: WEBAUTHN_TIMEOUT_MS,
      expiresAt: issued.expiresAt,
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.beginProveBackup',
        error
      ),
    }
  }
}

export async function runCompleteProveBackup(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  input: { token: string; responseJson: string },
  deps: BackupPublicChainDeps
): Promise<{ ok: boolean; answer: BackupAnswer | null }> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return { ok: false, answer: groupBackupCode(caller.code) }
  }
  if (!caller.surfaceOpen) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  const target = caller.unprovenTarget
  if (!target) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_BAD_STATE', { context: 'add' }),
    }
  }
  try {
    const opened = await openProveToken(deps.env(), input.token, {
      userId: String(caller.userId),
      sessionId: String(caller.sessionId),
      credentialId: target.credentialId,
      now,
    })
    const response = parseResponse<AuthenticationResponseJSON>(
      input.responseJson
    )
    if (response.id !== target.credentialId) {
      return { ok: false, answer: { kind: 'needs_test' } }
    }
    const verified = await checkAssertion(
      response,
      {
        challenge: opened.challenge,
        origin: opened.origin,
        rpId: opened.rpId,
      },
      {
        credentialId: target.credentialId,
        publicKey: target.publicKey,
        counter: target.counter,
        userHandle: target.userHandle,
      }
    )

    // Confirm on chain that this backup passkey's rule is healthy before marking proven.
    const chainRead = await deps.readAccountRules({ account: caller.account })
    if (chainRead.reading.state !== 'complete') {
      return {
        ok: false,
        answer: groupBackupCode('incomplete', { context: 'add' }),
      }
    }
    const cls = classifyRules(chainRead.reading, {
      expectedWasmHash: caller.wasmHash || chainRead.expectedWasmHash,
      verifierContractId: chainRead.verifierContractId,
      knownSigners: [
        {
          credentialId: target.credentialId,
          publicKeyRaw: target.publicKeyRaw,
        },
      ],
    })
    const healthyRule = cls.healthy.find(
      (h) => h.credentialId === target.credentialId
    )
    if (!healthyRule) {
      return {
        ok: false,
        answer: groupBackupCode('APPROVER_RULE_UNHEALTHY', { context: 'add' }),
      }
    }

    await ctx.runMutation(
      internal.passkeyBackupStore.markUnprovenBackupTested,
      {
        userId: caller.userId,
        sessionId: caller.sessionId,
        targetCredentialId: target.credentialId,
        ruleId: healthyRule.rule.id,
        counter: verified.counter,
        now,
      }
    )
    return {
      ok: true,
      answer: { kind: 'done', action: 'add', onlyStayKeyVerified: false },
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.completeProveBackup',
        error,
        { context: 'add' }
      ),
    }
  }
}

// ---------------------------------------------------------------------------
// 5. In-place session confirmation for passkey accounts (`fresh_required`)
// ---------------------------------------------------------------------------

type ConfirmPayload = {
  v: 1
  p: 'sessionConfirm'
  u: string
  s: string
  c: string
  o: string
  r: string
  i: number
  e: number
  n: string
}

async function confirmMacKey(
  env: Record<string, string | undefined>
): Promise<CryptoKey> {
  const secret = env.JWT_PRIVATE_KEY
  if (!secret) throw new PasskeyConfigError('JWT_PRIVATE_KEY is not set.')
  const raw = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(CONFIRM_KEY_LABEL + secret)
  )
  return crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

export async function issueConfirmToken(
  env: Record<string, string | undefined>,
  input: {
    userId: string
    sessionId: string
    credentialId: string
    origin: string
    rpId: string
    now: number
  }
): Promise<{ token: string; challenge: string; expiresAt: number }> {
  const nonce = new Uint8Array(16)
  crypto.getRandomValues(nonce)
  const payload: ConfirmPayload = {
    v: 1,
    p: 'sessionConfirm',
    u: input.userId,
    s: input.sessionId,
    c: input.credentialId,
    o: input.origin,
    r: input.rpId,
    i: input.now,
    e: input.now + CHALLENGE_TTL_MS,
    n: isoBase64URL.fromBuffer(nonce),
  }
  const body = isoBase64URL.fromUTF8String(JSON.stringify(payload))
  const mac = await crypto.subtle.sign(
    'HMAC',
    await confirmMacKey(env),
    enc.encode(body)
  )
  const token = `${body}.${isoBase64URL.fromBuffer(new Uint8Array(mac))}`
  return {
    token,
    challenge: await proveChallengeOf(token),
    expiresAt: payload.e,
  }
}

export async function openConfirmToken(
  env: Record<string, string | undefined>,
  token: string,
  expected: {
    userId: string
    sessionId: string
    credentialId: string
    now: number
  }
): Promise<{
  origin: string
  rpId: string
  challenge: string
  issuedAt: number
  expiresAt: number
}> {
  const fail = () =>
    new PasskeyRefusal('BACKUP_PROOF_INVALID', 'Confirm challenge is invalid.')
  const parts = token.split('.')
  if (
    parts.length !== 2 ||
    !isoBase64URL.isBase64URL(parts[0]!) ||
    !isoBase64URL.isBase64URL(parts[1]!) ||
    token.length > 2600
  ) {
    throw fail()
  }
  const [body, mac] = parts as [string, string]
  const ok = await crypto.subtle.verify(
    'HMAC',
    await confirmMacKey(env),
    isoBase64URL.toBuffer(mac),
    enc.encode(body)
  )
  if (!ok) throw fail()
  let payload: ConfirmPayload
  try {
    payload = JSON.parse(isoBase64URL.toUTF8String(body)) as ConfirmPayload
  } catch {
    throw fail()
  }
  if (
    payload.v !== 1 ||
    payload.p !== 'sessionConfirm' ||
    payload.u !== expected.userId ||
    payload.s !== expected.sessionId ||
    payload.c !== expected.credentialId ||
    typeof payload.o !== 'string' ||
    typeof payload.r !== 'string' ||
    !Number.isFinite(payload.i) ||
    !Number.isFinite(payload.e)
  ) {
    throw fail()
  }
  if (expected.now >= payload.e) {
    throw new PasskeyRefusal('BACKUP_OP_EXPIRED', 'Confirm challenge expired.')
  }
  return {
    origin: payload.o,
    rpId: payload.r,
    challenge: await proveChallengeOf(token),
    issuedAt: payload.i,
    expiresAt: payload.e,
  }
}

export async function runBeginConfirmSession(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  origin: string,
  deps: BackupPublicChainDeps
): Promise<
  | {
      ok: true
      token: string
      challenge: string
      rpId: string
      credentialId: string
      timeout: number
      expiresAt: number
    }
  | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return {
      ok: false,
      answer: groupBackupCode(caller.code, { context: 'add' }),
    }
  }
  if (!caller.addEnabled) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  const allowed = await ctx.runMutation(
    internal.passkeyBackupStore.consumeBackupPublicLimit,
    {
      key: `backup-confirm:${caller.userId}`,
      max: CONFIRM_PER_10_MIN,
      windowMs: TEN_MINUTES_MS,
      now,
    }
  )
  if (!allowed) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_RATE_LIMITED', { context: 'add' }),
    }
  }
  try {
    const cfg = passkeyConfig(deps.env())
    if (!originAllowed(cfg, origin)) {
      return { ok: false, answer: groupBackupCode('BACKUP_INVALID_ACCOUNT') }
    }
    const rpId = rpIdFor(cfg, origin)
    const issued = await issueConfirmToken(deps.env(), {
      userId: String(caller.userId),
      sessionId: String(caller.sessionId),
      credentialId: caller.approver.credentialId,
      origin,
      rpId,
      now,
    })
    return {
      ok: true,
      token: issued.token,
      challenge: issued.challenge,
      rpId,
      credentialId: caller.approver.credentialId,
      timeout: WEBAUTHN_TIMEOUT_MS,
      expiresAt: issued.expiresAt,
    }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.beginConfirmSession',
        error,
        { context: 'add' }
      ),
    }
  }
}

export async function runCompleteConfirmSession(
  ctx: ActionCtx,
  identity: { userId: Id<'users'>; sessionId: Id<'authSessions'> } | null,
  input: { token: string; responseJson: string },
  deps: BackupPublicChainDeps
): Promise<
  { ok: true; fresh: true } | { ok: false; answer: BackupAnswer | null }
> {
  const now = deps.now()
  const caller = await loadCaller(ctx, identity, now)
  if (!caller.ok) {
    return {
      ok: false,
      answer: groupBackupCode(caller.code, { context: 'add' }),
    }
  }
  if (!caller.addEnabled) {
    return {
      ok: false,
      answer: groupBackupCode('BACKUP_OFF', { context: 'add' }),
    }
  }
  try {
    const opened = await openConfirmToken(deps.env(), input.token, {
      userId: String(caller.userId),
      sessionId: String(caller.sessionId),
      credentialId: caller.approver.credentialId,
      now,
    })
    // Single-use: once a confirmation at or after `issuedAt` has been recorded
    // on this session, this token cannot be replayed.
    if (
      caller.latestConfirmationAt !== null &&
      opened.issuedAt <= caller.latestConfirmationAt
    ) {
      return {
        ok: false,
        answer: groupBackupCode('BACKUP_PROOF_INVALID', { context: 'add' }),
      }
    }
    const response = parseResponse<AuthenticationResponseJSON>(
      input.responseJson
    )
    await checkAssertion(
      response,
      {
        challenge: opened.challenge,
        origin: opened.origin,
        rpId: opened.rpId,
      },
      {
        credentialId: caller.approver.credentialId,
        publicKey: caller.approver.publicKey,
        counter: caller.approver.counter,
        userHandle: caller.approver.userHandle,
      }
    )
    await deps.recordConfirmation({
      userId: caller.userId,
      sessionId: caller.sessionId,
    })
    return { ok: true, fresh: true }
  } catch (error) {
    return {
      ok: false,
      answer: await mapFailure(
        deps,
        'passkeyBackupPublic.completeConfirmSession',
        error,
        { context: 'add' }
      ),
    }
  }
}
