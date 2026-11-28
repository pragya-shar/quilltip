/**
 * The passkey account's deploy record (`convex/passkeyDeploy.ts` calls these):
 * pending → deploying → deployed, failed or conflict. Internal only.
 *
 * `markDeployed` is the one place a passkey account's address becomes the
 * user's verified address: the same three fields a wallet proven through
 * `walletLink.verifyWalletChallenge` sets, so balances, tips and a writer's
 * receiving address treat it the same way.
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, internalQuery, mutation } from './_generated/server'
import { isStellarAddressVerified } from './lib/walletVerification'
import { consumeFixedWindow } from './lib/fixedWindowLimit'

/** Most automatic attempts before the account waits for a manual retry. */
export const MAX_DEPLOY_ATTEMPTS = 5
const RETRY_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000]

export const target = internalQuery({
  args: { rowId: v.id('passkeyCredentials') },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    if (!row || !row.account) return null
    return {
      credentialId: row.credentialId,
      publicKeyRaw: row.publicKeyRaw,
      salt: row.account.salt,
      contractId: row.account.contractId,
      network: row.account.network,
      stage: row.account.stage,
      attempts: row.account.attempts,
    }
  },
})

/** Claims the row for one attempt; returns false when another is running. */
export const markDeploying = internalMutation({
  args: { rowId: v.id('passkeyCredentials') },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = row?.account
    if (!row || !a) return false
    if (a.stage !== 'pending' && a.stage !== 'failed') return false
    await ctx.db.patch(row._id, {
      account: {
        ...a,
        stage: 'deploying',
        attempts: a.attempts + 1,
        updatedAt: Date.now(),
      },
    })
    return true
  },
})

export const markDeployed = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    txHash: v.string(),
    ledger: v.number(),
    birthWasmHash: v.optional(v.string()),
    birthConstructorArgsHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = row?.account
    if (!row || !a) return
    const now = Date.now()
    await ctx.db.patch(row._id, {
      account: {
        ...a,
        stage: 'deployed',
        creationTransactionHash: args.txHash,
        creationLedger: args.ledger,
        birthWasmHash: args.birthWasmHash,
        birthConstructorArgsHash: args.birthConstructorArgsHash,
        error: undefined,
        updatedAt: now,
      },
    })
    const user = await ctx.db.get(row.userId)
    if (!user) return
    // A verified address already there is left alone (it can only be this
    // account: wallet links are refused while a passkey account exists).
    if (isStellarAddressVerified(user, a.network)) return
    // One verified owner per address, as for a linked wallet. A random salt
    // makes a second holder impossible in practice; if one exists, the
    // address is not given to this user too.
    const holders = await ctx.db
      .query('users')
      .withIndex('by_stellar_address', (q) =>
        q.eq('stellarAddress', a.contractId)
      )
      .take(50)
    if (
      holders.some(
        (h) => h._id !== user._id && isStellarAddressVerified(h, a.network)
      )
    ) {
      await ctx.db.patch(row._id, {
        account: {
          ...a,
          stage: 'conflict',
          error: 'address_in_use',
          updatedAt: now,
        },
      })
      return
    }
    await ctx.db.patch(user._id, {
      stellarAddress: a.contractId,
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: a.network,
      updatedAt: now,
    })
  },
})

export const markFailed = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    stage: v.union(v.literal('failed'), v.literal('conflict')),
    error: v.string(),
    retry: v.boolean(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = row?.account
    if (!row || !a) return
    await ctx.db.patch(row._id, {
      account: {
        ...a,
        stage: args.stage,
        error: args.error.slice(0, 200),
        updatedAt: Date.now(),
      },
    })
    if (
      args.stage === 'failed' &&
      args.retry &&
      a.attempts < MAX_DEPLOY_ATTEMPTS
    ) {
      const delay = RETRY_MS[Math.min(a.attempts - 1, RETRY_MS.length - 1)]!
      await ctx.scheduler.runAfter(delay, internal.passkeyDeploy.deploy, {
        rowId: row._id,
      })
    }
  },
})

/** The signed-in person asks to try their account's setup again. */
export const retryMyAccount = mutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) {
      throw new ConvexError({
        code: 'NOT_SIGNED_IN',
        message: 'Sign in first.',
      })
    }
    const row = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .first()
    if (!row?.account || row.account.stage !== 'failed') return false
    const limit = await consumeFixedWindow(
      ctx,
      `passkey-deploy-retry:${userId}`,
      5,
      60 * 60_000
    )
    if (!limit.ok) return false
    await ctx.scheduler.runAfter(0, internal.passkeyDeploy.deploy, {
      rowId: row._id,
    })
    return true
  },
})
