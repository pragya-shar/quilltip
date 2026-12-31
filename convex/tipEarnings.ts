import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalMutation, internalQuery } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { SYNC_SOURCES, syncV2TipEarningsBatch } from './lib/v2Earnings'

/**
 * Credits v2 direct and batch tips that became `CONFIRMED` or `MISMATCH` to
 * `authorEarnings` (docs/architecture/v2/06-app-integration.md, section 6.2).
 * Runs from a cron and reschedules itself while full pages remain. Each row
 * is credited once (`earningsAppliedAt`).
 */
export const syncV2TipEarnings = internalMutation({
  args: {},
  returns: v.object({ credited: v.number(), more: v.boolean() }),
  handler: async (ctx) => {
    const result = await syncV2TipEarningsBatch(ctx, Date.now())
    if (result.more) {
      await ctx.scheduler.runAfter(
        0,
        internal.tipEarnings.syncV2TipEarnings,
        {}
      )
    }
    return result
  },
})

/** The most rows `unlistedTipsCount` reads: of the list, of `authorEarnings`
 * and of credited tips each. */
export const UNLISTED_ROW_LIMIT = 2_000

/**
 * For an operator (internal, counts only): direct tips that a writer's
 * earnings count and their list (`activity.mineDirect`) does not hold. A tip
 * credited while `WALLET_TIPS_ENABLED` was off once got no row, nor did one
 * from before the list existed.
 *
 * - `writers`, `counted`: accounts with direct tips in their earnings, and
 *   those tips, once for each writer who got a share.
 * - `listed`: the rows of the list.
 * - `writersShort`, `missing`: accounts with fewer rows than counted tips, and
 *   how many fewer in all.
 * - `writersOver`: accounts with more rows than counted tips. Unless it is
 *   zero, the other numbers prove nothing.
 * - `tipsWithoutRow`: credited tips of this epoch with no row at all. The list
 *   shows this epoch only. A tip that paid no account counts here too.
 *
 * It throws, with no count, when there are more rows than its limit or past
 * 7 MiB read: a part of an answer would look like the whole one.
 */
export const unlistedTipsCount = internalQuery({
  args: {},
  returns: v.object({
    writers: v.number(),
    counted: v.number(),
    listed: v.number(),
    writersShort: v.number(),
    missing: v.number(),
    writersOver: v.number(),
    tipsWithoutRow: v.number(),
  }),
  handler: async (ctx) => {
    const { chainEpoch } = readChainEnv()
    const counts = {
      writers: 0,
      counted: 0,
      listed: 0,
      writersShort: 0,
      missing: 0,
      writersOver: 0,
      tipsWithoutRow: 0,
    }
    const incomplete = () => new Error('Incomplete tip count. No count.')
    /** After each table too: its last rows can be fewer than 32, and long. */
    const budget = async () => {
      const { bytesRead } = await ctx.meta.getTransactionMetrics()
      if (bytesRead.used > 7 * 1024 * 1024) throw incomplete()
    }
    const within = async (rows: number) => {
      if (rows > UNLISTED_ROW_LIMIT) throw incomplete()
      if (rows % 32 === 0) await budget()
    }

    const rowsOf = new Map<Id<'users'>, number>()
    const listed = new Set<string>()
    for await (const { userId, tipId } of ctx.db.query('directTipCredits')) {
      await within(++counts.listed)
      rowsOf.set(userId, (rowsOf.get(userId) ?? 0) + 1)
      listed.add(tipId)
    }
    await budget()

    let accounts = 0
    for await (const row of ctx.db.query('authorEarnings')) {
      await within(++accounts)
      const counted = row.v2TipCount ?? 0
      const rows = rowsOf.get(row.userId) ?? 0
      rowsOf.delete(row.userId)
      if (counted > 0) counts.writers++
      counts.counted += counted
      if (rows < counted) {
        counts.writersShort++
        counts.missing += counted - rows
      }
      if (rows > counted) counts.writersOver++
    }
    // Rows of an account with no earnings at all.
    counts.writersOver += rowsOf.size
    await budget()

    let tips = 0
    for (const { table, paidStatus } of SYNC_SOURCES)
      for await (const tip of ctx.db
        .query(table)
        .withIndex('by_version_status_earnings', (q) =>
          q
            .eq('contractVersion', 'v2')
            .eq('status', paidStatus)
            .gt('earningsAppliedAt', 0)
        )) {
        await within(++tips)
        if (
          tip.chainEpoch === chainEpoch &&
          tip.earningsSkipReason === undefined &&
          !listed.has(tip._id)
        )
          counts.tipsWithoutRow++
      }
    await budget()
    return counts
  },
})
