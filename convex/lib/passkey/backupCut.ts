/**
 * Shared intake-closure and Tab voucher-cut guard helpers for backup passkey
 * recovery.
 *
 * Hooked in one line each from `convex/lib/chain/tabLedger.ts`,
 * `convex/practiceStore.ts`, `convex/sponsorStore.ts`, `convex/balance.ts`,
 * `convex/tabs.ts`, and `convex/lib/chain/savedChecks.ts`.
 *
 * Fast path for normal single-passkey accounts: a single indexed lookup on
 * `passkeyAccountGuards` (`by_user`) returns `null`, imposing zero writes and
 * zero behavior change.
 */
import { ConvexError } from 'convex/values'
import { StrKey } from '@stellar/stellar-sdk'
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import type {
  BackupClosedState,
  PasskeyBackupSummary,
} from '../../../lib/passkey/backupAnswers'
import {
  accountGeneration,
  activeSignerByCredential,
  isPasskeyAccountForUser,
} from './accountOf'

export async function accountGuardByUser(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<Doc<'passkeyAccountGuards'> | null> {
  return ctx.db
    .query('passkeyAccountGuards')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique()
}

export async function accountGuardByAccount(
  ctx: QueryCtx,
  account: string
): Promise<Doc<'passkeyAccountGuards'> | null> {
  return ctx.db
    .query('passkeyAccountGuards')
    .withIndex('by_account', (q) => q.eq('account', account))
    .unique()
}

/**
 * True while recovery or outside-removal drift has closed tip/gift intake.
 * Used by `tabLedger.checkTabTip` (`TAB_RECONCILE_PENDING`), `practiceStore`
 * (`claimToSign` / `markSigned`), `sponsorStore`, and `savedChecks`.
 */
export async function isBackupIntakeClosed(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<boolean> {
  const guard = await accountGuardByUser(ctx, userId)
  return guard !== null && guard.intakeState !== 'open'
}

/**
 * The Tab `minKeyId` floor written after recovery, or `null` when no cut
 * exists. Every Tab device key `< minKeyId` is refused and shown as revoked
 * in reader key views, even if its on-chain event arrives late.
 */
export async function backupMinKeyId(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<number | null> {
  const guard = await accountGuardByUser(ctx, userId)
  return guard?.minKeyId ?? null
}

export async function backupMinKeyIdForAccount(
  ctx: QueryCtx,
  account: string
): Promise<number | null> {
  const guard = await accountGuardByAccount(ctx, account)
  return guard?.minKeyId ?? null
}

/**
 * True when `keyId` was cut off by a recovery floor (`keyId < minKeyId`).
 * Used in reader key views (`balance.session`, `tabs.getMyTab`,
 * `tabs.readerKeyPage`) without mutating raw `tabSessionKeys` rows or `tabKey()`
 * so voucher export and `pendingRevokeKeyIds` stay intact.
 */
export function isKeyCut(keyId: number, minKeyId: number | null): boolean {
  return minKeyId !== null && keyId < minKeyId
}

/**
 * One-line hook for `checkTabTip` (`convex/lib/chain/tabLedger.ts`) right
 * after `tabKey(...)`: refuses any voucher signed by a device key `< minKeyId`
 * with the existing `TAB_KEY_REVOKED` code.
 */
export async function assertBackupKeyNotCut(
  ctx: QueryCtx,
  userId: Id<'users'>,
  keyId: number
): Promise<void> {
  const minKeyId = await backupMinKeyId(ctx, userId)
  if (minKeyId !== null && keyId < minKeyId) {
    throw new ConvexError({
      code: 'TAB_KEY_REVOKED',
      message: 'This session key is revoked.',
    })
  }
}

/**
 * Combined guard check for callers testing intake closure + key cut together.
 * Uses existing codes (`TAB_RECONCILE_PENDING` and `TAB_KEY_REVOKED`) so held
 * and saved first tips wait automatically.
 */
export async function assertBackupTipAllowed(
  ctx: QueryCtx,
  userId: Id<'users'>,
  keyId: number
): Promise<void> {
  const guard = await accountGuardByUser(ctx, userId)
  if (!guard) return
  if (guard.intakeState !== 'open') {
    throw new ConvexError({
      code: 'TAB_RECONCILE_PENDING',
      message:
        'Passkey recovery is in progress. Tips resume once recovery finishes.',
    })
  }
  if (guard.minKeyId !== undefined && keyId < guard.minKeyId) {
    throw new ConvexError({
      code: 'TAB_KEY_REVOKED',
      message: 'This session key is revoked.',
    })
  }
}

/**
 * One-line hook for `sponsorStore.reserve` and `sponsorStore.claim`:
 * refuses `register_key` and `open_session` while recovery intake is closed,
 * because a newly registered key would immediately fall below `minKeyId` when
 * the cut runs. Keeps withdrawals, `revoke_key`, `close_tab`, etc. open.
 */
export async function assertBackupSponsorCallAllowed(
  ctx: QueryCtx,
  userId: Id<'users'>,
  call: string
): Promise<void> {
  if (call !== 'register_key' && call !== 'open_session') return
  if (await isBackupIntakeClosed(ctx, userId)) {
    throw new ConvexError({
      code: 'SPONSOR_UNAVAILABLE',
      message:
        'Passkey recovery is in progress. Registering a device key resumes once recovery finishes.',
    })
  }
}

/**
 * One-line hook for `practiceStore.reserve`:
 * - Refuses new practice gifts/keys while `intakeState !== 'open'`
 *   (`PRACTICE_NOT_READY`, matching `claimToSign`).
 * - Refuses renewing cut keys `< minKeyId` (`PRACTICE_NOT_RENEWABLE`).
 * - After a recovery/drift cut: getting a new post-cut practice
 *   key or gift requires a live session bound to any active (non-quarantined,
 *   non-retired) passkey of this account verified at/after `cutAt`; returns
 *   `SIGN_IN_AGAIN` so the page prompts passkey auth.
 */
export async function assertPracticeBackupAllowed(
  ctx: QueryCtx,
  userId: Id<'users'>,
  sessionId: Id<'authSessions'> | undefined,
  kind: 'session' | 'gift' | 'key',
  replacesKeyId?: number
): Promise<void> {
  const guard = await accountGuardByUser(ctx, userId)
  if (!guard) return
  if (guard.intakeState !== 'open') {
    throw new ConvexError({
      code: 'PRACTICE_NOT_READY',
      message:
        'Passkey recovery is in progress. Practice money resumes once recovery finishes.',
    })
  }
  if (
    replacesKeyId !== undefined &&
    guard.minKeyId !== undefined &&
    replacesKeyId < guard.minKeyId
  ) {
    throw new ConvexError({
      code: 'PRACTICE_NOT_RENEWABLE',
      message: 'That device key was turned off after passkey recovery.',
    })
  }
  if (guard.cutAt !== undefined && (kind === 'key' || kind === 'gift')) {
    if (!sessionId) {
      throw new ConvexError({
        code: 'SIGN_IN_AGAIN',
        message: 'Sign in with an active passkey to get a new device key.',
      })
    }
    const [session, binding] = await Promise.all([
      ctx.db.get(sessionId),
      ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
        .unique(),
    ])
    if (
      !session ||
      session.userId !== userId ||
      !binding ||
      binding.userId !== userId ||
      binding.expiresAt !== session.expirationTime ||
      binding.verifiedAt < guard.cutAt
    ) {
      throw new ConvexError({
        code: 'SIGN_IN_AGAIN',
        message: 'Sign in with an active passkey to get a new device key.',
      })
    }
    const parent = await ctx.db.get(binding.parentId)
    if (
      !parent ||
      parent.userId !== userId ||
      binding.generation !== accountGeneration(parent)
    ) {
      throw new ConvexError({
        code: 'SIGN_IN_AGAIN',
        message: 'Sign in with an active passkey to get a new device key.',
      })
    }
    const signer = await activeSignerByCredential(
      ctx,
      parent,
      binding.credentialId
    )
    if (!signer || signer.credentialId !== binding.credentialId) {
      throw new ConvexError({
        code: 'SIGN_IN_AGAIN',
        message: 'Sign in with an active passkey to get a new device key.',
      })
    }
  }
}

/**
 * True when any practice grant for `userId` is still open:
 * - Any `pending` grant blocks until it lands or fails.
 * - A `sent` grant blocks only if it has not been indexed AND does not have a
 *   confirmed `ledger` strictly earlier than `tabReadLedger` (reading Tab at a
 *   strictly later ledger than the grant's ledger already reflects its key).
 */
export async function hasOpenOrReservedPracticeGrant(
  ctx: QueryCtx,
  userId: Id<'users'>,
  tabReadLedger?: number
): Promise<boolean> {
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .collect()
  return grants.some((g) => {
    if (g.status === 'pending') return true
    if (g.status !== 'sent') return false
    if (g.indexedAt !== undefined) return false
    if (
      g.ledger !== undefined &&
      tabReadLedger !== undefined &&
      tabReadLedger > g.ledger
    ) {
      return false
    }
    return true
  })
}

const BACKUP_OPEN_OP_SCAN_LIMIT = 16

export type PasskeyBackupSwitch =
  | { state: 'off' }
  | { state: 'all' }
  | { state: 'listed'; accounts: ReadonlySet<string>; count: number }
  | { state: 'unreadable' }

/**
 * Single source of truth for `PASSKEY_BACKUP`:
 * - Absent or blank -> `{ state: 'off' }`
 * - Exact `'true'` (after trim) -> `{ state: 'all' }`
 * - Comma-separated Stellar contract addresses (`C…`, CRC-16 checksummed via
 *   `StrKey.isValidContract`, spaces around commas allowed) -> `{ state: 'listed' }`
 * - Anything else (including any typo, empty token, or mixed value) ->
 *   `{ state: 'unreadable' }`, which closes the switch for everybody.
 */
export function parsePasskeyBackupSetting(
  env: Record<string, string | undefined> = process.env
): PasskeyBackupSwitch {
  const raw = env.PASSKEY_BACKUP?.trim() ?? ''
  if (raw === '') return { state: 'off' }
  if (raw === 'true') return { state: 'all' }
  const parts = raw.split(',')
  const accounts = new Set<string>()
  for (const part of parts) {
    const addr = part.trim()
    if (!addr || !StrKey.isValidContract(addr)) {
      return { state: 'unreadable' }
    }
    accounts.add(addr)
  }
  if (accounts.size === 0) return { state: 'unreadable' }
  return { state: 'listed', accounts, count: accounts.size }
}

/**
 * Whether adding a backup passkey is enabled for `account` (`C…` contract
 * address). Removing a passkey and finishing an unfinished recovery remain
 * open on accounts that already have backup state even when this is false.
 */
export function backupAddEnabledFor(
  account: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const parsed = parsePasskeyBackupSetting(env)
  if (parsed.state === 'all') return true
  if (parsed.state === 'listed') {
    return typeof account === 'string' && parsed.accounts.has(account)
  }
  return false
}

/**
 * Single eligibility gate for every public backup endpoint and `/you` view:
 * true ONLY when backup adds are open for this account OR the account already
 * has backup state (2+ active keys, an unproven key, closed intake, an active
 * backup/recovery operation), or had it: the end of a removal, and of an add
 * that did not go through, is read from the list after it.
 */
export function backupSurfaceOpen(input: {
  addEnabled: boolean
  activeKeyCount: number
  hasUnproven: boolean
  closed: boolean
  hasOpenOp?: boolean
  /** A backup operation or a closed intake is on record. */
  hadBackup?: boolean
}): boolean {
  return (
    input.addEnabled ||
    input.activeKeyCount >= 2 ||
    input.hasUnproven ||
    input.closed ||
    input.hasOpenOp === true ||
    input.hadBackup === true
  )
}

/**
 * Returns the closed-recovery / outside-change state for `balance.session` and
 * `users.getCurrentUser`, derived strictly from stored rows (never a clock).
 *
 * - Returns `null` when `guard` is absent or `intakeState === 'open'`, reading
 *   no operations on the fast path.
 * - `mode: 'wait'` ONLY when Quilltip will finish on its own with no further
 *   passkey approval needed:
 *   1. `guard.waitKind` is set by a reconciler (`'rule_expiry'`,
 *      `'practice_grants'`, or `'tab_cut'`), OR
 *   2. An open `queued`/`submitted` removal/expire op for the active recovery
 *      covers the final remaining step with zero deferred rules.
 * - Every `'wait'` state has an active scheduled job that writes a row to
 *   reopen intake or clear it to `'act'`, with the daily job as the net past
 *   40 looks.
 */
export async function backupClosedStatus(
  ctx: QueryCtx,
  guard: Doc<'passkeyAccountGuards'> | null
): Promise<BackupClosedState | null> {
  if (!guard || guard.intakeState === 'open') return null
  const cause = guard.intakeState === 'closed_drift' ? 'outside' : 'removal'
  const waitRow = await ctx.db
    .query('passkeyAccountWaits')
    .withIndex('by_parent', (q) => q.eq('parentId', guard.parentId))
    .unique()
  if (waitRow !== null) {
    return { mode: 'wait', cause }
  }
  const openOps = await ctx.db
    .query('passkeyBackupOps')
    .withIndex('by_parent_open', (q) =>
      q.eq('parentId', guard.parentId).eq('open', true)
    )
    .take(BACKUP_OPEN_OP_SCAN_LIMIT)
  const activeOp = openOps.find(
    (o) =>
      (o.status === 'queued' || o.status === 'submitted') &&
      (o.kind === 'backup_remove' || o.kind === 'backup_expire') &&
      (!guard.closedByRecoveryId || o.recoveryId === guard.closedByRecoveryId)
  )
  if (activeOp) {
    const deferredCount = guard.recoveryDeferredRuleIds?.length ?? 0
    const totalTargets = guard.recoveryTargetRuleIds?.length ?? 1
    if (
      deferredCount === 0 &&
      guard.landedRemovalsInRecovery + 1 >= totalTargets
    ) {
      return { mode: 'wait', cause }
    }
  }
  return { mode: 'act', cause }
}

/**
 * Resolves both `passkeyAccount` and compact `passkeyBackup` summary for
 * `users.getCurrentUser` with a single `passkeyCredentials` (`by_user`) read
 * and exact `hasPasskeyAccount` semantics.
 *
 * `passkeyBackup` is returned ONLY when `PASSKEY_BACKUP` is enabled OR the
 * passkey account has more than one active passkey (including an unproven
 * backup) OR has a guard record (closed or previously recovered/reconciled).
 * Returns `undefined` for every normal single-passkey account that has never
 * used backup passkeys while the switch is off, so switch-off responses stay
 * byte-for-byte unchanged.
 */
export async function passkeyUserSummary(
  ctx: QueryCtx,
  user: Doc<'users'>
): Promise<{
  passkeyAccount: boolean
  passkeyBackup?: PasskeyBackupSummary
}> {
  const rows = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', user._id))
    .take(2)
  const passkeyAccount = isPasskeyAccountForUser(user, rows)
  const parent = rows.length === 1 ? rows[0]! : null
  if (!passkeyAccount || !parent || parent.account?.stage !== 'deployed') {
    return { passkeyAccount }
  }

  const addEnabled = backupAddEnabledFor(parent.account.contractId)
  const [guard, rules] = await Promise.all([
    accountGuardByUser(ctx, user._id),
    ctx.db
      .query('passkeySignerRules')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .collect(),
  ])
  const closed = await backupClosedStatus(ctx, guard)
  const activeRules = rules.filter(
    (r) => r.lifecycle !== 'retired' && r.lifecycle !== 'quarantined'
  )
  const hasUnproven = activeRules.some((r) => r.lifecycle === 'added_unproven')
  const distinctPubs = new Set<string>()
  if (activeRules.length > 0) {
    for (const r of activeRules) {
      distinctPubs.add(r.publicKeyRaw.toLowerCase().slice(0, 130))
    }
  } else {
    distinctPubs.add(parent.publicKeyRaw.toLowerCase().slice(0, 130))
  }

  if (
    !backupSurfaceOpen({
      addEnabled,
      activeKeyCount: distinctPubs.size,
      hasUnproven,
      closed: closed !== null,
      hadBackup: guard !== null,
    })
  ) {
    return { passkeyAccount }
  }
  if (closed) {
    return {
      passkeyAccount,
      passkeyBackup: {
        addEnabled,
        state: closed.cause === 'outside' ? 'closed_outside' : 'closed_removal',
        closedMode: closed.mode,
      },
    }
  }
  if (hasUnproven) {
    return { passkeyAccount, passkeyBackup: { addEnabled, state: 'unproven' } }
  }
  if (distinctPubs.size >= 2) {
    return { passkeyAccount, passkeyBackup: { addEnabled, state: 'two' } }
  }
  return { passkeyAccount, passkeyBackup: { addEnabled, state: 'one' } }
}
