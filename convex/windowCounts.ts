/**
 * What an operator reads during a testnet window, in one call and with no
 * export (internal): `npx convex run windowCounts:read '{}'`. One optional
 * argument, `scheduled`, sets how many of the newest scheduled-job rows to
 * read (default `SCHEDULED_READ`, clamped to whole numbers from 0 to
 * `SCHEDULED_READ_MAX`).
 *
 * It returns counts, stages, statuses, booleans, readiness causes, function
 * names and stroop totals only: no address, key, id, amount of one row, or
 * argument of a scheduled job. Each count reads at most `LIMIT + 1` rows and
 * says when it stopped there. The whole read stays under `MAX_READS`
 * documents, well below a function's document-read limit (16,384), so it
 * answers on a busy day too. The scheduled-jobs table is read separately and
 * kept small: see `SCHEDULED_READ`.
 */
import { v } from 'convex/values'
import { internalQuery, type QueryCtx } from './_generated/server'
import { daySpent, utcDay } from './sponsorStore'

/** Rows read per index range, plus one to tell a capped count. */
export const LIMIT = 400
/**
 * The newest scheduled jobs read by default; older ones are not counted. When
 * the table holds as many rows as were read, `scheduled.complete` is false and
 * `scheduled.open` covers only the newest rows read. A system-table
 * read costs more than a document read: 2,000 rows took 16 to 17 s on a busy
 * backend and then timed out ("too many system operations"). The table has no
 * documented index by state, so the read stays short instead.
 */
export const SCHEDULED_READ = 100
/** The most scheduled jobs one read may ask for. */
export const SCHEDULED_READ_MAX = 200

/** A caller's `scheduled` as a whole number from 0 to `SCHEDULED_READ_MAX`. */
export function scheduledToRead(asked: number | undefined): number {
  if (asked === undefined || Number.isNaN(asked)) return SCHEDULED_READ
  return Math.min(SCHEDULED_READ_MAX, Math.max(0, Math.floor(asked)))
}

export const STAGES = [
  'pending',
  'deploying',
  'deployed',
  'failed',
  'conflict',
] as const
export const CALL_STATUSES = [
  'reserved',
  'prepared',
  'submitting',
  'pending',
  'sent',
  'failed',
] as const
export const GRANT_STATUSES = ['pending', 'sent', 'failed'] as const

/** The single rows read: two readiness rows and the two day rows. */
const SINGLE_ROWS = 4
/** The most documents one read touches. */
export const MAX_READS =
  (STAGES.length + CALL_STATUSES.length + GRANT_STATUSES.length) * (LIMIT + 1) +
  SCHEDULED_READ_MAX +
  SINGLE_ROWS

type Count = { count: number; capped: boolean }
const counted = (rows: unknown[]): Count => ({
  count: Math.min(rows.length, LIMIT),
  capped: rows.length > LIMIT,
})

async function readiness(ctx: QueryCtx, service: string) {
  const row = await ctx.db
    .query('signerReadiness')
    .withIndex('by_service', (q) => q.eq('service', service))
    .unique()
  return row
    ? {
        ready: row.ready,
        readyUntil: row.readyUntil,
        checkedAt: row.checkedAt,
        failed: row.failed,
        warnings: row.warnings,
      }
    : null
}

export const read = internalQuery({
  args: { scheduled: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = Date.now()
    const day = utcDay(now)

    const passkeyStages = {} as Record<(typeof STAGES)[number], Count>
    for (const stage of STAGES) {
      passkeyStages[stage] = counted(
        await ctx.db
          .query('passkeyCredentials')
          .withIndex('by_deploy_stage', (q) => q.eq('account.stage', stage))
          .take(LIMIT + 1)
      )
    }

    // Today's sponsored requests. A `prepared` row keeps that status after it
    // expires; only one still in time can be sent, so the two are apart.
    const calls = {} as Record<(typeof CALL_STATUSES)[number], Count>
    let preparedExpired = 0
    // What open requests may still cost, by the rule of the budget check
    // (`dayCommitted`): live prepared, submitting and pending rows. Taken
    // from the rows read here, so nothing is read twice; null when a range
    // was capped and the total would be short.
    let committed: bigint | null = BigInt(0)
    for (const status of CALL_STATUSES) {
      const rows = await ctx.db
        .query('sponsoredCalls')
        .withIndex('by_day_status', (q) =>
          q.eq('day', day).eq('status', status)
        )
        .take(LIMIT + 1)
      const kept =
        status === 'prepared' ? rows.filter((r) => r.expiresAt > now) : rows
      if (status === 'prepared') preparedExpired = rows.length - kept.length
      calls[status] = counted(kept)
      if (
        status === 'prepared' ||
        status === 'submitting' ||
        status === 'pending'
      ) {
        if (rows.length > LIMIT) committed = null
        else if (committed !== null)
          for (const r of kept) committed += BigInt(r.feeStroops)
      }
    }
    const { spent } = await daySpent(ctx, day)

    const grants = {} as Record<(typeof GRANT_STATUSES)[number], Count>
    for (const status of GRANT_STATUSES) {
      grants[status] = counted(
        await ctx.db
          .query('practiceGrants')
          .withIndex('by_day_status', (q) =>
            q.eq('day', day).eq('status', status)
          )
          .take(LIMIT + 1)
      )
    }
    const practiceDay = await ctx.db
      .query('practiceDays')
      .withIndex('by_day', (q) => q.eq('day', day))
      .unique()

    // Jobs waiting or running, by function name only.
    const toRead = scheduledToRead(args.scheduled)
    const jobs =
      toRead === 0
        ? []
        : await ctx.db.system
            .query('_scheduled_functions')
            .order('desc')
            .take(toRead)
    const scheduled: Record<string, number> = {}
    for (const job of jobs) {
      const kind = job.state.kind
      if (kind !== 'pending' && kind !== 'inProgress') continue
      const key = `${kind} ${job.name}`
      scheduled[key] = (scheduled[key] ?? 0) + 1
    }

    return {
      day,
      at: now,
      passkeyStages,
      sponsor: {
        calls,
        preparedExpired,
        spentStroops: spent.toString(),
        committedStroops: committed === null ? null : committed.toString(),
        readiness: await readiness(ctx, 'sponsor'),
      },
      practice: {
        grants,
        givenStroops: practiceDay?.givenStroops ?? '0',
        readiness: await readiness(ctx, 'practice'),
      },
      scheduled: {
        open: scheduled,
        read: jobs.length,
        complete: toRead > 0 && jobs.length < toRead,
      },
    }
  },
})
