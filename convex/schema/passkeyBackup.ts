import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * Dedicated tables for backup passkeys and lost-device recovery.
 *
 * No fields are added to existing tables (`passkeyCredentials`,
 * `passkeySigners`, `passkeyChallenges`, `sponsoredCalls`, `sponsorDays`,
 * `tabAccounts`, `users`), preserving clean rollback to the prior release.
 */
export const signerRuleLifecycle = v.union(
  v.literal('listed'),
  v.literal('added_unproven'),
  v.literal('proven_usable'),
  v.literal('quarantined'),
  v.literal('retired')
)

export const backupEnrollmentStage = v.union(
  v.literal('awaiting_candidate'),
  v.literal('awaiting_proof'),
  v.literal('verified'),
  v.literal('completed'),
  v.literal('expired'),
  v.literal('cancelled')
)

export const backupOpKind = v.union(
  v.literal('backup_add'),
  v.literal('backup_remove'),
  v.literal('backup_expire'),
  v.literal('backup_rent')
)

export const backupPool = v.union(v.literal('add'), v.literal('recovery'))

export const backupOpStatus = v.union(
  v.literal('prepared'),
  v.literal('queued'),
  v.literal('submitted'),
  v.literal('landed'),
  v.literal('not_landed'),
  v.literal('expired'),
  v.literal('cancelled')
)

export const backupIntakeState = v.union(
  v.literal('open'),
  v.literal('closed_recovery'),
  v.literal('closed_drift')
)

export const backupRemovalReason = v.union(
  v.object({
    kind: v.literal('lost'),
    lostCredentialId: v.string(),
  }),
  v.object({
    kind: v.literal('stray'),
  }),
  v.object({
    kind: v.literal('replace'),
    replaceCredentialId: v.string(),
  })
)

