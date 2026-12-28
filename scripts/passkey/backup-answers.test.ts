import { describe, expect, it } from 'vitest'
import {
  KNOWN_BACKUP_CODES,
  UNFINISHED_REMOVAL_TEXT,
  beforeFirstPromptSentence,
  groupBackupCode,
  unfinishedRemovalSentence,
  type BackupAnswer,
} from '@/lib/passkey/backupAnswers'

describe('backupAnswers: 12-group mapper and copy invariants', () => {
  it('maps every known server code to one of at most 12 groups and returns null for unknown codes', () => {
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

    // Unknown/unclassified codes MUST return null — never fall into retry_now.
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

  it('keeps fresh-sign-in-required separate from retired/ended sessions', () => {
    expect(groupBackupCode('BACKUP_FRESH_SIGN_IN_REQUIRED')).toEqual({
      kind: 'sign_in_again',
      why: 'fresh_required',
    })
    for (const code of [
      'SESSION_RETIRED',
      'SIGN_IN_AGAIN',
      'BACKUP_SIGNER_RETIRED',
      'NOT_SIGNED_IN',
    ]) {
      expect(groupBackupCode(code)).toEqual({
        kind: 'sign_in_again',
        why: 'session_ended',
      })
    }
  })

  it('maps BACKUP_SURVIVOR_UNPROVEN to needs_test and BACKUP_DUPLICATE_KEY to retry_now.duplicate', () => {
    expect(groupBackupCode('BACKUP_SURVIVOR_UNPROVEN')).toEqual({
      kind: 'needs_test',
    })
    expect(groupBackupCode('BACKUP_DUPLICATE_KEY')).toEqual({
      kind: 'retry_now',
      duplicate: true,
    })
    expect(groupBackupCode('TARGET_RULE_ALREADY_ENDED')).toEqual({
      kind: 'retry_now',
      needsReconcile: true,
    })
    expect(groupBackupCode('BACKUP_RULE_ENDING_SOON')).toEqual({
      kind: 'retry_now',
      needsReconcile: true,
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
    // Unreachable node when open is transient retry_later, not cannot_here.
    expect(groupBackupCode('incomplete', { context: 'lost' })).toEqual({
      kind: 'retry_later',
      context: 'lost',
      lostStillWorks: true,
    })
  })

  it('uses strict unfinished_removal variants when account is closed and includes cost sentence only for cost refusals', () => {
    // Fail-closed default when no fresh chain verdict is supplied.
    const defaultClosed = groupBackupCode('SPONSOR_SENDING_STOPPED', {
      accountClosed: true,
      closedCause: 'removal',
      closedMode: 'act',
    })
    expect(defaultClosed).toEqual({
      kind: 'unfinished_removal',
      variant: 'chain_unreadable',
      costReason: false,
      cause: 'removal',
      mode: 'act',
    })
    if (defaultClosed?.kind === 'unfinished_removal') {
      expect(unfinishedRemovalSentence(defaultClosed)).toBe(
        UNFINISHED_REMOVAL_TEXT.chainUnreadable
      )
    }

    // Cost over cap with another rule active -> cost sentence included.
    const costClosed = groupBackupCode('BACKUP_RECOVERY_FEE_OVER_CAP', {
      accountClosed: true,
      closedCause: 'removal',
      closedMode: 'act',
      unfinishedVariant: 'other_rule_active',
    })
    expect(costClosed).toEqual({
      kind: 'unfinished_removal',
      variant: 'other_rule_active',
      costReason: true,
      cause: 'removal',
      mode: 'act',
    })
    if (costClosed?.kind === 'unfinished_removal') {
      expect(unfinishedRemovalSentence(costClosed)).toBe(
        UNFINISHED_REMOVAL_TEXT.otherRuleActiveCost
      )
      expect(unfinishedRemovalSentence(costClosed)).toContain(
        'The next step costs more on the network today than Quilltip pays.'
      )
    }

    // Pool exhaustion with another rule active -> NO cost sentence.
    const poolClosed = groupBackupCode('BACKUP_POOL_EXHAUSTED', {
      accountClosed: true,
      closedCause: 'removal',
      closedMode: 'act',
      unfinishedVariant: 'other_rule_active',
    })
    if (poolClosed?.kind === 'unfinished_removal') {
      expect(poolClosed.costReason).toBe(false)
      expect(unfinishedRemovalSentence(poolClosed)).toBe(
        UNFINISHED_REMOVAL_TEXT.otherRuleActive
      )
      expect(unfinishedRemovalSentence(poolClosed)).not.toContain('costs more')
    }

    // Strict only_stay_key variant.
    const onlyStay = groupBackupCode('SPONSOR_DISABLED', {
      accountClosed: true,
      closedCause: 'removal',
      closedMode: 'act',
      unfinishedVariant: 'only_stay_key',
    })
    if (onlyStay?.kind === 'unfinished_removal') {
      expect(unfinishedRemovalSentence(onlyStay)).toBe(
        UNFINISHED_REMOVAL_TEXT.onlyStayKey
      )
    }

    // Incomplete read overrides any stale unfinishedVariant to chain_unreadable.
    const incompleteClosed = groupBackupCode('incomplete', {
      accountClosed: true,
      closedCause: 'outside',
      closedMode: 'act',
      unfinishedVariant: 'only_stay_key',
    })
    expect(incompleteClosed).toEqual({
      kind: 'unfinished_removal',
      variant: 'chain_unreadable',
      costReason: false,
      cause: 'outside',
      mode: 'act',
    })
  })

  it('formats before-first-prompt warning only when more than 1 step fits today', () => {
    expect(beforeFirstPromptSentence(0)).toBeNull()
    expect(beforeFirstPromptSentence(1)).toBeNull()
    expect(beforeFirstPromptSentence(2)).toBe(
      'Finish all 2 steps in one go. If you stop, a later step can cost more and may have to wait.'
    )
    expect(beforeFirstPromptSentence(5)).toBe(
      'Finish all 5 steps in one go. If you stop, a later step can cost more and may have to wait.'
    )
  })
})
