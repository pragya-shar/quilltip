/**
 * Shared Step 1 contract for backup passkeys and lost-device recovery.
 *
 * Pure TypeScript (no Convex or Stellar imports) so both backend public
 * wrappers and the `/you` / Pocket / sheet views share one exact type set:
 * - `PasskeyBackupSummary`: piggybacked on `users.getCurrentUser` when
 *   `PASSKEY_BACKUP` is on, when the account has >= 2 active passkeys, or
 *   when intake is closed (`undefined` otherwise).
 * - `BackupClosedState`: piggybacked on `balance.session` only while intake
 *   is closed (`undefined` when open).
 * - `MyPasskeys`: live reactive sheet state using opaque server handles.
 * - `BackupAnswer`: at most 12 reader-facing answer groups mapping every
 *   server code in one place, returning `null` for any unknown code so an
 *   unclassified answer never claims "nothing changed".
 */

/** Compact status carried on `users.getCurrentUser` for `/you`. */
export type PasskeyBackupSummary = {
  /** Whether adding a backup passkey is currently enabled (`PASSKEY_BACKUP`). */
  addEnabled: boolean
  /**
   * High-level state for the `/you` row and account money sentence:
   * - `'one'`: one active passkey, account open
   * - `'unproven'`: backup added on chain, not yet tested by signing in
   * - `'two'`: two proven healthy passkeys, account open
   * - `'closed_removal'`: intake closed by an unfinished removal
   * - `'closed_outside'`: intake closed after an outside passkey change
   */
  state: 'one' | 'unproven' | 'two' | 'closed_removal' | 'closed_outside'
  /** Present only while closed (`'closed_removal'` or `'closed_outside'`). */
  closedMode?: 'act' | 'wait'
}

/**
 * Carried on `balance.session` only while recovery or an outside passkey
 * change has paused tips. Derived strictly from stored rows (never a clock).
 * - `mode: 'wait'` only when Quilltip finishes on its own with no further
 *   passkey approval required.
 * - `mode: 'act'` whenever another approval is needed or the sheet must
 *   explain why progress stopped (pool full, pause, cost over cap, outside
 *   change).
 */
export type BackupClosedState = {
  mode: 'act' | 'wait'
  cause: 'removal' | 'outside'
}

export type BackupActionContext = 'add' | 'lost' | 'replace' | 'stray'

export type BackupUnfinishedVariant =
  | 'only_stay_key'
  | 'other_rule_active'
  | 'chain_unreadable'

export type BackupCannotHereReason =
  | 'too_many_rules'
  | 'archived_or_incomplete'
  | 'account_changed'
  | 'last_passkey'

/**
 * Remaining approval progress while a multi-step removal or end-date step is
 * in flight (`queued` or `submitted`).
 */
export type BackupWaitingLeft = {
  /** 1-based step currently on its way (`landedRemovalsInRecovery + 1`). */
  step: number
  /** Total steps for today including steps done (matches `next_step.totalToday`). */
  today: number
  /** Remaining steps deferred until tomorrow (matches `next_step.remainingTomorrow`). */
  tomorrow: number
}

/**
 * The 12 reader-facing answer groups. Server endpoints keep their exact
 * internal codes; `groupBackupCode` maps them here in one place.
 */
