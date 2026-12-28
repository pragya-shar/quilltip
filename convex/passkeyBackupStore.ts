/**
 * Transactional store for backup passkeys and lost-device recovery.
 *
 * Kept strictly internal (`internalMutation` / `internalQuery`) while
 * `PASSKEY_BACKUP` remains absent/off on live deployments.
 *
 * Enforces every safeguard atomically in Convex transactions:
 * - Two-device enrollment with post-public-key proof-of-possession, canonical
 *   P-256 & 16..191 B credential checks, duplicate refusal, single open-op
 *   lock (`by_parent_open`), and `added_unproven` -> `proven_usable` usability
 *   proof before voluntary removal.
 * - Preparing a removal never quarantines, bumps generation, ends sessions,
 *   ends saved tips, or closes intake.
 * - Fresh complete chain reading at both prepare and submit refuses
 *   self-removal, last-active-rule removal, and tampered approver rules.
 * - Lost-device recovery lets an `added_unproven` survivor sign removal
 *   directly; submit claim atomically quarantines the target, ends
 *   non-survivor sessions & saved tips, bumps `convertedGeneration` while
 *   preserving the survivor's own session binding, and closes intake.
 * - Server chooses `signatureExpirationLedger = latestLedger + 60` at prepare
 *   and submit refuses any other value. Not-landed waits strictly past
 *   `signatureExpirationLedger` and only lifts quarantine & reopens intake
 *   when zero removals have landed AND no drift remains.
 * - Policy-blocked `backup_expire` sets `targetValidUntil = latestLedger + 36`
 *   (`maxTime = now + 150 s`), holds `closed_recovery` until
 *   `latestLedger > targetValidUntil`, and finishes only when
 *   `onlySurvivorRemains` (`found === Count`, `NextId` stable, every other
 *   rule has `validUntil < reading.ledger`). Records `endedRuleIds` so later
 *   reads never call them drift.
 * - Recovery cut waits until zero open or reserved `practiceGrants` exist,
 *   then records `minKeyId` from `Tab.next_key_id` read at a strictly later
 *   ledger (`> reading.ledger`).
 * - `reconcileDrift` detects missing active signers or active unknown rules
 *   (ignoring recorded ended rules) and atomically quarantines, advances
 *   generation, and closes intake as `closed_drift`.
 */
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { endSavedTip } from './lib/chain/savedTip'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { sponsorEnabled, sponsorSendingStopped } from './lib/sponsor/policy'
import {
  askTurn,
  backupAsk,
  leaveTurn,
  rentAsk,
  takeFreeTurn,
} from './lib/sponsor/turns'
import { failGrant } from './practiceStore'
import {
  accountGeneration,
  activeSignerByCredential,
  advanceAccountGenerationPreserving,
  originalCredential,
} from './lib/passkey/accountOf'
import {
  accountGuardByUser,
  backupAddEnabledFor,
  backupClosedStatus,
  backupSurfaceOpen,
  hasOpenOrReservedPracticeGrant,
} from './lib/passkey/backupCut'
import {
  BACKUP_ADD_BALANCE_FLOOR_STROOPS,
  BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
  BACKUP_ADD_MAX_FEE_STROOPS,
  BACKUP_ADD_PER_USER_DAY,
  BACKUP_ADD_POOL_DAILY_STROOPS,
  BACKUP_EXPIRE_AHEAD_LEDGERS,
  BACKUP_EXPIRE_MAX_TIME_S,
  BACKUP_MAX_PASSKEYS_PER_ACCOUNT,
  BACKUP_PREPARE_TTL_MS,
  BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
  BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  BACKUP_RECOVERY_POOL_DAILY_STROOPS,
  BACKUP_RECOVERY_REMOVALS_PER_SIGNER_DAY,
  BACKUP_SIG_EXPIRY_LEDGERS,
  BACKUP_SUBMIT_TIME_BOUND_S,
  BACKUP_TAKEOVER_MIN_MARGIN_LEDGERS,
  BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS,
  BACKUP_TAKEOVER_SUBMIT_TIME_BOUND_S,
  assertAddSafeOnReading,
  backupError,
  buildPreparedBackupEntry,
  enforceBackupFeeCap,
  parsePositiveStroops,
  resolveBackupRentCap,
  validateCandidateKey,
  verifySignedBackupEntry,
} from './lib/passkey/backupSponsor'
import {
  BACKUP_RENT_DAILY_BATCH,
  BACKUP_RENT_MAX_FEE_STROOPS,
  BACKUP_RENT_RENEW_BELOW_LEDGERS,
  needsBackupRentRenewal,
} from './lib/passkey/backupRent'
import {
  planBackupRemoval,
  planRaisedRecoveryReserve,
  planRecoveryReserves,
  recoveryRuleReserveStroops,
  removalReasonValidator,
  type KnownAccountKey,
  type RemovalReason,
} from './lib/passkey/removalPlan'
import {
  classifyRules,
  distinctHealthyPublicKeys,
  recoveryTargetsCleared,
  signerKeyHexFor,
  type HealthyRule,
  type RulesClassification,
  type RulesReading,
} from './lib/passkey/rules'
import { backupVerificationCode } from '../lib/passkey/backupVerificationCode'

type AccountWaitKind = 'rule_expiry' | 'practice_grants' | 'tab_cut'

/**
 * Maintains the dedicated `passkeyAccountWaits` row in one place so every
 * reconciler and claim transition either records a scheduled non-actionable
 * wait or deletes the row cleanly.
 */
async function syncAccountWait(
  ctx: MutationCtx,
  parentId: Id<'passkeyCredentials'>,
  waitKind: AccountWaitKind | null,
  now: number
): Promise<void> {
  const existing = await ctx.db
    .query('passkeyAccountWaits')
    .withIndex('by_parent', (q) => q.eq('parentId', parentId))
    .unique()
  if (waitKind === null) {
    if (existing) await ctx.db.delete(existing._id)
    return
  }
  if (!existing) {
    await ctx.db.insert('passkeyAccountWaits', {
      parentId,
      waitKind,
      updatedAt: now,
    })
  } else if (existing.waitKind !== waitKind) {
    await ctx.db.patch(existing._id, { waitKind, updatedAt: now })
  }
}

/**
 * True only when there is at least one active remaining rule to clear
 * (fixed recovery targets plus unknown active rules) AND every single one of
 * them already has a `validUntil` within the expiry-look horizon.
 */
function remainingEndingSoonLedger(
  reading: Extract<RulesReading, { state: 'complete' }>,
  classification: RulesClassification,
  targetRuleIds: readonly number[]
): number | undefined {
  const activeIds = new Set(
    reading.rules
      .filter((r) => r.validUntil === null || r.validUntil >= reading.ledger)
      .map((r) => r.id)
  )
  const remainingSet = new Set([
    ...targetRuleIds.filter((id) => activeIds.has(id)),
    ...classification.unknownActive.map((r) => r.id),
  ])
  const remainingRules = reading.rules.filter((r) => remainingSet.has(r.id))
  const expiryHorizon = reading.ledger + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
  if (
    remainingRules.length > 0 &&
    remainingRules.every(
      (r) => r.validUntil !== null && r.validUntil <= expiryHorizon
    )
  ) {
    return Math.max(...remainingRules.map((r) => r.validUntil!))
  }
  return undefined
}

const ENROLLMENT_TTL_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** Longer than the restore + extend transactions of one rent payment take. */
const BACKUP_RENT_PENDING_MS = 10 * 60_000
/** Initial delay before self-scheduled reconciliation looks at a submitted op. */
const BACKUP_FOLLOW_UP_DELAY_MS = 15_000
/** Short delay after add lands before post-add 90-day rent payment runs. */
const BACKUP_POST_ADD_RENT_DELAY_MS = 2_000
/** Unfinished recoveries older than 24 h increment the operator alert count. */
const BACKUP_RECOVERY_ALERT_AGE_MS = 24 * 60 * 60_000
/** 14 days at ~5 s/ledger (14 * 17,280): switch-off rent alert threshold. */
const BACKUP_RENT_SWITCH_OFF_ALERT_LEDGERS = 241_920

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

function startOfNextUtcDay(now: number): number {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
}

/**
 * Enforces the global sending stop (`SPONSOR_SEND_STOP`) and `SPONSOR_ENABLED`.
 * Reading, booking, and reopening past signature expiry never call this guard.
 */
function assertSponsorAllowedForSend(opts: {
  allowWhileDisabled?: boolean
}): void {
  if (sponsorSendingStopped()) {
    backupError('SPONSOR_SENDING_STOPPED', 'All sponsored sending is stopped.')
  }
  if (!opts.allowWhileDisabled && !sponsorEnabled()) {
    backupError('SPONSOR_DISABLED', 'The fee sponsor is off.')
  }
}

function parseNonNegativeStroops(raw: string): bigint {
  if (!/^\d+$/.test(raw)) {
    backupError('BACKUP_INVALID_BALANCE', 'Sponsor balance must be stroops.')
  }
  return BigInt(raw)
}

function assertSponsorBalanceFloor(
  balanceStroops: string,
  floorStroops: bigint,
  requiredCommitStroops: bigint
): void {
  const balance = parseNonNegativeStroops(balanceStroops)
  if (balance < floorStroops + requiredCommitStroops) {
    backupError(
      'BACKUP_SPONSOR_BALANCE_LOW',
      'Sponsor account balance is below the safety floor for this operation.'
    )
  }
}

/**
 * Enforces the at-most-two-passkeys account cap by distinct 65-byte P-256
 * public keys across active signers, any complete chain reading, and any
 * already-submitted `backup_add` op whose outcome is still unknown.
 */
async function assertUnderTwoPasskeysLimit(
  ctx: QueryCtx,
  parent: Doc<'passkeyCredentials'>,
  opts?: {
    excludeOpId?: Id<'passkeyBackupOps'>
    reading?: RulesReading
    candidatePublicKeyRaw?: string
  }
): Promise<void> {
  const distinctPubs = new Set<string>()
  const active = await knownActiveSigners(ctx, parent)
  for (const s of active) {
    const pub = s.publicKeyRaw.toLowerCase().slice(0, 130)
    if (pub.length === 130) distinctPubs.add(pub)
  }
  if (opts?.reading?.state === 'complete') {
    for (const rule of opts.reading.rules) {
      if (rule.validUntil !== null && rule.validUntil < opts.reading.ledger) {
        continue
      }
      for (const signer of rule.signers) {
        if (signer.kind !== 'External') continue
        const pub = signer.keyHex.toLowerCase().slice(0, 130)
        if (pub.length === 130) distinctPubs.add(pub)
      }
    }
  }
  const openOps = await ctx.db
    .query('passkeyBackupOps')
    .withIndex('by_parent_open', (q) =>
      q.eq('parentId', parent._id).eq('open', true)
    )
    .collect()
  let unmatchedSubmittedAdds = 0
  for (const op of openOps) {
    if (
      op._id === opts?.excludeOpId ||
      op.kind !== 'backup_add' ||
      (op.status !== 'submitted' && op.status !== 'queued')
    ) {
      continue
    }
    const enrollment = op.enrollmentId
      ? await ctx.db.get(op.enrollmentId)
      : null
    const pub = enrollment?.candidate?.publicKeyRaw?.toLowerCase().slice(0, 130)
    if (pub && pub.length === 130) {
      distinctPubs.add(pub)
    } else {
      unmatchedSubmittedAdds += 1
    }
  }
  const existingCount = distinctPubs.size + unmatchedSubmittedAdds
  if (opts?.candidatePublicKeyRaw !== undefined) {
    const candPub = opts.candidatePublicKeyRaw.toLowerCase().slice(0, 130)
    if (candPub.length === 130 && distinctPubs.has(candPub)) {
      backupError(
        'BACKUP_DUPLICATE_KEY',
        'That passkey is already on this account.'
      )
    }
    if (existingCount + 1 > BACKUP_MAX_PASSKEYS_PER_ACCOUNT) {
      backupError(
        'BACKUP_MAX_KEYS_REACHED',
        'This account already has two passkeys. Remove one before adding another.'
      )
    }
    return
  }
  if (existingCount >= BACKUP_MAX_PASSKEYS_PER_ACCOUNT) {
    backupError(
      'BACKUP_MAX_KEYS_REACHED',
      'This account already has two passkeys. Remove one before adding another.'
    )
  }
}

/**
 * Computes conservative pool charges past `signatureExpirationLedger` across
 * every submitted transaction hash:
 * - Books 0 (`absent`) only when zero fee was observed and every hash in
 *   `op.txHashes` is proven absent.
 * - Otherwise books observed fee(s) plus `op.maxFeeStroops` for every hash
 *   that is neither proven absent nor accounted for by `observedFeeTxHashes`.
 */
function computeNotLandedFeeCharge(input: {
  op: Doc<'passkeyBackupOps'>
  observedFee: bigint | null
  provenAbsentTxHashes?: readonly string[]
  observedFeeTxHashes?: readonly string[]
}): { allProvenAbsent: boolean; charged: bigint } {
  const allHashes =
    input.op.txHashes && input.op.txHashes.length > 0
      ? input.op.txHashes
      : input.op.txHash
        ? [input.op.txHash]
        : []
  const cap = BigInt(input.op.maxFeeStroops)
  const absentSet = new Set(input.provenAbsentTxHashes ?? [])
  const nonAbsent = allHashes.filter((h) => !absentSet.has(h))
  if (
    input.observedFee === null &&
    allHashes.length > 0 &&
    nonAbsent.length === 0
  ) {
    return { allProvenAbsent: true, charged: BigInt(0) }
  }
  if (input.observedFeeTxHashes !== undefined) {
    const knownSet = new Set(input.observedFeeTxHashes)
    const unprovenCount = nonAbsent.filter((h) => !knownSet.has(h)).length
    const base = input.observedFee ?? BigInt(0)
    const fallbackCount =
      base === BigInt(0) && unprovenCount === 0 ? 1 : unprovenCount
    return {
      allProvenAbsent: false,
      charged: base + BigInt(fallbackCount) * cap,
    }
  }
  if (input.observedFee !== null) {
    const unprovenCount = Math.max(0, nonAbsent.length - 1)
    return {
      allProvenAbsent: false,
      charged: input.observedFee + BigInt(unprovenCount) * cap,
    }
  }
  const unprovenCount = Math.max(1, nonAbsent.length)
  return {
    allProvenAbsent: false,
    charged: BigInt(unprovenCount) * cap,
  }
}

/** Always prefer the account's own stored birth wasm hash over a global setting. */
function effectiveWasmHash(
  parent: Doc<'passkeyCredentials'>,
  fallbackWasmHash: string
): string {
  return parent.account?.birthWasmHash || fallbackWasmHash
}

function sameRemovalReason(
  a: RemovalReason | undefined,
  b: RemovalReason
): boolean {
  if (!a || a.kind !== b.kind) return false
  if (a.kind === 'lost' && b.kind === 'lost') {
    return a.lostCredentialId === b.lostCredentialId
  }
  if (a.kind === 'replace' && b.kind === 'replace') {
    return a.replaceCredentialId === b.replaceCredentialId
  }
  return true
}

function samePublicKey65(a: string, b: string): boolean {
  const pa = a.toLowerCase().slice(0, 130)
  const pb = b.toLowerCase().slice(0, 130)
  return pa.length === 130 && pb.length === 130 && pa === pb
}

async function incrementBackupOpAlert(
  ctx: MutationCtx,
  kind: 'retry_over_3' | 'recovery_over_24h' | 'rent_under_14d_switch_off',
  now: number,
  delta = 1
): Promise<number> {
  if (delta <= 0) return 0
  const day = utcDay(now)
  const row = await ctx.db
    .query('passkeyBackupOpAlerts')
    .withIndex('by_day_kind', (q) => q.eq('day', day).eq('kind', kind))
    .unique()
  const nextCount = (row?.count ?? 0) + delta
  if (row) {
    await ctx.db.patch(row._id, { count: nextCount, updatedAt: now })
  } else {
    await ctx.db.insert('passkeyBackupOpAlerts', {
      day,
      kind,
      count: nextCount,
      updatedAt: now,
    })
  }
  console.warn(
    JSON.stringify({
      code: 'BACKUP_OP_ALERT',
      kind,
      day,
      count: nextCount,
    })
  )
  return nextCount
}

/**
 * Every key stored for `parent` (active, quarantined, or retired) with its
 * usability state and whether it was removed in the current recovery.
 */
async function allAccountKeys(
  ctx: QueryCtx,
  parent: Doc<'passkeyCredentials'>,
  guard: Doc<'passkeyAccountGuards'> | null
): Promise<KnownAccountKey[]> {
  const [activeList, signers, ruleRows] = await Promise.all([
    knownActiveSigners(ctx, parent),
    ctx.db
      .query('passkeySigners')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .collect(),
    ctx.db
      .query('passkeySignerRules')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .collect(),
  ])
  const activeSet = new Set(activeList.map((s) => s.credentialId))
  const ruleByCred = new Map(ruleRows.map((r) => [r.credentialId, r]))
  const byCred = new Map<string, KnownAccountKey>()
  const inRecovery =
    guard?.intakeState === 'closed_recovery' &&
    guard.recoveryStartedAt !== undefined
  const recoveryNamedCred =
    guard?.recoveryReason?.kind === 'lost'
      ? guard.recoveryReason.lostCredentialId
      : guard?.recoveryReason?.kind === 'replace'
        ? guard.recoveryReason.replaceCredentialId
        : undefined

  const addEntry = (credentialId: string, publicKeyRaw: string) => {
    if (byCred.has(credentialId)) return
    const rule = ruleByCred.get(credentialId)
    const active = activeSet.has(credentialId)
    const proven = rule ? rule.lifecycle !== 'added_unproven' : true
    const removedInCurrentRecovery =
      inRecovery &&
      !active &&
      (credentialId === recoveryNamedCred ||
        (rule?.quarantinedAt !== undefined &&
          rule.quarantinedAt >= guard!.recoveryStartedAt!) ||
        (rule?.retiredAt !== undefined &&
          rule.retiredAt >= guard!.recoveryStartedAt!))
    byCred.set(credentialId, {
      credentialId,
      publicKeyRaw: publicKeyRaw.toLowerCase(),
      active,
      proven,
      ...(rule
        ? { preferredRuleId: rule.ruleId }
        : credentialId === parent.credentialId
          ? { preferredRuleId: 0 }
          : {}),
      removedInCurrentRecovery,
    })
  }

  addEntry(parent.credentialId, parent.publicKeyRaw)
  for (const s of signers) addEntry(s.credentialId, s.publicKeyRaw)
  for (const r of ruleRows) addEntry(r.credentialId, r.publicKeyRaw)
  return [...byCred.values()]
}

/**
 * Serialized complete/incomplete reading validator passed from actions or tests
 * (the action fetches via `readRules(ask, account)` over RPC, then hands the
 * exact reading into the serializable mutation).
 */
const accountSignerValidator = v.union(
  v.object({
    kind: v.literal('External'),
    verifier: v.string(),
    keyHex: v.string(),
  }),
  v.object({ kind: v.literal('Delegated'), address: v.string() }),
  v.object({ kind: v.literal('Unknown') })
)

const resolvedRuleValidator = v.object({
  id: v.number(),
  type: v.string(),
  of: v.array(v.string()),
  name: v.string(),
  validUntil: v.union(v.number(), v.null()),
  signerIds: v.array(v.number()),
  policyIds: v.array(v.number()),
  signers: v.array(accountSignerValidator),
  policies: v.array(v.string()),
})

export const rulesReadingValidator = v.union(
  v.object({
    state: v.literal('complete'),
    ledger: v.number(),
    next: v.number(),
    count: v.number(),
    wasm: v.string(),
    rules: v.array(resolvedRuleValidator),
  }),
  v.object({
    state: v.literal('incomplete'),
    ledger: v.number(),
    next: v.number(),
    count: v.number(),
    found: v.array(v.number()),
    missingSigners: v.array(v.number()),
    missingPolicies: v.array(v.number()),
  }),
  v.object({ state: v.literal('too-many'), next: v.number() }),
  v.object({ state: v.literal('moved') }),
  v.object({ state: v.literal('no-account') })
)

/** Active Quilltip signers for `parent`, synthesizing rule-0 K1 before conversion. */
async function knownActiveSigners(
  ctx: QueryCtx,
  parent: Doc<'passkeyCredentials'>
): Promise<
  {
    credentialId: string
    publicKeyRaw: string
    ruleId: number
    lifecycle: Doc<'passkeySignerRules'>['lifecycle']
  }[]
> {
  const ruleRows = await ctx.db
    .query('passkeySignerRules')
    .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
    .collect()
  const ruleByCred = new Map(ruleRows.map((r) => [r.credentialId, r]))

  if (parent.convertedGeneration === undefined) {
    const r = ruleByCred.get(parent.credentialId)
    if (r && (r.lifecycle === 'quarantined' || r.lifecycle === 'retired')) {
      return []
    }
    return [
      {
        credentialId: parent.credentialId,
        publicKeyRaw: parent.publicKeyRaw.toLowerCase(),
        ruleId: r?.ruleId ?? 0,
        lifecycle: r?.lifecycle ?? 'listed',
      },
    ]
  }

  const signers = await ctx.db
    .query('passkeySigners')
    .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
    .collect()
  const out: {
    credentialId: string
    publicKeyRaw: string
    ruleId: number
    lifecycle: Doc<'passkeySignerRules'>['lifecycle']
  }[] = []
  for (const s of signers) {
    if (s.state !== 'active') continue
    const r = ruleByCred.get(s.credentialId)
    if (r && (r.lifecycle === 'quarantined' || r.lifecycle === 'retired'))
      continue
    out.push({
      credentialId: s.credentialId,
      publicKeyRaw: s.publicKeyRaw.toLowerCase(),
      ruleId: r?.ruleId ?? 0,
      lifecycle: r?.lifecycle ?? 'listed',
    })
  }
  return out
}

async function requireDeployedParent(ctx: QueryCtx, userId: Id<'users'>) {
  const parent = await originalCredential(ctx, userId)
  if (!parent || !parent.account || parent.account.stage !== 'deployed') {
    backupError(
      'BACKUP_NO_ACCOUNT',
      'Passkey backup requires a deployed passkey payment account.'
    )
  }
  return {
    parent,
    account: parent.account.contractId,
    network: parent.account.network,
    wasmHash: parent.account.birthWasmHash ?? '',
  }
}

async function requireApproverBinding(
  ctx: QueryCtx,
  userId: Id<'users'>,
  parent: Doc<'passkeyCredentials'>,
  sessionId: Id<'authSessions'>,
  now: number
): Promise<Doc<'passkeySessionBindings'>> {
  const session = await ctx.db.get(sessionId)
  if (!session || session.userId !== userId || session.expirationTime <= now) {
    backupError('SIGN_IN_AGAIN', 'Sign in with your passkey to continue.')
  }
  const binding = await ctx.db
    .query('passkeySessionBindings')
    .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
    .unique()
  if (
    !binding ||
    binding.parentId !== parent._id ||
    binding.userId !== userId ||
    binding.generation !== accountGeneration(parent) ||
    binding.expiresAt !== session.expirationTime
  ) {
    backupError('SIGN_IN_AGAIN', 'Sign in with your passkey to continue.')
  }
  return binding
}

/**
 * Prepared changes lock nobody and reserve nothing; at most one prepared
 * change exists per passkey (a new prepare for the same key replaces its prior
 * prepared op). Only a `submitted` or `queued` op holds the active-send lock,
 * except when a `lost` take-over prepares while an old `stray` op is open.
 */
async function assertCanPrepareOp(
  ctx: MutationCtx,
  parentId: Id<'passkeyCredentials'>,
  approverCredentialId: string,
  now: number,
  opts?: { allowWhileSubmittedStray?: boolean }
): Promise<{ openSubmitted: Doc<'passkeyBackupOps'> | null }> {
  const openOps = await ctx.db
    .query('passkeyBackupOps')
    .withIndex('by_parent_open', (q) =>
      q.eq('parentId', parentId).eq('open', true)
    )
    .collect()
  let openSubmitted: Doc<'passkeyBackupOps'> | null = null
  for (const existing of openOps) {
    if (existing.status === 'prepared') {
      if (now >= existing.createdAt + BACKUP_PREPARE_TTL_MS) {
        await ctx.db.patch(existing._id, {
          status: 'expired',
          open: undefined,
          feeState: 'absent',
          updatedAt: now,
        })
        continue
      }
      if (existing.approverCredentialId === approverCredentialId) {
        await ctx.db.patch(existing._id, {
          status: 'cancelled',
          open: undefined,
          feeState: 'absent',
          updatedAt: now,
        })
      }
      continue
    }
    if (existing.status === 'queued') {
      if (
        opts?.allowWhileSubmittedStray &&
        !existing.waitingForOpId &&
        (existing.kind === 'backup_remove' ||
          existing.kind === 'backup_expire') &&
        (existing.sendCount ?? 0) === 0 &&
        !existing.txHash
      ) {
        continue
      }
      backupError(
        'BACKUP_OP_IN_PROGRESS',
        'Another passkey change is already in progress on this account.'
      )
    }
    if (existing.status === 'submitted') {
      if (
        opts?.allowWhileSubmittedStray &&
        (existing.kind === 'backup_remove' || existing.kind === 'backup_expire')
      ) {
        openSubmitted = existing
        continue
      }
      backupError(
        'BACKUP_OP_IN_PROGRESS',
        'Another passkey change is already in progress on this account.'
      )
    }
  }
  return { openSubmitted }
}

