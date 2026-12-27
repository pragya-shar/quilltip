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
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { endSavedTip } from './lib/chain/savedTip'
import { failGrant } from './practiceStore'
import {
  accountGeneration,
  advanceAccountGenerationPreserving,
  originalCredential,
} from './lib/passkey/accountOf'
import { hasOpenOrReservedPracticeGrant } from './lib/passkey/backupCut'
import {
  BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
  BACKUP_ADD_MAX_FEE_STROOPS,
  BACKUP_ADD_PER_USER_DAY,
  BACKUP_ADD_POOL_DAILY_STROOPS,
  BACKUP_EXPIRE_AHEAD_LEDGERS,
  BACKUP_EXPIRE_MAX_TIME_S,
  BACKUP_PREPARE_TTL_MS,
  BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  BACKUP_RECOVERY_POOL_DAILY_STROOPS,
  BACKUP_RECOVERY_REMOVALS_PER_SIGNER_DAY,
  BACKUP_SIG_EXPIRY_LEDGERS,
  BACKUP_SUBMIT_TIME_BOUND_S,
  assertAddSafeOnReading,
  assertRemovalSafeOnReading,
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
  classifyRules,
  onlySurvivorRemains,
  signerKeyHexFor,
  type HealthyRule,
  type RulesReading,
} from './lib/passkey/rules'
import { backupVerificationCode } from '../lib/passkey/backupVerificationCode'

const ENROLLMENT_TTL_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** Longer than the restore + extend transactions of one rent payment take. */
const BACKUP_RENT_PENDING_MS = 10 * 60_000

/** `PASSKEY_BACKUP` stays closed/absent unless explicitly enabled in tests. */
export function backupAddEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.PASSKEY_BACKUP === 'true'
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

function startOfNextUtcDay(now: number): number {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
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

async function assertNoOpenOp(
  ctx: MutationCtx,
  parentId: Id<'passkeyCredentials'>,
  sessionId: Id<'authSessions'>,
  now: number
): Promise<void> {
  const existing = await ctx.db
    .query('passkeyBackupOps')
    .withIndex('by_parent_open', (q) =>
      q.eq('parentId', parentId).eq('open', true)
    )
    .first()
  if (!existing) return
  // Expire stale prepared-never-submitted ops cleanly, and allow the same
  // session to supersede its own unsent prepared op immediately (after a
  // closed prompt or post-signature fee refusal before claim). Submitted ops
  // and another session's open prepared op stay locked.
  if (existing.status === 'prepared') {
    if (now >= existing.createdAt + BACKUP_PREPARE_TTL_MS) {
      await ctx.db.patch(existing._id, {
        status: 'expired',
        open: undefined,
        feeState: 'absent',
        updatedAt: now,
      })
      return
    }
    if (existing.approverSessionId === sessionId) {
      await ctx.db.patch(existing._id, {
        status: 'cancelled',
        open: undefined,
        feeState: 'absent',
        updatedAt: now,
      })
      return
    }
  }
  backupError(
    'BACKUP_OP_IN_PROGRESS',
    'Another passkey change is already in progress on this account.'
  )
}

async function checkBackupPoolBudget(
  ctx: QueryCtx,
  pool: 'add' | 'recovery',
  day: string,
  commitStroops: bigint
): Promise<void> {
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
  let committed = openOps
    .filter((o) => o.feeState === 'reserved' || o.feeState === 'open')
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
  if (spent + committed + commitStroops > limit) {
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
    now: v.number(),
    allowClosedSwitch: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    if (!args.allowClosedSwitch && !backupAddEnabled()) {
      backupError('BACKUP_OFF', 'Backup passkeys are not enabled.')
    }
    const { parent, account, network } = await requireDeployedParent(
      ctx,
      args.userId
    )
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
        'Network fees for recovery are too high right now. Nothing changed, and no passkey was created.',
    })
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
  },
  handler: async (ctx, args) => {
    const enrollment = await ctx.db.get(args.enrollmentId)
    if (!enrollment || enrollment.stage !== 'awaiting_candidate') {
      backupError('BACKUP_ENROLLMENT_INVALID', 'Enrollment is not open.')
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
          s.publicKeyRaw === validated.publicKeyRaw
      )
    ) {
      backupError(
        'BACKUP_DUPLICATE_KEY',
        'That passkey is already on this account.'
      )
    }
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
    now: v.number(),
    allowClosedSwitch: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    if (!args.allowClosedSwitch && !backupAddEnabled()) {
      backupError('BACKUP_OFF', 'Backup passkeys are not enabled.')
    }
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
    await assertNoOpenOp(ctx, parent._id, args.sessionId, args.now)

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
    ).filter((o) => o.kind === 'backup_add' && o.status !== 'cancelled')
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
        'Network fees for recovery are too high right now. Nothing changed, and no passkey was created.',
    })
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
      expectedWasmHash: args.expectedWasmHash,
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
    txHash: v.string(),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    now: v.number(),
  },
  handler: async (ctx, args) => {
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
    const enrollment = op.enrollmentId
      ? await ctx.db.get(op.enrollmentId)
      : null
    if (!enrollment?.candidate) {
      backupError('BACKUP_ENROLLMENT_INVALID', 'Enrollment missing candidate.')
    }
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
      expectedWasmHash: args.expectedWasmHash,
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
    await ctx.db.patch(op._id, {
      status: 'submitted',
      txHash: args.txHash,
      feeState: 'open',
      updatedAt: args.now,
    })
    return { txHash: args.txHash }
  },
})

