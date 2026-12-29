/**
 * A reader follows a writer. The follow is the reader's own: only they can
 * set it or read it, and writers see nothing of it. Today's "New from …"
 * row reads it (`today.followedNew`). Nothing here moves money or writes a
 * count table; `set` writes or deletes one `follows` row.
 */
import { ConvexError, v } from 'convex/values'
import { getAuthUserId } from './lib/liveSession'
import { forAccountArg, requireForAccount } from './lib/forAccount'
import type { Id } from './_generated/dataModel'
import { mutation, query, type QueryCtx } from './_generated/server'

/** At most this many writers followed by one reader. */
export const FOLLOW_LIMIT = 200

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

function followOf(ctx: QueryCtx, readerId: Id<'users'>, writerId: Id<'users'>) {
  return ctx.db
    .query('follows')
    .withIndex('by_reader_writer', (q) =>
      q.eq('readerId', readerId).eq('writerId', writerId)
    )
    .first()
}

/**
 * Follows (`on: true`) or stops following (`on: false`) a writer. Both
 * ways are idempotent: a repeat writes nothing. A reader cannot follow
 * themselves, nor more than FOLLOW_LIMIT writers.
 */
export const set = mutation({
  args: {
    writerId: v.id('users'),
    on: v.boolean(),
    forAccount: forAccountArg,
  },
  returns: v.object({ following: v.boolean() }),
  handler: async (ctx, args) => {
    const readerId = await getAuthUserId(ctx)
    if (!readerId) refuse('NOT_SIGNED_IN', 'Sign in to follow a writer.')
    requireForAccount(readerId, args.forAccount)
    if (args.writerId === readerId)
      refuse('FOLLOW_SELF', 'You cannot follow yourself.')
    const existing = await followOf(ctx, readerId, args.writerId)
    if (!args.on) {
      if (existing) await ctx.db.delete(existing._id)
      return { following: false }
    }
    if (existing) return { following: true }
    if (!(await ctx.db.get(args.writerId)))
      refuse('WRITER_NOT_FOUND', 'This writer does not exist.')
    const held = await ctx.db
      .query('follows')
      .withIndex('by_reader_created', (q) => q.eq('readerId', readerId))
      .take(FOLLOW_LIMIT)
    if (held.length >= FOLLOW_LIMIT)
      refuse(
        'FOLLOW_LIMIT',
        `You can follow at most ${FOLLOW_LIMIT} writers. Stop following one first.`
      )
    await ctx.db.insert('follows', {
      readerId,
      writerId: args.writerId,
      createdAt: Date.now(),
    })
    return { following: true }
  },
})

/** Whether the signed-in caller follows the writer; false when signed out. */
export const state = query({
  args: { writerId: v.id('users') },
  returns: v.object({ following: v.boolean() }),
  handler: async (ctx, args) => {
    const readerId = await getAuthUserId(ctx)
    if (!readerId) return { following: false }
    return { following: !!(await followOf(ctx, readerId, args.writerId)) }
  },
})
