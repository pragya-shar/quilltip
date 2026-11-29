/**
 * What an operator reads during a testnet window, in one call and with no
 * export (internal): `npx convex run windowCounts:read '{}'`.
 *
 * It returns counts, stages, statuses, booleans, readiness causes, function
 * names and stroop totals only: no address, key, id, amount of one row, or
 * argument of a scheduled job. Each count reads at most `LIMIT + 1` rows and
 * says when it stopped there.
 */
import { internalQuery, type QueryCtx } from './_generated/server'
import { dayCommitted, daySpent, utcDay } from './sponsorStore'

const LIMIT = 1000
/** The newest scheduled jobs read; older ones are not counted. */
const SCHEDULED_READ = 5000

const STAGES = [
  'pending',
  'deploying',
  'deployed',
  'failed',
  'conflict',
] as const
const CALL_STATUSES = [
  'reserved',
  'prepared',
  'submitting',
  'pending',
  'sent',
  'failed',
] as const
const GRANT_STATUSES = ['pending', 'sent', 'failed'] as const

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
  args: {},
  handler: async (ctx) => {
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
    for (const status of CALL_STATUSES) {
      const rows = await ctx.db
        .query('sponsoredCalls')
        .withIndex('by_day_status', (q) =>
          q.eq('day', day).eq('status', status)
        )
        .take(LIMIT + 1)
      if (status === 'prepared') {
        const live = rows.filter((r) => r.expiresAt > now)
        preparedExpired = rows.length - live.length
        calls[status] = counted(live)
      } else {
        calls[status] = counted(rows)
      }
    }
    const { spent } = await daySpent(ctx, day)
    const committed = await dayCommitted(ctx, day)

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
    const jobs = await ctx.db.system
      .query('_scheduled_functions')
      .order('desc')
      .take(SCHEDULED_READ)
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
        committedStroops: committed.toString(),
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
        complete: jobs.length < SCHEDULED_READ,
      },
    }
  },
})
