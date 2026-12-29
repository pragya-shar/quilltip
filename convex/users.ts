import { ConvexError, v } from 'convex/values'
import { verifiedTipFilter } from './lib/verifiedTips'
import { query, mutation } from './_generated/server'
import { getAuthUserId } from './lib/liveSession'
import { syncReadingRoomWriter } from './lib/readingRoomIndex'
import { isArticleListingReady } from './lib/articleListingReady'
import { dropPhotoCopy } from './lib/photoCopy'
import {
  deleteOldPhoto,
  syncAvatarUploadReference,
} from './lib/uploadReferences'
import { hasPasskeyAccount } from './lib/passkey/accountOf'
import { passkeyUserSummary } from './lib/passkey/backupCut'
import { SIGN_IN_AGAIN, hasFreshSession } from './lib/freshSession'
import {
  profileBioError,
  profileNameError,
  cleanProfileText,
} from '../lib/profile/profileRules'
import { writerLinks, writerLinksError } from '../lib/profile/writerLinks'

/**
 * The signed-in caller's own user row, without the password hash, and
 * `passkeyAccount`: whether their address is, or is becoming, their passkey
 * account (`hasPasskeyAccount`). Only this query, for the caller's own
 * account, says it; no public read does. You uses it to say what losing
 * every passkey means.
 */
export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null

    const user = await ctx.db.get(userId)
    if (!user) return null
    const { hashedPassword: _, ...safeUser } = user
    const { passkeyAccount, passkeyBackup } = await passkeyUserSummary(
      ctx,
      user
    )
    return {
      ...safeUser,
      passkeyAccount,
      ...(passkeyBackup ? { passkeyBackup } : {}),
    }
  },
})

// Get user by username
export const getUserByUsername = query({
  args: { username: v.string() },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query('users')
      .withIndex('by_username', (q) => q.eq('username', args.username))
      .first()
    if (!user) return null
    // Return only public fields. No wallet address: anyone can ask for any
    // name here, also a reader's. A writer's payout address comes with their
    // published articles.
    return {
      _id: user._id,
      _creationTime: user._creationTime,
      name: user.name,
      username: user.username,
      bio: user.bio,
      avatar: user.avatar,
      articleCount: user.articleCount,
      highlightCount: user.highlightCount,
      nftsCreated: user.nftsCreated,
      nftsOwned: user.nftsOwned,
      createdAt: user.createdAt,
    }
  },
})

// Update user profile
export const updateProfile = mutation({
  args: {
    name: v.optional(v.string()),
    bio: v.optional(v.string()),
    // The whole list; an empty one removes every link.
    links: v.optional(v.array(v.string())),
    // No avatar: a photo is set only through an upload the caller owns
    // (uploads.updateUserAvatar), and removed with clearAvatar.
    stellarAddress: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')

    // An address is linked only through proof of control
    // (walletLink.verifyWalletChallenge). Here it can only be removed.
    if (args.stellarAddress) {
      throw new ConvexError(
        'Verify the wallet to link it: connect it and approve the request in your wallet.'
      )
    }
    // A passkey account's address is the account, not a linked wallet.
    if ('stellarAddress' in args && (await hasPasskeyAccount(ctx, userId))) {
      throw new ConvexError(
        'This address is your Quilltip account. It cannot be removed.'
      )
    }
    // Any change of where tips go needs a fresh session (lib/freshSession.ts).
    if ('stellarAddress' in args && !(await hasFreshSession(ctx, userId))) {
      throw new ConvexError(SIGN_IN_AGAIN)
    }

    // Validate changed fields without reading a returned legacy value as an edit.
    const previous = await ctx.db.get(userId)
    if (!previous) throw new Error('User not found')
    const name =
      args.name === undefined || args.name === previous.name
        ? undefined
        : cleanProfileText(args.name)
    const bio =
      args.bio === undefined || args.bio === previous.bio
        ? undefined
        : cleanProfileText(args.bio)
    if (name !== undefined) {
      const message = profileNameError(name)
      if (message) throw new ConvexError(message)
    }
    if (bio !== undefined) {
      const message = profileBioError(bio)
      if (message) throw new ConvexError(message)
    }
    if (args.links !== undefined) {
      const message = writerLinksError(args.links)
      if (message) throw new ConvexError(message)
    }
    const updates: {
      name?: string
      bio?: string
      links?: string[]
      stellarAddress?: string | null
      stellarAddressVerifiedAt?: undefined
      stellarAddressVerifiedNetwork?: undefined
      updatedAt?: number
    } = {}
    // Use 'in' operator to check if property exists in args
    // This allows setting fields to null (needed for wallet disconnect)
    if (name !== undefined && name !== previous.name) updates.name = name
    // An empty bio removes it (patching a field to undefined clears it).
    if (bio !== undefined && (bio || undefined) !== previous.bio)
      updates.bio = bio || undefined
    if (args.links !== undefined) {
      const links = writerLinks(args.links)
      updates.links = links.length > 0 ? links : undefined
    }
    if ('stellarAddress' in args) {
      updates.stellarAddress = null
      updates.stellarAddressVerifiedAt = undefined
      updates.stellarAddressVerifiedNetwork = undefined
    }

    updates.updatedAt = Date.now()

    await ctx.db.patch(userId, updates)
    const updated = await ctx.db.get(userId)
    if (!updated) return null
    if ('name' in updates) await syncReadingRoomWriter(ctx, updated)
    const { hashedPassword: _, ...safeUser } = updated
    return safeUser
  },
})

// Clear only the avatar, leaving any legacy fields untouched.
export const clearAvatar = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')

    const user = await ctx.db.get(userId)
    if (!user) throw new Error('User not found')

    await syncAvatarUploadReference(ctx, userId, user.avatar, undefined)
    await dropPhotoCopy(ctx, userId)
    await ctx.db.patch(userId, { avatar: undefined })
    await deleteOldPhoto(ctx, userId, user.avatar)
    const updated = await ctx.db.get(userId)
    if (!updated) return null
    const { hashedPassword: _, ...safeUser } = updated
    return safeUser
  },
})

// Complete onboarding
export const completeOnboarding = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')

    await ctx.db.patch(userId, {
      onboardingCompleted: true,
      updatedAt: Date.now(),
    })
  },
})

/**
 * A user's counts: published articles and verified tips received. The tip
 * total in USD (`totalEarnings`) goes only to the user themselves, by the
 * server's auth; anyone else, signed out too, gets the counts alone.
 */
export const getUserStats = query({
  args: { userId: v.optional(v.id('users')) },
  handler: async (ctx, args) => {
    const callerId = await getAuthUserId(ctx)
    const userId = args.userId ?? callerId
    if (!userId) return null

    const user = await ctx.db.get(userId)
    if (!user) return null

    // Get article count
    const articles = await ctx.db
      .query('articles')
      .withIndex('by_author', (q) => q.eq('authorId', userId))
      .filter((q) => q.eq(q.field('published'), true))
      .collect()
    const listingReadyCount = articles.filter(isArticleListingReady).length

    // Get total tips received
    const tipsReceived = await ctx.db
      .query('tips')
      .withIndex('by_author', (q) => q.eq('authorId', userId))
      .filter(verifiedTipFilter)
      .collect()

    const totalEarnings = tipsReceived.reduce(
      (sum, tip) => sum + tip.amountUsd,
      0
    )

    return {
      articleCount: listingReadyCount,
      tipsReceivedCount: tipsReceived.length,
      ...(callerId === userId ? { totalEarnings } : {}),
    }
  },
})