async function availableBackupPoolStroops(
  ctx: QueryCtx,
  pool: 'add' | 'recovery',
  day: string,
  opts?: {
    excludeOpId?: Id<'passkeyBackupOps'>
    extraReleasedStroops?: bigint
  }
): Promise<bigint> {
  const limit =
    pool === 'add'
      ? BACKUP_ADD_POOL_DAILY_STROOPS
      : BACKUP_RECOVERY_POOL_DAILY_STROOPS
  const dayRow = await ctx.db
    .query('passkeyBackupPoolDays')
    .withIndex('by_day_pool', (q) => q.eq('day', day).eq('pool', pool))
    .unique()
  const spent = dayRow ? BigInt(dayRow.spentStroops) : BigInt(0)
  const openOps = await ctx.db
    .query('passkeyBackupOps')
    .withIndex('by_pool_day', (q) => q.eq('pool', pool).eq('day', day))
    .collect()
  // Prepared ops reserve nothing in the pool; only claimed (`submitted` or
  // `queued`) ops hold pool capacity until settled.
  let committed = openOps
    .filter(
      (o) =>
        o._id !== opts?.excludeOpId &&
        (o.status === 'submitted' || o.status === 'queued') &&
        o.feeState === 'open'
    )
    .reduce((sum, o) => sum + BigInt(o.maxFeeStroops), BigInt(0))
  // In-flight rent-ahead payments whose fee is not yet known are booked at
  // their ceiling against the `'add'` pool until settled.
  if (pool === 'add') {
    const pendingRent = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_pending_day', (q) => q.eq('pendingOpDay', day))
      .collect()
    for (const r of pendingRent) {
      if (r.pendingMaxFeeStroops) {
        committed += BigInt(r.pendingMaxFeeStroops)
      }
    }
  }
  // Remaining per-rule recovery reserves held on `passkeyAccountGuards` for
  // this UTC day count against the `'recovery'` pool until claimed or cleared.
  if (pool === 'recovery') {
    const guards = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_reserved_day', (q) => q.eq('recoveryReservedDay', day))
      .collect()
    for (const g of guards) {
      for (const entry of g.recoveryRuleReserves ?? []) {
        committed += BigInt(entry.reserveStroops)
      }
    }
  }
  return limit - (spent + committed) + (opts?.extraReleasedStroops ?? BigInt(0))
}

async function checkBackupPoolBudget(
  ctx: QueryCtx,
  pool: 'add' | 'recovery',
  day: string,
  commitStroops: bigint,
  opts?: {
    excludeOpId?: Id<'passkeyBackupOps'>
    extraReleasedStroops?: bigint
  }
): Promise<void> {
  const available = await availableBackupPoolStroops(ctx, pool, day, opts)
  if (available < commitStroops) {
    backupError(
      'BACKUP_POOL_EXHAUSTED',
      'The daily sponsor budget for this passkey pool is reached.'
    )
  }
}

async function addBackupPoolSpend(
  ctx: MutationCtx,
  pool: 'add' | 'recovery',
  day: string,
  fee: bigint
): Promise<void> {
  if (fee <= BigInt(0)) return
  const row = await ctx.db
    .query('passkeyBackupPoolDays')
    .withIndex('by_day_pool', (q) => q.eq('day', day).eq('pool', pool))
    .unique()
  if (row) {
    await ctx.db.patch(row._id, {
      spentStroops: (BigInt(row.spentStroops) + fee).toString(),
    })
  } else {
    await ctx.db.insert('passkeyBackupPoolDays', {
      day,
      pool,
      spentStroops: fee.toString(),
    })
  }
}

async function ensureConvertedWithBirthSigner(
  ctx: MutationCtx,
  parent: Doc<'passkeyCredentials'>,
  now: number
): Promise<void> {
  if (parent.convertedGeneration === undefined) {
    await ctx.db.patch(parent._id, { convertedGeneration: 0 })
  }
  const existingSigner = await ctx.db
    .query('passkeySigners')
    .withIndex('by_credential', (q) =>
      q.eq('credentialId', parent.credentialId)
    )
    .unique()
  if (!existingSigner) {
    await ctx.db.insert('passkeySigners', {
      parentId: parent._id,
      credentialId: parent.credentialId,
      publicKey: parent.publicKey,
      publicKeyRaw: parent.publicKeyRaw,
      userHandle: parent.userHandle,
      rpId: parent.rpId,
      counter: parent.counter,
      ...(parent.transports ? { transports: parent.transports } : {}),
      backupEligible: parent.backupEligible,
      backedUp: parent.backedUp,
      aaguid: parent.aaguid,
      state: 'active',
      createdAt: parent.createdAt,
      lastUsedAt: parent.lastUsedAt,
    })
  }
  const existingRule = await ctx.db
    .query('passkeySignerRules')
    .withIndex('by_credential', (q) =>
      q.eq('credentialId', parent.credentialId)
    )
    .unique()
  if (!existingRule) {
    await ctx.db.insert('passkeySignerRules', {
      parentId: parent._id,
      credentialId: parent.credentialId,
      publicKeyRaw: parent.publicKeyRaw.toLowerCase(),
      ruleId: 0,
      lifecycle: 'proven_usable',
      label: 'Original passkey',
      provenAt: parent.createdAt,
      createdAt: parent.createdAt,
      updatedAt: now,
    })
  }
}

async function syncHealthyRuleIds(
  ctx: MutationCtx,
  parentId: Id<'passkeyCredentials'>,
  healthy: readonly HealthyRule[],
  now: number
): Promise<void> {
  const byCred = new Map<string, number[]>()
  for (const h of healthy) {
    const ids = byCred.get(h.credentialId) ?? []
    ids.push(h.rule.id)
    byCred.set(h.credentialId, ids)
  }
  let moved = false
  for (const [credentialId, ruleIds] of byCred) {
    const row = await ctx.db
      .query('passkeySignerRules')
      .withIndex('by_credential', (q) => q.eq('credentialId', credentialId))
      .unique()
    if (
      !row ||
      row.parentId !== parentId ||
      row.lifecycle === 'quarantined' ||
      row.lifecycle === 'retired'
    ) {
      continue
    }
    if (!ruleIds.includes(row.ruleId)) {
      moved = true
      await ctx.db.patch(row._id, {
        ruleId: ruleIds[0]!,
        updatedAt: now,
      })
    }
  }
  // If a key moved to a new rule id outside Quilltip, its new persistent
  // entries only have default short rent, so clear any earlier paid status.
  if (moved) {
    const rentRow = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_parent', (q) => q.eq('parentId', parentId))
      .unique()
    if (rentRow) {
      await ctx.db.patch(rentRow._id, {
        status: 'unpaid',
        renewAtLedger: 0,
        minLiveUntilLedger: undefined,
        verifiedAtLedger: undefined,
        coveredEntries: undefined,
        nextRetryAt: undefined,
        updatedAt: now,
      })
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Enrollment & second-device proof-of-possession

export const beginEnrollment = internalMutation({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    challenge: v.string(),
    origin: v.string(),
    rpId: v.string(),
    /** Required simulated add fee estimate (stroops); refused if over add cap. */
    estimatedAddFeeStroops: v.string(),
    /**
     * Required estimated 90-day rent-ahead fee (stroops, e.g. ×17 unsigned
     * remove_context_rule(0)); refused before creating a passkey if over the
     * rent cap or if add + rent ceilings exceed the add pool.
     */
    estimatedRentFeeStroops: v.string(),
    /**
     * Required simulated removal fee estimate (stroops); refused before a
     * passkey exists if over recovery cap or recovery pool room.
     */
    estimatedRemovalFeeStroops: v.string(),
    /** Optional live sponsor balance in stroops; enforces add/recovery floors. */
    sponsorBalanceStroops: v.optional(v.string()),
    now: v.number(),
    allowClosedSwitch: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    assertSponsorAllowedForSend({})
    const { parent, account, network } = await requireDeployedParent(
      ctx,
      args.userId
    )
    if (!args.allowClosedSwitch && !backupAddEnabledFor(account)) {
      backupError('BACKUP_OFF', 'Backup passkeys are not enabled.')
    }
    const binding = await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    const guard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    if (guard && guard.intakeState !== 'open') {
      backupError(
        'BACKUP_DRIFT_ACTIVE',
        'Finish recovery before adding a backup passkey.'
      )
    }
    await assertUnderTwoPasskeysLimit(ctx, parent)
    // Before creating a passkey or storing any row, verify add + 90-day rent
    // fit their caps and the add pool (at their ceilings), and a removal fits
    // its cap and the recovery pool (at its ceiling).
    const day = utcDay(args.now)
    const addCommit = enforceBackupFeeCap({
      kind: 'backup_add',
      day,
      estimatedFeeStroops: args.estimatedAddFeeStroops,
      capStroops: BACKUP_ADD_MAX_FEE_STROOPS,
      message: BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
    })
    const rentCommit = enforceBackupFeeCap({
      kind: 'backup_rent',
      day,
      estimatedFeeStroops: args.estimatedRentFeeStroops,
      capStroops: BACKUP_RENT_MAX_FEE_STROOPS,
      code: 'BACKUP_RENT_FEE_OVER_CAP',
      message: BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
    })
    const removalCommit = enforceBackupFeeCap({
      kind: 'backup_remove',
      day,
      estimatedFeeStroops: args.estimatedRemovalFeeStroops,
      capStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS,
      code: 'BACKUP_RECOVERY_FEE_OVER_CAP',
      message:
        'Network fees on Stellar testnet for recovery are too high right now. Nothing changed, and no passkey was created.',
    })
    if (args.sponsorBalanceStroops !== undefined) {
      assertSponsorBalanceFloor(
        args.sponsorBalanceStroops,
        BACKUP_ADD_BALANCE_FLOOR_STROOPS,
        addCommit + rentCommit
      )
      assertSponsorBalanceFloor(
        args.sponsorBalanceStroops,
        BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
        removalCommit
      )
    }
    await checkBackupPoolBudget(ctx, 'add', day, addCommit + rentCommit)
    await checkBackupPoolBudget(ctx, 'recovery', day, removalCommit)

    const enrollmentId = await ctx.db.insert('passkeyBackupEnrollments', {
      parentId: parent._id,
      userId: args.userId,
      account,
      network,
      initiatorSessionId: args.sessionId,
      initiatorCredentialId: binding.credentialId,
      challenge: args.challenge,
      origin: args.origin,
      rpId: args.rpId,
      stage: 'awaiting_candidate',
      issuedAt: args.now,
      expiresAt: args.now + ENROLLMENT_TTL_MS,
      updatedAt: args.now,
    })
    return { enrollmentId, account, network }
  },
})

/**
 * Second device sends its newly created public key; only after recording the
 * validated candidate does the server issue `proofChallenge` and the 6-word
 * verification code binding `(enrollmentId, network, account, rpId,
 * credentialId, publicKeyRaw)`.
 */
export const submitCandidateAndIssueProof = internalMutation({
  args: {
    enrollmentId: v.id('passkeyBackupEnrollments'),
    candidate: v.object({
      credentialId: v.string(),
      publicKey: v.string(),
      publicKeyRaw: v.string(),
      userHandle: v.string(),
      label: v.string(),
      counter: v.number(),
      backupEligible: v.boolean(),
      backedUp: v.boolean(),
      aaguid: v.string(),
      transports: v.optional(v.array(v.string())),
    }),
    proofChallenge: v.string(),
    now: v.number(),
    allowClosedSwitch: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const enrollment = await ctx.db.get(args.enrollmentId)
    if (!enrollment || enrollment.stage !== 'awaiting_candidate') {
      backupError('BACKUP_ENROLLMENT_INVALID', 'Enrollment is not open.')
    }
    if (!args.allowClosedSwitch && !backupAddEnabledFor(enrollment.account)) {
      backupError('BACKUP_OFF', 'Backup passkeys are not enabled.')
    }
    if (args.now >= enrollment.expiresAt) {
      await ctx.db.patch(enrollment._id, {
        stage: 'expired',
        updatedAt: args.now,
      })
      backupError('BACKUP_ENROLLMENT_EXPIRED', 'Enrollment expired.')
    }
    const validated = validateCandidateKey({
      credentialId: args.candidate.credentialId,
      publicKeyRaw: args.candidate.publicKeyRaw,
      label: args.candidate.label,
    })
    const parent = await ctx.db.get(enrollment.parentId)
    if (!parent) backupError('BACKUP_NO_ACCOUNT', 'Account not found.')
    const active = await knownActiveSigners(ctx, parent)
    if (
      active.some(
        (s) =>
          s.credentialId === args.candidate.credentialId ||
          samePublicKey65(s.publicKeyRaw, validated.publicKeyRaw)
      )
    ) {
      backupError(
        'BACKUP_DUPLICATE_KEY',
        'That passkey is already on this account.'
      )
    }
    await assertUnderTwoPasskeysLimit(ctx, parent, {
      candidatePublicKeyRaw: validated.publicKeyRaw,
    })
    const code = backupVerificationCode({
      enrollmentId: String(enrollment._id),
      network: enrollment.network,
      account: enrollment.account,
      rpId: enrollment.rpId,
      credentialId: args.candidate.credentialId,
      publicKeyRaw: validated.publicKeyRaw,
    })
    await ctx.db.patch(enrollment._id, {
      stage: 'awaiting_proof',
      candidate: {
        ...args.candidate,
        publicKeyRaw: validated.publicKeyRaw,
        label: validated.label,
      },
      proofChallenge: args.proofChallenge,
      verificationCode: code,
      updatedAt: args.now,
    })
    return {
      proofChallenge: args.proofChallenge,
      verificationCode: code,
      signerKeyHex: validated.signerKeyHex,
    }
  },
})

export const completeCandidateProof = internalMutation({
  args: {
    enrollmentId: v.id('passkeyBackupEnrollments'),
    proofChallenge: v.string(),
    credentialId: v.string(),
    now: v.number(),
    allowClosedSwitch: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const enrollment = await ctx.db.get(args.enrollmentId)
    if (
      !enrollment ||
      enrollment.stage !== 'awaiting_proof' ||
      !enrollment.candidate ||
      enrollment.proofChallenge !== args.proofChallenge ||
      enrollment.candidate.credentialId !== args.credentialId
    ) {
      backupError('BACKUP_PROOF_INVALID', 'Proof does not match enrollment.')
    }
    if (!args.allowClosedSwitch && !backupAddEnabledFor(enrollment.account)) {
      backupError('BACKUP_OFF', 'Backup passkeys are not enabled.')
    }
    if (args.now >= enrollment.expiresAt) {
      await ctx.db.patch(enrollment._id, {
        stage: 'expired',
        updatedAt: args.now,
      })
      backupError('BACKUP_ENROLLMENT_EXPIRED', 'Enrollment expired.')
    }
    await ctx.db.patch(enrollment._id, {
      stage: 'verified',
      updatedAt: args.now,
    })
    return { verificationCode: enrollment.verificationCode! }
  },
})

// ---------------------------------------------------------------------------
// 2. Add backup passkey (`backup_add`)

export const prepareBackupAdd = internalMutation({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    enrollmentId: v.id('passkeyBackupEnrollments'),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    nonce: v.string(),
    reading: rulesReadingValidator,
    estimatedFeeStroops: v.string(),
    estimatedRentFeeStroops: v.string(),
    estimatedRemovalFeeStroops: v.string(),
    sponsorBalanceStroops: v.optional(v.string()),
    now: v.number(),
    allowClosedSwitch: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    assertSponsorAllowedForSend({})
    const { parent, account } = await requireDeployedParent(ctx, args.userId)
    if (!args.allowClosedSwitch && !backupAddEnabledFor(account)) {
      backupError('BACKUP_OFF', 'Backup passkeys are not enabled.')
    }
    const binding = await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    const guard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    if (guard && guard.intakeState !== 'open') {
      backupError(
        'BACKUP_DRIFT_ACTIVE',
        'Finish recovery before adding a backup passkey.'
      )
    }
    const enrollment = await ctx.db.get(args.enrollmentId)
    if (
      !enrollment ||
      enrollment.parentId !== parent._id ||
      enrollment.stage !== 'verified' ||
      !enrollment.candidate ||
      args.now >= enrollment.expiresAt
    ) {
      backupError(
        'BACKUP_ENROLLMENT_INVALID',
        'Verified enrollment is required before adding a passkey.'
      )
    }
    await assertUnderTwoPasskeysLimit(ctx, parent, {
      reading: args.reading as RulesReading,
      candidatePublicKeyRaw: enrollment.candidate.publicKeyRaw,
    })
    await assertCanPrepareOp(ctx, parent._id, binding.credentialId, args.now)

    const day = utcDay(args.now)
    const recentAdds = (
      await ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_user_signer_created', (q) =>
          q
            .eq('userId', args.userId)
            .eq('approverCredentialId', binding.credentialId)
            .gte('createdAt', args.now - DAY_MS)
        )
        .collect()
    ).filter(
      (o) =>
        o.kind === 'backup_add' &&
        o.status !== 'prepared' &&
        o.status !== 'cancelled' &&
        o.status !== 'expired'
    )
    if (recentAdds.length >= BACKUP_ADD_PER_USER_DAY) {
      backupError('BACKUP_RATE_LIMITED', 'Daily backup passkey limit reached.')
    }
    const addCommit = enforceBackupFeeCap({
      kind: 'backup_add',
      day,
      estimatedFeeStroops: args.estimatedFeeStroops,
      capStroops: BACKUP_ADD_MAX_FEE_STROOPS,
      message: BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
    })
    const rentCommit = enforceBackupFeeCap({
      kind: 'backup_rent',
      day,
      estimatedFeeStroops: args.estimatedRentFeeStroops,
      capStroops: BACKUP_RENT_MAX_FEE_STROOPS,
      code: 'BACKUP_RENT_FEE_OVER_CAP',
      message: BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
    })
    const removalCommit = enforceBackupFeeCap({
      kind: 'backup_remove',
      day,
      estimatedFeeStroops: args.estimatedRemovalFeeStroops,
      capStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS,
      code: 'BACKUP_RECOVERY_FEE_OVER_CAP',
      message:
        'Network fees on Stellar testnet for recovery are too high right now. Nothing changed, and no passkey was created.',
    })
    if (args.sponsorBalanceStroops !== undefined) {
      assertSponsorBalanceFloor(
        args.sponsorBalanceStroops,
        BACKUP_ADD_BALANCE_FLOOR_STROOPS,
        addCommit + rentCommit
      )
      assertSponsorBalanceFloor(
        args.sponsorBalanceStroops,
        BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
        removalCommit
      )
    }
    await checkBackupPoolBudget(ctx, 'add', day, addCommit + rentCommit)
    await checkBackupPoolBudget(ctx, 'recovery', day, removalCommit)

    const known = await knownActiveSigners(ctx, parent)
    const validated = validateCandidateKey({
      credentialId: enrollment.candidate.credentialId,
      publicKeyRaw: enrollment.candidate.publicKeyRaw,
      label: enrollment.candidate.label,
    })
    const checked = assertAddSafeOnReading({
      reading: args.reading as RulesReading,
      expectedWasmHash: effectiveWasmHash(parent, args.expectedWasmHash),
      verifierContractId: args.verifierContractId,
      knownSigners: known,
      approverCredentialId: binding.credentialId,
      candidateSignerKeyHex: validated.signerKeyHex,
      candidatePublicKeyRaw: validated.publicKeyRaw,
    })

    const signatureExpirationLedger =
      checked.complete.ledger + BACKUP_SIG_EXPIRY_LEDGERS
    const maxTime = Math.floor(args.now / 1000) + BACKUP_SUBMIT_TIME_BOUND_S
    const preparedEntryB64 = buildPreparedBackupEntry(
      {
        kind: 'backup_add',
        account,
        verifierContractId: args.verifierContractId,
        name: validated.label,
        signerKeyHex: validated.signerKeyHex,
      },
      { nonce: BigInt(args.nonce), signatureExpirationLedger }
    )

    const opId = await ctx.db.insert('passkeyBackupOps', {
      parentId: parent._id,
      userId: args.userId,
      account,
      enrollmentId: enrollment._id,
      kind: 'backup_add',
      pool: 'add',
      day,
      open: true,
      approverCredentialId: binding.credentialId,
      approverRuleId: checked.approverRule.id,
      approverSessionId: args.sessionId,
      targetCredentialId: enrollment.candidate.credentialId,
      preparedEntryB64,
      preparedNonce: args.nonce,
      signatureExpirationLedger,
      maxTime,
      preparedLedger: checked.complete.ledger,
      preparedNextId: checked.complete.next,
      preparedCount: checked.complete.count,
      maxFeeStroops: addCommit.toString(),
      feeState: 'reserved',
      status: 'prepared',
      createdAt: args.now,
      updatedAt: args.now,
    })

    return {
      opId,
      account,
      approverRuleId: checked.approverRule.id,
      targetCredentialId: enrollment.candidate.credentialId,
      preparedEntryB64,
      signatureExpirationLedger,
      maxTime,
      verificationCode: enrollment.verificationCode!,
    }
  },
})

export const claimBackupAddSubmit = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    signedEntryB64: v.string(),
    /** Optional when the action reads the sponsor sequence number after taking the turn. */
    txHash: v.optional(v.string()),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    /** Required live sponsor native XLM balance in stroops read right before claim. */
    sponsorBalanceStroops: v.string(),
    now: v.number(),
    allowClosedSwitch: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    assertSponsorAllowedForSend({})
    const op = await ctx.db.get(args.opId)
    if (
      !op ||
      op.kind !== 'backup_add' ||
      op.userId !== args.userId ||
      op.status !== 'prepared' ||
      !op.open
    ) {
      backupError('BACKUP_BAD_STATE', 'Prepared add operation not found.')
    }
    if (!args.allowClosedSwitch && !backupAddEnabledFor(op.account)) {
      backupError('BACKUP_OFF', 'Backup passkeys are not enabled.')
    }
    if (args.now >= op.createdAt + BACKUP_PREPARE_TTL_MS) {
      backupError('BACKUP_OP_EXPIRED', 'Prepared operation expired.')
    }
    const { parent } = await requireDeployedParent(ctx, args.userId)
    const binding = await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    if (
      binding.credentialId !== op.approverCredentialId ||
      args.sessionId !== op.approverSessionId
    ) {
      backupError('SIGN_IN_AGAIN', 'Originating session does not match.')
    }
    const guard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    if (guard && guard.intakeState !== 'open') {
      backupError(
        'BACKUP_DRIFT_ACTIVE',
        'Finish recovery before adding a backup passkey.'
      )
    }
    const enrollment = op.enrollmentId
      ? await ctx.db.get(op.enrollmentId)
      : null
    if (!enrollment?.candidate) {
      backupError('BACKUP_ENROLLMENT_INVALID', 'Enrollment missing candidate.')
    }
    // Enforce the two-passkey cap (including any in-flight submitted add) and
    // active-send exclusivity atomically in the claim write.
    await assertUnderTwoPasskeysLimit(ctx, parent, {
      excludeOpId: op._id,
      reading: args.reading as RulesReading,
      candidatePublicKeyRaw: enrollment.candidate.publicKeyRaw,
    })
    const parentOps = await ctx.db
      .query('passkeyBackupOps')
      .withIndex('by_parent_open', (q) =>
        q.eq('parentId', parent._id).eq('open', true)
      )
      .collect()
    if (
      parentOps.some(
        (other) =>
          other._id !== op._id &&
          (other.status === 'submitted' || other.status === 'queued')
      )
    ) {
      backupError(
        'BACKUP_OP_IN_PROGRESS',
        'Another passkey change is already in progress on this account.'
      )
    }
    const today = utcDay(args.now)
    const recentAdds = (
      await ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_user_signer_created', (q) =>
          q
            .eq('userId', args.userId)
            .eq('approverCredentialId', binding.credentialId)
            .gte('createdAt', args.now - DAY_MS)
        )
        .collect()
    ).filter(
      (o) =>
        o.kind === 'backup_add' &&
        o.status !== 'prepared' &&
        o.status !== 'cancelled' &&
        o.status !== 'expired'
    )
    if (recentAdds.length >= BACKUP_ADD_PER_USER_DAY) {
      backupError('BACKUP_RATE_LIMITED', 'Daily backup passkey limit reached.')
    }
    const addPlusRentCommit =
      BigInt(op.maxFeeStroops) + BACKUP_RENT_MAX_FEE_STROOPS
    assertSponsorBalanceFloor(
      args.sponsorBalanceStroops,
      BACKUP_ADD_BALANCE_FLOOR_STROOPS,
      addPlusRentCommit
    )
    assertSponsorBalanceFloor(
      args.sponsorBalanceStroops,
      BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
      BACKUP_RECOVERY_MAX_FEE_STROOPS
    )
    await checkBackupPoolBudget(ctx, 'add', today, addPlusRentCommit, {
      excludeOpId: op._id,
    })
    await checkBackupPoolBudget(
      ctx,
      'recovery',
      today,
      BACKUP_RECOVERY_MAX_FEE_STROOPS,
      { excludeOpId: op._id }
    )
    const known = await knownActiveSigners(ctx, parent)
    const approverSigner = known.find(
      (s) => s.credentialId === op.approverCredentialId
    )
    const approverKeyHex = approverSigner
      ? signerKeyHexFor(
          approverSigner.publicKeyRaw,
          approverSigner.credentialId
        )
      : null
    if (!approverKeyHex) {
      backupError('APPROVER_RULE_UNHEALTHY', 'Approver key unavailable.')
    }
    const candKeyHex = signerKeyHexFor(
      enrollment.candidate.publicKeyRaw,
      enrollment.candidate.credentialId
    )!
    assertAddSafeOnReading({
      reading: args.reading as RulesReading,
      expectedWasmHash: effectiveWasmHash(parent, args.expectedWasmHash),
      verifierContractId: args.verifierContractId,
      knownSigners: known,
      approverCredentialId: op.approverCredentialId,
      candidateSignerKeyHex: candKeyHex,
      candidatePublicKeyRaw: enrollment.candidate.publicKeyRaw,
    })
    verifySignedBackupEntry({
      preparedEntryB64: op.preparedEntryB64,
      signedEntryB64: args.signedEntryB64,
      expectedAccount: op.account,
      expectedNonce: op.preparedNonce,
      expectedSignatureExpirationLedger: op.signatureExpirationLedger,
      approverRuleId: op.approverRuleId,
      verifierContractId: args.verifierContractId,
      approverSignerKeyHex: approverKeyHex,
    })
    const turn = await askTurn(ctx, backupAsk(op))
    if (!turn.turn || !args.txHash) {
      await ctx.db.patch(op._id, {
        status: 'queued',
        day: today,
        signedEntryB64: args.signedEntryB64,
        txHash: undefined,
        txHashes: [],
        sendCount: 0,
        feeState: 'open',
        updatedAt: args.now,
      })
      await ctx.scheduler.runAfter(
        BACKUP_FOLLOW_UP_DELAY_MS,
        internal.passkeyBackup.followUpBackupOp,
        { opId: op._id }
      )
      return turn.turn
        ? { txHash: '', queued: false as const, held: turn.held }
        : { txHash: '', queued: true as const }
    }
    await ctx.db.patch(op._id, {
      status: 'submitted',
      day: today,
      signedEntryB64: args.signedEntryB64,
      txHash: args.txHash,
      txHashes: [args.txHash],
      sendCount: 1,
      feeState: 'open',
      updatedAt: args.now,
    })
    await ctx.scheduler.runAfter(
      BACKUP_FOLLOW_UP_DELAY_MS,
      internal.passkeyBackup.followUpBackupOp,
      { opId: op._id }
    )
    return { txHash: args.txHash, queued: false as const, held: turn.held }
  },
})

