import { articleProfileCopies, isCopyableLinkHandle } from './lib/profileCopies'
import { isArticleListingReady } from './lib/articleListingReady'
import { ConvexError, v } from 'convex/values'
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
} from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { internal } from './_generated/api'
import { getAuthUserId } from './lib/liveSession'
import { forAccountArg, requireForAccount } from './lib/forAccount'
import {
  MAX_RETIRED_HANDLES,
  handleBaseFromName,
  handleFormatError,
  FIRST_PROFILE_WINDOW_MS,
  handleKey,
  isGeneratedHandle,
  isReservedHandle,
  isStorableHandle,
  normalizeHandle,
} from '../lib/profile/handleRules'
import { cleanProfileText, profileNameError } from '../lib/profile/profileRules'
import { findHandleOwner, findHandleOwnerEveryIndex } from './lib/handleOwner'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { openGate } from './lib/passkey/callerGate'
import { isLocalDeployment, passkeyConfig } from './lib/passkey/config'
import {
  syncReadingRoomArticle,
  syncReadingRoomWriter,
} from './lib/readingRoomIndex'

const handleStatusValidator = v.union(
  v.object({ status: v.literal('current') }),
  v.object({ status: v.literal('available') }),
  v.object({ status: v.literal('taken') }),
  v.object({ status: v.literal('invalid'), message: v.string() })
)

/** Live check for the handle field in the writer's profile. */
export const checkHandle = query({
  args: { handle: v.string() },
  returns: handleStatusValidator,
  handler: async (ctx, { handle }) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')
    const user = await ctx.db.get(userId)
    if (!user) throw new Error('User not found')

    const trimmed = normalizeHandle(handle)
    if (trimmed === user.username) return { status: 'current' as const }
    const message = handleFormatError(trimmed)
    if (message) return { status: 'invalid' as const, message }
    const owner = await findHandleOwner(ctx, trimmed)
    return owner && owner.userId !== userId
      ? { status: 'taken' as const }
      : { status: 'available' as const }
  },
})

/** Checks one caller may make per window, before sign-up (typing pauses). */
export const SIGNED_OUT_CHECKS_PER_CALLER = 120
export const SIGNED_OUT_CHECK_WINDOW_MS = 10 * 60_000
/** Its rows are removed a day later by passkeys.pruneLimits. */
export const SIGNED_OUT_CHECK_PREFIX = 'handle-check:'
/**
 * Checks all callers together may make per window. Past it the check has
 * no answer (`CHECK_UNAVAILABLE`), and the Publish sheet checks the link at
 * publish instead: many callers cannot use it to read every link.
 */
export const SIGNED_OUT_CHECKS_ALL = 3_000
const SIGNED_OUT_CHECK_ALL_KEY = 'handle-check-all'
/** Longer than any handle; past it nothing is looked up. */
const CHECKED_INPUT_MAX = 64

/**
 * Whether a link is free, for a person who has not signed up yet (the
 * newcomer's Publish sheet). It answers only `available`, `taken` or
 * `invalid`: no suggestion and nothing about the holder. A reserved name
 * answers `taken`, after the same lookup a taken one has, so neither the
 * answer nor its timing tells them apart. A retired handle (still a
 * redirect) is taken, as for a change.
 *
 * Called through the site's route (`app/api/handles/check/route.ts`), which
 * signs a caller key for this purpose (convex/lib/passkey/callerGate; a
 * passkey route's key does not open it). The caller's checks are counted
 * before anything is read; past the caller's limit it throws `RATE_LIMITED`,
 * past the limit for all callers `CHECK_UNAVAILABLE`. Without a valid key it
 * throws `CHECK_UNAVAILABLE`; only a local deployment with no gate secret
 * needs none (`isLocalDeployment`). It ignores who is signed in: signed in,
 * `checkHandle` answers.
 *
 * The rules are sign-up's own, imported: `normalizeHandle`,
 * `handleFormatError`, `isReservedHandle` and the owner lookup
 * (`findHandleOwnerEveryIndex`, the same answer as `findHandleOwner`).
 */