export type BackupAnswer =
  | {
      kind: 'waiting'
      /**
       * Present while an in-flight removal or end-date step still leaves at
       * least one later approval (`step < today` or `tomorrow > 0`), or
       * whenever the server cannot prove the step is final (fail-closed so the
       * sheet never says "you can close this" while a step may remain).
       * Absent for adds, proven-final removal steps with zero deferred rules,
       * and post-removal waits (`rule_expiry`, `practice_grants`, `tab_cut`)
       * with no op in flight.
       */
      left?: BackupWaitingLeft
    }
  | { kind: 'needs_test' }
  | {
      kind: 'done'
      action: 'add' | 'remove'
      /**
       * True only when a fresh complete ledger read in this same answer proved
       * every non-ended rule has 1 External signer with the pinned verifier,
       * the staying 65-byte public key, and no policy.
       */
      onlyStayKeyVerified: boolean
    }
  | {
      kind: 'next_step'
      /** Steps already finished in this removal list (0 before first prompt). */
      doneCount: number
      /**
       * Total steps that fit today's pool, INCLUDING `doneCount`.
       * The sheet displays the next step as `doneCount + 1` of `totalToday`
       * and uses `doneCount: 0` for the review screen before the first prompt.
       */
      totalToday: number
      /** Remaining steps deferred until the next UTC day's pool. */
      remainingTomorrow: number
      /** True when the next step sets a short end date instead of removing. */
      nextUsesEndDate: boolean
    }
  | {
      /** Only used when "nothing changed" is proven. */
      kind: 'retry_now'
      /**
       * True when `context === 'lost'` and the failure proves the lost passkey
       * is still active; false when the target rule/key was already absent or
       * ended (`TARGET_RULE_NOT_FOUND`, `BACKUP_NOTHING_TO_REMOVE`,
       * `BACKUP_UNKNOWN_LOST_KEY`, `TARGET_RULE_ALREADY_ENDED`).
       */
      lostStillWorks: boolean
      /** Set for `BACKUP_DUPLICATE_KEY`: choose a different device/manager. */
      duplicate?: true
      /**
       * Set when the target may already be gone/ended on chain and the sheet
       * should ask the server to check the account again.
       */
      needsReconcile?: true
    }
  | {
      kind: 'retry_later'
      context: BackupActionContext
      /** True when removing a lost passkey failed before any change landed. */
      lostStillWorks: boolean
    }
  | {
      kind: 'retry_tomorrow'
      context: BackupActionContext
      /** True when removing a lost passkey hit a daily limit before landing. */
      lostStillWorks: boolean
    }
  | { kind: 'sign_in_again' }
  | { kind: 'already_two' }
  | { kind: 'busy' }
  | { kind: 'cannot_here'; reason: BackupCannotHereReason }
  | {
      kind: 'unfinished_removal'
      variant: BackupUnfinishedVariant
      /** True only when network fee cap is the reason the next step waits. */
      costReason: boolean
      cause: 'removal' | 'outside'
      mode: 'act' | 'wait'
    }

/** Live reactive state for the `you-passkeys` sheet. */
export type MyPasskeys = {
  addEnabled: boolean
  /** One or two active passkeys. `id` is an opaque server handle, never a credential ID. */
  passkeys: { id: string; here: boolean; tested: boolean; addedAt: number }[]
  /** The change open now (or unfinished closure state) as its grouped answer; null when idle. */
  now: BackupAnswer | null
}

export type GroupBackupCodeOptions = {
  context?: BackupActionContext
  /** True when intake is currently closed (`closed_recovery` or `closed_drift`). */
  accountClosed?: boolean
  /** Required when `accountClosed` is true; defaults to `'removal'`. */
  closedCause?: 'removal' | 'outside'
  /** Required when `accountClosed` is true; defaults to `'act'`. */
  closedMode?: 'act' | 'wait'
  /**
   * Fresh chain-state verdict for `unfinished_removal`. Defaults fail-closed to
   * `'chain_unreadable'` so "Only your passkey can move money" is never shown
   * without a fresh complete reading in the same answer.
   */
  unfinishedVariant?: BackupUnfinishedVariant
  /** Strict fresh-read proof that only the staying key remains (for `done`). */
  onlyStayKeyVerified?: boolean
  /** Next-step metadata when mapping `more_rules_remain`. */
  nextStep?: {
    doneCount: number
    totalToday: number
    remainingTomorrow?: number
    nextUsesEndDate?: boolean
  }
}

const WAITING_CODES = new Set([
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
])

const BUSY_CODES = new Set([
  'BACKUP_OP_IN_PROGRESS',
  'BACKUP_BAD_STATE',
  'BACKUP_TARGET_IN_FLIGHT',
  'BACKUP_RECOVERY_SUPERSEDED',
  'BACKUP_QUEUED_AFTER_TAKEOVER',
  'BACKUP_DRIFT_ACTIVE',
])

const RETRY_TOMORROW_CODES = new Set([
  'BACKUP_POOL_EXHAUSTED',
  'BACKUP_RATE_LIMITED',
  'BACKUP_RECOVERY_LIMIT',
])

