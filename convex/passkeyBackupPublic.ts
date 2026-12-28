/**
 * Step 1 public Convex API for the `you-passkeys` sheet.
 *
 * Every function requires a live signed-in passkey session (`liveIdentity` +
 * non-quarantined `passkeySessionBindings`). No unauthenticated pairing routes
 * exist in Step 1. All raw internal error details are scrubbed and logged via
 * scheduled `sponsorStore.logDetail`, never returned to callers.
 */
import { v } from 'convex/values'
import type { BackupAnswer, MyPasskeys } from '../lib/passkey/backupAnswers'
import { action, mutation, query } from './_generated/server'
import { liveIdentity } from './lib/liveSession'
import {
  accountGeneration,
  activeSignerByCredential,
  originalCredential,
} from './lib/passkey/accountOf'
import {
  accountGuardByUser,
  backupAddEnabledFor,
  backupClosedStatus,
  backupSurfaceOpen,
} from './lib/passkey/backupCut'
import { backupAsk, leaveTurn } from './lib/sponsor/turns'
import {
  defaultChainDeps,
  runBeginConfirmSession,
  runBeginProveBackup,
  runCompleteAddProofAndPrepare,
  runCompleteConfirmSession,
  runCompleteProveBackup,
  runInspectAccount,
  runPrepareRemoval,
  runPreviewRemoval,
  runStartAddBackup,
  runSubmitAdd,
  runSubmitAddCandidate,
  runSubmitRemoval,
} from './lib/passkey/backupPublicFlow'

const publicRemovalReasonValidator = v.union(
  v.object({ kind: v.literal('lost'), passkeyId: v.string() }),
  v.object({ kind: v.literal('replace'), passkeyId: v.string() }),
  v.object({ kind: v.literal('stray') }),
  v.object({ kind: v.literal('continue') })
)

/**
 * Live reactive state for the `you-passkeys` sheet so second tabs and reopened
 * pages always show the same passkeys and open operation state.
 * Passkey `id` values are opaque server handles, never raw credential IDs.
 */
export const myPasskeys = query({
  args: {},
  handler: async (ctx): Promise<MyPasskeys | null> => {
    const identity = await liveIdentity(ctx)
    if (!identity) return null
    const parent = await originalCredential(ctx, identity.userId)
    if (!parent || parent.account?.stage !== 'deployed') return null

    const [session, binding, guard, rules, openOps] = await Promise.all([
      ctx.db.get(identity.sessionId),
      ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', identity.sessionId))
        .unique(),
      accountGuardByUser(ctx, identity.userId),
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
    ])
    if (
      !session ||
      session.userId !== identity.userId ||
      !binding ||
      binding.userId !== identity.userId ||
      binding.parentId !== parent._id ||
      binding.expiresAt !== session.expirationTime ||
      binding.generation !== accountGeneration(parent)
    ) {
      return null
    }
    const approverSigner = await activeSignerByCredential(
      ctx,
      parent,
      binding.credentialId
    )
    if (!approverSigner) return null

    const activeRuleRows = rules.filter(
      (r) => r.lifecycle !== 'retired' && r.lifecycle !== 'quarantined'
    )
    const passkeys: MyPasskeys['passkeys'] = []
    if (activeRuleRows.length > 0) {
      const seenPub = new Set<string>()
      for (const r of activeRuleRows) {
        const pub65 = r.publicKeyRaw.toLowerCase().slice(0, 130)
        if (seenPub.has(pub65)) continue
        seenPub.add(pub65)
        passkeys.push({
          id: String(r._id),
          here: r.credentialId === binding.credentialId,
          tested: r.lifecycle !== 'added_unproven',
          addedAt: r.createdAt,
        })
      }
    } else {
      passkeys.push({
        id: 'primary',
        here: parent.credentialId === binding.credentialId,
        tested: true,
        addedAt: parent.createdAt,
      })
    }

    const closed = await backupClosedStatus(ctx, guard)
    const hasInFlightOp = openOps.some(
      (o) =>
        (o.kind === 'backup_add' ||
          o.kind === 'backup_remove' ||
          o.kind === 'backup_expire') &&
        (o.status === 'queued' || o.status === 'submitted')
    )
    const addEnabled = backupAddEnabledFor(parent.account.contractId)
    const hasUnproven = passkeys.some((p) => !p.tested)
    if (
      !backupSurfaceOpen({
        addEnabled,
        activeKeyCount: passkeys.length,
        hasUnproven,
        closed: closed !== null,
        hasOpenOp: hasInFlightOp,
      })
    ) {
      return null
    }

    let now: BackupAnswer | null = null
    if (hasInFlightOp) {
      now = { kind: 'waiting' }
    } else if (closed) {
      now =
        closed.mode === 'wait' && closed.cause === 'removal'
          ? { kind: 'waiting' }
          : {
              kind: 'unfinished_removal',
              variant: 'chain_unreadable',
              costReason: false,
              cause: closed.cause,
              mode: closed.mode,
            }
    }

    return {
      addEnabled,
      passkeys,
      now,
    }
  },
})