export const checkHandleSignedOut = mutation({
  args: {
    handle: v.string(),
    gate: v.optional(
      v.object({ caller: v.string(), at: v.number(), mac: v.string() })
    ),
  },
  returns: v.object({
    status: v.union(
      v.literal('available'),
      v.literal('taken'),
      v.literal('invalid')
    ),
  }),
  handler: async (ctx, args) => {
    const opened = await openGate(
      process.env,
      args.gate,
      localDeployment(),
      Date.now(),
      'handle-check'
    )
    if (!opened.ok) throw new ConvexError({ code: 'CHECK_UNAVAILABLE' })
    if (opened.caller) {
      const limit = await consumeFixedWindow(
        ctx,
        `${SIGNED_OUT_CHECK_PREFIX}${opened.caller}`,
        SIGNED_OUT_CHECKS_PER_CALLER,
        SIGNED_OUT_CHECK_WINDOW_MS
      )
      if (!limit.ok) throw new ConvexError({ code: 'RATE_LIMITED' })
    }
    const all = await consumeFixedWindow(
      ctx,
      SIGNED_OUT_CHECK_ALL_KEY,
      SIGNED_OUT_CHECKS_ALL,
      SIGNED_OUT_CHECK_WINDOW_MS
    )
    if (!all.ok) throw new ConvexError({ code: 'CHECK_UNAVAILABLE' })
    const handle = normalizeHandle(args.handle)
    if (handle.length > CHECKED_INPUT_MAX) return { status: 'invalid' as const }
    // Looked up before the rules decide, so a reserved name costs what a
    // taken one does.
    const owner = await findHandleOwnerEveryIndex(ctx, handle)
    if (isReservedHandle(handle)) return { status: 'taken' as const }
    if (handleFormatError(handle)) return { status: 'invalid' as const }
    return { status: owner ? ('taken' as const) : ('available' as const) }
  },
})

/** passkey's rule for a deployment on this machine; unusable config is not. */
function localDeployment() {
  try {
    return isLocalDeployment(passkeyConfig(process.env), process.env)
  } catch {
    return false
  }
}

// How many numbered variants of a name to try before giving up on a suggestion.
const SUGGESTION_ATTEMPTS = 20

/**
 * A free handle to pre-fill the new-writer setup form: the writer's current
 * handle when they chose it, otherwise one made from their display name.
 */
export const suggestHandle = query({
  args: {},
  returns: v.object({ handle: v.union(v.string(), v.null()) }),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')
    const user = await ctx.db.get(userId)
    if (!user) throw new Error('User not found')
    if (!isGeneratedHandle(user.username)) return { handle: user.username }

    const base = handleBaseFromName(user.name)
    if (!base) return { handle: null }
    for (let attempt = 0; attempt < SUGGESTION_ATTEMPTS; attempt++) {
      const candidate = attempt === 0 ? base : `${base}${attempt + 1}`
      if (handleFormatError(candidate)) continue
      const owner = await findHandleOwner(ctx, candidate)
      if (!owner || owner.userId === userId) return { handle: candidate }
    }
    return { handle: null }
  },
})

/**
 * Changes the signed-in writer's handle. The old handle stays reserved for
 * them and redirects; their articles and Reading Room rows get the new one.
 */
export const changeHandle = mutation({
  args: { handle: v.string() },
  returns: v.object({ username: v.string() }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')
    const user = await ctx.db.get(userId)
    if (!user) throw new Error('User not found')
    return await applyHandle(ctx, user, normalizeHandle(args.handle))
  },
})

/**
 * Saves the name and the link a newcomer typed before signing up, for the
 * Publish that follows with no second press. Refused (nothing saved)
 * unless the account was made in the last few minutes and still has the
 * handle Quilltip generated: no other account takes words typed before it
 * signed in, whatever the browser kept. A refusal is an answer, not an
 * error: the writer then presses Publish.
 */
export const keepFirstProfile = mutation({
  args: {
    name: v.string(),
    handle: v.string(),
    forAccount: forAccountArg,
  },
  returns: v.union(
    v.object({ kept: v.literal(true), username: v.string() }),
    v.object({
      kept: v.literal(false),
      reason: v.union(
        v.literal('not-new'),
        v.literal('has-link'),
        v.literal('name'),
        v.literal('link'),
        v.literal('taken')
      ),
    })
  ),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')
    requireForAccount(userId, args.forAccount)
    const user = await ctx.db.get(userId)
    if (!user) throw new Error('User not found')
    const refuse = (
      reason: 'not-new' | 'has-link' | 'name' | 'link' | 'taken'
    ) => ({ kept: false as const, reason })

    if (Date.now() - user._creationTime > FIRST_PROFILE_WINDOW_MS)
      return refuse('not-new')
    if (!isGeneratedHandle(user.username)) return refuse('has-link')
    const name = cleanProfileText(args.name)
    if (profileNameError(name)) return refuse('name')
    const handle = normalizeHandle(args.handle)
    if (handleFormatError(handle) || isGeneratedHandle(handle))
      return refuse('link')
    const owner = await findHandleOwner(ctx, handle)
    if (owner && owner.userId !== userId) return refuse('taken')

    await ctx.db.patch(userId, { name, updatedAt: Date.now() })
    const named = await ctx.db.get(userId)
    if (!named) throw new Error('User not found')
    const { username } = await applyHandle(ctx, named, handle)
    return { kept: true as const, username }
  },
})

/** The handle change itself, for a caller that has checked who asks. The
 * old handle stays reserved for the writer and redirects; their articles
 * and Reading Room rows get the new one. */
