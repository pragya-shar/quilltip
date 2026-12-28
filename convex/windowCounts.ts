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
 *
 * `windowCounts:otherContracts` is a second read, for the time between a
 * deploy and the first settler run after it.
 * `windowCounts:tabHistory` counts retained rows separately from daily traffic.
 * `windowCounts:passkeyRows` says if any user has more than one passkey row.
 * `windowCounts:funding` and `windowCounts:tips` count what makes the health
 * answer's `needsAttention` true; `windowCounts:read` also carries `backup`
 * (the `PASSKEY_BACKUP` switch state with count only, plus unanswered backup
 * passkey alerts and fresh fee refusals).
 */
import { fundingCounts } from './lib/sponsor/fundingQueue'
import { tipAlerts } from './lib/chain/tipAlerts'
import {
  BACKUP_ALERT_MAX_READS,
  backupAlertSummary,
} from './lib/passkey/backupAlerts'
import { ConvexError, v } from 'convex/values'
import { internalQuery, type QueryCtx } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { contractOfSettlement } from './lib/chain/tabLedger'
import {
  activeFunding,
  carriedFee,
  committedFee,
  daySpent,
  FUNDING_SLOTS,
  utcDay,
} from './sponsorStore'

// Includes fee-only work and parked rows. No account or request identifiers.
export const funding = internalQuery({ args: {}, handler: fundingCounts })

/**
 * The pairs with an unpaid tip, and those of them that need a person
 * (`TipAlerts`). With `complete: false` each count is a lower bound. The
 * settler's log lines name the pairs.
 */
export const tips = internalQuery({ args: {}, handler: tipAlerts })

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
  SINGLE_ROWS +
  BACKUP_ALERT_MAX_READS

type Count = { count: number; capped: boolean }
const counted = (rows: unknown[]): Count => ({
  count: Math.min(rows.length, LIMIT),
  capped: rows.length > LIMIT,
})

const countResult = v.object({ count: v.number(), capped: v.boolean() })

/**
 * Count each table separately across accounts and epochs, including expired
 * and finished rows. Never add the four counts together.
 * - tabSessionKeys counts keys, including unused and revoked keys.
 * - tabVouchers counts account, key and writer combinations, not tips.
 * - firstTipHolds counts holds, including ones that never led to payment.
 * - tabWithdrawals counts writers' collect requests, including those that
 *   sent nothing. This is neither reader withdrawals nor a legacy table.
 * A capped result means strictly more than LIMIT rows.
 * Keep these four bounded reads out of the routine readiness check.
 */
export const tabHistory = internalQuery({
  args: {},
  returns: v.object({
    tabSessionKeys: countResult,
    tabVouchers: countResult,
    firstTipHolds: countResult,
    tabWithdrawals: countResult,
  }),
  handler: async (ctx) => ({
    tabSessionKeys: counted(
      await ctx.db.query('tabSessionKeys').take(LIMIT + 1)
    ),
    tabVouchers: counted(await ctx.db.query('tabVouchers').take(LIMIT + 1)),
    firstTipHolds: counted(await ctx.db.query('firstTipHolds').take(LIMIT + 1)),
    tabWithdrawals: counted(
      await ctx.db.query('tabWithdrawals').take(LIMIT + 1)
    ),
  }),
})

/**
 * The passkey rows, and the users with more than one of them. Read it before
 * a release that expects one row for each user. `usersWithSeveral` is null
 * when there are more than `LIMIT` rows: a number it returns is never too low.
 */
