/**
 * What the practice treasury committed: per UTC day (`practiceDays`) and in
 * all (`practiceTotals`, one row). Pending and sent grants count; a failed
 * grant gives its amount back.
 */
import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

export async function dayRow(ctx: QueryCtx, day: string) {
  return ctx.db
    .query('practiceDays')
    .withIndex('by_day', (q) => q.eq('day', day))
    .unique()
}

export async function totalRow(ctx: QueryCtx) {
  return ctx.db
    .query('practiceTotals')
    .withIndex('by_scope', (q) => q.eq('scope', 'all'))
    .unique()
}

/**
 * Whether a grant counts as given, in the caps, the budgets and the totals:
 * every grant that did not fail, and a grant an operator closed with an
 * unknown outcome (`practiceStore.closeStuckGrant`), which counts as landed.
 */
export function countsAsGiven(g: {
  status: string
  closedUnknownAt?: number
}): boolean {
  return g.status !== 'failed' || g.closedUnknownAt !== undefined
}

/** The total so far, read only: the row, or the sum it would be seeded with. */
export async function currentTotal(ctx: QueryCtx): Promise<bigint> {
  const row = await totalRow(ctx)
  if (row) return BigInt(row.givenStroops)
  return (await ctx.db.query('practiceGrants').collect())
    .filter(countsAsGiven)
    .reduce((n, g) => n + BigInt(g.amount), BigInt(0))
}

/**
 * The total so far. Its first use seeds it from every grant that did not
 * fail, so grants recorded before the total existed count too.
 */
export async function ensureTotal(ctx: MutationCtx): Promise<bigint> {
  const row = await totalRow(ctx)
  if (row) return BigInt(row.givenStroops)
  const seeded = await currentTotal(ctx)
  await ctx.db.insert('practiceTotals', {
    scope: 'all',
    givenStroops: seeded.toString(),
  })
  return seeded
}

/**
 * Adds `delta` to the day's and the total's commitment. Call it before a
 * grant row changes status, so a first seeding counts the row as it was.
 */
export async function addGiven(ctx: MutationCtx, day: string, delta: bigint) {
  const clamp = (n: bigint) => (n < BigInt(0) ? BigInt(0) : n).toString()
  const row = await dayRow(ctx, day)
  const givenStroops = clamp(
    (row ? BigInt(row.givenStroops) : BigInt(0)) + delta
  )
  if (row) await ctx.db.patch(row._id, { givenStroops })
  else await ctx.db.insert('practiceDays', { day, givenStroops })
  const all = clamp((await ensureTotal(ctx)) + delta)
  const total = (await totalRow(ctx))!
  await ctx.db.patch(total._id, { givenStroops: all })
}

/**
 * Adds a confirmed grant's cents to the reader's practice money, once per
 * grant: when it is finished, or when a grant closed as failed is found to
 * have landed.
 */
export async function addGrantedCents(
  ctx: MutationCtx,
  userId: Id<'users'>,
  cents: number,
  now: number
) {
  const row = await ctx.db
    .query('practiceCents')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique()
  if (row) {
    await ctx.db.patch(row._id, {
      grantedCents: row.grantedCents + cents,
      updatedAt: now,
    })
  } else {
    await ctx.db.insert('practiceCents', {
      userId,
      grantedCents: cents,
      spentCents: 0,
      updatedAt: now,
    })
  }
}
