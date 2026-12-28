/**
 * The mark of the minute's look (`convex/idleLook.ts`), by which something
 * else can tell that the look stopped.
 *
 * The look writes it at the end of its own transaction, so a look that fails
 * moves nothing. A mark that cannot be written stops no job: it stays where it
 * was, and is told like a look that stopped. The look never judges itself:
 * `GET /api/health` holds the time against the site's clock, and the hourly
 * production check asks for that from outside and tells the collaborators.
 *
 * Only the health answer reads the mark. An answer that a page keeps open
 * must not, or each mark would ask that page again.
 */
import type { MutationCtx, QueryCtx } from '../_generated/server'

/** How long a mark is left alone while nothing about it changes. */
export const LOOK_MARK_MS = 5 * 60_000

/** Called by a look that ran at `now`, with the jobs it could not ask. */
export async function markLook(
  ctx: MutationCtx,
  now: number,
  unasked: readonly string[]
): Promise<void> {
  const mark = await ctx.db.query('lookMarks').first()
  const before = mark?.failing ?? []
  const failing = unasked.map(
    (job) => before.find((f) => f.job === job) ?? { job, since: now }
  )
  const same =
    failing.length === before.length &&
    before.every(({ job }) => unasked.includes(job))
  if (mark && same && now - mark.lookedAt < LOOK_MARK_MS) return
  if (mark) await ctx.db.patch(mark._id, { lookedAt: now, failing })
  else await ctx.db.insert('lookMarks', { lookedAt: now, failing })
}

/**
 * Until when every timed job is known to have been asked for work (ms): the
 * last marked look, or the start of the oldest failure if a question has
 * failed since. Null before the first look.
 */
export async function lookedUntil(ctx: QueryCtx): Promise<number | null> {
  const mark = await ctx.db.query('lookMarks').first()
  if (!mark) return null
  return Math.min(mark.lookedAt, ...mark.failing.map((f) => f.since))
}