export const reconcileBackupAdd = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    actualFeeStroops: v.optional(v.string()),
    /** Transaction hashes whose fee is already included in `actualFeeStroops`. */
    observedFeeTxHashes: v.optional(v.array(v.string())),
    /**
     * Transaction hashes proven not to be in any ledger past
     * `signatureExpirationLedger`. Fee is booked as `absent` (0) only when
     * every hash submitted for this op appears here.
     */
    provenAbsentTxHashes: v.optional(v.array(v.string())),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (
      !op ||
      op.kind !== 'backup_add' ||
      (op.status !== 'submitted' && op.status !== 'queued')
    ) {
      return { state: 'noop' as const }
    }
    const reading = args.reading as RulesReading
    if (reading.state !== 'complete') {
      return { state: 'incomplete' as const }
    }
    const parent = await ctx.db.get(op.parentId)
    const enrollment = op.enrollmentId
      ? await ctx.db.get(op.enrollmentId)
      : null
    if (!parent || !enrollment?.candidate) {
      backupError('BACKUP_BAD_STATE', 'Missing parent or enrollment.')
    }
    const cand = enrollment.candidate
    const candKeyHex = signerKeyHexFor(cand.publicKeyRaw, cand.credentialId)!
    const foundRule = reading.rules.find(
      (r) =>
        r.type === 'Default' &&
        r.validUntil === null &&
        r.policies.length === 0 &&
        r.signers.length === 1 &&
        r.signers[0]?.kind === 'External' &&
        r.signers[0].verifier === args.verifierContractId &&
        r.signers[0].keyHex.toLowerCase() === candKeyHex.toLowerCase()
    )
    if (foundRule) {
      await ensureConvertedWithBirthSigner(ctx, parent, args.now)
      const existingSigner = await ctx.db
        .query('passkeySigners')
        .withIndex('by_credential', (q) =>
          q.eq('credentialId', cand.credentialId)
        )
        .unique()
      if (!existingSigner) {
        await ctx.db.insert('passkeySigners', {
          parentId: parent._id,
          credentialId: cand.credentialId,
          publicKey: cand.publicKey,
          publicKeyRaw: cand.publicKeyRaw,
          userHandle: cand.userHandle,
          rpId: enrollment.rpId,
          counter: cand.counter,
          ...(cand.transports ? { transports: cand.transports } : {}),
          backupEligible: cand.backupEligible,
          backedUp: cand.backedUp,
          aaguid: cand.aaguid,
          state: 'active',
          createdAt: args.now,
          lastUsedAt: args.now,
        })
      }
      const existingRule = await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) =>
          q.eq('credentialId', cand.credentialId)
        )
        .unique()
      if (!existingRule) {
        await ctx.db.insert('passkeySignerRules', {
          parentId: parent._id,
          credentialId: cand.credentialId,
          publicKeyRaw: cand.publicKeyRaw,
          ruleId: foundRule.id,
          lifecycle: 'added_unproven',
          label: cand.label,
          createdAt: args.now,
          updatedAt: args.now,
        })
      }
      await ctx.db.patch(enrollment._id, {
        stage: 'completed',
        updatedAt: args.now,
      })
      const neverSent =
        op.status === 'queued' &&
        (op.sendCount ?? 0) === 0 &&
        (!op.txHashes || op.txHashes.length === 0) &&
        !op.txHash
      // If actual fee is absent on a landed tx, book maxFeeStroops rather than
      // 0 so the pool never under-counts what the network took.
      const fee = neverSent
        ? BigInt(0)
        : (parsePositiveStroops(args.actualFeeStroops ?? op.actualFeeStroops) ??
          BigInt(op.maxFeeStroops))
      if (fee > BigInt(0)) {
        await addBackupPoolSpend(ctx, 'add', op.day, fee)
      }
      await ctx.db.patch(op._id, {
        status: 'landed',
        open: undefined,
        signedEntryB64: undefined,
        landedLedger: reading.ledger,
        targetRuleId: foundRule.id,
        ...(fee > BigInt(0) ? { actualFeeStroops: fee.toString() } : {}),
        feeState: fee > BigInt(0) ? 'paid' : 'absent',
        updatedAt: args.now,
      })
      await leaveTurn(ctx, backupAsk(op).ref)
      // Mark 90-day rent-ahead as `unpaid` with a living backup key until the
      // post-add ExtendFootprintTTL + liveUntilLedgerSeq read proves all 5
      // entries are extended.
      const existingRent = await ctx.db
        .query('passkeyBackupRent')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .unique()
      if (existingRent) {
        await ctx.db.patch(existingRent._id, {
          status: 'unpaid',
          hasLivingBackup: true,
          renewAtLedger: 0,
          updatedAt: args.now,
        })
      } else {
        await ctx.db.insert('passkeyBackupRent', {
          parentId: parent._id,
          userId: op.userId,
          account: op.account,
          status: 'unpaid',
          hasLivingBackup: true,
          renewAtLedger: 0,
          attempts: 0,
          failureCount: 0,
          updatedAt: args.now,
        })
      }
      // Automatically schedule post-add 90-day rent payment when sponsoring is
      // enabled (never when SPONSOR_ENABLED is off or SPONSOR_SEND_STOP is on).
      if (sponsorEnabled()) {
        await ctx.scheduler.runAfter(
          BACKUP_POST_ADD_RENT_DELAY_MS,
          internal.passkeyBackup.payPostAddBackupRent,
          { userId: op.userId }
        )
      }
      return { state: 'landed' as const, ruleId: foundRule.id }
    }

    // Not landed yet: wait past server-chosen signatureExpirationLedger.
    const observedFee = parsePositiveStroops(
      args.actualFeeStroops ?? op.actualFeeStroops
    )
    if (reading.ledger <= op.signatureExpirationLedger) {
      if (observedFee !== null && op.actualFeeStroops === undefined) {
        await ctx.db.patch(op._id, {
          actualFeeStroops: observedFee.toString(),
          updatedAt: args.now,
        })
        await leaveTurn(ctx, backupAsk(op).ref)
      }
      return { state: 'waiting_signature_expiry' as const }
    }
    const neverSent =
      op.status === 'queued' &&
      (op.sendCount ?? 0) === 0 &&
      (!op.txHashes || op.txHashes.length === 0) &&
      !op.txHash &&
      observedFee === null
    const { allProvenAbsent, charged } = neverSent
      ? { allProvenAbsent: true, charged: BigInt(0) }
      : computeNotLandedFeeCharge({
          op,
          observedFee,
          provenAbsentTxHashes: args.provenAbsentTxHashes,
          observedFeeTxHashes: args.observedFeeTxHashes,
        })
    if (allProvenAbsent) {
      await ctx.db.patch(op._id, {
        status: 'not_landed',
        open: undefined,
        signedEntryB64: undefined,
        feeState: 'absent',
        updatedAt: args.now,
      })
    } else {
      await addBackupPoolSpend(ctx, 'add', op.day, charged)
      await ctx.db.patch(op._id, {
        status: 'not_landed',
        open: undefined,
        signedEntryB64: undefined,
        actualFeeStroops: charged.toString(),
        feeState: 'paid',
        updatedAt: args.now,
      })
    }
    await leaveTurn(ctx, backupAsk(op).ref)
    return { state: 'not_landed' as const }
  },
})

/**
 * Marks an `added_unproven` backup key as `proven_usable` once a live session
 * bound to that exact key has signed in and completed a verified assertion
 * under its own `ruleId`.
 */
export const markSignerProvenUsable = internalMutation({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    credentialId: v.string(),
    ruleId: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const { parent } = await requireDeployedParent(ctx, args.userId)
    const binding = await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    if (binding.credentialId !== args.credentialId) {
      backupError(
        'SIGN_IN_AGAIN',
        'Only the passkey being proved may mark itself usable.'
      )
    }
    const ruleRow = await ctx.db
      .query('passkeySignerRules')
      .withIndex('by_credential', (q) =>
        q.eq('credentialId', args.credentialId)
      )
      .unique()
    if (
      !ruleRow ||
      ruleRow.parentId !== parent._id ||
      ruleRow.ruleId !== args.ruleId
    ) {
      backupError('BACKUP_SIGNER_NOT_FOUND', 'Passkey rule not found.')
    }
    if (
      ruleRow.lifecycle === 'quarantined' ||
      ruleRow.lifecycle === 'retired'
    ) {
      backupError('BACKUP_SIGNER_RETIRED', 'That passkey is no longer active.')
    }
    if (ruleRow.lifecycle !== 'proven_usable') {
      await ctx.db.patch(ruleRow._id, {
        lifecycle: 'proven_usable',
        provenAt: args.now,
        updatedAt: args.now,
      })
    }
    return { lifecycle: 'proven_usable' as const }
  },
})

// ---------------------------------------------------------------------------
// 3. Remove or expire a rule (`backup_remove` / `backup_expire`)

/**
 * Prepares `backup_remove` or `backup_expire`.
 * Changes nothing for the other key — no quarantine, no generation bump, no
 * session deletion, no `savedTips` end, and no intake closure.
 * Remains available even when `PASSKEY_BACKUP` is closed so a holder with 2+
 * keys is never stranded.
 */
export const prepareBackupRemoval = internalMutation({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    recoveryId: v.string(),
    kind: v.union(v.literal('backup_remove'), v.literal('backup_expire')),
    targetRuleId: v.number(),
    /**
     * Required three-form reason:
     * - `{ kind: 'lost', lostCredentialId }`: lost-device recovery (unproven
     *   survivor may sign; every rule carrying that 65-byte public key goes
     *   first, then unknown/extra rules).
     * - `{ kind: 'stray' }`: remove an unknown rule or duplicate healthy rule
     *   while keeping every known key active (signing key must be proven).
     * - `{ kind: 'replace', replaceCredentialId }`: voluntary removal of
     *   another known key (signing key must be proven; every rule carrying
     *   that 65-byte public key goes first, then unknown rules).
     */
    reason: removalReasonValidator,
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    nonce: v.string(),
    reading: rulesReadingValidator,
    /** Required simulated call fee estimate (stroops); refused if over cap. */
    estimatedFeeStroops: v.string(),
    /** Optional live sponsor balance in stroops; enforces recovery floor. */
    sponsorBalanceStroops: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const { parent, account } = await requireDeployedParent(ctx, args.userId)
    const binding = await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    const guard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    const inClosedRecovery = guard?.intakeState === 'closed_recovery'
    // A new `lost` list may take over an unfinished `stray` list (even while
    // an old stray change is still submitted). A `lost` or `replace` list is
    // never taken over.
    const isTakeover =
      inClosedRecovery &&
      guard.recoveryReason?.kind === 'stray' &&
      args.reason.kind === 'lost'
    const isContinuation =
      !isTakeover && inClosedRecovery && guard.landedRemovalsInRecovery > 0

    const { openSubmitted } = await assertCanPrepareOp(
      ctx,
      parent._id,
      binding.credentialId,
      args.now,
      { allowWhileSubmittedStray: isTakeover }
    )

    if (isContinuation) {
      // In a `stray` list nobody is accused, so any known proven passkey may
      // continue the fixed list. Other lists require the starting passkey.
      if (
        guard.recoveryReason?.kind !== 'stray' &&
        guard.recoveryApproverCredentialId !== undefined &&
        binding.credentialId !== guard.recoveryApproverCredentialId
      ) {
        backupError(
          'SIGN_IN_AGAIN',
          'Finish recovery using the same passkey that started it.'
        )
      }
      if (!sameRemovalReason(guard.recoveryReason, args.reason)) {
        backupError(
          'BACKUP_RECOVERY_REASON_MISMATCH',
          'Continue recovery with the same reason that started it.'
        )
      }
      if (
        guard.closedByRecoveryId !== undefined &&
        args.recoveryId !== guard.closedByRecoveryId
      ) {
        backupError(
          'BACKUP_RECOVERY_SUPERSEDED',
          'This removal step belongs to another recovery.'
        )
      }
    }

    const reservedEntry = isContinuation
      ? guard.recoveryRuleReserves?.find((e) => e.ruleId === args.targetRuleId)
      : undefined
    // A rule with a pre-reserved cap in a started recovery (at least one
    // removal landed) may proceed while SPONSOR_ENABLED is off, unless the
    // global SPONSOR_SEND_STOP is on. New recoveries, take-overs, deferred
    // rules, and newly appeared rules require SPONSOR_ENABLED to be on.
    assertSponsorAllowedForSend({
      allowWhileDisabled: Boolean(isContinuation && reservedEntry),
    })

    const today = utcDay(args.now)
    const estimatedFee = parsePositiveStroops(args.estimatedFeeStroops)
    if (estimatedFee === null) {
      backupError('BACKUP_INVALID_FEE', 'Fee estimate must be positive.')
    }
    enforceBackupFeeCap({
      kind: args.kind,
      day: today,
      estimatedFeeStroops: args.estimatedFeeStroops,
      capStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS,
      message: BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE,
    })

    // Daily per-signer quota counts only the first claimed removal of each
    // recovery list; later removals and unclaimed prepares are never counted.
    if (!isContinuation) {
      const recentRecoveryStarts = (
        await ctx.db
          .query('passkeyBackupOps')
          .withIndex('by_user_signer_created', (q) =>
            q
              .eq('userId', args.userId)
              .eq('approverCredentialId', binding.credentialId)
              .gte('createdAt', args.now - DAY_MS)
          )
          .collect()
      ).filter(
        (o) =>
          (o.kind === 'backup_remove' || o.kind === 'backup_expire') &&
          o.isFirstInRecovery === true
      )
      if (
        recentRecoveryStarts.length >= BACKUP_RECOVERY_REMOVALS_PER_SIGNER_DAY
      ) {
        backupError(
          'BACKUP_RECOVERY_LIMIT',
          'Daily recovery removal limit reached for this passkey.'
        )
      }
    }

    const accountKeys = await allAccountKeys(ctx, parent, guard)
    const wasmHash = effectiveWasmHash(parent, args.expectedWasmHash)
    const readingObj = args.reading as RulesReading
    // In a started recovery continuation, finish the fixed target list first.
    // A take-over always builds a fresh list from the chain.
    let fixedRecoveryTargets: readonly number[] | undefined
    if (isContinuation && guard.recoveryTargetRuleIds !== undefined) {
      const activeIds =
        readingObj.state === 'complete'
          ? new Set(
              readingObj.rules
                .filter(
                  (r) =>
                    r.validUntil === null || r.validUntil >= readingObj.ledger
                )
                .map((r) => r.id)
            )
          : null
      const fixedStillActive =
        activeIds === null ||
        guard.recoveryTargetRuleIds.some((id) => activeIds.has(id))
      if (fixedStillActive) {
        fixedRecoveryTargets = guard.recoveryTargetRuleIds
      } else {
        assertSponsorAllowedForSend({ allowWhileDisabled: false })
      }
    }

    const excludedTarget =
      isTakeover && openSubmitted?.targetRuleId !== undefined
        ? openSubmitted.targetRuleId
        : undefined
    const expireAtLedger =
      readingObj.state === 'complete'
        ? isTakeover
          ? readingObj.ledger + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
          : readingObj.ledger + BACKUP_EXPIRE_AHEAD_LEDGERS
        : undefined
    const planned = planBackupRemoval({
      reason: args.reason,
      opKind: args.kind,
      reading: readingObj,
      expectedWasmHash: wasmHash,
      verifierContractId: args.verifierContractId,
      accountKeys,
      approverCredentialId: binding.credentialId,
      targetRuleId: args.targetRuleId,
      ...(fixedRecoveryTargets !== undefined ? { fixedRecoveryTargets } : {}),
      ...(excludedTarget !== undefined
        ? {
            excludedApproverRuleId: excludedTarget,
            excludedFirstTargetRuleId: excludedTarget,
          }
        : {}),
      ...(expireAtLedger !== undefined ? { expireAtLedger } : {}),
    })

    let opDay = today
    let maxFeeStroops: bigint
    let reservedFromRecovery = false
    let promptsTodayCount = 1
    let deferredCount = 0

    if (!isContinuation) {
      const oldUnclaimedToday =
        isTakeover && guard.recoveryReservedDay === today
          ? (guard.recoveryRuleReserves ?? []).reduce(
              (sum, e) => sum + BigInt(e.reserveStroops),
              BigInt(0)
            )
          : BigInt(0)
      const availableRecovery = await availableBackupPoolStroops(
        ctx,
        'recovery',
        today,
        oldUnclaimedToday > BigInt(0)
          ? { extraReleasedStroops: oldUnclaimedToday }
          : undefined
      )
      const reserves = planRecoveryReserves({
        orderedTargetRuleIds: planned.orderedTargetRuleIds,
        rules: planned.complete.rules,
        availablePoolStroops: availableRecovery,
      })
      if (args.sponsorBalanceStroops !== undefined) {
        assertSponsorBalanceFloor(
          args.sponsorBalanceStroops,
          BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
          reserves.totalReservedStroops
        )
      }
      maxFeeStroops = reserves.firstRuleReserveStroops
      promptsTodayCount = reserves.reservedRuleIds.length
      deferredCount = reserves.deferredRuleIds.length
    } else if (reservedEntry) {
      opDay = guard.recoveryReservedDay ?? today
      maxFeeStroops = BigInt(reservedEntry.reserveStroops)
      reservedFromRecovery = true
      if (args.sponsorBalanceStroops !== undefined) {
        assertSponsorBalanceFloor(
          args.sponsorBalanceStroops,
          BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
          maxFeeStroops
        )
      }
      promptsTodayCount = (guard.recoveryRuleReserves ?? []).length
      deferredCount = (guard.recoveryDeferredRuleIds ?? []).length
    } else {
      // Deferred rule or later-appeared rule: requires today's pool room.
      const baseReserve = recoveryRuleReserveStroops({
        isFirstInRecovery: false,
        hasPolicy: planned.targetRule.policies.length > 0,
      })
      const commit = estimatedFee > baseReserve ? estimatedFee : baseReserve
      await checkBackupPoolBudget(ctx, 'recovery', today, commit)
      if (args.sponsorBalanceStroops !== undefined) {
        assertSponsorBalanceFloor(
          args.sponsorBalanceStroops,
          BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
          commit
        )
      }
      maxFeeStroops = commit
      promptsTodayCount = 1
      deferredCount = Math.max(0, planned.orderedTargetRuleIds.length - 1)
    }

    const signatureExpirationLedger =
      planned.complete.ledger +
      (isTakeover
        ? BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS
        : BACKUP_SIG_EXPIRY_LEDGERS)
    const targetValidUntil =
      args.kind === 'backup_expire'
        ? isTakeover
          ? signatureExpirationLedger + 1
          : planned.complete.ledger + BACKUP_EXPIRE_AHEAD_LEDGERS
        : undefined
    // Never prepare an expiry approval whose target end ledger is at or after
    // the rule's own expiry: the contract accepts any future end ledger even
    // after the rule has ended, which would extend or revive the rule.
    if (
      args.kind === 'backup_expire' &&
      targetValidUntil !== undefined &&
      planned.targetRule.validUntil !== null &&
      planned.targetRule.validUntil <= targetValidUntil
    ) {
      backupError(
        'BACKUP_RULE_ENDING_SOON',
        'That rule ends by itself in a few minutes. Try again then.'
      )
    }
    const maxTime =
      Math.floor(args.now / 1000) +
      (isTakeover
        ? BACKUP_TAKEOVER_SUBMIT_TIME_BOUND_S
        : args.kind === 'backup_expire'
          ? BACKUP_EXPIRE_MAX_TIME_S
          : BACKUP_SUBMIT_TIME_BOUND_S)

    const preparedEntryB64 = buildPreparedBackupEntry(
      args.kind === 'backup_expire'
        ? {
            kind: 'backup_expire',
            account,
            targetRuleId: args.targetRuleId,
            targetValidUntil: targetValidUntil!,
          }
        : {
            kind: 'backup_remove',
            account,
            targetRuleId: args.targetRuleId,
          },
      { nonce: BigInt(args.nonce), signatureExpirationLedger }
    )

    const opId = await ctx.db.insert('passkeyBackupOps', {
      parentId: parent._id,
      userId: args.userId,
      account,
      recoveryId: args.recoveryId,
      kind: args.kind,
      pool: 'recovery',
      day: opDay,
      open: true,
      approverCredentialId: binding.credentialId,
      approverRuleId: planned.approverRule.id,
      approverSessionId: args.sessionId,
      targetRuleId: args.targetRuleId,
      ...(planned.targetCredentialId
        ? { targetCredentialId: planned.targetCredentialId }
        : {}),
      reason: args.reason,
      ...(isContinuation && guard.recoveryListSeq !== undefined
        ? { recoveryListSeq: guard.recoveryListSeq }
        : {}),
      ...(targetValidUntil !== undefined ? { targetValidUntil } : {}),
      preparedEntryB64,
      preparedNonce: args.nonce,
      signatureExpirationLedger,
      maxTime,
      preparedLedger: planned.complete.ledger,
      preparedNextId: planned.complete.next,
      preparedCount: planned.complete.count,
      maxFeeStroops: maxFeeStroops.toString(),
      ...(reservedFromRecovery ? { reservedFromRecovery: true } : {}),
      feeState: 'reserved',
      status: 'prepared',
      createdAt: args.now,
      updatedAt: args.now,
    })

    // Derive the sheet's `names` strictly from the op's stored `reason`
    // (never from the client request), using the same public-key handle
    // grouping as `myPasskeys.passkeys[].id`. For `continue`, `args.reason`
    // was validated above against `guard.recoveryReason`.
    let targetPasskeyId: string | null = null
    if (args.reason.kind !== 'stray') {
      const namedCredId =
        args.reason.kind === 'lost'
          ? args.reason.lostCredentialId
          : args.reason.replaceCredentialId
      const signerRuleRows = await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .collect()
      const activeRuleRows = signerRuleRows.filter(
        (r) => r.lifecycle !== 'retired' && r.lifecycle !== 'quarantined'
      )
      const activeHandleByPub65 = new Map<string, string>()
      if (activeRuleRows.length > 0) {
        for (const r of activeRuleRows) {
          const pub65 = r.publicKeyRaw.toLowerCase().slice(0, 130)
          if (pub65.length === 130 && !activeHandleByPub65.has(pub65)) {
            activeHandleByPub65.set(pub65, String(r._id))
          }
        }
      } else {
        const pub65 = parent.publicKeyRaw.toLowerCase().slice(0, 130)
        if (pub65.length === 130) {
          activeHandleByPub65.set(pub65, PRIMARY_PASSKEY_HANDLE)
        }
      }
      const namedRuleRow =
        signerRuleRows.find((r) => r.credentialId === namedCredId) ?? null
      const namedPub65 = (
        namedRuleRow?.publicKeyRaw ??
        (parent.credentialId === namedCredId ? parent.publicKeyRaw : '')
      )
        .toLowerCase()
        .slice(0, 130)
      const firstRowForPub =
        namedPub65.length === 130
          ? (signerRuleRows.find(
              (r) => r.publicKeyRaw.toLowerCase().slice(0, 130) === namedPub65
            ) ?? namedRuleRow)
          : namedRuleRow
      if (namedPub65.length === 130 && activeHandleByPub65.has(namedPub65)) {
        targetPasskeyId = activeHandleByPub65.get(namedPub65)!
      } else if (firstRowForPub) {
        targetPasskeyId = String(firstRowForPub._id)
      }
    }

    return {
      opId,
      account,
      approverRuleId: planned.approverRule.id,
      targetRuleId: args.targetRuleId,
      names: {
        reason: args.reason.kind,
        passkeyId: targetPasskeyId,
      },
      ...(targetValidUntil !== undefined ? { targetValidUntil } : {}),
      preparedEntryB64,
      signatureExpirationLedger,
      maxTime,
      orderedTargetRuleIds: planned.orderedTargetRuleIds,
      promptsTodayCount,
      deferredCount,
      // Full-rule disclosure for the UI.
      activeOtherRules: [
        ...planned.classification.healthy
          .filter((h) => h.rule.id !== planned.approverRule.id)
          .map((h) => ({
            id: h.rule.id,
            name: h.rule.name,
            type: h.rule.type,
            known: true,
            credentialId: h.credentialId,
          })),
        ...planned.classification.unknownActive.map((r) => ({
          id: r.id,
          name: r.name,
          type: r.type,
          known: false,
          credentialId: null,
        })),
      ],
    }
  },
})

