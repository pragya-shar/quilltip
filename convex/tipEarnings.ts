import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import {
  SYNC_SOURCES,
  paidShares,
  syncV2TipEarningsBatch,
} from './lib/v2Earnings'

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

/** The most rows an operator's count reads of each kind: of the list, of
 * `authorEarnings`, of paid tips and of stored events. */
export const UNLISTED_ROW_LIMIT = 2_000

/** Ends a count that cannot read everything: a part of an answer would look
 * like the whole one. */
function countLimits(ctx: QueryCtx) {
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
  return { budget, within }
}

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
 * It counts how many, never how much: two shares that are wrong by the same
 * amount leave every number as it is.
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
    const { budget, within } = countLimits(ctx)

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

type ListedShare = { userId: Id<'users'>; share: bigint }

/**
 * Whether the list holds what the contract paid for a tip. `false` is proved,
 * also when another writer of the tip cannot be compared. Null: nothing proves
 * a difference, and something cannot be told.
 */
function listedAsPaid(
  listed: ListedShare[],
  tip: { net: bigint; writers: number | undefined },
  paid: Awaited<ReturnType<typeof paidShares>>
): boolean | null {
  // More rows than writers paid, or more money: whoever they are today.
  const sum = listed.reduce((total, { share }) => total + share, BigInt(0))
  if (sum > tip.net) return false
  if (tip.writers !== undefined && listed.length > tip.writers) return false
  // No row at all says nothing, also when nobody proves the wallets today.
  if (!paid || listed.length === 0) return null

  const shares = [...paid.shares]
  const unlisted = new Map(paid.ofAccount)
  let told = true
  for (const { userId, share } of listed) {
    // A share that nobody was paid.
    const at = shares.indexOf(share)
    if (at < 0) return false
    shares.splice(at, 1)
    // Two shares that were swapped have the same amounts.
    const own = unlisted.get(userId)
    if (own === undefined) told = false
    else if (own !== share) return false
    unlisted.delete(userId)
  }
  return told && unlisted.size === 0 ? true : null
}

/**
 * For an operator (internal, counts only): how the direct tips of this epoch
 * were divided. Before `lib/chain/tipSplit.ts` they were credited with the
 * split of the moment of the credit, which can differ from the one they were
 * paid with.
 *
 * - `paid`: stored `tipped` events, tips made outside the app included.
 * - `withCoAuthors`: of those, with more than one recipient.
 * - `credited`: of those with co-authors, whose tip is in the earnings.
 * - `splitUnknown`: paid tips that credited nobody, because the stored events
 *   do not say how they were divided. Nothing credits them later.
 * - `dividedOtherwise`: credited tips, also those that paid the author alone,
 *   whose rows in the writers' lists are proved not to be what the contract
 *   paid.
 * - `notCompared`: credited tips with no such proof, where something cannot be
 *   told: the events do not say the split, a writer has no row, or a writer
 *   with a row proves no wallet today that the tip paid. A writer who proved
 *   the wallet after the credit has no row, and that is right. A co-author who
 *   was replaced by another with the same share is here too, and is not.
 * - `waiting`: paid tips of every epoch that the sync has not handled yet. At
 *   zero it has nothing to credit.
 *
 * It throws, with no count, past the limits of `unlistedTipsCount`.
 */
export const sharedTipsCount = internalQuery({
  args: {},
  returns: v.object({
    paid: v.number(),
    withCoAuthors: v.number(),
    credited: v.number(),
    splitUnknown: v.number(),
    dividedOtherwise: v.number(),
    notCompared: v.number(),
    waiting: v.number(),
  }),
  handler: async (ctx) => {
    const { chainEpoch } = readChainEnv()
    const { budget, within } = countLimits(ctx)
    const counts = {
      paid: 0,
      withCoAuthors: 0,
      credited: 0,
      splitUnknown: 0,
      dividedOtherwise: 0,
      notCompared: 0,
      waiting: 0,
    }

    let events = 0
    const writersPaid = new Map<string, number>()
    for await (const event of ctx.db
      .query('chainEvents')
      .withIndex('by_type_ledger', (q) => q.eq('type', 'tipped'))) {
      await within(++events)
      if (event.chainEpoch !== chainEpoch) continue
      counts.paid++
      // The author alone is a count of 0. With no count, how many is unknown.
      const recipients: unknown = event.data?.split_count
      if (typeof recipients === 'number')
        writersPaid.set(
          `${event.txHash} ${event.clientRef}`,
          Math.max(1, recipients)
        )
      if (!(event.data?.split_count > 0)) continue
      counts.withCoAuthors++
      for (const table of ['tips', 'highlightTips'] as const) {
        const tip = await ctx.db
          .query(table)
          .withIndex('by_client_ref', (q) => q.eq('clientRef', event.clientRef))
          .first()
        if (
          tip?.stellarTxId === event.txHash &&
          tip.earningsAppliedAt !== undefined &&
          tip.earningsSkipReason === undefined
        )
          counts.credited++
      }
    }
    await budget()

    let rows = 0
    const listed = new Map<string, ListedShare[]>()
    for await (const { tipId, userId, shareBaseUnits } of ctx.db.query(
      'directTipCredits'
    )) {
      await within(++rows)
      const row = { userId, share: BigInt(shareBaseUnits) }
      listed.set(tipId, [...(listed.get(tipId) ?? []), row])
    }
    await budget()

    const accounts = new Map<string, Id<'users'> | null>()
    let tips = 0
    for (const { table, paidStatus } of SYNC_SOURCES)
      for await (const tip of ctx.db
        .query(table)
        .withIndex('by_version_status_earnings', (q) =>
          q.eq('contractVersion', 'v2').eq('status', paidStatus)
        )) {
        await within(++tips)
        // The sync's own question: it has no epoch in it.
        if (tip.earningsAppliedAt === undefined) {
          counts.waiting++
          continue
        }
        if (tip.chainEpoch !== chainEpoch) continue
        if (tip.earningsSkipReason === 'split_unknown') counts.splitUnknown++
        if (tip.earningsSkipReason !== undefined) continue
        const same = listedAsPaid(
          listed.get(tip._id) ?? [],
          {
            net: BigInt(tip.netBaseUnits ?? 0),
            writers: writersPaid.get(`${tip.stellarTxId} ${tip.clientRef}`),
          },
          await paidShares(ctx, tip, accounts)
        )
        if (same === false) counts.dividedOtherwise++
        if (same === null) counts.notCompared++
        // It read events to know the split, and they can be long.
        if (tip.onChainSplitCount !== 0) await budget()
      }
    await budget()
    return counts
  },
})
