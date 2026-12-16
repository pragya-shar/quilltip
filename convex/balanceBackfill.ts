/**
 * Backfill of the running money figures (`lib/chain/balanceFigures.ts`):
 * recounts every reader's reserved cents and every writer's figures from
 * their receipts (`lib/chain/balanceRecount.ts`), then rebuilds the
 * writer's collected bookkeeping from the settled totals. One reader's
 * account or one writer per scheduled mutation, and at most `RECOUNT_PAGE`
 * receipts read in one: a reader or writer with more is recounted a page of
 * receipts per mutation. Live traffic during the run is safe, and running
 * it again writes the same values.
 *
 *   npx convex run balanceBackfill:start
 *
 * It credits receipts settled before the figures existed and repairs a row
 * where an earlier, incremental backfill held collects as "ahead" of settled
 * money it had not credited.
 *
 * With more than one balance contract, it leaves a row whose settled cents
 * are not split by token yet (`needs_rebuild`), because only the rebuild of
 * the lifetime totals (`earningsTotalsBackfill`) can split them. The run ends
 * with one log line, `EARNINGS_RECOUNT_NEEDS_REBUILD`: the number of such
 * writers, 0 when there is none, and the first of them. Rebuild the lifetime
 * totals, then run this again. The line is a diagnostic: 0 does not prove
 * that the cents of every row are split right.
 *
 * With no balance contract of the deployment's own, `start` and every
 * scheduled step answer `NO_PRIMARY_TOKEN` and write nothing. A run in
 * progress when the contract is unset ends at its next step, with one log
 * line, `EARNINGS_RECOUNT_STOPPED`: start it again once the setting is back.
 */
import { v, type Infer } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from './_generated/server'
import { holdsSeveralTokens, primaryToken } from './lib/chain/tokens'
import { otherTokenUnits } from './lib/lifetimeEarnings'
import {
  recountCollected,
  recountReader,
  recountWriter,
  resyncReaderPage,
  resyncWriterPage,
} from './lib/chain/balanceRecount'

const cursor = v.union(v.string(), v.null())
/** Where the outer walk resumes: its cursor, or null once it is done. */
const next = v.object({ cursor, done: v.boolean() })
type Next = { cursor: string | null; done: boolean }
/** The writers left for the lifetime totals' rebuild, so far in this run. */
const left = v.object({ count: v.number(), users: v.array(v.id('users')) })
type Left = Infer<typeof left>
/** Writers the log line names, at most. */
const LEFT_NAMED = 50
/** Rows of each kind `otherTokenRows` names, at most. */
const ROWS_NAMED = 20

/**
 * How many earnings rows name a token other than the primary one in the units
 * of balance tips: `withUnits` with units of it, `withZeroOnly` with its key
 * at zero alone, and the ids of the first rows of each. Read only. It reads
 * every row in one transaction, so past the read limit it fails and never
 * counts short.
 *
 * It is a check once: both numbers must be 0 before `BALANCE_CONTRACTS` is
 * first set on a deployment (`docs/operations/chain-runbook.md`). After that
 * a number above 0 is normal: a claim ahead of its settlement, a pending tip
 * or a payment worth no cents gives a row units of a second token and no
 * cents of it. What holds then is that cents of a second token and the part
 * that names them move in the same mutation.
 *
 *   npx convex run balanceBackfill:otherTokenRows
 */
export const otherTokenRows = internalQuery({
  args: {},
  returns: v.union(
    v.object({
      withUnits: v.number(),
      withZeroOnly: v.number(),
      withUnitsRows: v.array(v.id('authorEarnings')),
      withZeroOnlyRows: v.array(v.id('authorEarnings')),
    }),
    // No balance contract of its own: no token to compare with.
    v.literal('NO_PRIMARY_TOKEN')
  ),
  handler: async (ctx) => {
    const primary = primaryToken()
    if (primary === null) return 'NO_PRIMARY_TOKEN' as const
    const count = { units: 0, zeros: 0 }
    const rows = {
      units: [] as Id<'authorEarnings'>[],
      zeros: [] as Id<'authorEarnings'>[],
    }
    for await (const row of ctx.db.query('authorEarnings')) {
      const kind = otherTokenUnits(row, primary)
      if (kind === 'none') continue
      count[kind] += 1
      if (rows[kind].length < ROWS_NAMED) rows[kind].push(row._id)
    }
    return {
      withUnits: count.units,
      withZeroOnly: count.zeros,
      withUnitsRows: rows.units,
      withZeroOnlyRows: rows.zeros,
    }
  },
})

/**
 * Whether a scheduled step must end the run, because the deployment has no
 * balance contract of its own any more; says so in the log.
 */
function recountStopped(): boolean {
  if (primaryToken() !== null) return false
  console.info(JSON.stringify({ code: 'EARNINGS_RECOUNT_STOPPED' }))
  return true
}