/**
 * Atomic submit claim only after a fresh complete account reading, checked
 * signed-entry verification (including exact server-chosen
 * `signatureExpirationLedger`), sponsor/balance checks, and per-rule reserve
 * or raised-reserve reservation.
 *
 * Atomically in one write:
 * 1. Fixes the recovery target list & reserves per-rule caps (first claim), or
 *    transfers/raises the single rule's reserve (continuation claim);
 * 2. Marks op `submitted` with `signedEntryB64`, `txHash`, `txHashes`, `sendCount`;
 * 3. Quarantines target Quilltip signer(s);
 * 4. Ends non-survivor waiting/unsigned `savedTips` and unsigned `practiceGrants`;
 * 5. Advances `convertedGeneration` preserving only the submitting session;
 * 6. Sets `passkeyAccountGuards.intakeState = 'closed_recovery'`;
 * 7. Schedules `followUpBackupOp` so reconciliation never relies on the caller.
 */
export const claimBackupRemovalSubmit = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    signedEntryB64: v.string(),
    /** Optional when the action reads the sponsor sequence number after taking the turn. */
    txHash: v.optional(v.string()),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    /** Required full max fee of the signed transaction (base + buffered resource fee). */
    submittedMaxFeeStroops: v.string(),
    /** Required live sponsor native XLM balance in stroops read right before claim. */
    sponsorBalanceStroops: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (
      !op ||
      (op.kind !== 'backup_remove' && op.kind !== 'backup_expire') ||
      op.userId !== args.userId ||
      op.status !== 'prepared' ||
      !op.open ||
      !op.reason ||
      op.targetRuleId === undefined
    ) {
      backupError('BACKUP_BAD_STATE', 'Prepared removal operation not found.')
    }
    if (args.now >= op.createdAt + BACKUP_PREPARE_TTL_MS) {
      backupError('BACKUP_OP_EXPIRED', 'Prepared operation expired.')
    }
    const { parent } = await requireDeployedParent(ctx, args.userId)
    const binding = await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    if (
      binding.credentialId !== op.approverCredentialId ||
      args.sessionId !== op.approverSessionId
    ) {
      backupError('SIGN_IN_AGAIN', 'Originating session does not match.')
    }

    const existingGuard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    const inClosedRecovery = existingGuard?.intakeState === 'closed_recovery'
    const isTakeover =
      inClosedRecovery &&
      existingGuard.recoveryReason?.kind === 'stray' &&
      op.reason.kind === 'lost'
    const isContinuation =
      !isTakeover &&
      inClosedRecovery &&
      existingGuard.landedRemovalsInRecovery > 0

    if (isContinuation) {
      // Every list has its own sequence number so a superseded list can never
      // claim another removal once a take-over has occurred.
      if (
        existingGuard.recoveryListSeq !== undefined &&
        op.recoveryListSeq !== existingGuard.recoveryListSeq
      ) {
        backupError(
          'BACKUP_RECOVERY_SUPERSEDED',
          'That recovery list was replaced by a newer lost-passkey recovery.'
        )
      }
      if (
        existingGuard.recoveryReason?.kind !== 'stray' &&
        existingGuard.recoveryApproverCredentialId !== undefined &&
        op.approverCredentialId !== existingGuard.recoveryApproverCredentialId
      ) {
        backupError(
          'SIGN_IN_AGAIN',
          'Finish recovery using the same passkey that started it.'
        )
      }
      if (!sameRemovalReason(existingGuard.recoveryReason, op.reason)) {
        backupError(
          'BACKUP_RECOVERY_REASON_MISMATCH',
          'Recovery reason changed since recovery started.'
        )
      }
    }

    const reservedEntry = isContinuation
      ? existingGuard.recoveryRuleReserves?.find(
          (e) => e.ruleId === op.targetRuleId
        )
      : undefined
    assertSponsorAllowedForSend({
      allowWhileDisabled: Boolean(isContinuation && reservedEntry),
    })

    // One open sending at a time: refuse any second submitted/queued op or
    // open raised reserve, except when a `lost` take-over claims while an old
    // `stray` removal is still submitted (in which case the new op is queued
    // and sent only after the old op is booked).
    const parentOps = await ctx.db
      .query('passkeyBackupOps')
      .withIndex('by_parent_open', (q) =>
        q.eq('parentId', parent._id).eq('open', true)
      )
      .collect()
    const allowedTakeoverPredecessor = (other: Doc<'passkeyBackupOps'>) =>
      isTakeover &&
      other.status === 'submitted' &&
      (other.kind === 'backup_remove' || other.kind === 'backup_expire')
    const unsentQueuedStrayPredecessor = (other: Doc<'passkeyBackupOps'>) =>
      isTakeover &&
      other.status === 'queued' &&
      !other.waitingForOpId &&
      (other.kind === 'backup_remove' || other.kind === 'backup_expire') &&
      (other.sendCount ?? 0) === 0 &&
      !other.txHash
    if (
      parentOps.some(
        (other) =>
          other._id !== op._id &&
          ((other.status === 'queued' &&
            !unsentQueuedStrayPredecessor(other)) ||
            (other.isRaisedReserve === true &&
              !allowedTakeoverPredecessor(other)))
      )
    ) {
      backupError(
        'BACKUP_OP_IN_PROGRESS',
        'Another passkey change is already in progress on this account.'
      )
    }
    const supersededUnsentQueued = parentOps.filter(
      (other) => other._id !== op._id && unsentQueuedStrayPredecessor(other)
    )
    const openSubmitted =
      parentOps.find(
        (other) => other._id !== op._id && other.status === 'submitted'
      ) ?? null
    if (openSubmitted) {
      if (
        !isTakeover ||
        (openSubmitted.kind !== 'backup_remove' &&
          openSubmitted.kind !== 'backup_expire')
      ) {
        backupError(
          'BACKUP_OP_IN_PROGRESS',
          'Another passkey change is already in progress on this account.'
        )
      }
      // Take-over approval must outlive the open old change by at least 12
      // ledgers so it can still be sent once the old approval expires.
      if (
        op.signatureExpirationLedger <
        openSubmitted.signatureExpirationLedger +
          BACKUP_TAKEOVER_MIN_MARGIN_LEDGERS
      ) {
        backupError(
          'BACKUP_TAKEOVER_EXPIRY_TOO_SHORT',
          'Prepare a fresh approval so it outlives the change already in flight.'
        )
      }
    }

    // Re-check the daily per-signer recovery-start count atomically in the
    // claim write (prepared changes are never counted).
    if (!isContinuation) {
      const recentRecoveryStarts = (
        await ctx.db
          .query('passkeyBackupOps')
          .withIndex('by_user_signer_created', (q) =>
            q
              .eq('userId', args.userId)
              .eq('approverCredentialId', op.approverCredentialId)
              .gte('createdAt', args.now - DAY_MS)
          )
          .collect()
      ).filter(
        (o) =>
          (o.kind === 'backup_remove' || o.kind === 'backup_expire') &&
          o.isFirstInRecovery === true
      )
      if (
        recentRecoveryStarts.length >= BACKUP_RECOVERY_REMOVALS_PER_SIGNER_DAY
      ) {
        backupError(
          'BACKUP_RECOVERY_LIMIT',
          'Daily recovery removal limit reached for this passkey.'
        )
      }
    }

    const accountKeys = await allAccountKeys(ctx, parent, existingGuard)
    const approverKey = accountKeys.find(
      (k) => k.active && k.credentialId === op.approverCredentialId
    )
    const approverKeyHex = approverKey
      ? signerKeyHexFor(approverKey.publicKeyRaw, approverKey.credentialId)
      : null
    if (!approverKey || !approverKeyHex) {
      backupError('APPROVER_RULE_UNHEALTHY', 'Approver key unavailable.')
    }

    const wasmHash = effectiveWasmHash(parent, args.expectedWasmHash)
    const readingObj = args.reading as RulesReading
    let fixedRecoveryTargets: readonly number[] | undefined
    if (isContinuation && existingGuard.recoveryTargetRuleIds !== undefined) {
      const activeIds =
        readingObj.state === 'complete'
          ? new Set(
              readingObj.rules
                .filter(
                  (r) =>
                    r.validUntil === null || r.validUntil >= readingObj.ledger
                )
                .map((r) => r.id)
            )
          : null
      const fixedStillActive =
        activeIds === null ||
        existingGuard.recoveryTargetRuleIds.some((id) => activeIds.has(id))
      if (fixedStillActive) {
        fixedRecoveryTargets = existingGuard.recoveryTargetRuleIds
      } else {
        assertSponsorAllowedForSend({ allowWhileDisabled: false })
      }
    }

    const excludedTarget =
      isTakeover && openSubmitted?.targetRuleId !== undefined
        ? openSubmitted.targetRuleId
        : undefined
    const expireAtLedger =
      op.kind === 'backup_expire' && op.targetValidUntil !== undefined
        ? op.targetValidUntil
        : readingObj.state === 'complete'
          ? isTakeover
            ? readingObj.ledger + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
            : readingObj.ledger + BACKUP_EXPIRE_AHEAD_LEDGERS
          : undefined
    // Fresh complete account re-read & strict ordering check before mutating DB.
    const planned = planBackupRemoval({
      reason: op.reason,
      opKind: op.kind,
      reading: readingObj,
      expectedWasmHash: wasmHash,
      verifierContractId: args.verifierContractId,
      accountKeys,
      approverCredentialId: op.approverCredentialId,
      approverRuleId: op.approverRuleId,
      targetRuleId: op.targetRuleId,
      ...(fixedRecoveryTargets !== undefined ? { fixedRecoveryTargets } : {}),
      ...(excludedTarget !== undefined
        ? {
            excludedApproverRuleId: excludedTarget,
            excludedFirstTargetRuleId: excludedTarget,
          }
        : {}),
      ...(expireAtLedger !== undefined ? { expireAtLedger } : {}),
    })
    if (planned.approverRule.id !== op.approverRuleId) {
      backupError(
        'APPROVER_RULE_UNHEALTHY',
        'Approver rule changed since preparation.'
      )
    }
    // Re-check at claim: if the rule now ends by itself at or before our
    // prepared end ledger, refuse rather than claiming an approval that could
    // extend or revive it after its own expiry.
    if (
      op.kind === 'backup_expire' &&
      op.targetValidUntil !== undefined &&
      planned.targetRule.validUntil !== null &&
      planned.targetRule.validUntil <= op.targetValidUntil
    ) {
      backupError(
        'BACKUP_RULE_ENDING_SOON',
        'That rule ends by itself in a few minutes. Try again then.'
      )
    }

    // Second guard at claim: refuse if op tries to quarantine the approver's
    // own public key.
    if (op.targetCredentialId) {
      const targetKey = accountKeys.find(
        (k) => k.credentialId === op.targetCredentialId
      )
      if (
        op.targetCredentialId === op.approverCredentialId ||
        (targetKey &&
          samePublicKey65(targetKey.publicKeyRaw, approverKey.publicKeyRaw))
      ) {
        backupError(
          'LAST_SIGNER_GUARD',
          'Cannot quarantine the signing passkey.'
        )
      }
    }

    // Cryptographic & exact server-chosen signatureExpirationLedger check.
    verifySignedBackupEntry({
      preparedEntryB64: op.preparedEntryB64,
      signedEntryB64: args.signedEntryB64,
      expectedAccount: op.account,
      expectedNonce: op.preparedNonce,
      expectedSignatureExpirationLedger: op.signatureExpirationLedger,
      approverRuleId: op.approverRuleId,
      verifierContractId: args.verifierContractId,
      approverSignerKeyHex: approverKeyHex,
    })

    const today = utcDay(args.now)
    const submittedFee = parsePositiveStroops(args.submittedMaxFeeStroops)
    if (submittedFee === null) {
      backupError('BACKUP_INVALID_FEE', 'Fee estimate must be positive.')
    }

    // Per-rule recovery reserve & raised-reserve calculation before mutating DB.
    let finalOpDay = today
    let finalMaxFeeStroops: bigint
    let finalReservedFromRecovery = false
    let finalIsRaisedReserve = false
    let finalRaisedFromReserveDay: string | undefined
    let nextRecoveryTargetRuleIds: number[]
    let nextRecoveryReservedDay: string
    let nextRecoveryRuleReserves: Array<{
      ruleId: number
      reserveStroops: string
    }>
    let nextRecoveryDeferredRuleIds: number[]

    if (!isContinuation) {
      if (submittedFee > BACKUP_RECOVERY_MAX_FEE_STROOPS) {
        backupError('BACKUP_FEE_OVER_CAP', BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE)
      }
      // On a take-over, unclaimed reserves from the superseded list (and any
      // unsent queued stray op that has never been sent) return to their
      // original day in this same write; if that day is today, they count as
      // available room for the new list immediately.
      const oldUnclaimedGuardToday =
        isTakeover && existingGuard.recoveryReservedDay === today
          ? (existingGuard.recoveryRuleReserves ?? []).reduce(
              (sum, e) => sum + BigInt(e.reserveStroops),
              BigInt(0)
            )
          : BigInt(0)
      const oldUnsentQueuedToday = supersededUnsentQueued
        .filter((o) => o.day === today && o.feeState === 'open')
        .reduce((sum, o) => sum + BigInt(o.maxFeeStroops), BigInt(0))
      const oldUnclaimedToday = oldUnclaimedGuardToday + oldUnsentQueuedToday
      const availableRecovery = await availableBackupPoolStroops(
        ctx,
        'recovery',
        today,
        {
          excludeOpId: op._id,
          ...(oldUnclaimedToday > BigInt(0)
            ? { extraReleasedStroops: oldUnclaimedToday }
            : {}),
        }
      )
      const reserves = planRecoveryReserves({
        orderedTargetRuleIds: planned.orderedTargetRuleIds,
        rules: planned.complete.rules,
        availablePoolStroops: availableRecovery,
      })
      assertSponsorBalanceFloor(
        args.sponsorBalanceStroops,
        BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
        reserves.totalReservedStroops
      )
      finalOpDay = today
      finalMaxFeeStroops = reserves.firstRuleReserveStroops
      nextRecoveryTargetRuleIds = planned.orderedTargetRuleIds
      nextRecoveryReservedDay = today
      nextRecoveryRuleReserves = reserves.reservedRuleIds
        .slice(1)
        .map((ruleId) => ({
          ruleId,
          reserveStroops: reserves.reservedByRule[ruleId]!,
        }))
      nextRecoveryDeferredRuleIds = reserves.deferredRuleIds
    } else if (reservedEntry) {
      const existingReserve = BigInt(reservedEntry.reserveStroops)
      const reservedDay = existingGuard.recoveryReservedDay ?? today
      const sameDay = reservedDay === today
      const availableToday = await availableBackupPoolStroops(
        ctx,
        'recovery',
        today,
        {
          excludeOpId: op._id,
          extraReleasedStroops: sameDay ? existingReserve : BigInt(0),
        }
      )
      const decision = planRaisedRecoveryReserve({
        existingReserveStroops: existingReserve,
        neededFeeStroops: submittedFee,
        sponsorEnabled: sponsorEnabled(),
        availableTodayPoolStroops: availableToday,
      })
      if (decision.kind === 'keep') {
        finalOpDay = reservedDay
        finalMaxFeeStroops = decision.reserveStroops
        finalReservedFromRecovery = true
      } else {
        finalOpDay = today
        finalMaxFeeStroops = decision.newReserveStroops
        finalReservedFromRecovery = false
        finalIsRaisedReserve = true
        finalRaisedFromReserveDay = reservedDay
      }
      assertSponsorBalanceFloor(
        args.sponsorBalanceStroops,
        BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
        finalMaxFeeStroops
      )
      nextRecoveryTargetRuleIds =
        existingGuard.recoveryTargetRuleIds ?? planned.orderedTargetRuleIds
      nextRecoveryReservedDay = reservedDay
      nextRecoveryRuleReserves = (
        existingGuard.recoveryRuleReserves ?? []
      ).filter((e) => e.ruleId !== op.targetRuleId)
      nextRecoveryDeferredRuleIds = (
        existingGuard.recoveryDeferredRuleIds ?? []
      ).filter((id) => id !== op.targetRuleId)
    } else {
      // Deferred rule or later-appeared rule: requires switch on and today's pool.
      assertSponsorAllowedForSend({ allowWhileDisabled: false })
      if (submittedFee > BACKUP_RECOVERY_MAX_FEE_STROOPS) {
        backupError('BACKUP_FEE_OVER_CAP', BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE)
      }
      await checkBackupPoolBudget(ctx, 'recovery', today, submittedFee, {
        excludeOpId: op._id,
      })
      assertSponsorBalanceFloor(
        args.sponsorBalanceStroops,
        BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
        submittedFee
      )
      finalOpDay = today
      finalMaxFeeStroops = submittedFee
      const prevTargets = existingGuard.recoveryTargetRuleIds ?? []
      nextRecoveryTargetRuleIds = prevTargets.includes(op.targetRuleId)
        ? prevTargets
        : [...prevTargets, op.targetRuleId]
      nextRecoveryReservedDay = existingGuard.recoveryReservedDay ?? today
      nextRecoveryRuleReserves = existingGuard.recoveryRuleReserves ?? []
      nextRecoveryDeferredRuleIds = (
        existingGuard.recoveryDeferredRuleIds ?? []
      ).filter((id) => id !== op.targetRuleId)
    }

    // Ensure converted schema rows exist before quarantining.
    await ensureConvertedWithBirthSigner(ctx, parent, args.now)

    const isNewList = !isContinuation
    const nextListSeq = isNewList
      ? (existingGuard?.recoveryListSeq ?? 0) + 1
      : (existingGuard?.recoveryListSeq ?? 1)
    const queuedAfterTakeover = Boolean(isTakeover && openSubmitted)

    // Cancel any unsent queued stray op superseded by this lost take-over and
    // free its place in the sponsor line immediately.
    for (const oldQueued of supersededUnsentQueued) {
      await ctx.db.patch(oldQueued._id, {
        status: 'not_landed',
        open: undefined,
        signedEntryB64: undefined,
        waitingForOpId: undefined,
        isRaisedReserve: undefined,
        feeState: 'absent',
        updatedAt: args.now,
      })
      await leaveTurn(ctx, backupAsk(oldQueued).ref)
    }

    // Ask the sponsor's sending line as the last decision step (skip while
    // waiting behind an open superseded change that must settle first).
    const turn =
      queuedAfterTakeover && openSubmitted
        ? null
        : await askTurn(ctx, backupAsk(op))
    const submitNow = Boolean(turn?.turn && args.txHash)

    // 1. Mark op submitted (or `queued` when waiting behind an open old change,
    //    waiting in the sponsor line, or reading sponsor sequence after claim)
    //    and store signedEntryB64 + list sequence number.
    if (queuedAfterTakeover && openSubmitted) {
      await ctx.db.patch(op._id, {
        status: 'queued',
        day: finalOpDay,
        maxFeeStroops: finalMaxFeeStroops.toString(),
        reservedFromRecovery: undefined,
        isFirstInRecovery: true,
        recoveryListSeq: nextListSeq,
        waitingForOpId: openSubmitted._id,
        isRaisedReserve: undefined,
        raisedFromReserveDay: undefined,
        signedEntryB64: args.signedEntryB64,
        txHash: undefined,
        txHashes: [],
        sendCount: 0,
        feeState: 'open',
        updatedAt: args.now,
      })
    } else if (!submitNow) {
      await ctx.db.patch(op._id, {
        status: 'queued',
        day: finalOpDay,
        maxFeeStroops: finalMaxFeeStroops.toString(),
        reservedFromRecovery: finalReservedFromRecovery ? true : undefined,
        isFirstInRecovery: isNewList ? true : undefined,
        recoveryListSeq: nextListSeq,
        waitingForOpId: undefined,
        isRaisedReserve: finalIsRaisedReserve ? true : undefined,
        raisedFromReserveDay: finalRaisedFromReserveDay,
        signedEntryB64: args.signedEntryB64,
        txHash: undefined,
        txHashes: [],
        sendCount: 0,
        feeState: 'open',
        updatedAt: args.now,
      })
    } else {
      await ctx.db.patch(op._id, {
        status: 'submitted',
        day: finalOpDay,
        maxFeeStroops: finalMaxFeeStroops.toString(),
        reservedFromRecovery: finalReservedFromRecovery ? true : undefined,
        isFirstInRecovery: isNewList ? true : undefined,
        recoveryListSeq: nextListSeq,
        waitingForOpId: undefined,
        isRaisedReserve: finalIsRaisedReserve ? true : undefined,
        raisedFromReserveDay: finalRaisedFromReserveDay,
        signedEntryB64: args.signedEntryB64,
        txHash: args.txHash!,
        txHashes: [args.txHash!],
        sendCount: 1,
        feeState: 'open',
        updatedAt: args.now,
      })
    }

    // 2. Quarantine target Quilltip signer if the recovery names a known key
    //    (never the approver's public key).
    const quarantineCred = planned.quarantineCredentialId
    if (quarantineCred && quarantineCred !== op.approverCredentialId) {
      const targetRuleRow = await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) => q.eq('credentialId', quarantineCred))
        .unique()
      if (
        targetRuleRow &&
        targetRuleRow.parentId === parent._id &&
        !samePublicKey65(
          targetRuleRow.publicKeyRaw,
          approverKey.publicKeyRaw
        ) &&
        targetRuleRow.lifecycle !== 'retired'
      ) {
        await ctx.db.patch(targetRuleRow._id, {
          lifecycle: 'quarantined',
          quarantinedAt: targetRuleRow.quarantinedAt ?? args.now,
          quarantinedByOpId: targetRuleRow.quarantinedByOpId ?? op._id,
          updatedAt: args.now,
        })
      }
    }

    // 3. End waiting/unsigned savedTips belonging to non-survivor sessions
    //    through `endSavedTip` (clears runningUntil & updatedAt).
    const savedRows = await ctx.db
      .query('savedTips')
      .withIndex('by_user_created', (q) => q.eq('userId', args.userId))
      .collect()
    for (const saved of savedRows) {
      if (
        (saved.status === 'saved' || saved.status === 'unsigned') &&
        saved.sessionId !== args.sessionId
      ) {
        await endSavedTip(ctx, saved, 'stopped', args.now)
      }
    }

    // 3b. Close any unsigned pending practice grants via `failGrant` so day
    //     budget, day fees, and waiting savedTip links are refunded cleanly
    //     and recovery does not wait for the 10-minute unsigned timeout.
    const pendingGrants = await ctx.db
      .query('practiceGrants')
      .withIndex('by_user', (q) => q.eq('userId', args.userId))
      .collect()
    for (const g of pendingGrants) {
      if (g.status === 'pending' && !g.txHash) {
        await failGrant(ctx, g, {
          error: 'PRACTICE_RECOVERY_IN_PROGRESS',
          now: args.now,
        })
      }
    }

    // 4. Advance generation: a `stray` claim preserves all active known
    //    passkey sessions so the other passkey stays signed in to look,
    //    continue, or take over with `lost`; a `lost` or `replace` claim
    //    deletes every session except the submitting session.
    let preserveSessionIds: Id<'authSessions'>[] = [args.sessionId]
    if (op.reason.kind === 'stray') {
      const preserved = new Set<Id<'authSessions'>>([args.sessionId])
      for (const k of accountKeys) {
        if (!k.active) continue
        const bindings = await ctx.db
          .query('passkeySessionBindings')
          .withIndex('by_signer', (q) =>
            q.eq('parentId', parent._id).eq('credentialId', k.credentialId)
          )
          .collect()
        for (const b of bindings) preserved.add(b.sessionId)
      }
      preserveSessionIds = [...preserved]
    }
    const nextGeneration = await advanceAccountGenerationPreserving(
      ctx,
      parent._id,
      preserveSessionIds
    )

    // 5. Close intake (`closed_recovery`) and store fixed target list, list
    //    sequence number, and per-rule reserves.
    if (existingGuard) {
      const nextPriorLanded = isNewList
        ? Boolean(
            existingGuard.priorLandedInClosure ||
            existingGuard.landedRemovalsInRecovery > 0
          )
        : Boolean(existingGuard.priorLandedInClosure)
      await ctx.db.patch(existingGuard._id, {
        intakeState: 'closed_recovery',
        closedAt: existingGuard.closedAt ?? args.now,
        closedByRecoveryId: op.recoveryId,
        recoveryListSeq: nextListSeq,
        priorLandedInClosure: nextPriorLanded ? true : undefined,
        landedRemovalsInRecovery: isNewList
          ? 0
          : existingGuard.landedRemovalsInRecovery,
        recoveryTargetRuleIds: nextRecoveryTargetRuleIds,
        recoveryReason: isNewList
          ? op.reason
          : (existingGuard.recoveryReason ?? op.reason),
        recoveryApproverCredentialId: isNewList
          ? op.approverCredentialId
          : (existingGuard.recoveryApproverCredentialId ??
            op.approverCredentialId),
        recoveryReservedDay: nextRecoveryReservedDay,
        recoveryRuleReserves: nextRecoveryRuleReserves,
        recoveryDeferredRuleIds: nextRecoveryDeferredRuleIds,
        recoveryStartedAt: isNewList
          ? args.now
          : (existingGuard.recoveryStartedAt ?? args.now),
        lastSnapshotLedger: planned.complete.ledger,
        lastSnapshotNextId: planned.complete.next,
        lastSnapshotCount: planned.complete.count,
        updatedAt: args.now,
      })
    } else {
      await ctx.db.insert('passkeyAccountGuards', {
        parentId: parent._id,
        userId: args.userId,
        account: op.account,
        intakeState: 'closed_recovery',
        closedAt: args.now,
        closedByRecoveryId: op.recoveryId,
        recoveryListSeq: nextListSeq,
        landedRemovalsInRecovery: 0,
        recoveryTargetRuleIds: nextRecoveryTargetRuleIds,
        recoveryReason: op.reason,
        recoveryApproverCredentialId: op.approverCredentialId,
        recoveryReservedDay: nextRecoveryReservedDay,
        recoveryRuleReserves: nextRecoveryRuleReserves,
        recoveryDeferredRuleIds: nextRecoveryDeferredRuleIds,
        recoveryStartedAt: args.now,
        lastSnapshotLedger: planned.complete.ledger,
        lastSnapshotNextId: planned.complete.next,
        lastSnapshotCount: planned.complete.count,
        updatedAt: args.now,
      })
    }
    await syncAccountWait(ctx, parent._id, null, args.now)

    // 6. Schedule self-reconciliation in the same atomic write. When queued
    //    behind an open superseded op, aim the look right at the old
    //    approval's expiry ledger instead of waiting up to five minutes.
    if (queuedAfterTakeover && openSubmitted) {
      await leaveTurn(ctx, backupAsk(op).ref)
      const waitLedgers = Math.max(
        1,
        openSubmitted.signatureExpirationLedger - planned.complete.ledger + 1
      )
      const delayMs = Math.max(5_000, Math.min(30_000, waitLedgers * 5_000))
      await ctx.scheduler.runAfter(
        delayMs,
        internal.passkeyBackup.followUpBackupOp,
        { opId: openSubmitted._id }
      )
      await ctx.scheduler.runAfter(
        delayMs + 5_000,
        internal.passkeyBackup.followUpBackupOp,
        { opId: op._id }
      )
    } else {
      await ctx.scheduler.runAfter(
        BACKUP_FOLLOW_UP_DELAY_MS,
        internal.passkeyBackup.followUpBackupOp,
        { opId: op._id }
      )
    }

    const queued = queuedAfterTakeover || !turn?.turn
    return {
      txHash: submitNow ? args.txHash! : '',
      queued,
      ...(turn?.turn ? { held: turn.held } : {}),
      ...(queuedAfterTakeover && openSubmitted
        ? { waitingForOpId: openSubmitted._id }
        : {}),
      nextGeneration,
      maxFeeStroops: finalMaxFeeStroops.toString(),
      raisedReserve: finalIsRaisedReserve,
    }
  },
})