const COST_CAP_CODES = new Set([
  'BACKUP_FEE_OVER_CAP',
  'BACKUP_RENT_FEE_OVER_CAP',
  'BACKUP_RECOVERY_FEE_OVER_CAP',
])

const RETRY_LATER_CODES = new Set([
  ...COST_CAP_CODES,
  'SPONSOR_DISABLED',
  'SPONSOR_SENDING_STOPPED',
  'BACKUP_OFF',
  'BACKUP_SPONSOR_BALANCE_LOW',
  'BACKUP_SIM_FAILED',
  'BACKUP_SEND_ERROR',
  'BACKUP_TRY_AGAIN_LATER',
  'BACKUP_TX_BAD_SEQ',
  'BACKUP_TX_FAILED',
  'BACKUP_CLAIM_FAILED',
  'BACKUP_NO_ACCOUNT',
  'BACKUP_SIGNER_NOT_FOUND',
  'incomplete',
])

/**
 * Codes in `retry_now` where the target rule/key was already absent or ended,
 * so the sheet must NOT claim "The lost passkey still works."
 */
const LOST_NOT_PROVEN_STILL_ACTIVE = new Set([
  'TARGET_RULE_NOT_FOUND',
  'BACKUP_NOTHING_TO_REMOVE',
  'BACKUP_UNKNOWN_LOST_KEY',
  'TARGET_RULE_ALREADY_ENDED',
])

const NEEDS_RECONCILE_CODES = new Set([
  'BACKUP_RULE_ENDING_SOON',
  'TARGET_RULE_ALREADY_ENDED',
  'TARGET_RULE_NOT_FOUND',
  'BACKUP_NOTHING_TO_REMOVE',
])

/** Codes where the server guarantees nothing changed on chain or in the guard. */
const PROVEN_RETRY_NOW_CODES = new Set([
  'BACKUP_OP_EXPIRED',
  'REQUEST_STALE',
  'BACKUP_ENROLLMENT_EXPIRED',
  'BACKUP_ENROLLMENT_INVALID',
  'BACKUP_PROOF_INVALID',
  'not_landed',
  'not_landed_reopened',
  'BACKUP_BAD_CREDENTIALS',
  'BACKUP_BAD_SIGNATURE',
  'BACKUP_ENTRY_MISMATCH',
  'BACKUP_EXPIRY_MISMATCH',
  'BACKUP_RULE_MISMATCH',
  'BACKUP_SIGNER_MISMATCH',
  'BACKUP_REMOVAL_OUT_OF_ORDER',
  'BACKUP_LOST_KEY_FIRST',
  'BACKUP_TARGET_IS_KNOWN_KEY',
  'BACKUP_UNKNOWN_LOST_KEY',
  'BACKUP_REPLACE_REQUIRES_KNOWN_KEY',
  'BACKUP_RECOVERY_REASON_MISMATCH',
  'BACKUP_RULE_NOT_IN_RECOVERY_LIST',
  'BACKUP_EXPIRE_REQUIRES_POLICY',
  'BACKUP_TAKEOVER_EXPIRY_TOO_SHORT',
  'BACKUP_INVALID_ACCOUNT',
  'BACKUP_INVALID_BALANCE',
  'BACKUP_INVALID_CREDENTIAL_ID',
  'BACKUP_INVALID_EXPIRY',
  'BACKUP_INVALID_FEE',
  'BACKUP_INVALID_LABEL',
  'BACKUP_INVALID_PUBLIC_KEY',
  'BACKUP_INVALID_RULE',
  'BACKUP_INVALID_VERIFIER',
  'ENTRY_REFUSED',
])

const CLOSED_UNFINISHED_CODES = new Set([
  ...COST_CAP_CODES,
  'SPONSOR_DISABLED',
  'SPONSOR_SENDING_STOPPED',
  'BACKUP_POOL_EXHAUSTED',
  'BACKUP_SPONSOR_BALANCE_LOW',
  'not_landed_kept_closed',
  'not_landed_drift',
  'drift_detected',
  'incomplete',
  'RULES_INCOMPLETE_OR_ARCHIVED',
])