export const passkeyRows = internalQuery({
  args: {},
  returns: v.object({
    rows: countResult,
    usersWithSeveral: v.union(v.number(), v.null()),
  }),
  handler: async (ctx) => {
    const found = await ctx.db.query('passkeyCredentials').take(LIMIT + 1)
    const rows = counted(found)
    const once = new Set<string>()
    const several = new Set<string>()
    for (const { userId } of found)
      if (once.has(userId)) several.add(userId)
      else once.add(userId)
    return { rows, usersWithSeveral: rows.capped ? null : several.size }
  },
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
    // Spend only unused range capacity on older commitments. Even on a
    // saturated day the existing document bound remains unchanged.
    let spare = 0
    for (const stage of STAGES) {
      passkeyStages[stage] = counted(
        await ctx.db
          .query('passkeyCredentials')
          .withIndex('by_deploy_stage', (q) => q.eq('account.stage', stage))
          .take(LIMIT + 1)
      )
      if (!passkeyStages[stage].capped)
        spare += LIMIT + 1 - passkeyStages[stage].count
    }

    // Today's sponsored requests. A `prepared` row keeps that status after it
    // expires; only one still in time can be sent, so the two are apart.
    const calls = {} as Record<(typeof CALL_STATUSES)[number], Count>
    let preparedExpired = 0
    // Today's maximum includes terminal unprovable fees on their original
    // day and open commitments from prior days. Share the budget predicates
    // and report null whenever the coverage is incomplete.
    let unprovableFees: number | null = 0
    let committed: bigint | null = BigInt(0)
    for (const status of CALL_STATUSES) {
      const rows = await ctx.db
        .query('sponsoredCalls')
        .withIndex('by_day_status', (q) =>
          q.eq('day', day).eq('status', status)
        )
        .take(LIMIT + 1)
      spare += LIMIT + 1 - rows.length
      const kept =
        status === 'prepared' ? rows.filter((r) => r.expiresAt > now) : rows
      if (status === 'prepared') preparedExpired = rows.length - kept.length
      calls[status] = counted(kept)
      if (status === 'pending')
        unprovableFees =
          rows.length > LIMIT
            ? null
            : rows.filter((r) => r.funding?.feeState === 'unprovable').length
      if (
        status === 'prepared' ||
        status === 'submitting' ||
        status === 'pending'
      ) {
        if (rows.length > LIMIT) committed = null
        else if (committed !== null)
          for (const r of kept) committed += committedFee(r, now)
      }
    }
    if (committed !== null) {
      const limit = Math.min(spare, FUNDING_SLOTS + 1)
      const active = limit > 0 ? await activeFunding(ctx, now).take(limit) : []
      if (active.length === limit) committed = null
      else for (const row of active) committed += carriedFee(row, day, now)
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

    const backup = await backupAlertSummary(ctx, now)

    return {
      day,
      at: now,
      passkeyStages,
      sponsor: {
        calls,
        preparedExpired,
        unprovableFees,
        spentStroops: spent.toString(),
        committedStroops: committed === null ? null : committed.toString(),
        readiness: await readiness(ctx, 'sponsor'),
      },
      practice: {
        grants,
        givenStroops: practiceDay?.givenStroops ?? '0',
        readiness: await readiness(ctx, 'practice'),
      },
      backup,
      scheduled: {
        open: scheduled,
        read: jobs.length,
        complete: toRead > 0 && jobs.length < toRead,
      },
    }
  },
})

/**
 * The most rows `otherContracts` takes from each of its four ranges. It reads
 * one more of each to see that there are no others, and one pair for each
 * settlement that names no contract (pairs are never deleted): at most
 * 4 x 3,001 + 3,000 = 15,004 documents, below a function's read limit (16,384).
 */
export const OTHER_CONTRACTS_READ = 3_000

/**
 * Counts for `otherContracts`. It reads each range whole, or fails with
 * `COUNT_LIMIT`: a number it returns is never too low. Convex ends the call
 * too when the rows are over its own limit in bytes.
 */