async function validateQueuedOpReadyForTurn(
  ctx: QueryCtx,
  opId: Id<'passkeyBackupOps'>,
  readingLedger: number,
  opts: { allowAdd: boolean }
): Promise<Doc<'passkeyBackupOps'>> {
  const op = await ctx.db.get(opId)
  const validKind = opts.allowAdd
    ? op?.kind === 'backup_add' ||
      op?.kind === 'backup_remove' ||
      op?.kind === 'backup_expire'
    : op?.kind === 'backup_remove' || op?.kind === 'backup_expire'
  if (!op || !op.open || op.status !== 'queued' || !validKind) {
    backupError(
      'BACKUP_BAD_STATE',
      opts.allowAdd
        ? 'Queued backup operation not found.'
        : 'Queued removal operation not found.'
    )
  }
  assertSponsorAllowedForSend({
    allowWhileDisabled: op.kind !== 'backup_add',
  })
  const guard = await ctx.db
    .query('passkeyAccountGuards')
    .withIndex('by_parent', (q) => q.eq('parentId', op.parentId))
    .unique()
  if (op.kind === 'backup_add') {
    if (guard && guard.intakeState !== 'open') {
      backupError(
        'BACKUP_DRIFT_ACTIVE',
        'Finish recovery before adding a backup passkey.'
      )
    }
  } else if (
    !guard ||
    (op.recoveryListSeq !== undefined &&
      guard.recoveryListSeq !== undefined &&
      op.recoveryListSeq !== guard.recoveryListSeq)
  ) {
    backupError(
      'BACKUP_RECOVERY_SUPERSEDED',
      'That recovery list was replaced.'
    )
  }
  if (readingLedger >= op.signatureExpirationLedger) {
    backupError(
      'BACKUP_OP_EXPIRED',
      'Signed authorization entry has expired; cannot submit.'
    )
  }
  const openOps = await ctx.db
    .query('passkeyBackupOps')
    .withIndex('by_parent_open', (q) =>
      q.eq('parentId', op.parentId).eq('open', true)
    )
    .collect()
  if (
    openOps.some(
      (other) => other._id !== op._id && other.status === 'submitted'
    )
  ) {
    backupError(
      'BACKUP_OP_IN_PROGRESS',
      'Previous change is still open on this account.'
    )
  }
  return op
}

/**
 * Claims a sponsor turn for a `queued` backup/recovery operation before reading
 * the sponsor sequence number so `getAccount` runs strictly after the turn is
 * held. Returns `{ turn: false }` without mutating the operation when another
 * send holds the sponsor line.
 */
export const claimQueuedBackupOpTurn = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    readingLedger: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await validateQueuedOpReadyForTurn(
      ctx,
      args.opId,
      args.readingLedger,
      { allowAdd: true }
    )
    const turn = await askTurn(ctx, backupAsk(op))
    if (!turn.turn) {
      return { turn: false as const }
    }
    return { turn: true as const, held: turn.held }
  },
})

async function commitQueuedOpSubmitted(
  ctx: MutationCtx,
  args: {
    opId: Id<'passkeyBackupOps'>
    txHash: string
    readingLedger: number
    now: number
  },
  opts: { allowAdd: boolean }
) {
  const op = await validateQueuedOpReadyForTurn(
    ctx,
    args.opId,
    args.readingLedger,
    opts
  )
  const turn = await askTurn(ctx, backupAsk(op))
  if (!turn.turn) {
    return { turn: false as const, opId: op._id, txHash: '' }
  }
  await ctx.db.patch(op._id, {
    status: 'submitted',
    waitingForOpId: undefined,
    txHash: args.txHash,
    txHashes: [args.txHash],
    sendCount: 1,
    updatedAt: args.now,
  })
  return {
    turn: true as const,
    held: turn.held,
    opId: op._id,
    txHash: args.txHash,
  }
}

/**
 * Transitions a `queued` backup add or recovery op to `submitted` once it
 * holds the sponsor's sending turn. Returns `{ turn: false }` without changing
 * the operation if another send holds the sponsor line.
 */
export const markQueuedBackupOpSubmitted = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    txHash: v.string(),
    readingLedger: v.number(),
    now: v.number(),
  },
  handler: (ctx, args) =>
    commitQueuedOpSubmitted(ctx, args, { allowAdd: true }),
})

/**
 * Transitions a `queued` removal/expiry op to `submitted` once any superseded
 * prior op is booked and the sponsor's sending turn is held.
 */
export const markQueuedBackupRemovalSubmitted = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    txHash: v.string(),
    readingLedger: v.number(),
    now: v.number(),
  },
  handler: (ctx, args) =>
    commitQueuedOpSubmitted(ctx, args, { allowAdd: false }),
})

/**
 * Records a replacement envelope hash before resending the same passkey-signed
 * authorization entry with a fresh sponsor sequence number (after explicit
 * `txBadSeq` / `TRY_AGAIN_LATER`, or during follow-up when the node reports
 * `NOT_FOUND` for the previous hash while `readingLedger < signatureExpirationLedger`).
 * The signed approval carries a single nonce so the rule change can execute at
 * most once; every submitted hash is kept in `txHashes` for conservative fee
 * booking, and the operator alert count increments at >= 3 sendings.
 *
 * - Always enforces `SPONSOR_SEND_STOP`.
 * - Adds are never resent while `SPONSOR_ENABLED` is off; claimed removals
 *   may finish resending while `SPONSOR_ENABLED` is off.
 * - Asks the sponsor's sending line as its last step: without a turn, leaves
 *   the operation untouched (`txHash` and `sendCount` unchanged) and returns
 *   `{ turn: false }`.
 */
export const replaceBackupOpTxHash = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    expectedPreviousTxHash: v.string(),
    /** Optional send-count guard so two concurrent resends cannot both claim the same hash. */
    expectedSendCount: v.optional(v.number()),
    newTxHash: v.string(),
    readingLedger: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (!op || !op.open || op.status !== 'submitted') {
      backupError(
        'BACKUP_BAD_STATE',
        'Backup operation is not awaiting resend.'
      )
    }
    assertSponsorAllowedForSend({
      allowWhileDisabled: op.kind !== 'backup_add',
    })
    // A superseded recovery op is only read and booked, never sent again.
    if (op.recoveryListSeq !== undefined) {
      const guard = await ctx.db
        .query('passkeyAccountGuards')
        .withIndex('by_parent', (q) => q.eq('parentId', op.parentId))
        .unique()
      if (
        guard?.recoveryListSeq !== undefined &&
        op.recoveryListSeq !== guard.recoveryListSeq
      ) {
        backupError(
          'BACKUP_RECOVERY_SUPERSEDED',
          'That recovery list was replaced and cannot be resent.'
        )
      }
    }
    if (op.txHash !== args.expectedPreviousTxHash) {
      backupError(
        'BACKUP_BAD_STATE',
        'Previous transaction hash does not match.'
      )
    }
    if (args.readingLedger >= op.signatureExpirationLedger) {
      backupError(
        'BACKUP_OP_EXPIRED',
        'Signed authorization entry has expired; cannot resend.'
      )
    }
    // Allow re-submitting the same hash when RPC returned TRY_AGAIN_LATER and
    // the sponsor sequence number did not change: count the sending and keep
    // `txHashes` deduplicated.
    if (!args.newTxHash) {
      backupError('BACKUP_BAD_STATE', 'Replacement transaction hash invalid.')
    }
    const existingHashes =
      op.txHashes && op.txHashes.length > 0
        ? op.txHashes
        : op.txHash
          ? [op.txHash]
          : []
    const currentSendCount = op.sendCount ?? existingHashes.length
    if (
      args.expectedSendCount !== undefined &&
      currentSendCount !== args.expectedSendCount
    ) {
      backupError(
        'BACKUP_BAD_STATE',
        'Backup operation was already resent by another run.'
      )
    }
    const turn = await askTurn(ctx, backupAsk(op))
    if (!turn.turn) {
      return {
        turn: false as const,
        opId: op._id,
        txHash: op.txHash,
        sendCount: currentSendCount,
      }
    }
    const nextHashes = existingHashes.includes(args.newTxHash)
      ? existingHashes
      : [...existingHashes, args.newTxHash]
    const nextSendCount = currentSendCount + 1
    await ctx.db.patch(op._id, {
      txHash: args.newTxHash,
      txHashes: nextHashes,
      sendCount: nextSendCount,
      updatedAt: args.now,
    })
    if (nextSendCount >= 3) {
      await incrementBackupOpAlert(ctx, 'retry_over_3', args.now)
    }
    return {
      turn: true as const,
      held: turn.held,
      opId: op._id,
      txHash: args.newTxHash,
      sendCount: nextSendCount,
    }
  },
})

/**
 * Reconciles a submitted `backup_remove` or `backup_expire`, or completes the
 * post-drain Tab voucher cut once `latestLedger > targetValidUntil` and zero
 * open/reserved practice gifts remain. Never requires `SPONSOR_ENABLED` or
 * `SPONSOR_SEND_STOP` to be off.
 */