/**
 * Maps any known server error code or reconciliation state into one of the 12
 * reader-facing `BackupAnswer` groups.
 *
 * Returns `null` for any unknown or unclassified code so the UI never wrongly
 * tells the person "nothing changed".
 */
export function groupBackupCode(
  code: string,
  opts: GroupBackupCodeOptions = {}
): BackupAnswer | null {
  const context = opts.context ?? 'add'
  const lostStillWorks = context === 'lost'

  if (WAITING_CODES.has(code)) {
    return { kind: 'waiting' }
  }

  if (
    code === 'SESSION_RETIRED' ||
    code === 'SIGN_IN_AGAIN' ||
    code === 'BACKUP_SIGNER_RETIRED' ||
    code === 'NOT_SIGNED_IN'
  ) {
    return { kind: 'sign_in_again' }
  }

  if (code === 'BACKUP_SURVIVOR_UNPROVEN') {
    return { kind: 'needs_test' }
  }

  if (code === 'BACKUP_MAX_KEYS_REACHED') {
    return { kind: 'already_two' }
  }

  if (code === 'RULES_SCAN_LIMIT') {
    return { kind: 'cannot_here', reason: 'too_many_rules' }
  }
  if (code === 'ACCOUNT_WASM_MISMATCH') {
    return { kind: 'cannot_here', reason: 'account_changed' }
  }
  if (code === 'LAST_SIGNER_GUARD' || code === 'APPROVER_RULE_UNHEALTHY') {
    return { kind: 'cannot_here', reason: 'last_passkey' }
  }

  if (code === 'landed') {
    return { kind: 'done', action: 'add', onlyStayKeyVerified: false }
  }
  if (code === 'completed_and_reopened' || code === 'drift_reopened') {
    return {
      kind: 'done',
      action: 'remove',
      onlyStayKeyVerified: opts.onlyStayKeyVerified === true,
    }
  }

  if (code === 'more_rules_remain' && opts.nextStep) {
    return {
      kind: 'next_step',
      doneCount: opts.nextStep.doneCount,
      totalToday: opts.nextStep.totalToday,
      remainingTomorrow: opts.nextStep.remainingTomorrow ?? 0,
      nextUsesEndDate: opts.nextStep.nextUsesEndDate === true,
    }
  }

  // While an account is closed (at least one removal landed, or outside drift),
  // pauses, caps, pool exhaustion, incomplete reads, or not-landed follow-ups
  // must show the strict unfinished-removal group instead of "nothing changed".
  if (opts.accountClosed && CLOSED_UNFINISHED_CODES.has(code)) {
    const unreadable =
      code === 'incomplete' || code === 'RULES_INCOMPLETE_OR_ARCHIVED'
    const variant: BackupUnfinishedVariant = unreadable
      ? 'chain_unreadable'
      : (opts.unfinishedVariant ?? 'chain_unreadable')
    return {
      kind: 'unfinished_removal',
      variant,
      costReason: COST_CAP_CODES.has(code),
      cause: opts.closedCause ?? 'removal',
      mode: opts.closedMode ?? 'act',
    }
  }
  if (
    code === 'not_landed_kept_closed' ||
    code === 'not_landed_drift' ||
    code === 'drift_detected'
  ) {
    return {
      kind: 'unfinished_removal',
      variant: opts.unfinishedVariant ?? 'chain_unreadable',
      costReason: false,
      cause:
        code === 'not_landed_drift' || code === 'drift_detected'
          ? 'outside'
          : (opts.closedCause ?? 'removal'),
      mode: opts.closedMode ?? 'act',
    }
  }

  if (code === 'RULES_INCOMPLETE_OR_ARCHIVED') {
    return { kind: 'cannot_here', reason: 'archived_or_incomplete' }
  }

  if (BUSY_CODES.has(code)) {
    return { kind: 'busy' }
  }

  if (code === 'BACKUP_DUPLICATE_KEY') {
    return { kind: 'retry_now', lostStillWorks: false, duplicate: true }
  }
  if (NEEDS_RECONCILE_CODES.has(code)) {
    return {
      kind: 'retry_now',
      lostStillWorks: lostStillWorks && !LOST_NOT_PROVEN_STILL_ACTIVE.has(code),
      needsReconcile: true,
    }
  }
  if (PROVEN_RETRY_NOW_CODES.has(code)) {
    return {
      kind: 'retry_now',
      lostStillWorks: lostStillWorks && !LOST_NOT_PROVEN_STILL_ACTIVE.has(code),
    }
  }

  if (RETRY_TOMORROW_CODES.has(code)) {
    return { kind: 'retry_tomorrow', context, lostStillWorks }
  }

  if (RETRY_LATER_CODES.has(code)) {
    return { kind: 'retry_later', context, lostStillWorks }
  }

  return null
}

