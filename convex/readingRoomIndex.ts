import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import {
  getReadingRoomIndexState,
  syncReadingRoomArticle,
} from './lib/readingRoomIndex'

export const backfill = internalMutation({
  args: {},
  returns: v.object({ complete: v.boolean(), skipped: v.number() }),
  handler: async (ctx) => {
    const state = await getReadingRoomIndexState(ctx)
    if (state?.complete) return { complete: true, skipped: 0 }

    const batch = await ctx.db
      .query('articles')
      .withIndex('by_published', (q) => q.eq('published', true))
      .paginate({
        cursor: state?.cursor ?? null,
        numItems: 8,
        maximumBytesRead: 3 * 1024 * 1024,
      })
    let skipped = 0
    for (const article of batch.page) {
      const result = await syncReadingRoomArticle(
        ctx,
        article._id,
        article,
        'skip-oversized'
      )
      if (result === 'skipped') skipped++
    }
    const next = {
      cursor: batch.isDone ? null : batch.continueCursor,
      complete: batch.isDone,
    }
    if (state) await ctx.db.patch(state._id, next)
    else await ctx.db.insert('readingRoomIndexState', { version: 1, ...next })
    if (!batch.isDone)
      await ctx.scheduler.runAfter(0, internal.readingRoomIndex.backfill, {})
    if (skipped > 0) console.info('readingRoomIndex.backfill', { skipped })
    return { complete: batch.isDone, skipped }
  },
})

/**
 * Starts the index again from the first article: the state row goes back
 * to incomplete with no cursor, and `backfill` is scheduled. One call, for
 * a deploy that changes what the index stores. Until `backfill` finishes,
 * readers of the index see it as incomplete.
 */
export const restartBackfill = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const state = await getReadingRoomIndexState(ctx)
    const next = { cursor: null, complete: false }
    if (state) await ctx.db.patch(state._id, next)
    else await ctx.db.insert('readingRoomIndexState', { version: 1, ...next })
    await ctx.scheduler.runAfter(0, internal.readingRoomIndex.backfill, {})
    return null
  },
})