export async function countOtherContracts(
  ctx: QueryCtx,
  limit = OTHER_CONTRACTS_READ
) {
  const { tabContractId, chainEpoch } = readChainEnv()
  const whole = <Row>(range: string, rows: Row[]): Row[] => {
    if (rows.length <= limit) return rows
    throw new ConvexError({
      code: 'COUNT_LIMIT',
      message: `More than ${limit} rows to read: ${range}. Nothing is counted.`,
    })
  }
  const other = (row: { chainEpoch: string; tabContractId: string }) =>
    row.chainEpoch !== chainEpoch || row.tabContractId !== tabContractId
  const submitted = whole(
    'tabSettlements, signed and open',
    await ctx.db
      .query('tabSettlements')
      .withIndex('by_status', (q) => q.eq('status', 'SUBMITTED'))
      .take(limit + 1)
  )
  const accounts = whole(
    'tabAccounts, all',
    await ctx.db.query('tabAccounts').take(limit + 1)
  )
  const unsettled = whole(
    'tabVouchers, unsettled',
    await ctx.db
      .query('tabVouchers')
      .withIndex('by_due', (q) => q.eq('unsettled', true))
      .take(limit + 1)
  )
  const retries = whole(
    'tabVouchers, with a time to go back',
    await ctx.db
      .query('tabVouchers')
      .withIndex('by_parked_retry', (q) => q.gt('parked.retryAt', 0))
      .take(limit + 1)
  )

  let openSettlements = 0
  for (const row of submitted) {
    if ((await contractOfSettlement(ctx, row)) !== tabContractId)
      openSettlements++
  }
  // The first contract of each reader in each epoch, and the readers with
  // another one beside it.
  const first = new Map<string, string>()
  const several = new Set<string>()
  for (const a of accounts) {
    const key = JSON.stringify([a.readerAddress, a.chainEpoch])
    const seen = first.get(key)
    if (seen === undefined) first.set(key, a.tabContractId)
    else if (seen !== a.tabContractId) several.add(a.readerAddress)
  }
  return {
    openSettlements,
    readersInSeveralContracts: several.size,
    fencedAccounts: accounts.filter(
      (a) => a.orderFence !== undefined && a.tabContractId !== tabContractId
    ).length,
    closingAccounts: accounts.filter((a) => a.status === 'CLOSING' && other(a))
      .length,
    openPairs: unsettled.filter(other).length,
    parkedRetries: retries.filter(other).length,
  }
}

/**
 * The rows that make a deployment with no list of balance contracts settle or
 * reconcile otherwise than before (chain runbook, "Before the first settler
 * run"), in one transaction (internal, read-only):
 *
 * - `openSettlements`: signed settlements with no result yet, of a contract
 *   that is not `TAB_CONTRACT_ID`.
 * - `readersInSeveralContracts`: readers with accounts in more than one
 *   contract in one chain epoch.
 * - `fencedAccounts`: accounts with an `orderFence` in a contract that is not
 *   `TAB_CONTRACT_ID`, of any epoch.
 * - `closingAccounts`: accounts with status `CLOSING`, with or without a pair.
 * - `openPairs`: pairs with an unpaid amount that no run has closed. A pair past
 *   its window counts too, so the number can be higher than that of the pairs
 *   that can still be settled.
 * - `parkedRetries`: pairs with a time to go back to the queue, due or not. A
 *   pair that was closed while it was parked keeps that time, and counts.
 *
 * The last three are of another epoch than `CHAIN_EPOCH`, or of a contract
 * that is not `TAB_CONTRACT_ID`. Six zeros mean that the first runs pay,
 * park and reconcile as the code before did, but for what no number shows:
 *
 * - A settlement of another contract that was never signed, with its pair
 *   closed. Only the order of a run's work changes.
 * - A reader with more than 20 accounts of older epochs. The code before read
 *   20, and could miss the current one.
 * - A reconciliation that an operator starts for a reader whose only account
 *   is in another contract. Without a contract name it acts on
 *   `TAB_CONTRACT_ID` alone now.
 *
 * Numbers only: no address, id or amount leaves it.
 */
export const otherContracts = internalQuery({
  args: {},
  handler: (ctx) => countOtherContracts(ctx),
})