export const start = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (primaryToken() === null) return 'NO_PRIMARY_TOKEN' as const
    await ctx.scheduler.runAfter(0, internal.balanceBackfill.readers, {
      cursor: null,
    })
    return null
  },
})

async function afterReader(ctx: MutationCtx, after: Next) {
  await ctx.scheduler.runAfter(
    0,
    after.done
      ? internal.balanceBackfill.writers
      : internal.balanceBackfill.readers,
    { cursor: after.done ? null : after.cursor }
  )
}

async function afterWriter(ctx: MutationCtx, after: Next, rebuild?: Left) {
  if (!after.done)
    await ctx.scheduler.runAfter(0, internal.balanceBackfill.writers, {
      cursor: after.cursor,
      ...(rebuild ? { rebuild } : {}),
    })
  else if (rebuild || holdsSeveralTokens())
    console.info(
      JSON.stringify({
        code: 'EARNINGS_RECOUNT_NEEDS_REBUILD',
        ...(rebuild ?? { count: 0, users: [] }),
      })
    )
}

function addLeft(before: Left | undefined, user: Id<'users'>): Left {
  const { count, users } = before ?? { count: 0, users: [] }
  return {
    count: count + 1,
    users: users.length < LEFT_NAMED ? [...users, user] : users,
  }
}

/** One reader's account, then the next; then the writers. */
export const readers = internalMutation({
  args: { cursor },
  handler: async (ctx, args) => {
    if (recountStopped()) return 'NO_PRIMARY_TOKEN' as const
    const page = await ctx.db
      .query('tabAccounts')
      .paginate({ cursor: args.cursor, numItems: 1 })
    const after = { cursor: page.continueCursor, done: page.isDone }
    const account = page.page[0]
    if (account && (await recountReader(ctx, account, Date.now())) === 'paged')
      await ctx.scheduler.runAfter(0, internal.balanceBackfill.readerPages, {
        accountId: account._id,
        receipts: null,
        after,
      })
    else await afterReader(ctx, after)
    return { account: account?._id ?? null, isDone: page.isDone }
  },
})

/** One page of a reader's receipts, for a reader with many. */
export const readerPages = internalMutation({
  args: { accountId: v.id('tabAccounts'), receipts: cursor, after: next },
  handler: async (ctx, args) => {
    if (recountStopped()) return 'NO_PRIMARY_TOKEN' as const
    const page = await resyncReaderPage(
      ctx,
      args.accountId as Id<'tabAccounts'>,
      args.receipts,
      Date.now()
    )
    if (page.isDone) await afterReader(ctx, args.after)
    else
      await ctx.scheduler.runAfter(0, internal.balanceBackfill.readerPages, {
        ...args,
        receipts: page.cursor,
      })
  },
})

/** One user; with receipts as a writer, recounted. Then the next. */
export const writers = internalMutation({
  args: { cursor, rebuild: v.optional(left) },
  handler: async (ctx, args) => {
    if (recountStopped()) return 'NO_PRIMARY_TOKEN' as const
    const page = await ctx.db
      .query('users')
      .paginate({ cursor: args.cursor, numItems: 1 })
    const after = { cursor: page.continueCursor, done: page.isDone }
    const user = page.page[0]
    const outcome = user
      ? await recountWriter(ctx, user._id, Date.now())
      : 'none'
    const rebuild =
      user && outcome === 'needs_rebuild'
        ? addLeft(args.rebuild, user._id)
        : args.rebuild
    if (user && outcome === 'paged')
      await ctx.scheduler.runAfter(0, internal.balanceBackfill.writerPages, {
        userId: user._id,
        receipts: null,
        after,
        ...(rebuild ? { rebuild } : {}),
      })
    else await afterWriter(ctx, after, rebuild)
    return {
      writer: outcome === 'none' ? null : user!._id,
      outcome,
      ...(rebuild ? { rebuild } : {}),
    }
  },
})

/** One page of a writer's receipts, for a writer with many; then collected. */
export const writerPages = internalMutation({
  args: {
    userId: v.id('users'),
    receipts: cursor,
    after: next,
    rebuild: v.optional(left),
  },
  handler: async (ctx, args) => {
    if (recountStopped()) return 'NO_PRIMARY_TOKEN' as const
    const now = Date.now()
    const page = await resyncWriterPage(ctx, args.userId, args.receipts, now)
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.balanceBackfill.writerPages, {
        ...args,
        receipts: page.cursor,
      })
      return
    }
    const outcome = await recountCollected(ctx, args.userId, now)
    await afterWriter(
      ctx,
      args.after,
      outcome === 'needs_rebuild'
        ? addLeft(args.rebuild, args.userId)
        : args.rebuild
    )
  },
})