export const reconcileBackupAdd = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    actualFeeStroops: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (!op || op.kind !== 'backup_add' || op.status !== 'submitted') {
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
      // If actual fee is absent on a landed tx, book maxFeeStroops rather than
      // 0 so the pool never under-counts what the network took.
      const fee =
        parsePositiveStroops(args.actualFeeStroops ?? op.actualFeeStroops) ??
        BigInt(op.maxFeeStroops)
      await addBackupPoolSpend(ctx, 'add', op.day, fee)
      await ctx.db.patch(op._id, {
        status: 'landed',
        open: undefined,
        targetRuleId: foundRule.id,
        actualFeeStroops: fee.toString(),
        feeState: 'paid',
        updatedAt: args.now,
      })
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
      }
      return { state: 'waiting_signature_expiry' as const }
    }
    // A transaction that reached a ledger and failed still paid its fee;
    // charge the pool when actualFeeStroops is present.
    if (observedFee !== null) {
      await addBackupPoolSpend(ctx, 'add', op.day, observedFee)
      await ctx.db.patch(op._id, {
        status: 'not_landed',
        open: undefined,
        actualFeeStroops: observedFee.toString(),
        feeState: 'paid',
        updatedAt: args.now,
      })
    } else {
      await ctx.db.patch(op._id, {
        status: 'not_landed',
        open: undefined,
        feeState: 'absent',
        updatedAt: args.now,
      })
    }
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
     * True for lost-device recovery, allowing an `added_unproven` survivor to
     * remove the lost key directly (on-chain `__check_auth` proves it). False
     * for voluntary replacement, which requires the surviving rule to already
     * be `proven_usable`.
     */
    lostDevice: v.boolean(),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    nonce: v.string(),
    reading: rulesReadingValidator,
    /** Required simulated call fee estimate (stroops); refused if over cap. */
    estimatedFeeStroops: v.string(),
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
    await assertNoOpenOp(ctx, parent._id, args.sessionId, args.now)

    const day = utcDay(args.now)
    // Check simulated fee against the recovery ceiling before inserting any op
    // or prompting. Guard, signer rows, op and pool stay untouched on refusal.
    const feeCommit = enforceBackupFeeCap({
      kind: args.kind,
      day,
      estimatedFeeStroops: args.estimatedFeeStroops,
      capStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS,
      message: BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE,
    })

    // Per-(user, surviving signer) recovery quota (>= 14 removals) so the lost
    // phone cannot burn the survivor's recovery allowance.
    const recentRecoveries = (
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
        o.status !== 'cancelled'
    )
    if (recentRecoveries.length >= BACKUP_RECOVERY_REMOVALS_PER_SIGNER_DAY) {
      backupError(
        'BACKUP_RECOVERY_LIMIT',
        'Daily recovery removal limit reached for this passkey.'
      )
    }
    await checkBackupPoolBudget(ctx, 'recovery', day, feeCommit)

    const known = await knownActiveSigners(ctx, parent)
    const approverKnown = known.find(
      (s) => s.credentialId === binding.credentialId
    )
    if (!approverKnown) {
      backupError('APPROVER_RULE_UNHEALTHY', 'Signing passkey is not active.')
    }
    // Voluntary replacement requires the surviving key to already be
    // proven_usable; lost-device recovery allows an added_unproven survivor to
    // sign removal of the lost rule because on-chain __check_auth proves it.
    if (!args.lostDevice && approverKnown.lifecycle === 'added_unproven') {
      backupError(
        'BACKUP_SURVIVOR_UNPROVEN',
        'Use your new passkey to sign in and prove it works before removing the older passkey voluntarily.'
      )
    }

    const checked = assertRemovalSafeOnReading({
      reading: args.reading as RulesReading,
      expectedWasmHash: args.expectedWasmHash,
      verifierContractId: args.verifierContractId,
      knownSigners: known,
      approverCredentialId: binding.credentialId,
      preferredApproverRuleId: approverKnown.ruleId,
      targetRuleId: args.targetRuleId,
      kind: args.kind,
    })

    const targetHealthy = checked.classification.healthy.find(
      (h) => h.rule.id === args.targetRuleId
    )
    // Never set targetCredentialId when the target rule holds the approver's
    // own credential or when another active healthy rule still holds that same
    // credential (e.g., duplicate rule for the surviving key). Removing a
    // duplicate rule must never quarantine or retire the survivor.
    const targetCredentialStillKept =
      targetHealthy !== undefined &&
      (targetHealthy.credentialId === binding.credentialId ||
        checked.classification.healthy.some(
          (h) =>
            h.rule.id !== args.targetRuleId &&
            h.credentialId === targetHealthy.credentialId
        ))
    const targetCredentialId =
      targetHealthy && !targetCredentialStillKept
        ? targetHealthy.credentialId
        : undefined
    const signatureExpirationLedger =
      checked.complete.ledger + BACKUP_SIG_EXPIRY_LEDGERS
    const targetValidUntil =
      args.kind === 'backup_expire'
        ? checked.complete.ledger + BACKUP_EXPIRE_AHEAD_LEDGERS
        : undefined
    const maxTime =
      Math.floor(args.now / 1000) +
      (args.kind === 'backup_expire'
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
      day,
      open: true,
      approverCredentialId: binding.credentialId,
      approverRuleId: checked.approverRule.id,
      approverSessionId: args.sessionId,
      targetRuleId: args.targetRuleId,
      ...(targetCredentialId ? { targetCredentialId } : {}),
      ...(targetValidUntil !== undefined ? { targetValidUntil } : {}),
      preparedEntryB64,
      preparedNonce: args.nonce,
      signatureExpirationLedger,
      maxTime,
      preparedLedger: checked.complete.ledger,
      preparedNextId: checked.complete.next,
      preparedCount: checked.complete.count,
      maxFeeStroops: feeCommit.toString(),
      feeState: 'reserved',
      status: 'prepared',
      createdAt: args.now,
      updatedAt: args.now,
    })

    return {
      opId,
      account,
      approverRuleId: checked.approverRule.id,
      targetRuleId: args.targetRuleId,
      ...(targetValidUntil !== undefined ? { targetValidUntil } : {}),
      preparedEntryB64,
      signatureExpirationLedger,
      maxTime,
      // Full-rule disclosure for the UI.
      activeOtherRules: [
        ...checked.classification.healthy
          .filter((h) => h.rule.id !== checked.approverRule.id)
          .map((h) => ({
            id: h.rule.id,
            name: h.rule.name,
            type: h.rule.type,
            known: true,
            credentialId: h.credentialId,
          })),
        ...checked.classification.unknownActive.map((r) => ({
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
 * Atomic submit claim only after a fresh complete account reading and checked
 * signed-entry verification (including exact server-chosen
 * `signatureExpirationLedger`).
 *
 * Atomically:
 * 1. Marks op `submitted` with `txHash`;
 * 2. Quarantines target Quilltip signer(s);
 * 3. Ends non-survivor waiting/unsigned `savedTips` as `'stopped'`;
 * 4. Advances `convertedGeneration`, deletes non-survivor sessions & refresh
 *    tokens, and updates the survivor's own session binding to the new
 *    generation;
 * 5. Sets `passkeyAccountGuards.intakeState = 'closed_recovery'`.
 */
export const claimBackupRemovalSubmit = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    signedEntryB64: v.string(),
    txHash: v.string(),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const op = await ctx.db.get(args.opId)
    if (
      !op ||
      (op.kind !== 'backup_remove' && op.kind !== 'backup_expire') ||
      op.userId !== args.userId ||
      op.status !== 'prepared' ||
      !op.open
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

    // Fresh complete account re-read before mutating anything (catches stale
    // tabs and tampered approver rules).
    const checked = assertRemovalSafeOnReading({
      reading: args.reading as RulesReading,
      expectedWasmHash: args.expectedWasmHash,
      verifierContractId: args.verifierContractId,
      knownSigners: known,
      approverCredentialId: op.approverCredentialId,
      approverRuleId: op.approverRuleId,
      targetRuleId: op.targetRuleId!,
      kind: op.kind,
    })
    if (checked.approverRule.id !== op.approverRuleId) {
      backupError(
        'APPROVER_RULE_UNHEALTHY',
        'Approver rule changed since preparation.'
      )
    }

    // Second guard at claim: refuse if op tries to quarantine the approver's
    // own credential.
    if (op.targetCredentialId === op.approverCredentialId) {
      backupError('LAST_SIGNER_GUARD', 'Cannot quarantine the signing passkey.')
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

    // Ensure converted schema rows exist before quarantining.
    await ensureConvertedWithBirthSigner(ctx, parent, args.now)

    // 1. Mark op submitted.
    await ctx.db.patch(op._id, {
      status: 'submitted',
      txHash: args.txHash,
      feeState: 'open',
      updatedAt: args.now,
    })

    // 2. Quarantine target Quilltip signer if the removed rule is a known signer
    //    AND no other active healthy rule still holds that same credential.
    if (op.targetCredentialId) {
      const stillHeldElsewhere = checked.classification.healthy.some(
        (h) =>
          h.rule.id !== op.targetRuleId &&
          h.credentialId === op.targetCredentialId
      )
      if (!stillHeldElsewhere) {
        const targetRuleRow = await ctx.db
          .query('passkeySignerRules')
          .withIndex('by_credential', (q) =>
            q.eq('credentialId', op.targetCredentialId!)
          )
          .unique()
        if (targetRuleRow && targetRuleRow.parentId === parent._id) {
          await ctx.db.patch(targetRuleRow._id, {
            lifecycle: 'quarantined',
            quarantinedAt: args.now,
            quarantinedByOpId: op._id,
            updatedAt: args.now,
          })
        }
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
    //     Already-signed grants (with `txHash`) stay tracked until they land
    //     or expire.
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

    // 4. Advance generation and delete all sessions except the submitting
    //    session (`[args.sessionId]`), updating its binding to the new
    //    generation.
    const nextGeneration = await advanceAccountGenerationPreserving(
      ctx,
      parent._id,
      [args.sessionId]
    )

    // 5. Close intake (`closed_recovery`).
    const existingGuard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    if (existingGuard) {
      await ctx.db.patch(existingGuard._id, {
        intakeState: 'closed_recovery',
        closedAt: existingGuard.closedAt ?? args.now,
        closedByRecoveryId: op.recoveryId,
        lastSnapshotLedger: checked.complete.ledger,
        lastSnapshotNextId: checked.complete.next,
        lastSnapshotCount: checked.complete.count,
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
        landedRemovalsInRecovery: 0,
        lastSnapshotLedger: checked.complete.ledger,
        lastSnapshotNextId: checked.complete.next,
        lastSnapshotCount: checked.complete.count,
        updatedAt: args.now,
      })
    }

    return { txHash: args.txHash, nextGeneration }
  },
})

/**
 * Explicit-rejection resend: if the RPC node explicitly rejected submission
 * with `txBadSeq` or `TRY_AGAIN_LATER` (never on an unknown/timed-out answer),
 * the action may rebuild the outer envelope with a fresh sponsor sequence
 * number carrying the same signed entry, record the new `txHash` here before
 * signing, and resend while `readingLedger < signatureExpirationLedger`.
 */
export const replaceBackupOpTxHash = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    expectedPreviousTxHash: v.string(),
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
    if (!args.newTxHash || args.newTxHash === op.txHash) {
      backupError('BACKUP_BAD_STATE', 'Replacement transaction hash invalid.')
    }
    await ctx.db.patch(op._id, {
      txHash: args.newTxHash,
      updatedAt: args.now,
    })
    return { opId: op._id, txHash: args.newTxHash }
  },
})

/**
 * Reconciles a submitted `backup_remove` or `backup_expire`, or completes the
 * post-drain Tab voucher cut once `latestLedger > targetValidUntil` and zero
 * open/reserved practice gifts remain.
 */
export const reconcileBackupRemoval = internalMutation({
  args: {
    opId: v.id('passkeyBackupOps'),
    verifierContractId: v.string(),
    expectedWasmHash: v.string(),
    reading: rulesReadingValidator,
    /**
     * When all non-survivor rules are gone/ended and zero open/reserved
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

    // Only reconcile an active `submitted` op, or a `landed` op whose own
    // recovery is still waiting to finish its cut/reopen (with no newer open
    // op taking over). Re-reading an older `not_landed` or already-completed
    // op must be a strict no-op so it can never reopen a newer recovery or
    // raise `minKeyId` again.
    let canReconcile = op.status === 'submitted'
    if (
      !canReconcile &&
      op.status === 'landed' &&
      guard.intakeState !== 'open' &&
      guard.closedByRecoveryId !== undefined &&
      guard.closedByRecoveryId === op.recoveryId
    ) {
      const newerOpen = await ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_parent_open', (q) =>
          q.eq('parentId', op.parentId).eq('open', true)
        )
        .first()
      canReconcile = newerOpen === null
    }
    if (!canReconcile) {
      return { state: 'noop' as const }
    }

    const targetRule = reading.rules.find((r) => r.id === op.targetRuleId)
    const landedNow =
      op.status === 'landed' ||
      (op.kind === 'backup_remove'
        ? targetRule === undefined
        : targetRule === undefined ||
          (targetRule.validUntil !== null &&
            targetRule.validUntil <= (op.targetValidUntil ?? 0)))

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
        }
        return {
          state: 'waiting_signature_expiry' as const,
          untilLedger: op.signatureExpirationLedger,
        }
      }
      if (observedFee !== null) {
        await addBackupPoolSpend(ctx, 'recovery', op.day, observedFee)
        await ctx.db.patch(op._id, {
          status: 'not_landed',
          open: undefined,
          actualFeeStroops: observedFee.toString(),
          feeState: 'paid',
          updatedAt: args.now,
        })
      } else {
        await ctx.db.patch(op._id, {
          status: 'not_landed',
          open: undefined,
          feeState: 'absent',
          updatedAt: args.now,
        })
      }
      if (guard.landedRemovalsInRecovery === 0) {
        // Zero landed removals in this recovery -> lift quarantine created by
        // this op, then re-classify the reading to check whether drift was
        // already present or arrived during the removal. Never reopen an
        // account with uncut drift without taking the Tab cut first.
        const quarantined = (
          await ctx.db
            .query('passkeySignerRules')
            .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
            .collect()
        ).filter((r) => r.quarantinedByOpId === op._id)
        for (const r of quarantined) {
          await ctx.db.patch(r._id, {
            lifecycle: r.provenAt ? 'proven_usable' : 'listed',
            quarantinedAt: undefined,
            quarantinedByOpId: undefined,
            updatedAt: args.now,
          })
        }
        const knownAfter = await knownActiveSigners(ctx, parent)
        const reclassified = classifyRules(reading, {
          expectedWasmHash: args.expectedWasmHash,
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
        const drift =
          uncut ||
          !reclassified.wasmMatches ||
          reclassified.unknownActive.length > 0 ||
          missingKnown
        await ctx.db.patch(guard._id, {
          intakeState: drift ? 'closed_drift' : 'open',
          closedAt: drift ? (guard.closedAt ?? args.now) : undefined,
          closedByRecoveryId: undefined,
          lastSnapshotLedger: reading.ledger,
          lastSnapshotNextId: reading.next,
          lastSnapshotCount: reading.count,
          updatedAt: args.now,
        })
        return drift
          ? { state: 'not_landed_drift' as const }
          : { state: 'not_landed_reopened' as const }
      }
      // An earlier removal already landed -> stay closed_recovery.
      return { state: 'not_landed_kept_closed' as const }
    }

    // ---- LANDED PATH ----
    let landedCount = guard.landedRemovalsInRecovery
    if (op.status === 'submitted') {
      // Book actualFeeStroops if present, else maxFeeStroops (never 0).
      const fee =
        parsePositiveStroops(args.actualFeeStroops ?? op.actualFeeStroops) ??
        BigInt(op.maxFeeStroops)
      await addBackupPoolSpend(ctx, 'recovery', op.day, fee)
      await ctx.db.patch(op._id, {
        status: 'landed',
        open: undefined,
        actualFeeStroops: fee.toString(),
        feeState: 'paid',
        updatedAt: args.now,
      })
      if (
        op.targetCredentialId &&
        op.targetCredentialId !== op.approverCredentialId
      ) {
        // Confirm targetCredentialId is not still active on another healthy
        // rule on the account before retiring it.
        const targetRuleRow = await ctx.db
          .query('passkeySignerRules')
          .withIndex('by_credential', (q) =>
            q.eq('credentialId', op.targetCredentialId!)
          )
          .unique()
        const targetKeyHex = targetRuleRow
          ? signerKeyHexFor(targetRuleRow.publicKeyRaw, op.targetCredentialId)
          : null
        const stillOnHealthyRule =
          targetKeyHex !== null &&
          reading.rules.some(
            (r) =>
              r.type === 'Default' &&
              r.validUntil === null &&
              r.policies.length === 0 &&
              r.signers.length === 1 &&
              r.signers[0]?.kind === 'External' &&
              r.signers[0].verifier === args.verifierContractId &&
              r.signers[0].keyHex.toLowerCase() === targetKeyHex.toLowerCase()
          )
        if (!stillOnHealthyRule) {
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

    // For `backup_expire`, the target key still works up to and including
    // `validUntil`. Wait strictly past `validUntil` before taking the cut.
    if (
      op.kind === 'backup_expire' &&
      targetRule &&
      targetRule.validUntil !== null &&
      reading.ledger <= targetRule.validUntil
    ) {
      return {
        state: 'waiting_rule_expiry' as const,
        untilLedger: targetRule.validUntil,
      }
    }

    // Re-classify all rules on the account to verify only the survivor stays.
    const known = await knownActiveSigners(ctx, parent)
    const classification = classifyRules(reading, {
      expectedWasmHash: args.expectedWasmHash,
      verifierContractId: args.verifierContractId,
      knownSigners: known,
    })
    await syncHealthyRuleIds(ctx, parent._id, classification.healthy, args.now)
    const survivorOnly = onlySurvivorRemains(
      reading,
      classification,
      op.approverCredentialId
    )
    if (!survivorOnly) {
      return {
        state: 'more_rules_remain' as const,
        remainingActiveCount:
          classification.unknownActive.length +
          classification.healthy.filter(
            (h) => h.credentialId !== op.approverCredentialId
          ).length,
      }
    }

    // Wait until zero open or reserved-not-yet-signed practice grants exist
    // before taking the Tab next_key_id snapshot.
    if (await hasOpenOrReservedPracticeGrant(ctx, op.userId)) {
      return { state: 'waiting_practice_grants' as const }
    }

    // Require `Tab.next_key_id` read at a ledger strictly later than `reading.ledger`.
    if (
      !args.tabNextKeyId ||
      args.tabNextKeyId.readAtLedger <= reading.ledger ||
      !Number.isInteger(args.tabNextKeyId.nextKeyId) ||
      args.tabNextKeyId.nextKeyId < 0
    ) {
      return {
        state: 'awaiting_tab_cut_read' as const,
        afterLedger: reading.ledger,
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
      landedRemovalsInRecovery: 0,
      minKeyId: nextMinKeyId,
      cutAt: args.now,
      cutByCredentialId: op.approverCredentialId,
      endedRuleIds,
      lastSnapshotLedger: reading.ledger,
      lastSnapshotNextId: reading.next,
      lastSnapshotCount: reading.count,
      updatedAt: args.now,
    })
    // Back to 1 surviving passkey -> clear `hasLivingBackup` so the daily
    // batch stops checking it; page-open renewal covers only the 3 surviving
    // entries.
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
    return {
      state: 'completed_and_reopened' as const,
      minKeyId: nextMinKeyId,
      endedRuleIds,
    }
  },
})

// ---------------------------------------------------------------------------
// 4. Outside-removal & drift reconciliation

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
    const known = await knownActiveSigners(ctx, parent)
    const classification = classifyRules(reading, {
      expectedWasmHash: args.expectedWasmHash,
      verifierContractId: args.verifierContractId,
      knownSigners: known,
    })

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
      classification.unknownActive.length > 0

    const existingGuard = await ctx.db
      .query('passkeyAccountGuards')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()

    if (!hasDrift) {
      const endedRuleIds = classification.ended.map((r) => r.id)
      // On a clean reading while `closed_drift` — or a `closed_recovery` whose
      // remaining other rule ended on its own so no sent op can finish it —
      // take the same post-drain Tab cut (`next_key_id` at a strictly later
      // ledger, zero open/reserved practice grants) before reopening.
      const openOp = await ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_parent_open', (q) =>
          q.eq('parentId', parent._id).eq('open', true)
        )
        .first()
      const recoveryIsOver =
        existingGuard?.intakeState === 'closed_recovery' &&
        existingGuard.landedRemovalsInRecovery > 0 &&
        classification.healthy.length === 1 &&
        openOp?.status !== 'submitted'
      if (
        existingGuard &&
        (existingGuard.intakeState === 'closed_drift' || recoveryIsOver)
      ) {
        if (await hasOpenOrReservedPracticeGrant(ctx, args.userId)) {
          return { state: 'waiting_practice_grants' as const }
        }
        if (
          !args.tabNextKeyId ||
          args.tabNextKeyId.readAtLedger <= reading.ledger ||
          !Number.isInteger(args.tabNextKeyId.nextKeyId) ||
          args.tabNextKeyId.nextKeyId < 0
        ) {
          return {
            state: 'awaiting_tab_cut_read' as const,
            afterLedger: reading.ledger,
          }
        }
        if (recoveryIsOver && openOp && openOp.status === 'prepared') {
          await ctx.db.patch(openOp._id, {
            status: 'cancelled',
            open: undefined,
            feeState: 'absent',
            updatedAt: args.now,
          })
        }
        const quarantinedDriftRules = (
          await ctx.db
            .query('passkeySignerRules')
            .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
            .collect()
        ).filter(
          (r) =>
            r.lifecycle === 'quarantined' && r.quarantinedByOpId === undefined
        )
        for (const r of quarantinedDriftRules) {
          await ctx.db.patch(r._id, {
            lifecycle: 'retired',
            retiredAt: args.now,
            updatedAt: args.now,
          })
        }
        const nextMinKeyId = Math.max(
          existingGuard.minKeyId ?? 0,
          args.tabNextKeyId.nextKeyId
        )
        await ctx.db.patch(existingGuard._id, {
          intakeState: 'open',
          closedAt: undefined,
          closedByRecoveryId: undefined,
          landedRemovalsInRecovery: 0,
          minKeyId: nextMinKeyId,
          cutAt: args.now,
          ...(classification.healthy.length === 1
            ? { cutByCredentialId: classification.healthy[0]!.credentialId }
            : {}),
          endedRuleIds,
          lastSnapshotLedger: reading.ledger,
          lastSnapshotNextId: reading.next,
          lastSnapshotCount: reading.count,
          updatedAt: args.now,
        })
        if (classification.healthy.length <= 1) {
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

    return {
      state: 'drift_detected' as const,
      missingCredentials: missingSigners.map((m) => m.credentialId),
      unknownActiveRuleIds: classification.unknownActive.map((r) => r.id),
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
    now: v.number(),
  },
  handler: async (ctx, args) => {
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
      if (args.now < existing.updatedAt + BACKUP_RENT_PENDING_MS) {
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
    }

    const commit = resolveBackupRentCap({
      day,
      maxFeeStroops: args.maxFeeStroops,
      capStroops: BACKUP_RENT_MAX_FEE_STROOPS,
      code: 'BACKUP_RENT_FEE_OVER_CAP',
      message: BACKUP_ADD_FEE_OVER_CAP_MESSAGE,
    })
    await checkBackupPoolBudget(ctx, 'add', day, commit)

    if (existing) {
      await ctx.db.patch(existing._id, {
        pendingOpDay: day,
        pendingMaxFeeStroops: commit.toString(),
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
      attempts: 1,
      failureCount: 0,
      updatedAt: args.now,
    })
    return { rentId, account, day, maxFeeStroops: commit.toString() }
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
      pendingOpDay: undefined,
      pendingMaxFeeStroops: undefined,
      failureCount: nextFailureCount,
      lastError: (args.error ?? 'RENT_FAILED').slice(0, 200),
      ...(args.txHash !== undefined ? { lastTxHash: args.txHash } : {}),
      nextRetryAt,
      updatedAt: args.now,
    })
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
        input.now < r.updatedAt + BACKUP_RENT_PENDING_MS
      ) {
        continue
      }
      seen.add(r._id)
      out.push(r)
    }
  }

  // 1. Unpaid rows that have never failed yet (`nextRetryAt === undefined`) or
  //    whose retry time has arrived (`nextRetryAt <= now`), skipping future
  //    retries by index so failing accounts never starve due accounts behind them.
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

  // 2. Paid rows strictly below 45 days left (`renewAtLedger < currentLedger`).
  //    Exactly 45 days left (`renewAtLedger === currentLedger`) is not due yet.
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
    const knownSigners = await knownActiveSigners(ctx, parent)
    const rentRow = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .unique()
    return {
      account: parent.account.contractId,
      network: parent.account.network,
      wasmHash: parent.account.birthWasmHash ?? '',
      knownSigners,
      rentRow,
    }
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

export const guardState = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, args) => {
    const parent = await originalCredential(ctx, args.userId)
    if (!parent) return null
    const [guard, rules, openOp, rent] = await Promise.all([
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
        .first(),
      ctx.db
        .query('passkeyBackupRent')
        .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
        .unique(),
    ])
    return { guard, rules, openOp, rent }
  },
})
