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

// Default fee budget: 50 signed grants per day. Bound the read even on
// days with many unsigned failures or credits that cost nothing to send.
export const REFILL_DAY_ROWS = 1000

/** All readers' refills together may use a quarter of the UTC day's
 * principal. Include open reservations and unknown closes. Never authorize
 * from a partial sum. This indexed read and the insert share a mutation. */
export async function refillBudgetAllows(
  ctx: QueryCtx,
  day: string,
  amount: bigint,
  budget: bigint
): Promise<boolean> {
  const rows = await ctx.db
    .query('practiceGrants')
    .withIndex('by_day_status', (q) => q.eq('day', day))
    .take(REFILL_DAY_ROWS + 1)
  if (rows.length > REFILL_DAY_ROWS) return false
  let used = amount
  for (const g of rows) {
    if (g.kind === 'gift' && countsAsGiven(g)) used += BigInt(g.amount)
  }
  return used <= budget / BigInt(4)
}

/**
 * A first grant that opened the reader's practice money: sent, or closed as
 * unknown and then proven by the Tab (`startProvenAt`). A first grant closed
 * as unknown and not proven does not: its reader may try the first grant
 * again, and the Tab decides.
 */
export function openedPractice(g: {
  kind: string
  status: string
  closedUnknownAt?: number
  startProvenAt?: number
}): boolean {
  return (
    g.kind === 'session' &&
    (g.status === 'sent' ||
      (g.closedUnknownAt !== undefined && g.startProvenAt !== undefined))
  )
}

/**
 * A first grant closed as unknown and not proven: still failed (a late
 * event that reopens it as sent ends this), with no `startProvenAt`.
 */
export function unprovenClosedFirst(g: {
  kind: string
  status: string
  closedUnknownAt?: number
  startProvenAt?: number
}): boolean {
  return (
    g.kind === 'session' &&
    g.status === 'failed' &&
    g.closedUnknownAt !== undefined &&
    g.startProvenAt === undefined
  )
}

/**
 * A first grant that blocks a new one: any first grant that counts as
 * given (a sent one always), except one closed as unknown and not proven.
 */
export function blocksFirstGrant(g: {
  kind: string
  status: string
  closedUnknownAt?: number
  startProvenAt?: number
}): boolean {
  return g.kind === 'session' && countsAsGiven(g) && !unprovenClosedFirst(g)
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
export async function addGiven(
  ctx: MutationCtx,
  day: string,
  delta: bigint,
  /** For a saved first tip: also its part of the day (`savedStroops`). */
  forSaved = false
) {
  const clamp = (n: bigint) => (n < BigInt(0) ? BigInt(0) : n).toString()
  const row = await dayRow(ctx, day)
  const given = {
    givenStroops: clamp((row ? BigInt(row.givenStroops) : BigInt(0)) + delta),
    ...(forSaved
      ? { savedStroops: clamp(BigInt(row?.savedStroops ?? '0') + delta) }
      : {}),
  }
  if (row) await ctx.db.patch(row._id, given)
  else await ctx.db.insert('practiceDays', { day, ...given })
  const all = clamp((await ensureTotal(ctx)) + delta)
  const total = (await totalRow(ctx))!
  await ctx.db.patch(total._id, { givenStroops: all })
}

/**
 * Grant fees committed on `day`, in stroops: by every grant, and by later
 * grants (`gift` and `key`) alone, which `feeBudgetAllows` holds to half.
 */
export async function dayFees(
  ctx: QueryCtx,
  day: string
): Promise<{ committed: bigint; laterCommitted: bigint }> {
  const row = await dayRow(ctx, day)
  return {
    committed: BigInt(row?.feeStroops ?? '0'),
    laterCommitted: BigInt(row?.laterFeeStroops ?? '0'),
  }
}

/**
 * Adds `delta` (negative to release) to the grant fees committed on `day`,
 * and to the later grants' share unless the grant is a first grant; never
 * below zero.
 */
export async function addDayFees(
  ctx: MutationCtx,
  day: string,
  delta: bigint,
  kind: string,
  /** For a saved first tip: also its part of the day (`savedFeeStroops`). */
  forSaved = false
) {
  const row = await dayRow(ctx, day)
  const add = (was: string | undefined) => {
    const next = BigInt(was ?? '0') + delta
    return (next < BigInt(0) ? BigInt(0) : next).toString()
  }
  const fees = {
    feeStroops: add(row?.feeStroops),
    ...(kind !== 'session'
      ? { laterFeeStroops: add(row?.laterFeeStroops) }
      : {}),
    ...(forSaved ? { savedFeeStroops: add(row?.savedFeeStroops) } : {}),
  }
  if (row) await ctx.db.patch(row._id, fees)
  else await ctx.db.insert('practiceDays', { day, givenStroops: '0', ...fees })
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
