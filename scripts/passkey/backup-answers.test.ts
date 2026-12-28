import { describe, expect, it } from 'vitest'
import {
  KNOWN_BACKUP_CODES,
  groupBackupCode,
  waitingAnswerFor,
  type BackupAnswer,
} from '@/lib/passkey/backupAnswers'

describe('backupAnswers: 12-group mapper', () => {
  it('maps every known server code to one of at most 12 groups and returns null for unknown or unproven-unsent codes', () => {
    const seenKinds = new Set<BackupAnswer['kind']>()
    for (const code of KNOWN_BACKUP_CODES) {
      const grouped = groupBackupCode(code, { context: 'add' })
      expect(grouped, `expected known code ${code} to map`).not.toBeNull()
      seenKinds.add(grouped!.kind)
    }
    const nextStep = groupBackupCode('more_rules_remain', {
      nextStep: { doneCount: 1, totalToday: 3, remainingTomorrow: 0 },
    })
    expect(nextStep).toEqual({
      kind: 'next_step',
      doneCount: 1,
      totalToday: 3,
      remainingTomorrow: 0,
      nextUsesEndDate: false,
    })
    seenKinds.add(nextStep!.kind)

    expect(seenKinds.size).toBe(12)
    expect(seenKinds).toEqual(
      new Set([
        'waiting',
        'needs_test',
        'done',
        'next_step',
        'retry_now',
        'retry_later',
        'retry_tomorrow',
        'sign_in_again',
        'already_two',
        'busy',
        'cannot_here',
        'unfinished_removal',
      ])
    )

    // Unknown codes and BACKUP_SEND_REJECTED (unexpected sendTransaction status,
    // not proven unsent) MUST return null — never fall into retry_now or retry_later.
    expect(groupBackupCode('BACKUP_SEND_REJECTED')).toBeNull()
    expect(
      groupBackupCode('BACKUP_SEND_REJECTED', { context: 'lost' })
    ).toBeNull()
    expect(groupBackupCode('SOME_UNKNOWN_FUTURE_CODE')).toBeNull()
    expect(groupBackupCode('')).toBeNull()
    expect(groupBackupCode('more_rules_remain')).toBeNull()
  })

  it('merges waiting-in-line and sent states into waiting', () => {
    for (const code of [
      'BACKUP_WAITING_TURN',
      'BACKUP_TX_PENDING',
      'queued',
      'queued_waiting',
      'waiting_prior_op',
      'submitted',
      'waiting_signature_expiry',
      'waiting_rule_expiry',
      'waiting_practice_grants',
      'awaiting_tab_cut_read',
    ]) {
      expect(groupBackupCode(code)).toEqual({ kind: 'waiting' })
    }
  })

  it('maps ended/retired session codes to sign_in_again and no longer maps BACKUP_FRESH_SIGN_IN_REQUIRED', () => {
    expect(groupBackupCode('BACKUP_FRESH_SIGN_IN_REQUIRED')).toBeNull()
    for (const code of [
      'SESSION_RETIRED',
      'SIGN_IN_AGAIN',
      'BACKUP_SIGNER_RETIRED',
      'NOT_SIGNED_IN',
    ]) {
      expect(groupBackupCode(code)).toEqual({ kind: 'sign_in_again' })
    }
  })

  it('sets lostStillWorks and needsReconcile accurately on retry_now', () => {
    expect(groupBackupCode('BACKUP_SURVIVOR_UNPROVEN')).toEqual({
      kind: 'needs_test',
    })
    expect(groupBackupCode('BACKUP_DUPLICATE_KEY')).toEqual({
      kind: 'retry_now',
      lostStillWorks: false,
      duplicate: true,
    })

    // Lost removal that expired/was refused before landing -> lostStillWorks: true.
    expect(groupBackupCode('BACKUP_OP_EXPIRED', { context: 'lost' })).toEqual({
      kind: 'retry_now',
      lostStillWorks: true,
    })
    expect(groupBackupCode('not_landed_reopened', { context: 'lost' })).toEqual(
      {
        kind: 'retry_now',
        lostStillWorks: true,
      }
    )
    expect(
      groupBackupCode('BACKUP_RULE_ENDING_SOON', { context: 'lost' })
    ).toEqual({
      kind: 'retry_now',
      lostStillWorks: true,
      needsReconcile: true,
    })

    // Four codes where the target is already absent/ended -> lostStillWorks MUST be false.
    expect(
      groupBackupCode('TARGET_RULE_NOT_FOUND', { context: 'lost' })
    ).toEqual({
      kind: 'retry_now',
      lostStillWorks: false,
      needsReconcile: true,
    })
    expect(
      groupBackupCode('BACKUP_NOTHING_TO_REMOVE', { context: 'lost' })
    ).toEqual({
      kind: 'retry_now',
      lostStillWorks: false,
      needsReconcile: true,
    })
    expect(
      groupBackupCode('TARGET_RULE_ALREADY_ENDED', { context: 'lost' })
    ).toEqual({
      kind: 'retry_now',
      lostStillWorks: false,
      needsReconcile: true,
    })
    expect(
      groupBackupCode('BACKUP_UNKNOWN_LOST_KEY', { context: 'lost' })
    ).toEqual({
      kind: 'retry_now',
      lostStillWorks: false,
    })

    // Non-lost contexts always have lostStillWorks: false.
    expect(groupBackupCode('BACKUP_OP_EXPIRED', { context: 'add' })).toEqual({
      kind: 'retry_now',
      lostStillWorks: false,
    })
  })

  it('distinguishes lostStillWorks on retry_later and retry_tomorrow when open', () => {
    expect(
      groupBackupCode('BACKUP_RECOVERY_FEE_OVER_CAP', { context: 'lost' })
    ).toEqual({
      kind: 'retry_later',
      context: 'lost',
      lostStillWorks: true,
    })
    expect(
      groupBackupCode('BACKUP_POOL_EXHAUSTED', { context: 'lost' })
    ).toEqual({
      kind: 'retry_tomorrow',
      context: 'lost',
      lostStillWorks: true,
    })
    expect(groupBackupCode('BACKUP_FEE_OVER_CAP', { context: 'add' })).toEqual({
      kind: 'retry_later',
      context: 'add',
      lostStillWorks: false,
    })
    expect(
      groupBackupCode('BACKUP_POOL_EXHAUSTED', { context: 'replace' })
    ).toEqual({
      kind: 'retry_tomorrow',
      context: 'replace',
      lostStillWorks: false,
    })
  })

  it('routes non-recoverable sheet blocks to cannot_here (not retry_later) while node unreadability stays retry_later when open', () => {
    expect(groupBackupCode('RULES_SCAN_LIMIT')).toEqual({
      kind: 'cannot_here',
      reason: 'too_many_rules',
    })
    expect(groupBackupCode('RULES_INCOMPLETE_OR_ARCHIVED')).toEqual({
      kind: 'cannot_here',
      reason: 'archived_or_incomplete',
    })
    expect(groupBackupCode('ACCOUNT_WASM_MISMATCH')).toEqual({
      kind: 'cannot_here',
      reason: 'account_changed',
    })
    expect(groupBackupCode('LAST_SIGNER_GUARD')).toEqual({
      kind: 'cannot_here',
      reason: 'last_passkey',
    })
    expect(groupBackupCode('APPROVER_RULE_UNHEALTHY')).toEqual({
      kind: 'cannot_here',
      reason: 'last_passkey',
    })
    expect(groupBackupCode('incomplete', { context: 'lost' })).toEqual({
      kind: 'retry_later',
      context: 'lost',
      lostStillWorks: true,
    })
  })

  it('uses strict unfinished_removal variants when account is closed and sets costReason only for fee caps', () => {
    expect(
      groupBackupCode('SPONSOR_SENDING_STOPPED', {
        accountClosed: true,
        closedCause: 'removal',
        closedMode: 'act',
      })
    ).toEqual({
      kind: 'unfinished_removal',
      variant: 'chain_unreadable',
      costReason: false,
      cause: 'removal',
      mode: 'act',
    })

    expect(
      groupBackupCode('BACKUP_RECOVERY_FEE_OVER_CAP', {
        accountClosed: true,
        closedCause: 'removal',
        closedMode: 'act',
        unfinishedVariant: 'other_rule_active',
      })
    ).toEqual({
      kind: 'unfinished_removal',
      variant: 'other_rule_active',
      costReason: true,
      cause: 'removal',
      mode: 'act',
    })

    expect(
      groupBackupCode('BACKUP_POOL_EXHAUSTED', {
        accountClosed: true,
        closedCause: 'removal',
        closedMode: 'act',
        unfinishedVariant: 'other_rule_active',
      })
    ).toEqual({
      kind: 'unfinished_removal',
      variant: 'other_rule_active',
      costReason: false,
      cause: 'removal',
      mode: 'act',
    })

    expect(
      groupBackupCode('SPONSOR_DISABLED', {
        accountClosed: true,
        closedCause: 'removal',
        closedMode: 'act',
        unfinishedVariant: 'only_stay_key',
      })
    ).toEqual({
      kind: 'unfinished_removal',
      variant: 'only_stay_key',
      costReason: false,
      cause: 'removal',
      mode: 'act',
    })

    // Incomplete read overrides any stale unfinishedVariant to chain_unreadable.
    expect(
      groupBackupCode('incomplete', {
        accountClosed: true,
        closedCause: 'outside',
        closedMode: 'act',
        unfinishedVariant: 'only_stay_key',
      })
    ).toEqual({
      kind: 'unfinished_removal',
      variant: 'chain_unreadable',
      costReason: false,
      cause: 'outside',
      mode: 'act',
    })
  })

  it('waitingAnswerFor includes left when removal steps remain or finality is unproven, and omits left only for adds, final steps, and post-removal waits', () => {
    // No op in flight (post-removal wait) or backup_add -> no left.
    expect(waitingAnswerFor({ inFlightOp: null, guard: null })).toEqual({
      kind: 'waiting',
    })
    expect(
      waitingAnswerFor({
        inFlightOp: { kind: 'backup_add' },
        guard: null,
      })
    ).toEqual({ kind: 'waiting' })

    // Step 1 of 3 in flight -> left: { step: 1, today: 3, tomorrow: 0 }.
    expect(
      waitingAnswerFor({
        inFlightOp: { kind: 'backup_remove', recoveryId: 'r1' },
        guard: {
          intakeState: 'closed_recovery',
          landedRemovalsInRecovery: 0,
          closedByRecoveryId: 'r1',
          recoveryTargetRuleIds: [1, 2, 3],
        },
      })
    ).toEqual({ kind: 'waiting', left: { step: 1, today: 3, tomorrow: 0 } })

    // Step 2 of 2 today + 1 deferred to tomorrow -> tomorrow: 1.
    expect(
      waitingAnswerFor({
        inFlightOp: { kind: 'backup_expire', recoveryId: 'r1' },
        guard: {
          intakeState: 'closed_recovery',
          landedRemovalsInRecovery: 1,
          closedByRecoveryId: 'r1',
          recoveryTargetRuleIds: [1, 2, 3],
          recoveryDeferredRuleIds: [3],
        },
      })
    ).toEqual({ kind: 'waiting', left: { step: 2, today: 2, tomorrow: 1 } })

    // Proven final step (3 of 3, 0 deferred) -> no left.
    expect(
      waitingAnswerFor({
        inFlightOp: { kind: 'backup_remove', recoveryId: 'r1' },
        guard: {
          intakeState: 'closed_recovery',
          landedRemovalsInRecovery: 2,
          closedByRecoveryId: 'r1',
          recoveryTargetRuleIds: [1, 2, 3],
          recoveryDeferredRuleIds: [],
        },
      })
    ).toEqual({ kind: 'waiting' })

    // Fail-closed whenever guard/targets cannot prove finality (missing guard,
    // empty targets, or superseded recoveryId): step < today so sheet says Stay.
    for (const unknown of [
      waitingAnswerFor({
        inFlightOp: { kind: 'backup_remove', recoveryId: 'r1' },
        guard: null,
      }),
      waitingAnswerFor({
        inFlightOp: { kind: 'backup_remove', recoveryId: 'r1' },
        guard: {
          intakeState: 'closed_recovery',
          landedRemovalsInRecovery: 0,
          closedByRecoveryId: 'r1',
          recoveryTargetRuleIds: [],
        },
      }),
      waitingAnswerFor({
        inFlightOp: { kind: 'backup_remove', recoveryId: 'old-rec' },
        guard: {
          intakeState: 'closed_recovery',
          landedRemovalsInRecovery: 0,
          closedByRecoveryId: 'new-rec',
          recoveryTargetRuleIds: [1],
        },
      }),
    ]) {
      expect(unknown.left).toBeDefined()
      expect(unknown.left!.step).toBeLessThan(unknown.left!.today)
    }
  })
})