/**
 * Builds the `waiting` answer for `myPasskeys`, `inspectAccount`, and
 * `submitRemoval`.
 *
 * Fail-closed: for any in-flight `backup_remove` or `backup_expire`, `left` is
 * omitted ONLY when stored rows prove this step is the final approval of the
 * active recovery with zero deferred steps. Otherwise `left` is included (with
 * `step < today` or `tomorrow > 0`) so the sheet never tells the person "you
 * can close this" while an approval may still be missing.
 */
export function waitingAnswerFor(input: {
  inFlightOp: {
    kind: 'backup_add' | 'backup_remove' | 'backup_expire' | 'backup_rent'
    recoveryId?: string
  } | null
  guard: {
    intakeState: 'open' | 'closed_recovery' | 'closed_drift'
    landedRemovalsInRecovery: number
    closedByRecoveryId?: string
    recoveryTargetRuleIds?: number[]
    recoveryDeferredRuleIds?: number[]
  } | null
}): Extract<BackupAnswer, { kind: 'waiting' }> {
  const op = input.inFlightOp
  if (!op || op.kind === 'backup_add' || op.kind === 'backup_rent') {
    return { kind: 'waiting' }
  }
  const g = input.guard
  const targets = g?.recoveryTargetRuleIds
  const matchingRecovery =
    g !== null &&
    g.intakeState === 'closed_recovery' &&
    (!g.closedByRecoveryId || op.recoveryId === g.closedByRecoveryId)
  if (matchingRecovery && targets && targets.length > 0) {
    const step = g.landedRemovalsInRecovery + 1
    const tomorrow = g.recoveryDeferredRuleIds?.length ?? 0
    const today = Math.max(step, targets.length - tomorrow)
    if (step >= today && tomorrow === 0) {
      return { kind: 'waiting' }
    }
    return { kind: 'waiting', left: { step, today, tomorrow } }
  }
  const landed = g?.landedRemovalsInRecovery ?? 0
  const step = landed + 1
  const tomorrow = g?.recoveryDeferredRuleIds?.length ?? 0
  const total = targets?.length ?? 0
  const today = Math.max(step + 1, total - tomorrow)
  return { kind: 'waiting', left: { step, today, tomorrow } }
}

/** All server codes intentionally covered by `groupBackupCode`, for tests. */
export const KNOWN_BACKUP_CODES = [
  ...WAITING_CODES,
  ...BUSY_CODES,
  ...RETRY_TOMORROW_CODES,
  ...RETRY_LATER_CODES,
  ...PROVEN_RETRY_NOW_CODES,
  'SESSION_RETIRED',
  'SIGN_IN_AGAIN',
  'BACKUP_SIGNER_RETIRED',
  'NOT_SIGNED_IN',
  'BACKUP_SURVIVOR_UNPROVEN',
  'BACKUP_MAX_KEYS_REACHED',
  'RULES_SCAN_LIMIT',
  'RULES_INCOMPLETE_OR_ARCHIVED',
  'ACCOUNT_WASM_MISMATCH',
  'LAST_SIGNER_GUARD',
  'APPROVER_RULE_UNHEALTHY',
  'BACKUP_DUPLICATE_KEY',
  ...NEEDS_RECONCILE_CODES,
  'landed',
  'completed_and_reopened',
  'drift_reopened',
  'not_landed_kept_closed',
  'not_landed_drift',
  'drift_detected',
] as const