export const reconcileBackupRemoval = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    /**
     * When every rule in the recovery list is gone/ended and zero open/reserved
     * practice grants exist, caller passes `Tab.account(reader).next_key_id`
     * read at a ledger strictly greater than `reading.ledger`.
     */
    tabNextKeyId: v.optional(
      v.object({
        nextKeyId: v.number(),
        readAtLedger: v.number(),
      })
    ),
    actualFeeStroops: v.optional(v.string()),
    /** Transaction hashes whose fee is already included in `actualFeeStroops`. */
    observedFeeTxHashes: v.optional(v.array(v.string())),
    /**
     * Transaction hashes proven absent from every ledger past
     * `signatureExpirationLedger`. Fee is booked as `absent` (0) only when
     * every hash in `op.txHashes` appears here.
     */
    provenAbsentTxHashes: v.optional(v.array(v.string())),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (!op || (op.kind !== 'backup_remove' && op.kind !== 'backup_expire')) {
      return { state: 'noop' as const }
    }
    const reading = args.reading as RulesReading
    if (reading.state !== 'complete') {
      return { state: 'incomplete' as const }
    }
    const parent = await ctx.db.get(op.parentId)
    const guard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', op.parentId))
      .unique()
    if (!parent || !guard) {
      backupError('BACKUP_BAD_STATE', 'Missing parent or account guard.')
    }

    const isSuperseded =
      op.recoveryListSeq !== undefined &&
      guard.recoveryListSeq !== undefined &&
      op.recoveryListSeq !== guard.recoveryListSeq

    // Only reconcile an active `submitted` / `queued` op, or a `landed` op
    // whose own recovery is still waiting to finish its cut/reopen (with no
    // newer active op taking over).
    let canReconcile = op.status === 'submitted' || op.status === 'queued'
    if (
      !canReconcile &&
      !isSuperseded &&
      op.status === 'landed' &&
      guard.intakeState !== 'open' &&
      guard.closedByRecoveryId !== undefined &&
      guard.closedByRecoveryId === op.recoveryId
    ) {
      const openOps = await ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_parent_open', (q) =>
          q.eq('parentId', op.parentId).eq('open', true)
        )
        .collect()
      canReconcile = openOps.every(
        (o) => o.status !== 'submitted' && o.status !== 'queued'
      )
    }
    if (!canReconcile) {
      return { state: 'noop' as const }
    }

    const wasmHash = effectiveWasmHash(parent, args.expectedWasmHash)
    const targetRule = reading.rules.find((r) => r.id === op.targetRuleId)
    const landedNow =
      op.status === 'landed' ||
      (op.kind === 'backup_remove'
        ? targetRule === undefined
        : targetRule === undefined ||
          (targetRule.validUntil !== null &&
            targetRule.validUntil <= (op.targetValidUntil ?? 0)))

    // ---- SUPERSEDED OLD CHANGE PATH ----
    // Booking an old change after a take-over never decides whether the
    // account opens or touches the new list's reserves or quarantine; it only
    // books its fee on its own day, records whether it landed, and wakes any
    // queued take-over op waiting on it.
    if (isSuperseded) {
      const wakeQueued = async () => {
        const openOps = await ctx.db
          .query('passkeyBackupOps')
          .withIndex('by_parent_open', (q) =>
            q.eq('parentId', op.parentId).eq('open', true)
          )
          .collect()
        const queuedOp = openOps.find(
          (o) => o.status === 'queued' && o.waitingForOpId === op._id
        )
        if (queuedOp) {
          await ctx.scheduler.runAfter(
            BACKUP_POST_ADD_RENT_DELAY_MS,
            internal.passkeyBackup.followUpBackupOp,
            { opId: queuedOp._id }
          )
        }
      }
      if (!landedNow) {
        const observedFee = parsePositiveStroops(
          args.actualFeeStroops ?? op.actualFeeStroops
        )
        if (reading.ledger <= op.signatureExpirationLedger) {
          if (observedFee !== null && op.actualFeeStroops === undefined) {
            await ctx.db.patch(op._id, {
              actualFeeStroops: observedFee.toString(),
              updatedAt: args.now,
            })
            await leaveTurn(ctx, backupAsk(op).ref)
          }
          return {
            state: 'waiting_signature_expiry' as const,
            untilLedger: op.signatureExpirationLedger,
          }
        }
        const { allProvenAbsent, charged } = computeNotLandedFeeCharge({
          op,
          observedFee,
          provenAbsentTxHashes: args.provenAbsentTxHashes,
          observedFeeTxHashes: args.observedFeeTxHashes,
        })
        if (allProvenAbsent) {
          await ctx.db.patch(op._id, {
            status: 'not_landed',
            open: undefined,
            signedEntryB64: undefined,
            isRaisedReserve: undefined,
            feeState: 'absent',
            updatedAt: args.now,
          })
        } else {
          await addBackupPoolSpend(ctx, 'recovery', op.day, charged)
          await ctx.db.patch(op._id, {
            status: 'not_landed',
            open: undefined,
            signedEntryB64: undefined,
            isRaisedReserve: undefined,
            actualFeeStroops: charged.toString(),
            feeState: 'paid',
            updatedAt: args.now,
          })
        }
        await leaveTurn(ctx, backupAsk(op).ref)
        await wakeQueued()
        return { state: 'superseded_not_landed' as const }
      }
      const fee =
        parsePositiveStroops(args.actualFeeStroops ?? op.actualFeeStroops) ??
        BigInt(op.maxFeeStroops)
      await addBackupPoolSpend(ctx, 'recovery', op.day, fee)
      await ctx.db.patch(op._id, {
        status: 'landed',
        open: undefined,
        signedEntryB64: undefined,
        isRaisedReserve: undefined,
        landedLedger: reading.ledger,
        actualFeeStroops: fee.toString(),
        feeState: 'paid',
        updatedAt: args.now,
      })
      await leaveTurn(ctx, backupAsk(op).ref)
      const approverRuleRow = await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) =>
          q.eq('credentialId', op.approverCredentialId)
        )
        .unique()
      if (
        approverRuleRow &&
        approverRuleRow.parentId === parent._id &&
        approverRuleRow.lifecycle === 'added_unproven'
      ) {
        await ctx.db.patch(approverRuleRow._id, {
          lifecycle: 'proven_usable',
          provenAt: args.now,
          updatedAt: args.now,
        })
      }
      await ctx.db.patch(guard._id, {
        priorLandedInClosure: true,
        lastSnapshotLedger: Math.max(
          guard.lastSnapshotLedger ?? 0,
          reading.ledger
        ),
        updatedAt: args.now,
      })
      await wakeQueued()
      return { state: 'superseded_landed' as const }
    }

    // ---- NOT LANDED PATH ----
    if (!landedNow) {
      const observedFee = parsePositiveStroops(
        args.actualFeeStroops ?? op.actualFeeStroops
      )
      if (reading.ledger <= op.signatureExpirationLedger) {
        if (observedFee !== null && op.actualFeeStroops === undefined) {
          await ctx.db.patch(op._id, {
            actualFeeStroops: observedFee.toString(),
            updatedAt: args.now,
          })
          await leaveTurn(ctx, backupAsk(op).ref)
        }
        return {
          state: 'waiting_signature_expiry' as const,
          untilLedger: op.signatureExpirationLedger,
        }
      }
      const neverSent =
        op.status === 'queued' &&
        (op.sendCount ?? 0) === 0 &&
        (!op.txHashes || op.txHashes.length === 0) &&
        !op.txHash &&
        observedFee === null
      const { allProvenAbsent, charged } = neverSent
        ? { allProvenAbsent: true, charged: BigInt(0) }
        : computeNotLandedFeeCharge({
            op,
            observedFee,
            provenAbsentTxHashes: args.provenAbsentTxHashes,
            observedFeeTxHashes: args.observedFeeTxHashes,
          })
      if (allProvenAbsent) {
        await ctx.db.patch(op._id, {
          status: 'not_landed',
          open: undefined,
          signedEntryB64: undefined,
          waitingForOpId: undefined,
          isRaisedReserve: undefined,
          feeState: 'absent',
          updatedAt: args.now,
        })
      } else {
        await addBackupPoolSpend(ctx, 'recovery', op.day, charged)
        await ctx.db.patch(op._id, {
          status: 'not_landed',
          open: undefined,
          signedEntryB64: undefined,
          waitingForOpId: undefined,
          isRaisedReserve: undefined,
          actualFeeStroops: charged.toString(),
          feeState: 'paid',
          updatedAt: args.now,
        })
      }
      await leaveTurn(ctx, backupAsk(op).ref)
      if (guard.landedRemovalsInRecovery === 0) {
        // Zero landed removals in this recovery -> lift quarantine created by
        // this op, release all pre-reserved recovery caps, and re-classify
        // against the account's own code hash to check for uncut drift.
        const quarantined = (
          await ctx.db
            .query('passkeySignerRules')
            .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
            .collect()
        ).filter((r) => r.quarantinedByOpId === op._id)
        for (const r of quarantined) {
          await ctx.db.patch(r._id, {
            lifecycle: r.provenAt ? 'proven_usable' : 'added_unproven',
            quarantinedAt: undefined,
            quarantinedByOpId: undefined,
            updatedAt: args.now,
          })
        }
        const knownAfter = await knownActiveSigners(ctx, parent)
        const reclassified = classifyRules(reading, {
          expectedWasmHash: wasmHash,
          verifierContractId: args.verifierContractId,
          knownSigners: knownAfter,
        })
        const healthyCredsAfter = new Set(
          reclassified.healthy.map((h) => h.credentialId)
        )
        const missingKnown = knownAfter.some(
          (k) => !healthyCredsAfter.has(k.credentialId)
        )
        const uncut = (
          await ctx.db
            .query('passkeySignerRules')
            .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
            .collect()
        ).some(
          (r) =>
            r.lifecycle === 'quarantined' && r.quarantinedByOpId === undefined
        )
        // An unknown rule may have been on the account and be gone again by
        // now: it ended by itself, or it was removed outside Quilltip. The
        // reading looks clean, but what that rule allowed was never cut off.
        // Three marks: tips were closed before this recovery began, a rule of
        // the fixed list is no longer active though we removed none, or a new
        // rule was made while the removal was under way.
        const activeNow = new Set(
          reading.rules
            .filter(
              (r) => r.validUntil === null || r.validUntil >= reading.ledger
            )
            .map((r) => r.id)
        )
        const cameAndWent =
          Boolean(guard.priorLandedInClosure) ||
          (guard.closedAt !== undefined &&
            guard.recoveryStartedAt !== undefined &&
            guard.closedAt < guard.recoveryStartedAt) ||
          (guard.recoveryTargetRuleIds ?? []).some(
            (id) => !activeNow.has(id)
          ) ||
          reading.next !== op.preparedNextId
        const drift =
          uncut ||
          cameAndWent ||
          !reclassified.wasmMatches ||
          reclassified.unknownActive.length > 0 ||
          missingKnown
        await ctx.db.patch(guard._id, {
          intakeState: drift ? 'closed_drift' : 'open',
          closedAt: drift ? (guard.closedAt ?? args.now) : undefined,
          closedByRecoveryId: undefined,
          priorLandedInClosure: drift ? guard.priorLandedInClosure : undefined,
          recoveryTargetRuleIds: undefined,
          recoveryReason: undefined,
          recoveryApproverCredentialId: undefined,
          recoveryReservedDay: undefined,
          recoveryRuleReserves: undefined,
          recoveryDeferredRuleIds: undefined,
          recoveryStartedAt: undefined,
          lastSnapshotLedger: reading.ledger,
          lastSnapshotNextId: reading.next,
          lastSnapshotCount: reading.count,
          updatedAt: args.now,
        })
        await syncAccountWait(ctx, parent._id, null, args.now)
        return drift
          ? { state: 'not_landed_drift' as const }
          : { state: 'not_landed_reopened' as const }
      }
      // An earlier removal already landed -> stay closed_recovery. If this
      // rule's pre-reserved cap went completely unspent (`allProvenAbsent`),
      // restore it to `guard.recoveryRuleReserves`; otherwise move the rule to
      // `guard.recoveryDeferredRuleIds` so the same cap is never spent twice.
      if (op.targetRuleId !== undefined) {
        const prevReserves = guard.recoveryRuleReserves ?? []
        const prevDeferred = guard.recoveryDeferredRuleIds ?? []
        if (allProvenAbsent && op.reservedFromRecovery === true) {
          const nextReserves = prevReserves.some(
            (e) => e.ruleId === op.targetRuleId
          )
            ? prevReserves
            : [
                ...prevReserves,
                { ruleId: op.targetRuleId, reserveStroops: op.maxFeeStroops },
              ]
          await ctx.db.patch(guard._id, {
            recoveryRuleReserves: nextReserves,
            updatedAt: args.now,
          })
        } else if (!prevDeferred.includes(op.targetRuleId)) {
          await ctx.db.patch(guard._id, {
            recoveryDeferredRuleIds: [...prevDeferred, op.targetRuleId],
            updatedAt: args.now,
          })
        }
      }
      let nextWaitKind: 'rule_expiry' | 'tab_cut' | undefined = undefined
      // If a planned expiry look returned noop while this second op was open,
      // and every remaining rule has now ended (or ends within the horizon)
      // with no other active op in flight, plan the look again so the account
      // does not stay closed until the daily job.
      if (
        guard.intakeState !== 'open' &&
        guard.closedByRecoveryId === op.recoveryId
      ) {
        const otherOpen = (
          await ctx.db
            .query('passkeyBackupOps')
            .withIndex('by_parent_open', (q) =>
              q.eq('parentId', parent._id).eq('open', true)
            )
            .collect()
        ).some(
          (o) =>
            o._id !== op._id &&
            (o.status === 'submitted' || o.status === 'queued')
        )
        if (!otherOpen) {
          const knownAfterFail = await knownActiveSigners(ctx, parent)
          const classAfterFail = classifyRules(reading, {
            expectedWasmHash: wasmHash,
            verifierContractId: args.verifierContractId,
            knownSigners: knownAfterFail,
          })
          const fixedIds =
            guard.recoveryTargetRuleIds ??
            (op.targetRuleId !== undefined ? [op.targetRuleId] : [])
          const clearedAfterFail = recoveryTargetsCleared(
            reading,
            classAfterFail,
            {
              targetRuleIds: fixedIds,
              approverCredentialId: guard.recoveryApproverCredentialId,
            }
          )
          let lookDelayMs: number | null = null
          if (clearedAfterFail) {
            lookDelayMs = 0
            nextWaitKind = 'tab_cut'
          } else {
            const activeIdsAfterFail = new Set(
              reading.rules
                .filter(
                  (r) => r.validUntil === null || r.validUntil >= reading.ledger
                )
                .map((r) => r.id)
            )
            const remSet = new Set([
              ...fixedIds.filter((id) => activeIdsAfterFail.has(id)),
              ...classAfterFail.unknownActive.map((r) => r.id),
            ])
            const remRules = reading.rules.filter((r) => remSet.has(r.id))
            const expiryHorizon =
              reading.ledger + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
            if (
              remRules.length > 0 &&
              remRules.every(
                (r) => r.validUntil !== null && r.validUntil <= expiryHorizon
              )
            ) {
              const lastEnd = Math.max(...remRules.map((r) => r.validUntil!))
              const waitLedgers = Math.max(1, lastEnd - reading.ledger + 1)
              lookDelayMs = waitLedgers * 5_000
              nextWaitKind = 'rule_expiry'
            }
          }
          if (lookDelayMs !== null) {
            const landedOp = (
              await ctx.db
                .query('passkeyBackupOps')
                .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
                .order('desc')
                .collect()
            ).find(
              (o) =>
                o.status === 'landed' &&
                o.recoveryId === op.recoveryId &&
                (o.kind === 'backup_remove' || o.kind === 'backup_expire')
            )
            if (landedOp) {
              await ctx.scheduler.runAfter(
                lookDelayMs,
                internal.passkeyBackup.followUpBackupOp,
                { opId: landedOp._id }
              )
            } else {
              await ctx.scheduler.runAfter(
                lookDelayMs,
                internal.passkeyBackup.reconcileDriftAction,
                { userId: op.userId }
              )
            }
          }
        }
      }
      await syncAccountWait(ctx, parent._id, nextWaitKind ?? null, args.now)
      return { state: 'not_landed_kept_closed' as const }
    }

    // ---- LANDED PATH ----
    const transitionedToLanded =
      op.status === 'submitted' || op.status === 'queued'
    let landedCount = guard.landedRemovalsInRecovery
    if (transitionedToLanded) {
      const neverSent =
        op.status === 'queued' &&
        (op.sendCount ?? 0) === 0 &&
        (!op.txHashes || op.txHashes.length === 0) &&
        !op.txHash
      // Book actualFeeStroops if present, else maxFeeStroops (never 0 when sent).
      const fee = neverSent
        ? BigInt(0)
        : (parsePositiveStroops(args.actualFeeStroops ?? op.actualFeeStroops) ??
          BigInt(op.maxFeeStroops))
      if (fee > BigInt(0)) {
        await addBackupPoolSpend(ctx, 'recovery', op.day, fee)
      }
      await ctx.db.patch(op._id, {
        status: 'landed',
        open: undefined,
        signedEntryB64: undefined,
        waitingForOpId: undefined,
        isRaisedReserve: undefined,
        landedLedger: reading.ledger,
        ...(fee > BigInt(0) ? { actualFeeStroops: fee.toString() } : {}),
        feeState: fee > BigInt(0) ? 'paid' : 'absent',
        updatedAt: args.now,
      })
      await leaveTurn(ctx, backupAsk(op).ref)

      // On-chain `__check_auth` just proved the signing passkey works: promote
      // an `added_unproven` survivor to `proven_usable` atomically.
      const approverRuleRow = await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) =>
          q.eq('credentialId', op.approverCredentialId)
        )
        .unique()
      if (
        approverRuleRow &&
        approverRuleRow.parentId === parent._id &&
        approverRuleRow.lifecycle === 'added_unproven'
      ) {
        await ctx.db.patch(approverRuleRow._id, {
          lifecycle: 'proven_usable',
          provenAt: args.now,
          updatedAt: args.now,
        })
      }

      if (
        op.targetCredentialId &&
        op.targetCredentialId !== op.approverCredentialId
      ) {
        // Retire targetCredentialId only when zero active rules on chain still
        // hold its 65-byte P-256 public key (regardless of credential ID).
        const targetRuleRow = await ctx.db
          .query('passkeySignerRules')
          .withIndex('by_credential', (q) =>
            q.eq('credentialId', op.targetCredentialId!)
          )
          .unique()
        const targetPub65 =
          targetRuleRow?.publicKeyRaw.toLowerCase().slice(0, 130) ?? ''
        const stillActiveOnChain =
          targetPub65.length === 130 &&
          reading.rules.some(
            (r) =>
              (r.validUntil === null || r.validUntil >= reading.ledger) &&
              r.signers.some(
                (s) =>
                  s.kind === 'External' &&
                  s.keyHex.slice(0, 130).toLowerCase() === targetPub65
              )
          )
        if (!stillActiveOnChain) {
          const signerRow = await ctx.db
            .query('passkeySigners')
            .withIndex('by_credential', (q) =>
              q.eq('credentialId', op.targetCredentialId!)
            )
            .unique()
          if (signerRow && signerRow.parentId === parent._id) {
            await ctx.db.patch(signerRow._id, { state: 'retired' })
          }
          if (targetRuleRow && targetRuleRow.parentId === parent._id) {
            await ctx.db.patch(targetRuleRow._id, {
              lifecycle: 'retired',
              retiredAt: args.now,
              updatedAt: args.now,
            })
          }
        }
      }
      landedCount += 1
      await ctx.db.patch(guard._id, {
        landedRemovalsInRecovery: landedCount,
        lastSnapshotLedger: reading.ledger,
        lastSnapshotNextId: reading.next,
        lastSnapshotCount: reading.count,
        updatedAt: args.now,
      })
    }

    // Re-classify all rules on the account against its own code hash.
    const known = await knownActiveSigners(ctx, parent)
    const classification = classifyRules(reading, {
      expectedWasmHash: wasmHash,
      verifierContractId: args.verifierContractId,
      knownSigners: known,
    })

    const targetRuleIds =
      guard.recoveryTargetRuleIds ??
      (op.targetRuleId !== undefined ? [op.targetRuleId] : [])

    // For `backup_expire`, the target key still works up to and including
    // `validUntil`. Wait strictly past `validUntil` before taking the cut.
    // Record `'rule_expiry'` wait ONLY when every remaining active rule also
    // ends within the horizon (never while another unstarted rule awaits user
    // approval).
    if (
      op.kind === 'backup_expire' &&
      targetRule &&
      targetRule.validUntil !== null &&
      reading.ledger <= targetRule.validUntil
    ) {
      const allEndSoon =
        remainingEndingSoonLedger(reading, classification, targetRuleIds) !==
        undefined
      await syncAccountWait(
        ctx,
        parent._id,
        allEndSoon ? 'rule_expiry' : null,
        args.now
      )
      return {
        state: 'waiting_rule_expiry' as const,
        untilLedger: targetRule.validUntil,
      }
    }

    await syncHealthyRuleIds(ctx, parent._id, classification.healthy, args.now)

    const cleared = recoveryTargetsCleared(reading, classification, {
      targetRuleIds,
      approverCredentialId: op.approverCredentialId,
    })
    if (!cleared) {
      const activeIds = new Set(
        reading.rules
          .filter(
            (r) => r.validUntil === null || r.validUntil >= reading.ledger
          )
          .map((r) => r.id)
      )
      const remainingTargetRuleIds = targetRuleIds.filter((id) =>
        activeIds.has(id)
      )
      const remainingSet = new Set([
        ...remainingTargetRuleIds,
        ...classification.unknownActive.map((r) => r.id),
      ])
      const remainingRules = reading.rules.filter((r) => remainingSet.has(r.id))
      const expiryHorizon =
        reading.ledger + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
      const allEndSoon =
        remainingRules.length > 0 &&
        remainingRules.every(
          (r) => r.validUntil !== null && r.validUntil <= expiryHorizon
        )
      const nextExpiryLedger = allEndSoon
        ? Math.max(...remainingRules.map((r) => r.validUntil!))
        : undefined
      const shouldScheduleExpiryLook =
        nextExpiryLedger !== undefined &&
        guard.intakeState !== 'open' &&
        guard.closedByRecoveryId === op.recoveryId &&
        (transitionedToLanded ||
          (op.kind === 'backup_expire' &&
            op.targetValidUntil !== undefined &&
            reading.ledger > op.targetValidUntil &&
            (guard.lastSnapshotLedger ?? 0) <= op.targetValidUntil))
      if (shouldScheduleExpiryLook) {
        if (!transitionedToLanded) {
          await ctx.db.patch(guard._id, {
            lastSnapshotLedger: reading.ledger,
            lastSnapshotNextId: reading.next,
            lastSnapshotCount: reading.count,
            updatedAt: args.now,
          })
        }
        const waitLedgers = Math.max(1, nextExpiryLedger - reading.ledger + 1)
        await ctx.scheduler.runAfter(
          waitLedgers * 5_000,
          internal.passkeyBackup.followUpBackupOp,
          { opId: op._id }
        )
      }
      await syncAccountWait(
        ctx,
        parent._id,
        nextExpiryLedger !== undefined ? 'rule_expiry' : null,
        args.now
      )
      return {
        state: 'more_rules_remain' as const,
        remainingActiveCount: remainingSet.size,
        remainingTargetRuleIds,
        ...(nextExpiryLedger !== undefined
          ? {
              nextExpiryLedger,
              scheduledExpiryLook: shouldScheduleExpiryLook,
            }
          : {}),
      }
    }

    // Wait until zero open practice grants exist (a sent grant with a known
    // ledger strictly earlier than `tabReadLedger` does not wait for indexing).
    if (
      await hasOpenOrReservedPracticeGrant(
        ctx,
        op.userId,
        args.tabNextKeyId?.readAtLedger ?? reading.ledger
      )
    ) {
      await syncAccountWait(ctx, parent._id, 'practice_grants', args.now)
      return { state: 'waiting_practice_grants' as const }
    }

    // Require `Tab.next_key_id` read at a ledger strictly later than `reading.ledger`.
    if (
      !args.tabNextKeyId ||
      args.tabNextKeyId.readAtLedger <= reading.ledger ||
      !Number.isInteger(args.tabNextKeyId.nextKeyId) ||
      args.tabNextKeyId.nextKeyId < 0
    ) {
      await syncAccountWait(ctx, parent._id, 'tab_cut', args.now)
      return {
        state: 'awaiting_tab_cut_read' as const,
        afterLedger: reading.ledger,
      }
    }

    // Retire any quarantined signers whose 65-byte public key now has zero
    // active rules left on chain (covers multi-rule keys & expired rules).
    const quarantinedRules = (
      await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .collect()
    ).filter((r) => r.lifecycle === 'quarantined')
    for (const qr of quarantinedRules) {
      const qPub = qr.publicKeyRaw.toLowerCase().slice(0, 130)
      const stillOnChain =
        qPub.length === 130 &&
        reading.rules.some(
          (r) =>
            (r.validUntil === null || r.validUntil >= reading.ledger) &&
            r.signers.some(
              (s) =>
                s.kind === 'External' &&
                s.keyHex.slice(0, 130).toLowerCase() === qPub
            )
        )
      if (!stillOnChain) {
        const sr = await ctx.db
          .query('passkeySigners')
          .withIndex('by_credential', (q) =>
            q.eq('credentialId', qr.credentialId)
          )
          .unique()
        if (sr && sr.parentId === parent._id) {
          await ctx.db.patch(sr._id, { state: 'retired' })
        }
        await ctx.db.patch(qr._id, {
          lifecycle: 'retired',
          retiredAt: args.now,
          updatedAt: args.now,
        })
      }
    }

    const endedRuleIds = classification.ended.map((r) => r.id)
    const nextMinKeyId = Math.max(
      guard.minKeyId ?? 0,
      args.tabNextKeyId.nextKeyId
    )
    await ctx.db.patch(guard._id, {
      intakeState: 'open',
      closedAt: undefined,
      closedByRecoveryId: undefined,
      priorLandedInClosure: undefined,
      landedRemovalsInRecovery: 0,
      recoveryTargetRuleIds: undefined,
      recoveryReason: undefined,
      recoveryApproverCredentialId: undefined,
      recoveryReservedDay: undefined,
      recoveryRuleReserves: undefined,
      recoveryDeferredRuleIds: undefined,
      recoveryStartedAt: undefined,
      minKeyId: nextMinKeyId,
      cutAt: args.now,
      cutByCredentialId: op.approverCredentialId,
      endedRuleIds,
      lastSnapshotLedger: reading.ledger,
      lastSnapshotNextId: reading.next,
      lastSnapshotCount: reading.count,
      updatedAt: args.now,
    })
    await syncAccountWait(ctx, parent._id, null, args.now)
    // Count distinct 65-byte public keys (not rules) to decide whether a
    // living backup still exists (e.g. a stray-rule removal keeps both keys,
    // while a single survivor in two rules has only one key left).
    if (distinctHealthyPublicKeys(classification).size <= 1) {
      const rentRow = await ctx.db
        .query('passkeyBackupRent')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .unique()
      if (rentRow) {
        await ctx.db.patch(rentRow._id, {
          hasLivingBackup: false,
          updatedAt: args.now,
        })
      }
    }
    return {
      state: 'completed_and_reopened' as const,
      minKeyId: nextMinKeyId,
      endedRuleIds,
    }
  },
})

// ---------------------------------------------------------------------------
// 4. Outside-removal & drift reconciliation

/** One plain `Default` rule that holds only this passkey. */
function isPlainRuleOf(
  rule: Extract<RulesReading, { state: 'complete' }>['rules'][number],
  verifierContractId: string,
  keyHex: string
): boolean {
  const signer = rule.signers[0]
  return (
    rule.type === 'Default' &&
    rule.validUntil === null &&
    rule.policies.length === 0 &&
    rule.signers.length === 1 &&
    signer?.kind === 'External' &&
    signer.verifier === verifierContractId &&
    signer.keyHex.toLowerCase() === keyHex
  )
}

/** The passkey of an add that was sent and is not recorded yet. */
async function submittedAddKeyHex(
  ctx: QueryCtx,
  op: Doc<'passkeyBackupOps'> | null
): Promise<string | null> {
  if (!op || op.kind !== 'backup_add' || op.status !== 'submitted') return null
  const candidate = op.enrollmentId
    ? (await ctx.db.get(op.enrollmentId))?.candidate
    : undefined
  return candidate
    ? (signerKeyHexFor(
        candidate.publicKeyRaw,
        candidate.credentialId
      )?.toLowerCase() ?? null)
    : null
}

export const reconcileDrift = internalMutation({
  args: {
    userId: v.id('users'),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    /**
     * To reopen `closed_drift` or finish a stranded `closed_recovery`, caller
     * passes `Tab.account(reader).next_key_id` read at a ledger strictly
     * greater than `reading.ledger` once zero open/reserved practice grants
     * remain.
     */
    tabNextKeyId: v.optional(
      v.object({
        nextKeyId: v.number(),
        readAtLedger: v.number(),
      })
    ),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const reading = args.reading as RulesReading
    if (reading.state !== 'complete') {
      return { state: 'incomplete' as const }
    }
    const { parent, account } = await requireDeployedParent(ctx, args.userId)
    const existingGuard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    const ops = await ctx.db
      .query('passkeyBackupOps')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .collect()
    // A node that is behind still shows the account as it was before our last
    // change. Such a reading proves nothing: it must not retire a passkey that
    // was added after it, nor close tips over one that was removed.
    const knownThrough = Math.max(
      existingGuard?.lastSnapshotLedger ?? 0,
      ...ops.map((o) => o.landedLedger ?? 0)
    )
    if (reading.ledger < knownThrough) {
      return { state: 'stale_reading' as const, afterLedger: knownThrough }
    }
    const openOps = ops.filter((o) => o.open)
    const submittedOp = openOps.find((o) => o.status === 'submitted') ?? null
    const hasActiveOp = openOps.some(
      (o) => o.status === 'submitted' || o.status === 'queued'
    )
    const known = await knownActiveSigners(ctx, parent)
    const wasmHash = effectiveWasmHash(parent, args.expectedWasmHash)
    const classification = classifyRules(reading, {
      expectedWasmHash: wasmHash,
      verifierContractId: args.verifierContractId,
      knownSigners: known,
    })

    // The rule of our own add is on the account before `reconcileBackupAdd`
    // records it. It is expected, so it is no drift.
    const addedKeyHex = await submittedAddKeyHex(ctx, submittedOp)
    const unknownActive = classification.unknownActive.filter(
      (r) =>
        addedKeyHex === null ||
        !isPlainRuleOf(r, args.verifierContractId, addedKeyHex)
    )

    // Keep stored rule numbers in sync when a healthy rule moved outside
    // Quilltip (e.g., removed and re-added under a new rule id).
    await syncHealthyRuleIds(ctx, parent._id, classification.healthy, args.now)

    const healthyCreds = new Set(
      classification.healthy.map((h) => h.credentialId)
    )
    const missingSigners = known.filter(
      (k) => !healthyCreds.has(k.credentialId)
    )
    // Already-ended rules (`validUntil < reading.ledger`) stay in `Count`
    // permanently and are never treated as drift. Only missing known signers,
    // wasm mismatch, or active unknown rules constitute drift.
    const hasDrift =
      !classification.wasmMatches ||
      missingSigners.length > 0 ||
      unknownActive.length > 0

    if (!hasDrift) {
      const endedRuleIds = classification.ended.map((r) => r.id)
      // On a clean reading while `closed_drift` — or a `closed_recovery` whose
      // target list is now completely cleared (e.g. an expiring rule ended on
      // its own) with no submitted op in flight — take the same post-drain Tab
      // cut (`next_key_id` at a strictly later ledger, zero open practice
      // grants) before reopening.
      const recoveryIsOver =
        existingGuard?.intakeState === 'closed_recovery' &&
        existingGuard.landedRemovalsInRecovery > 0 &&
        !hasActiveOp &&
        recoveryTargetsCleared(reading, classification, {
          targetRuleIds: existingGuard.recoveryTargetRuleIds ?? [],
          approverCredentialId: existingGuard.recoveryApproverCredentialId,
        })
      if (
        existingGuard &&
        (existingGuard.intakeState === 'closed_drift' || recoveryIsOver)
      ) {
        if (
          await hasOpenOrReservedPracticeGrant(
            ctx,
            args.userId,
            args.tabNextKeyId?.readAtLedger ?? reading.ledger
          )
        ) {
          await syncAccountWait(ctx, parent._id, 'practice_grants', args.now)
          return { state: 'waiting_practice_grants' as const }
        }
        if (
          !args.tabNextKeyId ||
          args.tabNextKeyId.readAtLedger <= reading.ledger ||
          !Number.isInteger(args.tabNextKeyId.nextKeyId) ||
          args.tabNextKeyId.nextKeyId < 0
        ) {
          await syncAccountWait(ctx, parent._id, 'tab_cut', args.now)
          return {
            state: 'awaiting_tab_cut_read' as const,
            afterLedger: reading.ledger,
          }
        }
        if (recoveryIsOver) {
          for (const prep of openOps) {
            if (prep.status === 'prepared') {
              await ctx.db.patch(prep._id, {
                status: 'cancelled',
                open: undefined,
                feeState: 'absent',
                updatedAt: args.now,
              })
            }
          }
        }
        const quarantinedDriftRules = (
          await ctx.db
            .query('passkeySignerRules')
            .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
            .collect()
        ).filter((r) => r.lifecycle === 'quarantined')
        for (const r of quarantinedDriftRules) {
          const qPub = r.publicKeyRaw.toLowerCase().slice(0, 130)
          const stillOnChain =
            qPub.length === 130 &&
            reading.rules.some(
              (rule) =>
                (rule.validUntil === null ||
                  rule.validUntil >= reading.ledger) &&
                rule.signers.some(
                  (s) =>
                    s.kind === 'External' &&
                    s.keyHex.slice(0, 130).toLowerCase() === qPub
                )
            )
          if (!stillOnChain) {
            const sr = await ctx.db
              .query('passkeySigners')
              .withIndex('by_credential', (q) =>
                q.eq('credentialId', r.credentialId)
              )
              .unique()
            if (sr && sr.parentId === parent._id) {
              await ctx.db.patch(sr._id, { state: 'retired' })
            }
            await ctx.db.patch(r._id, {
              lifecycle: 'retired',
              retiredAt: args.now,
              updatedAt: args.now,
            })
          }
        }
        const distinctPubs = distinctHealthyPublicKeys(classification)
        const nextMinKeyId = Math.max(
          existingGuard.minKeyId ?? 0,
          args.tabNextKeyId.nextKeyId
        )
        await ctx.db.patch(existingGuard._id, {
          intakeState: 'open',
          closedAt: undefined,
          closedByRecoveryId: undefined,
          priorLandedInClosure: undefined,
          landedRemovalsInRecovery: 0,
          recoveryTargetRuleIds: undefined,
          recoveryReason: undefined,
          recoveryApproverCredentialId: undefined,
          recoveryReservedDay: undefined,
          recoveryRuleReserves: undefined,
          recoveryDeferredRuleIds: undefined,
          recoveryStartedAt: undefined,
          minKeyId: nextMinKeyId,
          cutAt: args.now,
          ...(distinctPubs.size === 1
            ? { cutByCredentialId: classification.healthy[0]!.credentialId }
            : existingGuard.recoveryApproverCredentialId
              ? {
                  cutByCredentialId: existingGuard.recoveryApproverCredentialId,
                }
              : {}),
          endedRuleIds,
          lastSnapshotLedger: reading.ledger,
          lastSnapshotNextId: reading.next,
          lastSnapshotCount: reading.count,
          updatedAt: args.now,
        })
        await syncAccountWait(ctx, parent._id, null, args.now)
        if (distinctPubs.size <= 1) {
          const rentRow = await ctx.db
            .query('passkeyBackupRent')
            .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
            .unique()
          if (rentRow) {
            await ctx.db.patch(rentRow._id, {
              hasLivingBackup: false,
              updatedAt: args.now,
            })
          }
        }
        return {
          state: 'drift_reopened' as const,
          minKeyId: nextMinKeyId,
          endedRuleIds,
        }
      }
      return {
        state: 'clean' as const,
        endedRuleIds,
      }
    }

    if (missingSigners.length > 0) {
      await ensureConvertedWithBirthSigner(ctx, parent, args.now)
      for (const m of missingSigners) {
        const signerRow = await ctx.db
          .query('passkeySigners')
          .withIndex('by_credential', (q) =>
            q.eq('credentialId', m.credentialId)
          )
          .unique()
        if (signerRow && signerRow.parentId === parent._id) {
          await ctx.db.patch(signerRow._id, { state: 'retired' })
        }
        const ruleRow = await ctx.db
          .query('passkeySignerRules')
          .withIndex('by_credential', (q) =>
            q.eq('credentialId', m.credentialId)
          )
          .unique()
        if (ruleRow && ruleRow.parentId === parent._id) {
          await ctx.db.patch(ruleRow._id, {
            lifecycle: 'quarantined',
            quarantinedAt: args.now,
            updatedAt: args.now,
          })
        }
      }
      // Read session bindings by parent + credential index instead of scanning
      // all accounts.
      const preserveSessionIds: Id<'authSessions'>[] = []
      for (const credId of healthyCreds) {
        const signerBindings = await ctx.db
          .query('passkeySessionBindings')
          .withIndex('by_signer', (q) =>
            q.eq('parentId', parent._id).eq('credentialId', credId)
          )
          .collect()
        for (const b of signerBindings) {
          preserveSessionIds.push(b.sessionId)
        }
      }
      const preservedSet = new Set<string>(preserveSessionIds)
      // End saved tips belonging to non-preserved sessions via `endSavedTip`.
      const savedRows = await ctx.db
        .query('savedTips')
        .withIndex('by_user_created', (q) => q.eq('userId', args.userId))
        .collect()
      for (const saved of savedRows) {
        if (
          (saved.status === 'saved' || saved.status === 'unsigned') &&
          (!saved.sessionId || !preservedSet.has(saved.sessionId))
        ) {
          await endSavedTip(ctx, saved, 'stopped', args.now)
        }
      }
      // Close unsigned pending practice grants cleanly via `failGrant`.
      const pendingGrants = await ctx.db
        .query('practiceGrants')
        .withIndex('by_user', (q) => q.eq('userId', args.userId))
        .collect()
      for (const g of pendingGrants) {
        if (g.status === 'pending' && !g.txHash) {
          await failGrant(ctx, g, {
            error: 'PRACTICE_RECOVERY_IN_PROGRESS',
            now: args.now,
          })
        }
      }
      await advanceAccountGenerationPreserving(
        ctx,
        parent._id,
        preserveSessionIds
      )
    }

    const preserveRecoveryExpiryWait =
      existingGuard?.intakeState === 'closed_recovery' &&
      missingSigners.length === 0 &&
      remainingEndingSoonLedger(
        reading,
        classification,
        existingGuard.recoveryTargetRuleIds ?? []
      ) !== undefined
    if (existingGuard) {
      await ctx.db.patch(existingGuard._id, {
        intakeState:
          existingGuard.intakeState === 'closed_recovery'
            ? 'closed_recovery'
            : 'closed_drift',
        closedAt: existingGuard.closedAt ?? args.now,
        lastSnapshotLedger: reading.ledger,
        lastSnapshotNextId: reading.next,
        lastSnapshotCount: reading.count,
        updatedAt: args.now,
      })
    } else {
      await ctx.db.insert('passkeyAccountGuards', {
        parentId: parent._id,
        userId: args.userId,
        account,
        intakeState: 'closed_drift',
        closedAt: args.now,
        landedRemovalsInRecovery: 0,
        lastSnapshotLedger: reading.ledger,
        lastSnapshotNextId: reading.next,
        lastSnapshotCount: reading.count,
        updatedAt: args.now,
      })
    }
    await syncAccountWait(
      ctx,
      parent._id,
      preserveRecoveryExpiryWait ? 'rule_expiry' : null,
      args.now
    )

    return {
      state: 'drift_detected' as const,
      missingCredentials: missingSigners.map((m) => m.credentialId),
      unknownActiveRuleIds: unknownActive.map((r) => r.id),
    }
  },
})

