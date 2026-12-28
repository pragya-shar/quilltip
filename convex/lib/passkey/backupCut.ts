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
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { accountGeneration, activeSignerByCredential } from './accountOf'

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