async function applyHandle(
  ctx: MutationCtx,
  user: Doc<'users'>,
  handle: string
): Promise<{ username: string }> {
  const userId: Id<'users'> = user._id
  if (handle === user.username) return { username: handle }
  const message = handleFormatError(handle)
  if (message) throw new ConvexError(message)

  const owner = await findHandleOwner(ctx, handle)
  if (owner && owner.userId !== userId) {
    throw new ConvexError('That handle is taken.')
  }

  const key = handleKey(handle)
  const oldKey = handleKey(user.username)
  const history = await ctx.db
    .query('usernameHistory')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .collect()
  // Switching back to one of the writer's own earlier handles.
  const reclaimed = history.find((row) => row.usernameLower === key)
  const now = Date.now()

  if (oldKey !== key) {
    const remaining = history.length - (reclaimed ? 1 : 0)
    if (remaining >= MAX_RETIRED_HANDLES) {
      throw new ConvexError(
        `You can keep up to ${MAX_RETIRED_HANDLES} earlier handles. Switch back to one of them instead.`
      )
    }
    await ctx.db.insert('usernameHistory', {
      userId,
      username: user.username,
      usernameLower: oldKey,
      retiredAt: now,
    })
  }
  if (reclaimed) await ctx.db.delete(reclaimed._id)

  await ctx.db.patch(userId, {
    username: handle,
    usernameLower: key,
    updatedAt: now,
  })

  const updated = await ctx.db.get(userId)
  if (updated) await syncReadingRoomWriter(ctx, updated)
  // Articles keep a copy of the handle for links and search. Update them in
  // small batches so a large archive cannot exceed transaction limits;
  // until then, links with the old copy go through the redirect.
  await ctx.scheduler.runAfter(0, internal.handles.syncAuthorHandle, {
    userId,
    cursor: null,
  })

  return { username: handle }
}

const HANDLE_SYNC_BATCH = 25

/** Reconciles a writer's article and discovery copies, one batch per run. */
export const syncAuthorHandle = internalMutation({
  args: {
    userId: v.id('users'),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({ skipped: v.number() }),
  handler: async (ctx, { userId, cursor }) => {
    // Re-read each batch, so a later rename always wins.
    const user = await ctx.db.get(userId)
    if (!user) return { skipped: 0 }
    const page = await ctx.db
      .query('articles')
      .withIndex('by_author', (q) => q.eq('authorId', userId))
      .paginate({ numItems: HANDLE_SYNC_BATCH, cursor })
    const copies = isCopyableLinkHandle(user.username)
      ? articleProfileCopies(user.username, user.name, user.avatar)
      : null
    let skipped = 0
    for (const article of page.page) {
      if (!copies) {
        const result = await syncReadingRoomArticle(
          ctx,
          article._id,
          article,
          'skip-upsert'
        )
        if (result === 'skipped' || article.authorUsername !== user.username)
          skipped++
        continue
      }
      if (
        article.authorUsername !== copies.authorUsername ||
        article.authorName !== copies.authorName ||
        article.authorAvatar !== copies.authorAvatar
      ) {
        await ctx.db.patch(article._id, copies)
      }
      const next = { ...article, ...copies }
      if (!next.published || !isArticleListingReady(next)) {
        await syncReadingRoomArticle(ctx, article._id, null)
        continue
      }

      const discovery = await ctx.db
        .query('readingRoomArticles')
        .withIndex('by_article', (q) => q.eq('articleId', article._id))
        .unique()
      if (
        !discovery ||
        discovery.authorId !== article.authorId ||
        discovery.authorUsername !== copies.authorUsername ||
        discovery.authorName !== copies.authorName
      ) {
        await syncReadingRoomArticle(ctx, article._id, next)
      }
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.handles.syncAuthorHandle, {
        userId,
        cursor: page.continueCursor,
      })
    }
    if (skipped > 0) console.info('handles.syncAuthorHandle', { skipped })
    return { skipped }
  },
})

/**
 * One-off after deploy: fill usernameLower for accounts created before it
 * existed. Run with dryRun first; collisions list handles that differ only by
 * letter case and need a manual decision.
 */
export const backfillUsernameLower = internalMutation({
  args: { dryRun: v.boolean() },
  returns: v.object({
    total: v.number(),
    toUpdate: v.number(),
    skipped: v.number(),
    collisions: v.array(v.array(v.string())),
  }),
  handler: async (ctx, { dryRun }) => {
    const users = await ctx.db.query('users').collect()
    const byKey = new Map<string, string[]>()
    let toUpdate = 0
    let skipped = 0
    for (const user of users) {
      const key = handleKey(user.username)
      if (!isStorableHandle(key)) {
        skipped += 1
        continue
      }
      byKey.set(key, [...(byKey.get(key) ?? []), user.username])
      if (user.usernameLower === key) continue
      toUpdate += 1
      if (!dryRun) await ctx.db.patch(user._id, { usernameLower: key })
    }
    return {
      total: users.length,
      toUpdate,
      skipped,
      collisions: [...byKey.values()].filter((names) => names.length > 1),
    }
  },
})