export const passkeyBackupTables = {
  /**
   * Maps each passkey signer of a backup-enabled account to its on-chain
   * `ContextRule` id and usability/quarantine lifecycle.
   */
  passkeySignerRules: defineTable({
    parentId: v.id('passkeyCredentials'),
    credentialId: v.string(),
    publicKeyRaw: v.string(),
    ruleId: v.number(),
    lifecycle: signerRuleLifecycle,
    label: v.string(),
    provenAt: v.optional(v.number()),
    quarantinedAt: v.optional(v.number()),
    quarantinedByOpId: v.optional(v.id('passkeyBackupOps')),
    retiredAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_parent', ['parentId'])
    .index('by_credential', ['credentialId'])
    .index('by_public_key_raw', ['publicKeyRaw']),

  /**
   * Two-device pairing and post-public-key proof-of-possession ceremony:
   * the server issues `proofChallenge` only after the new device submits
   * its candidate public key.
   */
  passkeyBackupEnrollments: defineTable({
    parentId: v.id('passkeyCredentials'),
    userId: v.id('users'),
    account: v.string(),
    network: v.string(),
    initiatorSessionId: v.id('authSessions'),
    initiatorCredentialId: v.string(),
    challenge: v.string(),
    origin: v.string(),
    rpId: v.string(),
    stage: backupEnrollmentStage,
    candidate: v.optional(
      v.object({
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
      })
    ),
    proofChallenge: v.optional(v.string()),
    verificationCode: v.optional(v.string()),
    issuedAt: v.number(),
    expiresAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_parent', ['parentId'])
    .index('by_expires', ['expiresAt']),

  /**
   * Per-key prepared entries and single active-send lock (`by_parent_open`),
   * crash/retry journal, dedicated `'add'` / `'recovery'` pool commitment,
   * per-(user, signer) recovery quota counter, and server-chosen
   * `signatureExpirationLedger`.
   */
  passkeyBackupOps: defineTable({
    parentId: v.id('passkeyCredentials'),
    userId: v.id('users'),
    account: v.string(),
    recoveryId: v.optional(v.string()),
    enrollmentId: v.optional(v.id('passkeyBackupEnrollments')),
    kind: backupOpKind,
    pool: backupPool,
    day: v.string(),
    /** `true` while prepared or submitted; `undefined` once closed. */
    open: v.optional(v.literal(true)),
    approverCredentialId: v.string(),
    approverRuleId: v.number(),
    approverSessionId: v.id('authSessions'),
    targetRuleId: v.optional(v.number()),
    targetCredentialId: v.optional(v.string()),
    /** Required three-form removal reason for `backup_remove`/`backup_expire`. */
    reason: v.optional(backupRemovalReason),
    /** For `backup_expire`: target future ledger (`latestLedger + 36`). */
    targetValidUntil: v.optional(v.number()),
    /** Prepared unsigned Soroban auth entry (base64 XDR). */
    preparedEntryB64: v.string(),
    /** Signed Soroban auth entry kept while submitted for resends; deleted on close. */
    signedEntryB64: v.optional(v.string()),
    /** Prepared nonce (decimal string of i64) for exact match on submit. */
    preparedNonce: v.string(),
    /** Server-chosen signature expiration ledger (`latestLedger + 60`). */
    signatureExpirationLedger: v.number(),
    /** Prepared transaction upper time bound (Unix seconds). */
    maxTime: v.number(),
    txHash: v.optional(v.string()),
    /** Every submitted transaction hash for this op (initial + resends). */
    txHashes: v.optional(v.array(v.string())),
    /** Count of submitted envelopes for this op (operator alert at >= 3). */
    sendCount: v.optional(v.number()),
    /** True when this op uses a cap pre-reserved on the recovery's first claim day. */
    reservedFromRecovery: v.optional(v.boolean()),
    /** True on the first claimed removal of each recovery list (counted toward daily limit). */
    isFirstInRecovery: v.optional(v.literal(true)),
    /** Monotonic recovery list sequence number to invalidate superseded lists. */
    recoveryListSeq: v.optional(v.number()),
    /** Open superseded op this queued take-over op waits for before sending. */
    waitingForOpId: v.optional(v.id('passkeyBackupOps')),
    /** True when this op took a raised reserve on today's pool. */
    isRaisedReserve: v.optional(v.boolean()),
    /** Prior reserve day whose 0.05 XLM reserve was returned when raised. */
    raisedFromReserveDay: v.optional(v.string()),
    /** Latest ledger at prepare, plus snapshot summary (`next`, `count`). */
    preparedLedger: v.number(),
    preparedNextId: v.number(),
    preparedCount: v.number(),
    maxFeeStroops: v.string(),
    actualFeeStroops: v.optional(v.string()),
    /** Ledger of the reading that showed this change on the account. */
    landedLedger: v.optional(v.number()),
    feeState: v.union(
      v.literal('reserved'),
      v.literal('open'),
      v.literal('paid'),
      v.literal('absent')
    ),
    status: backupOpStatus,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_parent_open', ['parentId', 'open'])
    .index('by_parent', ['parentId'])
    .index('by_pool_day', ['pool', 'day'])
    .index('by_user_signer_created', [
      'userId',
      'approverCredentialId',
      'createdAt',
    ])
    .index('by_status', ['status', 'updatedAt']),

  /** Dedicated UTC-day fee spend totals for `'add'` and `'recovery'` pools. */
  passkeyBackupPoolDays: defineTable({
    day: v.string(),
    pool: backupPool,
    spentStroops: v.string(),
  }).index('by_day_pool', ['day', 'pool']),

  /** Daily operator counts of backup/recovery calls refused by the fee cap. */
  passkeyBackupFeeRefusals: defineTable({
    day: v.string(),
    kind: backupOpKind,
    count: v.number(),
    maxSeenStroops: v.string(),
    updatedAt: v.number(),
  }).index('by_day_kind', ['day', 'kind']),

  /**
   * Daily operator alert counts for retries (>= 3 sendings), recoveries open
   * longer than 24 h, and living backup accounts under 14 days rent left while
   * the sponsor switch is off.
   */
  passkeyBackupOpAlerts: defineTable({
    day: v.string(),
    kind: v.union(
      v.literal('retry_over_3'),
      v.literal('recovery_over_24h'),
      v.literal('rent_under_14d_switch_off')
    ),
    count: v.number(),
    updatedAt: v.number(),
  }).index('by_day_kind', ['day', 'kind']),

  /**
   * Operator acknowledgement watermark for backup passkey alerts and fee
   * refusals. Kept in its own table so rollback to release 63 needs no data
   * repair. Rows with `updatedAt <= ackedAt` are acknowledged; any later
   * repeat (`updatedAt > ackedAt`) raises `needsAttention` again.
   */
  passkeyBackupAlertAcks: defineTable({
    key: v.literal('backup'),
    ackedAt: v.number(),
    ackDay: v.string(),
    note: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_key', ['key']),

  /**
   * 90-day rent-ahead tracking for accounts with a living backup passkey.
   * `by_living_renew` lets the daily job check in one indexed read whether any
   * backup account exists; `by_living_status_renew` and `by_living_status_retry`
   * keep due paid accounts from being starved behind failing unpaid retries.
   */
  passkeyBackupRent: defineTable({
    parentId: v.id('passkeyCredentials'),
    userId: v.id('users'),
    account: v.string(),
    status: v.union(v.literal('unpaid'), v.literal('paid'), v.literal('due')),
    hasLivingBackup: v.boolean(),
    minLiveUntilLedger: v.optional(v.number()),
    renewAtLedger: v.number(),
    verifiedAtLedger: v.optional(v.number()),
    coveredEntries: v.optional(v.number()),
    pendingOpDay: v.optional(v.string()),
    pendingMaxFeeStroops: v.optional(v.string()),
    /** Start of the payment under way: one payment at a time per account. */
    pendingSince: v.optional(v.number()),
    attempts: v.number(),
    failureCount: v.number(),
    lastError: v.optional(v.string()),
    lastTxHash: v.optional(v.string()),
    nextRetryAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('by_parent', ['parentId'])
    .index('by_user', ['userId'])
    .index('by_living_renew', ['hasLivingBackup', 'renewAtLedger'])
    .index('by_living_status_renew', [
      'hasLivingBackup',
      'status',
      'renewAtLedger',
    ])
    .index('by_living_status_retry', [
      'hasLivingBackup',
      'status',
      'nextRetryAt',
    ])
    .index('by_status_retry', ['status', 'nextRetryAt'])
    .index('by_pending_day', ['pendingOpDay']),

  /**
   * Account-level intake gate, Tab `next_key_id` voucher cutoff, post-cut
   * practice-key gate, recorded ended rule IDs, and outside-change drift
   * tracking.
   */
  passkeyAccountGuards: defineTable({
    parentId: v.id('passkeyCredentials'),
    userId: v.id('users'),
    account: v.string(),
    intakeState: backupIntakeState,
    closedAt: v.optional(v.number()),
    closedByRecoveryId: v.optional(v.string()),
    /** Monotonic list number bumped on every new recovery start or take-over. */
    recoveryListSeq: v.optional(v.number()),
    /** True when a removal landed in an earlier list before a take-over. */
    priorLandedInClosure: v.optional(v.boolean()),
    landedRemovalsInRecovery: v.number(),
    /** Fixed rule ids to remove, captured at the first claim of recovery. */
    recoveryTargetRuleIds: v.optional(v.array(v.number())),
    /** Stored three-form reason & named key for the recovery in progress. */
    recoveryReason: v.optional(backupRemovalReason),
    /** Credential id of the surviving passkey that started this recovery. */
    recoveryApproverCredentialId: v.optional(v.string()),
    /** UTC day on which caps for `recoveryTargetRuleIds` were pre-reserved. */
    recoveryReservedDay: v.optional(v.string()),
    /** Per-rule remaining reserves from `recoveryReservedDay`. */
    recoveryRuleReserves: v.optional(
      v.array(
        v.object({
          ruleId: v.number(),
          reserveStroops: v.string(),
        })
      )
    ),
    /** Rule ids in `recoveryTargetRuleIds` deferred for the next UTC day. */
    recoveryDeferredRuleIds: v.optional(v.array(v.number())),
    /** Timestamp when this recovery started (for > 24 h operator alerts). */
    recoveryStartedAt: v.optional(v.number()),
    /** Every Tab device key `< minKeyId` is refused / treated as revoked. */
    minKeyId: v.optional(v.number()),
    cutAt: v.optional(v.number()),
    cutByCredentialId: v.optional(v.string()),
    /**
     * Already-ended rule IDs (`valid_until < reading.ledger`) recorded when
     * `backup_expire` finished recovery so later complete reads never flag
     * them as drift.
     */
    endedRuleIds: v.optional(v.array(v.number())),
    lastSnapshotLedger: v.optional(v.number()),
    lastSnapshotNextId: v.optional(v.number()),
    lastSnapshotCount: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('by_parent', ['parentId'])
    .index('by_user', ['userId'])
    .index('by_account', ['account'])
    .index('by_reserved_day', ['recoveryReservedDay'])
    .index('by_intake', ['intakeState']),

  /**
   * Dedicated wait-state row for closed accounts, kept in its own table rather
   * than adding a field to `passkeyAccountGuards` (preserving clean rollback to
   * release 63). Read only while `passkeyAccountGuards.intakeState !== 'open'`.
   * Present only when Quilltip will finish on its own with no further passkey
   * approval required; deleted on every write that reopens intake or leaves an
   * actionable step.
   */
  passkeyAccountWaits: defineTable({
    parentId: v.id('passkeyCredentials'),
    waitKind: v.union(
      v.literal('rule_expiry'),
      v.literal('practice_grants'),
      v.literal('tab_cut')
    ),
    updatedAt: v.number(),
  }).index('by_parent', ['parentId']),
}