/**
 * Records an operator count when the fee cap stops a backup or recovery call
 * without touching guard, signer rows, ops, or pool days.
 */
export const recordBackupFeeRefusal = internalMutation({
  args: {
    kind: v.union(
      v.literal('backup_add'),
      v.literal('backup_remove'),
      v.literal('backup_expire'),
      v.literal('backup_rent')
    ),
    estimatedFeeStroops: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const fee = parsePositiveStroops(args.estimatedFeeStroops)
    if (fee === null) {
      backupError('BACKUP_INVALID_FEE', 'Fee estimate must be positive.')
    }
    const day = utcDay(args.now)
    const row = await ctx.db
      .query('passkeyBackupFeeRefusals')
      .withIndex('by_day_kind', (q) => q.eq('day', day).eq('kind', args.kind))
      .unique()
    if (row) {
      const prevMax = BigInt(row.maxSeenStroops)
      await ctx.db.patch(row._id, {
        count: row.count + 1,
        maxSeenStroops: (fee > prevMax ? fee : prevMax).toString(),
        updatedAt: args.now,
      })
      return { day, kind: args.kind, count: row.count + 1 }
    }
    await ctx.db.insert('passkeyBackupFeeRefusals', {
      day,
      kind: args.kind,
      count: 1,
      maxSeenStroops: fee.toString(),
      updatedAt: args.now,
    })
    return { day, kind: args.kind, count: 1 }
  },
})

// ---------------------------------------------------------------------------
// 5. 90-day rent-ahead tracking, retries, page status & daily batch

async function recordRentFailureCounter(
  ctx: MutationCtx,
  day: string,
  seenStroops: bigint,
  now: number
): Promise<void> {
  const refusalRow = await ctx.db
    .query('passkeyBackupFeeRefusals')
    .withIndex('by_day_kind', (q) => q.eq('day', day).eq('kind', 'backup_rent'))
    .unique()
  if (refusalRow) {
    const prevMax = BigInt(refusalRow.maxSeenStroops)
    await ctx.db.patch(refusalRow._id, {
      count: refusalRow.count + 1,
      maxSeenStroops: (seenStroops > prevMax
        ? seenStroops
        : prevMax
      ).toString(),
      updatedAt: now,
    })
  } else {
    await ctx.db.insert('passkeyBackupFeeRefusals', {
      day,
      kind: 'backup_rent',
      count: 1,
      maxSeenStroops: seenStroops.toString(),
      updatedAt: now,
    })
  }
}

export const claimBackupRentPayment = internalMutation({
  args: {
    userId: v.id('users'),
    maxFeeStroops: v.optional(v.string()),
    /** Required live sponsor native XLM balance in stroops read right before claim. */
    sponsorBalanceStroops: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    assertSponsorAllowedForSend({})
    const { parent, account } = await requireDeployedParent(ctx, args.userId)
    const day = utcDay(args.now)
    const existing = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()

    // One open rent payment per account: refuse concurrent attempts for
    // BACKUP_RENT_PENDING_MS, and if an earlier attempt was abandoned without
    // reporting its outcome, book its ceiling before starting a fresh claim.
    if (existing?.pendingOpDay !== undefined) {
      if (
        args.now <
        (existing.pendingSince ?? existing.updatedAt) + BACKUP_RENT_PENDING_MS
      ) {
        backupError(
          'BACKUP_RENT_IN_PROGRESS',
          'A rent payment for this account is already under way.'
        )
      }
      const abandonedCeiling = BigInt(
        existing.pendingMaxFeeStroops ?? BACKUP_RENT_MAX_FEE_STROOPS.toString()
      )
      await addBackupPoolSpend(
        ctx,
        'add',
        existing.pendingOpDay,
        abandonedCeiling
      )
      await ctx.db.patch(existing._id, {
        pendingOpDay: undefined,
        pendingMaxFeeStroops: undefined,
      })
      await leaveTurn(ctx, rentAsk(parent._id, args.userId).ref)
    }

    const commit = resolveBackupRentCap({
      day,
      maxFeeStroops: args.maxFeeStroops,
      capStroops: BACKUP_RENT_MAX_FEE_STROOPS,
      code: 'BACKUP_RENT_FEE_OVER_CAP',
      message: BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
    })
    assertSponsorBalanceFloor(
      args.sponsorBalanceStroops,
      BACKUP_ADD_BALANCE_FLOOR_STROOPS,
      commit
    )
    await checkBackupPoolBudget(ctx, 'add', day, commit)

    const gotTurn = await takeFreeTurn(ctx, rentAsk(parent._id, args.userId))
    if (!gotTurn) {
      backupError(
        'BACKUP_RENT_LINE_BUSY',
        'The sponsor sending line is busy; rent payment will try again later.'
      )
    }

    if (existing) {
      await ctx.db.patch(existing._id, {
        pendingOpDay: day,
        pendingMaxFeeStroops: commit.toString(),
        pendingSince: args.now,
        attempts: existing.attempts + 1,
        updatedAt: args.now,
      })
      return {
        rentId: existing._id,
        account,
        day,
        maxFeeStroops: commit.toString(),
      }
    }
    const known = await knownActiveSigners(ctx, parent)
    const rentId = await ctx.db.insert('passkeyBackupRent', {
      parentId: parent._id,
      userId: args.userId,
      account,
      status: 'unpaid',
      hasLivingBackup: known.length >= 2,
      renewAtLedger: 0,
      pendingOpDay: day,
      pendingMaxFeeStroops: commit.toString(),
      pendingSince: args.now,
      attempts: 1,
      failureCount: 0,
      updatedAt: args.now,
    })
    return { rentId, account, day, maxFeeStroops: commit.toString() }
  },
})

/** Takes a free sponsor turn for an additional transaction of a claimed rent payment. */
export const takeFreeBackupRentTurn = internalMutation({
  args: { userId: v.id('users') },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (sponsorSendingStopped() || !sponsorEnabled()) return false
    const parent = await originalCredential(ctx, args.userId)
    if (!parent || !parent.account || parent.account.stage !== 'deployed') {
      return false
    }
    return takeFreeTurn(ctx, rentAsk(parent._id, args.userId))
  },
})

/** Releases this account's sponsor rent turn after a transaction finishes or aborts. */
export const releaseBackupRentTurn = internalMutation({
  args: { userId: v.id('users') },
  handler: async (ctx, args) => {
    const parent = await originalCredential(ctx, args.userId)
    if (!parent) return
    await leaveTurn(ctx, rentAsk(parent._id, args.userId).ref)
  },
})

export const recordBackupRentResult = internalMutation({
  args: {
    userId: v.id('users'),
    ok: v.boolean(),
    minLiveUntilLedger: v.optional(v.number()),
    verifiedAtLedger: v.optional(v.number()),
    coveredEntries: v.optional(v.number()),
    actualFeeStroops: v.optional(v.string()),
    estimatedFeeStroops: v.optional(v.string()),
    txHash: v.optional(v.string()),
    error: v.optional(v.string()),
    /**
     * False when this try stopped before it claimed the payment. A claim still
     * on the row is then an earlier one whose outcome nobody reported: it
     * stays, so that its ceiling is counted.
     */
    claimed: v.optional(v.boolean()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const { parent } = await requireDeployedParent(ctx, args.userId)
    const row = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    if (!row) {
      backupError('BACKUP_BAD_STATE', 'Rent tracking row not found.')
    }
    const day = row.pendingOpDay ?? utcDay(args.now)
    const pendingCap = row.pendingMaxFeeStroops
      ? BigInt(row.pendingMaxFeeStroops)
      : BACKUP_RENT_MAX_FEE_STROOPS
    const actualFee = parsePositiveStroops(args.actualFeeStroops)

    // Fee accounting: actual fee if known; if succeeded (or settled from an
    // earlier lost-answer claim) with unknown fee, book the ceiling so the
    // pool never under-counts.
    if (actualFee !== null) {
      await addBackupPoolSpend(ctx, 'add', day, actualFee)
    } else if (args.ok && row.pendingOpDay !== undefined) {
      await addBackupPoolSpend(ctx, 'add', day, pendingCap)
    }

    if (args.ok) {
      if (
        args.minLiveUntilLedger === undefined ||
        args.verifiedAtLedger === undefined
      ) {
        backupError(
          'BACKUP_BAD_STATE',
          'Verified minLiveUntilLedger and verifiedAtLedger are required.'
        )
      }
      // Every active healthy key requires its rule + signer entries plus the
      // contract instance (1 + 2 * activeKeys = 5 when 2 keys live). Never
      // mark paid if fewer entries were covered (e.g. a stale read after add).
      const known = await knownActiveSigners(ctx, parent)
      const expectedEntries = 1 + 2 * known.length
      if (
        args.coveredEntries === undefined ||
        !Number.isInteger(args.coveredEntries) ||
        args.coveredEntries < expectedEntries
      ) {
        const nextFailureCount = row.failureCount + 1
        const nextRetryAt = args.now + 5 * 60_000
        await recordRentFailureCounter(
          ctx,
          day,
          actualFee ?? BACKUP_RENT_MAX_FEE_STROOPS,
          args.now
        )
        await ctx.db.patch(row._id, {
          status: 'unpaid',
          renewAtLedger: 0,
          coveredEntries: args.coveredEntries,
          pendingOpDay: undefined,
          pendingMaxFeeStroops: undefined,
          failureCount: nextFailureCount,
          lastError: 'RENT_INCOMPLETE_COVERAGE',
          ...(args.txHash !== undefined ? { lastTxHash: args.txHash } : {}),
          nextRetryAt,
          updatedAt: args.now,
        })
        await leaveTurn(ctx, rentAsk(parent._id, args.userId).ref)
        return {
          status: 'unpaid' as const,
          failureCount: nextFailureCount,
          nextRetryAt,
          incompleteCoverage: true as const,
        }
      }
      const renewAtLedger = Math.max(
        0,
        args.minLiveUntilLedger - BACKUP_RENT_RENEW_BELOW_LEDGERS
      )
      await ctx.db.patch(row._id, {
        status: 'paid',
        minLiveUntilLedger: args.minLiveUntilLedger,
        renewAtLedger,
        verifiedAtLedger: args.verifiedAtLedger,
        coveredEntries: args.coveredEntries,
        ...(args.txHash !== undefined ? { lastTxHash: args.txHash } : {}),
        pendingOpDay: undefined,
        pendingMaxFeeStroops: undefined,
        lastError: undefined,
        nextRetryAt: undefined,
        updatedAt: args.now,
      })
      await leaveTurn(ctx, rentAsk(parent._id, args.userId).ref)
      return {
        status: 'paid' as const,
        minLiveUntilLedger: args.minLiveUntilLedger,
        renewAtLedger,
      }
    }

    // Failure: the backup add stays landed and both keys keep working; record
    // retry schedule and operator count. An exhausted daily pool retries on
    // the next UTC day.
    const nextFailureCount = row.failureCount + 1
    const backoffMs = Math.min(
      60 * 60_000,
      5 * 60_000 * 2 ** Math.min(row.failureCount, 4)
    )
    const nextRetryAt =
      args.error === 'BACKUP_POOL_EXHAUSTED'
        ? startOfNextUtcDay(args.now)
        : args.now + backoffMs
    const seenStroops =
      parsePositiveStroops(args.estimatedFeeStroops) ??
      actualFee ??
      BACKUP_RENT_MAX_FEE_STROOPS
    await recordRentFailureCounter(ctx, day, seenStroops, args.now)
    console.warn(
      JSON.stringify({
        code: 'BACKUP_RENT_FAILED',
        day,
        error: args.error ?? 'RENT_FAILED',
        failureCount: nextFailureCount,
        nextRetryAt,
      })
    )
    await ctx.db.patch(row._id, {
      status:
        row.status === 'paid' &&
        row.minLiveUntilLedger !== undefined &&
        args.verifiedAtLedger !== undefined &&
        !needsBackupRentRenewal(row.minLiveUntilLedger, args.verifiedAtLedger)
          ? 'paid'
          : row.status === 'paid' && args.error === 'BACKUP_POOL_EXHAUSTED'
            ? 'due'
            : 'unpaid',
      ...(args.claimed === false
        ? {}
        : { pendingOpDay: undefined, pendingMaxFeeStroops: undefined }),
      failureCount: nextFailureCount,
      lastError: (args.error ?? 'RENT_FAILED').slice(0, 200),
      ...(args.txHash !== undefined ? { lastTxHash: args.txHash } : {}),
      nextRetryAt,
      updatedAt: args.now,
    })
    if (args.claimed !== false) {
      await leaveTurn(ctx, rentAsk(parent._id, args.userId).ref)
    }
    return {
      status: 'unpaid' as const,
      failureCount: nextFailureCount,
      nextRetryAt,
    }
  },
})

export const backupRentState = internalQuery({
  args: {
    userId: v.id('users'),
    currentLedger: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const parent = await originalCredential(ctx, args.userId)
    if (!parent) return null
    const row = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    if (!row) {
      return {
        hasRow: false,
        status: 'unpaid' as const,
        rentProtected: false,
        needsRenewal: false,
        hasLivingBackup: false,
        minLiveUntilLedger: null,
        renewAtLedger: null,
        ledgersLeft: null,
        coveredEntries: null,
        failureCount: 0,
        nextRetryAt: null,
      }
    }
    const ledgersLeft =
      args.currentLedger !== undefined && row.minLiveUntilLedger !== undefined
        ? row.minLiveUntilLedger - args.currentLedger
        : null
    // Never report protected when the current ledger is unknown.
    const rentProtected =
      args.currentLedger !== undefined &&
      row.status === 'paid' &&
      row.minLiveUntilLedger !== undefined &&
      row.minLiveUntilLedger > args.currentLedger
    const needsRenewal =
      row.status !== 'paid' ||
      (args.currentLedger !== undefined &&
        needsBackupRentRenewal(row.minLiveUntilLedger, args.currentLedger))
    return {
      hasRow: true,
      status: row.status,
      rentProtected,
      needsRenewal,
      hasLivingBackup: row.hasLivingBackup,
      minLiveUntilLedger: row.minLiveUntilLedger ?? null,
      renewAtLedger: row.renewAtLedger,
      ledgersLeft,
      coveredEntries: row.coveredEntries ?? null,
      failureCount: row.failureCount,
      nextRetryAt: row.nextRetryAt ?? null,
    }
  },
})

async function selectDueBackupRentRows(
  ctx: QueryCtx,
  input: {
    currentLedger?: number
    now: number
    limit: number
  }
): Promise<Doc<'passkeyBackupRent'>[]> {
  const cap = Math.max(1, Math.min(input.limit, BACKUP_RENT_DAILY_BATCH))
  const seen = new Set<string>()
  const out: Doc<'passkeyBackupRent'>[] = []
  const push = (rows: Doc<'passkeyBackupRent'>[]) => {
    for (const r of rows) {
      if (out.length >= cap) break
      if (seen.has(r._id)) continue
      if (
        r.pendingOpDay !== undefined &&
        input.now < (r.pendingSince ?? r.updatedAt) + BACKUP_RENT_PENDING_MS
      ) {
        continue
      }
      seen.add(r._id)
      out.push(r)
    }
  }

  // 1. Fresh unpaid/due rows that have never failed yet (`nextRetryAt === undefined`).
  for (const status of ['unpaid', 'due'] as const) {
    if (out.length >= cap) break
    const freshUnretried = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_living_status_retry', (q) =>
        q
          .eq('hasLivingBackup', true)
          .eq('status', status)
          .eq('nextRetryAt', undefined)
      )
      .take(cap - out.length)
    push(freshUnretried)
  }

  // 2. Paid rows strictly below 45 days left (`renewAtLedger < currentLedger`).
  //    Taking due paid rows BEFORE previously-failed retries ensures 20 daily
  //    failing accounts never hide healthy paid accounts behind them.
  if (out.length < cap && input.currentLedger !== undefined) {
    const duePaid = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_living_status_renew', (q) =>
        q
          .eq('hasLivingBackup', true)
          .eq('status', 'paid')
          .lt('renewAtLedger', input.currentLedger!)
      )
      .take(cap - out.length)
    push(duePaid)
  }

  // 3. Previously-failed unpaid/due rows whose retry time has arrived
  //    (`0 <= nextRetryAt <= now`), filling any remaining batch slots.
  for (const status of ['unpaid', 'due'] as const) {
    if (out.length >= cap) break
    const retryReady = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_living_status_retry', (q) =>
        q
          .eq('hasLivingBackup', true)
          .eq('status', status)
          .gte('nextRetryAt', 0)
          .lte('nextRetryAt', input.now)
      )
      .take(cap - out.length)
    push(retryReady)
  }
  return out
}

/**
 * Reads only accounts with a living backup key whose rent is due (strictly
 * below 45 days left or retry-ready unpaid/due), via bounded index scans.
 */
export const dueBackupRentBatch = internalQuery({
  args: {
    currentLedger: v.number(),
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    return selectDueBackupRentRows(ctx, {
      currentLedger: args.currentLedger,
      now: args.now ?? Date.now(),
      limit: args.limit ?? BACKUP_RENT_DAILY_BATCH,
    })
  },
})

/**
 * Marks due paid rows as `due` in a small fixed batch and returns the due
 * accounts for the renewal action layer. Skips failing rows whose
 * `nextRetryAt` is still in the future by index.
 */
export const sweepDueBackupRent = internalMutation({
  args: {
    currentLedger: v.optional(v.number()),
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const rows = await selectDueBackupRentRows(ctx, {
      currentLedger: args.currentLedger,
      now,
      limit: args.limit ?? BACKUP_RENT_DAILY_BATCH,
    })
    if (rows.length === 0) {
      return { count: 0, accountIds: [] as string[] }
    }
    const dueIds: string[] = []
    for (const r of rows) {
      if (r.status === 'paid') {
        await ctx.db.patch(r._id, { status: 'due', updatedAt: now })
      }
      dueIds.push(r.account)
    }
    return { count: dueIds.length, accountIds: dueIds }
  },
})

/** Server-side account and known-signer context for backup/rent actions. */
export const rentAccountContext = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, args) => {
    const parent = await originalCredential(ctx, args.userId)
    if (!parent || !parent.account || parent.account.stage !== 'deployed') {
      return null
    }
    const [knownSigners, rentRow, guard] = await Promise.all([
      knownActiveSigners(ctx, parent),
      ctx.db
        .query('passkeyBackupRent')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .unique(),
      accountGuardByUser(ctx, args.userId),
    ])
    const envWasm =
      process.env.SPONSOR_ACCOUNT_WASM_HASH?.trim().toLowerCase() ?? ''
    return {
      account: parent.account.contractId,
      network: parent.account.network,
      wasmHash: parent.account.birthWasmHash ?? envWasm,
      knownSigners,
      rentRow,
      intakeClosed: guard !== null && guard.intakeState !== 'open',
    }
  },
})

/** Loads op + account context for self-scheduled follow-up & reconciliation actions. */
export const getBackupOpForFollowUp = internalQuery({
  args: { opId: v.id('passkeyBackupOps') },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (!op) return null
    const parent = await ctx.db.get(op.parentId)
    if (!parent || !parent.account || parent.account.stage !== 'deployed') {
      return null
    }
    const [guard, knownSigners] = await Promise.all([
      ctx.db
        .query('passkeyAccountGuards')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .unique(),
      knownActiveSigners(ctx, parent),
    ])
    const enrollment = op.enrollmentId
      ? await ctx.db.get(op.enrollmentId)
      : null
    const waitingForOp = op.waitingForOpId
      ? await ctx.db.get(op.waitingForOpId)
      : null
    return {
      op,
      account: parent.account.contractId,
      wasmHash: parent.account.birthWasmHash ?? '',
      guard,
      knownSigners,
      enrollmentCandidate: enrollment?.candidate ?? null,
      waitingForOp,
    }
  },
})

/**
 * Records daily operator alerts and returns still-submitted op IDs on open
 * recoveries so the daily job acts as the safety net below self-scheduled
 * follow-ups:
 * - `recovery_over_24h`: unfinished recoveries open longer than 24 hours;
 * - `rent_under_14d_switch_off`: living backup accounts under 14 days rent left
 *   when `SPONSOR_ENABLED` is off or `SPONSOR_SEND_STOP` is on.
 */
export const recordDailyBackupAlerts = internalMutation({
  args: {
    currentLedger: v.optional(v.number()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const openRecoveries = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_intake', (q) => q.eq('intakeState', 'closed_recovery'))
      .take(100)
    let staleRecoveries = 0
    // Every change that was sent (or queued after a take-over) and has no
    // outcome yet, an add as well: an open add holds back every other change.
    const [sent, queued] = await Promise.all([
      ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_status', (q) => q.eq('status', 'submitted'))
        .take(100),
      ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_status', (q) => q.eq('status', 'queued'))
        .take(100),
    ])
    const openSubmittedOpIds: Id<'passkeyBackupOps'>[] = [
      ...sent.map((o) => o._id),
      ...queued.map((o) => o._id),
    ]
    for (const g of openRecoveries) {
      const started = g.recoveryStartedAt ?? g.closedAt
      if (
        started !== undefined &&
        args.now - started > BACKUP_RECOVERY_ALERT_AGE_MS
      ) {
        staleRecoveries += 1
      }
      const openOps = await ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_parent_open', (q) =>
          q.eq('parentId', g.parentId).eq('open', true)
        )
        .collect()
      if (
        openOps.some((o) => o.status === 'submitted' || o.status === 'queued')
      ) {
        continue
      }
      // A removal that landed and still waits for its last step (a practice
      // gift under way, or the Tab read): its own looks end after a day.
      const landed = (
        await ctx.db
          .query('passkeyBackupOps')
          .withIndex('by_parent', (q) => q.eq('parentId', g.parentId))
          .order('desc')
          .take(50)
      ).find(
        (o) => o.status === 'landed' && o.recoveryId === g.closedByRecoveryId
      )
      if (landed) openSubmittedOpIds.push(landed._id)
    }
    // Accounts closed for drift have no change of ours to follow.
    const driftUserIds = (
      await ctx.db
        .query('passkeyAccountGuards')
        .withIndex('by_intake', (q) => q.eq('intakeState', 'closed_drift'))
        .take(100)
    ).map((g) => g.userId)
    if (staleRecoveries > 0) {
      await incrementBackupOpAlert(
        ctx,
        'recovery_over_24h',
        args.now,
        staleRecoveries
      )
    }

    let lowRentSwitchOff = 0
    if (!sponsorEnabled() && args.currentLedger !== undefined) {
      const livingRent = await ctx.db
        .query('passkeyBackupRent')
        .withIndex('by_living_renew', (q) => q.eq('hasLivingBackup', true))
        .take(100)
      for (const r of livingRent) {
        if (
          r.minLiveUntilLedger === undefined ||
          r.minLiveUntilLedger - args.currentLedger <
            BACKUP_RENT_SWITCH_OFF_ALERT_LEDGERS
        ) {
          lowRentSwitchOff += 1
        }
      }
      if (lowRentSwitchOff > 0) {
        await incrementBackupOpAlert(
          ctx,
          'rent_under_14d_switch_off',
          args.now,
          lowRentSwitchOff
        )
      }
    }
    return {
      staleRecoveries,
      lowRentSwitchOff,
      openSubmittedOpIds,
      driftUserIds,
    }
  },
})