export const inspectAccount = action({
  args: {},
  handler: async (ctx) => {
    const identity = await liveIdentity(ctx)
    return runInspectAccount(ctx, identity, defaultChainDeps(ctx))
  },
})

export const startAddBackup = action({
  args: { origin: v.string() },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runStartAddBackup(ctx, identity, args.origin, defaultChainDeps(ctx))
  },
})

export const submitAddCandidate = action({
  args: {
    enrollmentId: v.id('passkeyBackupEnrollments'),
    responseJson: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runSubmitAddCandidate(ctx, identity, args, defaultChainDeps(ctx))
  },
})

export const completeAddProofAndPrepare = action({
  args: {
    enrollmentId: v.id('passkeyBackupEnrollments'),
    responseJson: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runCompleteAddProofAndPrepare(
      ctx,
      identity,
      args,
      defaultChainDeps(ctx)
    )
  },
})

export const submitAdd = action({
  args: {
    opId: v.id('passkeyBackupOps'),
    signedEntryB64: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runSubmitAdd(ctx, identity, args, defaultChainDeps(ctx))
  },
})

export const previewRemoval = action({
  args: { reason: publicRemovalReasonValidator },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runPreviewRemoval(ctx, identity, args.reason, defaultChainDeps(ctx))
  },
})

export const prepareRemoval = action({
  args: {
    recoveryId: v.optional(v.string()),
    reason: publicRemovalReasonValidator,
  },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runPrepareRemoval(ctx, identity, args, defaultChainDeps(ctx))
  },
})

export const submitRemoval = action({
  args: {
    opId: v.id('passkeyBackupOps'),
    signedEntryB64: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runSubmitRemoval(ctx, identity, args, defaultChainDeps(ctx))
  },
})

export const cancelPrepared = mutation({
  args: { opId: v.id('passkeyBackupOps') },
  returns: v.object({ cancelled: v.boolean() }),
  handler: async (ctx, args): Promise<{ cancelled: boolean }> => {
    const identity = await liveIdentity(ctx)
    if (!identity) return { cancelled: false }
    const op = await ctx.db.get(args.opId)
    if (
      !op ||
      op.userId !== identity.userId ||
      op.approverSessionId !== identity.sessionId ||
      op.status !== 'prepared' ||
      !op.open
    ) {
      return { cancelled: false }
    }
    await ctx.db.patch(op._id, {
      status: 'cancelled',
      open: undefined,
      feeState: 'absent',
      updatedAt: Date.now(),
    })
    await leaveTurn(ctx, backupAsk(op).ref)
    return { cancelled: true }
  },
})

export const cancelAddEnrollment = mutation({
  args: { enrollmentId: v.optional(v.id('passkeyBackupEnrollments')) },
  returns: v.object({ cancelled: v.number() }),
  handler: async (ctx, args): Promise<{ cancelled: number }> => {
    const identity = await liveIdentity(ctx)
    if (!identity) return { cancelled: 0 }
    const parent = await originalCredential(ctx, identity.userId)
    if (!parent) return { cancelled: 0 }
    const now = Date.now()
    if (args.enrollmentId) {
      const row = await ctx.db.get(args.enrollmentId)
      if (
        row &&
        row.parentId === parent._id &&
        row.userId === identity.userId &&
        row.initiatorSessionId === identity.sessionId &&
        (row.stage === 'awaiting_candidate' ||
          row.stage === 'awaiting_proof' ||
          row.stage === 'verified')
      ) {
        await ctx.db.patch(row._id, {
          stage: 'cancelled',
          updatedAt: now,
        })
        return { cancelled: 1 }
      }
      return { cancelled: 0 }
    }
    const open = await ctx.db
      .query('passkeyBackupEnrollments')
      .withIndex('by_parent', (q) => q.eq('parentId', parent._id))
      .collect()
    let cancelled = 0
    for (const row of open) {
      if (
        row.userId === identity.userId &&
        row.initiatorSessionId === identity.sessionId &&
        (row.stage === 'awaiting_candidate' ||
          row.stage === 'awaiting_proof' ||
          row.stage === 'verified')
      ) {
        await ctx.db.patch(row._id, {
          stage: 'cancelled',
          updatedAt: now,
        })
        cancelled++
      }
    }
    return { cancelled }
  },
})

export const beginProveBackup = action({
  args: { origin: v.string() },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runBeginProveBackup(
      ctx,
      identity,
      args.origin,
      defaultChainDeps(ctx)
    )
  },
})

export const completeProveBackup = action({
  args: {
    token: v.string(),
    responseJson: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runCompleteProveBackup(ctx, identity, args, defaultChainDeps(ctx))
  },
})

export const beginConfirmSession = action({
  args: { origin: v.string() },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runBeginConfirmSession(
      ctx,
      identity,
      args.origin,
      defaultChainDeps(ctx)
    )
  },
})

export const completeConfirmSession = action({
  args: {
    token: v.string(),
    responseJson: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await liveIdentity(ctx)
    return runCompleteConfirmSession(ctx, identity, args, defaultChainDeps(ctx))
  },
})