export const backupOpAlerts = internalQuery({
  args: { day: v.string() },
  handler: async (ctx, args) => {
    return ctx.db
      .query('passkeyBackupOpAlerts')
      .withIndex('by_day_kind', (q) => q.eq('day', args.day))
      .collect()
  },
})

/**
 * Cancels a `prepared` (never-submitted) backup or recovery op right away when
 * the user closes the passkey prompt or when post-signature simulation exceeds
 * the fee cap before submission claim runs. Never cancels a `submitted` op.
 */
export const cancelPreparedBackupOp = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (
      !op ||
      op.userId !== args.userId ||
      op.approverSessionId !== args.sessionId ||
      op.status !== 'prepared' ||
      !op.open
    ) {
      return { cancelled: false as const }
    }
    await ctx.db.patch(op._id, {
      status: 'cancelled',
      open: undefined,
      feeState: 'absent',
      updatedAt: args.now,
    })
    await leaveTurn(ctx, backupAsk(op).ref)
    return { cancelled: true as const }
  },
})

export const backupFeeRefusals = internalQuery({
  args: { day: v.string() },
  handler: async (ctx, args) => {
    return ctx.db
      .query('passkeyBackupFeeRefusals')
      .withIndex('by_day_kind', (q) => q.eq('day', args.day))
      .collect()
  },
})

/**
 * Operator acknowledgement watermark for backup passkey alerts and fee
 * refusals. Takes `seenAt` from `windowCounts:read`'s `at` timestamp and
 * acknowledges only up to that time so any alert arriving between reading and
 * acknowledging stays open. Refuses non-finite, negative, or future times and
 * never moves `ackedAt` backwards.
 */
export const acknowledgeBackupAlerts = internalMutation({
  args: {
    seenAt: v.number(),
    note: v.optional(v.string()),
  },
  returns: v.object({
    acknowledged: v.boolean(),
    ackedAt: v.number(),
    ackDay: v.string(),
  }),
  handler: async (ctx, args) => {
    const now = Date.now()
    if (!Number.isFinite(args.seenAt) || args.seenAt < 0) {
      backupError(
        'BACKUP_ACK_INVALID',
        'seenAt must be a non-negative finite timestamp.'
      )
    }
    if (args.seenAt > now) {
      backupError(
        'BACKUP_ACK_IN_FUTURE',
        'Cannot acknowledge backup alerts with a timestamp in the future.'
      )
    }
    const trimmedNote = args.note?.trim()
    const note =
      trimmedNote && trimmedNote.length > 0
        ? trimmedNote.slice(0, 200)
        : undefined
    const existing = await ctx.db
      .query('passkeyBackupAlertAcks')
      .withIndex('by_key', (q) => q.eq('key', 'backup'))
      .unique()
    if (existing && args.seenAt <= existing.ackedAt) {
      return {
        acknowledged: false,
        ackedAt: existing.ackedAt,
        ackDay: existing.ackDay,
      }
    }
    const ackDay = utcDay(args.seenAt)
    if (existing) {
      await ctx.db.patch(existing._id, {
        ackedAt: args.seenAt,
        ackDay,
        ...(note !== undefined ? { note } : {}),
        updatedAt: now,
      })
    } else {
      await ctx.db.insert('passkeyBackupAlertAcks', {
        key: 'backup',
        ackedAt: args.seenAt,
        ackDay,
        ...(note !== undefined ? { note } : {}),
        updatedAt: now,
      })
    }
    return {
      acknowledged: true,
      ackedAt: args.seenAt,
      ackDay,
    }
  },
})

/**
 * Cancels a scheduled follow-up job only while it is still `pending`. Reading
 * `_scheduled_functions` and cancelling in one mutation prevents a slow
 * (> 15 s) follow-up from cancelling an already-running or completed next
 * follow-up (which in Convex drops work scheduled by the running job).
 */
export const cancelPendingFollowUpJob = internalMutation({
  args: { jobId: v.id('_scheduled_functions') },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const job = await ctx.db.system.get(args.jobId)
    if (job?.state.kind !== 'pending') return false
    await ctx.scheduler.cancel(args.jobId)
    return true
  },
})

export const guardState = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, args) => {
    const parent = await originalCredential(ctx, args.userId)
    if (!parent) return null
    const [guard, rules, openOps, rent] = await Promise.all([
      ctx.db
        .query('passkeyAccountGuards')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .unique(),
      ctx.db
        .query('passkeySignerRules')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .collect(),
      ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_parent_open', (q) =>
          q.eq('parentId', parent._id).eq('open', true)
        )
        .collect(),
      ctx.db
        .query('passkeyBackupRent')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .unique(),
    ])
    const openOp =
      openOps.find((o) => o.status === 'submitted') ??
      openOps.find((o) => o.status === 'queued') ??
      openOps[0] ??
      null
    const stopped = sponsorSendingStopped()
    const enabled = sponsorEnabled()
    return {
      guard,
      rules,
      openOp,
      rent,
      sponsorEnabled: enabled,
      sponsorStopped: stopped,
      stopReason: stopped
        ? ('SPONSOR_SENDING_STOPPED' as const)
        : !enabled
          ? ('SPONSOR_DISABLED' as const)
          : null,
    }
  },
})

const PRIMARY_PASSKEY_HANDLE = 'primary'

/**
 * Resolves the caller's live passkey session, opaque passkey handles, guard
 * state, and open operation for Step 1 public wrappers (`passkeyBackupPublic`).
 * Never exposes raw `credentialId` as a client target handle.
 */
export const readPublicCallerContext = internalQuery({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const parent = await originalCredential(ctx, args.userId)
    if (!parent || parent.account?.stage !== 'deployed') {
      return { ok: false as const, code: 'BACKUP_NO_ACCOUNT' as const }
    }
    const [session, binding, guard, rules, openOps, anyOp] = await Promise.all([
      ctx.db.get(args.sessionId),
      ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', args.sessionId))
        .unique(),
      accountGuardByUser(ctx, args.userId),
      ctx.db
        .query('passkeySignerRules')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .collect(),
      ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_parent_open', (q) =>
          q.eq('parentId', parent._id).eq('open', true)
        )
        .take(16),
      ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .first(),
    ])
    if (
      !session ||
      session.userId !== args.userId ||
      session.expirationTime <= args.now ||
      !binding ||
      binding.userId !== args.userId ||
      binding.parentId !== parent._id ||
      binding.expiresAt !== session.expirationTime ||
      binding.generation !== accountGeneration(parent)
    ) {
      return { ok: false as const, code: 'SESSION_RETIRED' as const }
    }
    const approverSigner = await activeSignerByCredential(
      ctx,
      parent,
      binding.credentialId
    )
    if (!approverSigner) {
      return { ok: false as const, code: 'BACKUP_SIGNER_RETIRED' as const }
    }
    const approverRuleRow = rules.find(
      (r) => r.credentialId === binding.credentialId
    )
    if (
      approverRuleRow &&
      (approverRuleRow.lifecycle === 'quarantined' ||
        approverRuleRow.lifecycle === 'retired')
    ) {
      return { ok: false as const, code: 'BACKUP_SIGNER_RETIRED' as const }
    }

    const activeRuleRows = rules.filter(
      (r) => r.lifecycle !== 'retired' && r.lifecycle !== 'quarantined'
    )
    const passkeys: Array<{
      id: string
      credentialId: string
      publicKeyRaw: string
      ruleId: number
      here: boolean
      tested: boolean
      addedAt: number
    }> = []
    if (activeRuleRows.length > 0) {
      const seenPub = new Set<string>()
      for (const r of activeRuleRows) {
        const pub65 = r.publicKeyRaw.toLowerCase().slice(0, 130)
        if (seenPub.has(pub65)) continue
        seenPub.add(pub65)
        passkeys.push({
          id: String(r._id),
          credentialId: r.credentialId,
          publicKeyRaw: r.publicKeyRaw,
          ruleId: r.ruleId,
          here: r.credentialId === binding.credentialId,
          tested: r.lifecycle !== 'added_unproven',
          addedAt: r.createdAt,
        })
      }
    } else {
      passkeys.push({
        id: PRIMARY_PASSKEY_HANDLE,
        credentialId: parent.credentialId,
        publicKeyRaw: parent.publicKeyRaw,
        ruleId: 0,
        here: parent.credentialId === binding.credentialId,
        tested: true,
        addedAt: parent.createdAt,
      })
    }

    const allPasskeyHandles: Array<{
      id: string
      credentialId: string
      publicKeyRaw: string
    }> =
      rules.length > 0
        ? rules.map((r) => ({
            id: String(r._id),
            credentialId: r.credentialId,
            publicKeyRaw: r.publicKeyRaw,
          }))
        : [
            {
              id: PRIMARY_PASSKEY_HANDLE,
              credentialId: parent.credentialId,
              publicKeyRaw: parent.publicKeyRaw,
            },
          ]

    const closed = await backupClosedStatus(ctx, guard)
    const inFlightOp =
      openOps.find(
        (o) =>
          (o.kind === 'backup_add' ||
            o.kind === 'backup_remove' ||
            o.kind === 'backup_expire') &&
          (o.status === 'queued' || o.status === 'submitted')
      ) ?? null

    const unprovenRuleRow =
      activeRuleRows.find((r) => r.lifecycle === 'added_unproven') ?? null
    let unprovenTarget: {
      credentialId: string
      publicKey: string
      publicKeyRaw: string
      userHandle: string
      counter: number
      ruleId: number
    } | null = null
    if (unprovenRuleRow) {
      const targetSigner = await activeSignerByCredential(
        ctx,
        parent,
        unprovenRuleRow.credentialId
      )
      if (targetSigner) {
        unprovenTarget = {
          credentialId: targetSigner.credentialId,
          publicKey: targetSigner.publicKey,
          publicKeyRaw: targetSigner.publicKeyRaw,
          userHandle: targetSigner.userHandle,
          counter: targetSigner.counter,
          ruleId: unprovenRuleRow.ruleId,
        }
      }
    }

    const addEnabled = backupAddEnabledFor(parent.account.contractId)
    const surfaceOpen = backupSurfaceOpen({
      addEnabled,
      activeKeyCount: passkeys.length,
      hasUnproven: unprovenTarget !== null,
      closed: closed !== null,
      hasOpenOp: inFlightOp !== null,
      hadBackup: guard !== null || anyOp !== null,
    })

    const quarantinedPublicKeys = Array.from(
      new Set(
        rules
          .filter((r) => r.lifecycle === 'quarantined')
          .map((r) => r.publicKeyRaw.toLowerCase().slice(0, 130))
          .filter((pub) => pub.length === 130)
      )
    )

    return {
      ok: true as const,
      userId: args.userId,
      sessionId: args.sessionId,
      parentId: parent._id,
      account: parent.account.contractId,
      network: parent.account.network,
      wasmHash: effectiveWasmHash(parent, ''),
      addEnabled,
      surfaceOpen,
      approver: {
        credentialId: binding.credentialId,
        publicKey: approverSigner.publicKey,
        publicKeyRaw: approverSigner.publicKeyRaw,
        userHandle: approverSigner.userHandle,
        ruleId: approverRuleRow?.ruleId ?? 0,
        proven: approverRuleRow
          ? approverRuleRow.lifecycle !== 'added_unproven'
          : true,
        counter: approverSigner.counter,
      },
      unprovenTarget,
      passkeys,
      allPasskeyHandles,
      quarantinedPublicKeys,
      excludeCredentialIds: passkeys.map((p) => p.credentialId),
      guard,
      closed,
      hasInFlightOp: inFlightOp !== null,
      inFlightOp: inFlightOp
        ? {
            kind: inFlightOp.kind,
            ...(inFlightOp.recoveryId !== undefined
              ? { recoveryId: inFlightOp.recoveryId }
              : {}),
          }
        : null,
      canTakeOverStray: Boolean(
        guard?.intakeState === 'closed_recovery' &&
        guard.recoveryReason?.kind === 'stray'
      ),
    }
  },
})

/**
 * Promotes an `added_unproven` backup key to `proven_usable` after
 * `passkeyBackupPublic.completeProveBackup` cryptographically verified its
 * WebAuthn assertion (dedicated `backupProve` challenge) and confirmed its
 * on-chain rule is healthy. Works from any live passkey session on the account
 * (so a reader testing a backup from their first passkey's session need not
 * sign out first).
 */
export const markUnprovenBackupTested = internalMutation({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    targetCredentialId: v.string(),
    ruleId: v.number(),
    counter: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const { parent } = await requireDeployedParent(ctx, args.userId)
    await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    const ruleRow = await ctx.db
      .query('passkeySignerRules')
      .withIndex('by_credential', (q) =>
        q.eq('credentialId', args.targetCredentialId)
      )
      .unique()
    if (
      !ruleRow ||
      ruleRow.parentId !== parent._id ||
      ruleRow.ruleId !== args.ruleId
    ) {
      backupError('BACKUP_SIGNER_NOT_FOUND', 'Passkey rule not found.')
    }
    if (
      ruleRow.lifecycle === 'quarantined' ||
      ruleRow.lifecycle === 'retired'
    ) {
      backupError('BACKUP_SIGNER_RETIRED', 'That passkey is no longer active.')
    }
    if (ruleRow.lifecycle !== 'proven_usable') {
      await ctx.db.patch(ruleRow._id, {
        lifecycle: 'proven_usable',
        provenAt: args.now,
        updatedAt: args.now,
      })
    }
    const signerRow = await ctx.db
      .query('passkeySigners')
      .withIndex('by_credential', (q) =>
        q.eq('credentialId', args.targetCredentialId)
      )
      .unique()
    if (signerRow && signerRow.parentId === parent._id) {
      await ctx.db.patch(signerRow._id, {
        counter: Math.max(signerRow.counter, args.counter),
        lastUsedAt: args.now,
      })
    }
    return { lifecycle: 'proven_usable' as const }
  },
})

export const consumeBackupPublicLimit = internalMutation({
  args: {
    key: v.string(),
    max: v.number(),
    windowMs: v.number(),
    now: v.number(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const res = await consumeFixedWindow(
      ctx,
      args.key,
      args.max,
      args.windowMs,
      args.now
    )
    return res.ok
  },
})

export const cancelBackupEnrollment = internalMutation({
  args: {
    userId: v.id('users'),
    enrollmentId: v.optional(v.id('passkeyBackupEnrollments')),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const parent = await originalCredential(ctx, args.userId)
    if (!parent) return { cancelled: 0 }
    let cancelled = 0
    if (args.enrollmentId) {
      const row = await ctx.db.get(args.enrollmentId)
      if (
        row &&
        row.parentId === parent._id &&
        row.userId === args.userId &&
        (row.stage === 'awaiting_candidate' ||
          row.stage === 'awaiting_proof' ||
          row.stage === 'verified')
      ) {
        await ctx.db.patch(row._id, {
          stage: 'cancelled',
          updatedAt: args.now,
        })
        cancelled = 1
      }
      return { cancelled }
    }
    const open = await ctx.db
      .query('passkeyBackupEnrollments')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .collect()
    for (const row of open) {
      if (
        row.stage === 'awaiting_candidate' ||
        row.stage === 'awaiting_proof' ||
        row.stage === 'verified'
      ) {
        await ctx.db.patch(row._id, {
          stage: 'cancelled',
          updatedAt: args.now,
        })
        cancelled++
      }
    }
    return { cancelled }
  },
})

export const readEnrollmentForSession = internalQuery({
  args: {
    enrollmentId: v.id('passkeyBackupEnrollments'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.enrollmentId)
    if (
      !row ||
      row.userId !== args.userId ||
      row.initiatorSessionId !== args.sessionId
    ) {
      return null
    }
    return row
  },
})

export const readOpForSession = internalQuery({
  args: {
    opId: v.id('passkeyBackupOps'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.opId)
    if (
      !row ||
      row.userId !== args.userId ||
      row.approverSessionId !== args.sessionId
    ) {
      return null
    }
    let addCandidate: {
      label: string
      publicKeyRaw: string
      credentialId: string
    } | null = null
    if (row.kind === 'backup_add' && row.enrollmentId) {
      const enrollment = await ctx.db.get(row.enrollmentId)
      if (enrollment?.candidate) {
        addCandidate = {
          label: enrollment.candidate.label,
          publicKeyRaw: enrollment.candidate.publicKeyRaw,
          credentialId: enrollment.candidate.credentialId,
        }
      }
    }
    return { ...row, addCandidate }
  },
})

/**
 * Computes the exact ordered removal plan and today-vs-tomorrow reserve counts
 * from a fresh `readRules` snapshot without creating any prepared op.
 */
export const planRemovalPreview = internalQuery({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    reason: removalReasonValidator,
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const { parent } = await requireDeployedParent(ctx, args.userId)
    const binding = await requireApproverBinding(
      ctx,
      args.userId,
      parent,
      args.sessionId,
      args.now
    )
    const guard = await accountGuardByUser(ctx, args.userId)
    const inClosedRecovery = guard?.intakeState === 'closed_recovery'
    const isTakeover = Boolean(
      inClosedRecovery &&
      guard.recoveryReason?.kind === 'stray' &&
      args.reason.kind === 'lost'
    )
    const isContinuation = Boolean(
      !isTakeover && inClosedRecovery && guard.landedRemovalsInRecovery > 0
    )

    if (isContinuation && guard) {
      if (
        guard.recoveryReason?.kind !== 'stray' &&
        guard.recoveryApproverCredentialId !== undefined &&
        binding.credentialId !== guard.recoveryApproverCredentialId
      ) {
        backupError(
          'SIGN_IN_AGAIN',
          'Finish recovery using the same passkey that started it.'
        )
      }
      if (!sameRemovalReason(guard.recoveryReason, args.reason)) {
        backupError(
          'BACKUP_RECOVERY_REASON_MISMATCH',
          'Continue recovery with the same reason that started it.'
        )
      }
    }

    const accountKeys = await allAccountKeys(ctx, parent, guard)
    const reading = args.reading as RulesReading
    let fixedRecoveryTargets: readonly number[] | undefined
    if (isContinuation && guard?.recoveryTargetRuleIds !== undefined) {
      const activeIds = new Set(
        reading.state === 'complete'
          ? reading.rules
              .filter(
                (r) => r.validUntil === null || r.validUntil >= reading.ledger
              )
              .map((r) => r.id)
          : []
      )
      if (guard.recoveryTargetRuleIds.some((id) => activeIds.has(id))) {
        fixedRecoveryTargets = guard.recoveryTargetRuleIds
      }
    }

    const openOps = await ctx.db
      .query('passkeyBackupOps')
      .withIndex('by_parent_open', (q) =>
        q.eq('parentId', parent._id).eq('open', true)
      )
      .take(16)
    const openSubmitted =
      openOps.find(
        (o) =>
          (o.kind === 'backup_remove' || o.kind === 'backup_expire') &&
          (o.status === 'submitted' || o.status === 'queued')
      ) ?? null
    const excludedTarget =
      isTakeover && openSubmitted?.targetRuleId !== undefined
        ? openSubmitted.targetRuleId
        : undefined
    const expireAtLedger =
      reading.state === 'complete'
        ? isTakeover
          ? reading.ledger + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
          : reading.ledger + BACKUP_EXPIRE_AHEAD_LEDGERS
        : undefined

    const basePlanArgs = {
      reason: args.reason as RemovalReason,
      opKind: 'backup_remove' as const,
      reading,
      expectedWasmHash: effectiveWasmHash(parent, args.expectedWasmHash),
      verifierContractId: args.verifierContractId,
      accountKeys,
      approverCredentialId: binding.credentialId,
      ...(fixedRecoveryTargets !== undefined ? { fixedRecoveryTargets } : {}),
      ...(excludedTarget !== undefined
        ? {
            excludedApproverRuleId: excludedTarget,
            excludedFirstTargetRuleId: excludedTarget,
          }
        : {}),
      ...(expireAtLedger !== undefined ? { expireAtLedger } : {}),
    }

    const activeRules =
      reading.state === 'complete'
        ? reading.rules.filter(
            (r) => r.validUntil === null || r.validUntil >= reading.ledger
          )
        : []
    const nonEnding = activeRules
      .filter(
        (r) =>
          expireAtLedger === undefined ||
          r.validUntil === null ||
          r.validUntil > expireAtLedger
      )
      .sort((a, b) => a.id - b.id)
    const endingSoon = activeRules
      .filter(
        (r) =>
          expireAtLedger !== undefined &&
          r.validUntil !== null &&
          r.validUntil <= expireAtLedger
      )
      .sort((a, b) => a.id - b.id)
    const candidateRuleIds =
      activeRules.length > 0
        ? [...nonEnding, ...endingSoon].map((r) => r.id)
        : [0]

    const SKIPPABLE_PROBE_CODES = new Set([
      'LAST_SIGNER_GUARD',
      'BACKUP_TARGET_IS_KNOWN_KEY',
      'BACKUP_LOST_KEY_FIRST',
      'BACKUP_REMOVAL_OUT_OF_ORDER',
      'BACKUP_RULE_NOT_IN_RECOVERY_LIST',
      'BACKUP_TARGET_IN_FLIGHT',
      'BACKUP_RULE_ENDING_SOON',
    ])
    let planned: ReturnType<typeof planBackupRemoval> | null = null
    let lastSkippableError: unknown = null
    for (const candidateRuleId of candidateRuleIds) {
      try {
        planned = planBackupRemoval({
          ...basePlanArgs,
          targetRuleId: candidateRuleId,
        })
        break
      } catch (err) {
        const code =
          err instanceof ConvexError &&
          typeof err.data === 'object' &&
          err.data !== null &&
          'code' in err.data
            ? String((err.data as { code: unknown }).code)
            : null
        if (code && SKIPPABLE_PROBE_CODES.has(code)) {
          lastSkippableError = err
          continue
        }
        throw err
      }
    }
    if (!planned) {
      const lastCode =
        lastSkippableError instanceof ConvexError &&
        typeof lastSkippableError.data === 'object' &&
        lastSkippableError.data !== null &&
        'code' in lastSkippableError.data
          ? String((lastSkippableError.data as { code: unknown }).code)
          : null
      if (lastCode === 'LAST_SIGNER_GUARD') {
        const namedCredId =
          args.reason.kind === 'lost'
            ? args.reason.lostCredentialId
            : args.reason.kind === 'replace'
              ? args.reason.replaceCredentialId
              : null
        const approverKey = accountKeys.find(
          (k) => k.credentialId === binding.credentialId
        )
        const namedKey = namedCredId
          ? accountKeys.find((k) => k.credentialId === namedCredId)
          : null
        const approverPub = approverKey?.publicKeyRaw
          .toLowerCase()
          .slice(0, 130)
        const namedPub = namedKey?.publicKeyRaw.toLowerCase().slice(0, 130)
        if (
          namedCredId !== null &&
          (namedCredId === binding.credentialId ||
            (approverPub !== undefined && approverPub === namedPub))
        ) {
          throw lastSkippableError
        }
      } else if (lastCode && lastCode !== 'BACKUP_TARGET_IS_KNOWN_KEY') {
        throw lastSkippableError
      }
      backupError(
        'BACKUP_NOTHING_TO_REMOVE',
        'No remaining target or unknown rules need removal.'
      )
    }

    const doneCount = isContinuation
      ? (guard?.landedRemovalsInRecovery ?? 0)
      : 0
    const nextTargetRuleId = planned.orderedTargetRuleIds[0]!
    const nextRule = planned.complete.rules.find(
      (r) => r.id === nextTargetRuleId
    )!
    const nextHasPolicy = nextRule.policies.length > 0

    let promptsTodayRemaining: number
    let remainingTomorrow: number
    if (isContinuation && guard) {
      const reservedIds = new Set(
        (guard.recoveryRuleReserves ?? []).map((e) => e.ruleId)
      )
      const remaining = planned.orderedTargetRuleIds
      const inReserved = remaining.filter((id) => reservedIds.has(id)).length
      if (inReserved > 0) {
        promptsTodayRemaining = inReserved
        remainingTomorrow = Math.max(0, remaining.length - inReserved)
      } else {
        const avail = await availableBackupPoolStroops(
          ctx,
          'recovery',
          utcDay(args.now)
        )
        const resPlan = planRecoveryReserves({
          orderedTargetRuleIds: remaining,
          rules: planned.complete.rules,
          availablePoolStroops: avail,
        })
        promptsTodayRemaining = resPlan.reservedRuleIds.length
        remainingTomorrow = resPlan.deferredRuleIds.length
      }
    } else {
      const avail = await availableBackupPoolStroops(
        ctx,
        'recovery',
        utcDay(args.now)
      )
      const resPlan = planRecoveryReserves({
        orderedTargetRuleIds: planned.orderedTargetRuleIds,
        rules: planned.complete.rules,
        availablePoolStroops: avail,
      })
      promptsTodayRemaining = resPlan.reservedRuleIds.length
      remainingTomorrow = resPlan.deferredRuleIds.length
    }

    const totalToday = doneCount + promptsTodayRemaining
    const recoveryId =
      isContinuation && guard?.closedByRecoveryId
        ? guard.closedByRecoveryId
        : `rec-${args.now}-${nextTargetRuleId}`

    return {
      recoveryId,
      orderedTargetRuleIds: planned.orderedTargetRuleIds,
      doneCount,
      totalToday,
      remainingTomorrow,
      nextTargetRuleId,
      nextHasPolicy,
      isTakeover,
      approverRuleId: planned.approverRule.id,
      ledger: planned.complete.ledger,
    }
  },
})
