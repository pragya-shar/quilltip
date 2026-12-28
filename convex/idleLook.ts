/**
 * One look a minute for the timed jobs that mostly find nothing to do.
 *
 * Every run of a timed job, and every query and mutation inside it, counts as
 * a function call, also when nobody uses Quilltip. This look asks each job's
 * own first question in one mutation and starts the jobs that have work, so
 * work waits at most a minute and a quiet minute costs one call for all jobs.
 *
 * The event poll has work each minute. The look begins its run, so the run
 * needs no call of its own for that.
 *
 * Each job also keeps a slow schedule of its own (convex/crons.ts). It finds
 * what no first question can see, and if this look ever fails, work is late but
 * not lost. Each job still checks its own switches, lease and rows: the look
 * decides only whether to start it.
 *
 * A question that throws starts its job, which then fails or not on its own,
 * and never stops the other questions.
 *
 * A look that runs leaves a mark (convex/lib/lookMark.ts), so the hourly
 * production check can tell when it stopped or cannot ask one of the jobs.
 */
import { internal } from './_generated/api'
import { internalMutation, type MutationCtx } from './_generated/server'
import { beginPoll, type BegunRun } from './chain/indexer'
import { recheckCandidates } from './chain/submissions'
import { settlementWaits } from './lib/chain/settlementStore'
import { markLook } from './lib/lookMark'
import { due as fundingDue } from './lib/sponsor/fundingQueue'
import { hasV2TipsToCredit } from './lib/v2Earnings'
import { mintIsDue } from './nftAutoMintStore'
import { readOpenGrants, unindexedGrants } from './practiceStore'
import { readOpenRows } from './sponsorStore'
import { sweepIsDue } from './walletTipSweep'

/** How long a sent request may wait before the reconcilers ask for it. */
const RECONCILE_AFTER_MS = 30_000

type Job = {
  name: string
  /** Whether it has work. The poll answers with the run that is begun. */
  isDue: (ctx: MutationCtx, now: number) => Promise<boolean | BegunRun>
  start: (ctx: MutationCtx, begun?: BegunRun) => Promise<unknown>
}

const JOBS: readonly Job[] = [
  {
    // Reads the network's events, each minute.
    name: 'poll chain events',
    isDue: async (ctx) => (await beginPoll(ctx)) ?? false,
    start: (ctx, begun) =>
      ctx.scheduler.runAfter(
        0,
        internal.chain.indexer.pollEvents,
        begun ? { begun } : {}
      ),
  },
  {
    // Settles what the run of an acceptance left, and carries on with an open
    // settlement or a withdrawal.
    name: 'settle due tab vouchers',
    isDue: settlementWaits,
    start: (ctx) =>
      ctx.scheduler.runAfter(0, internal.tabSettler.settleDue, {}),
  },
  {
    // Credits paid direct and batch tips to `authorEarnings`, each once.
    name: 'sync v2 tip earnings',
    isDue: (ctx) => hasV2TipsToCredit(ctx),
    start: (ctx) =>
      ctx.scheduler.runAfter(0, internal.tipEarnings.syncV2TipEarnings, {}),
  },
  {
    // Finds paid wallet tips, and ends and deletes unsent ones.
    name: 'sweep wallet tips',
    isDue: sweepIsDue,
    start: (ctx) => ctx.scheduler.runAfter(0, internal.walletTipSweep.run, {}),
  },
  {
    // Resolves submissions whose verification window has passed.
    name: 'recheck pending chain submissions',
    isDue: async (ctx, now) => (await recheckCandidates(ctx, now)).length > 0,
    start: (ctx) =>
      ctx.scheduler.runAfter(0, internal.chain.submissions.recheckPending, {}),
  },
  {
    // Closes sponsored calls from the network's answer, also while the
    // sponsor is off.
    name: 'reconcile sponsored calls',
    isDue: async (ctx, now) => {
      const open = await readOpenRows(ctx, {
        now,
        olderThanMs: RECONCILE_AFTER_MS,
      })
      return open.pending.length + open.abandoned.length > 0
    },
    start: (ctx) => ctx.scheduler.runAfter(0, internal.sponsor.reconcile, {}),
  },
  {
    // Recovers interrupted funding checks and late answers, also when the
    // sponsor stops accepting new adds.
    name: 'recover checked adds',
    isDue: async (ctx) => (await fundingDue(ctx)).length > 0,
    start: (ctx) =>
      ctx.scheduler.runAfter(0, internal.sponsorStore.sweepFunding, {}),
  },
  {
    // Closes practice grants from the network's answer, also while grants are
    // off, and reports a sent grant that was never indexed.
    name: 'reconcile practice grants',
    isDue: async (ctx, now) =>
      (await readOpenGrants(ctx, { now, olderThanMs: RECONCILE_AFTER_MS }))
        .length > 0 || (await unindexedGrants(ctx, now)).length > 0,
    start: (ctx) => ctx.scheduler.runAfter(0, internal.practice.reconcile, {}),
  },
  {
    // Mints the collectible of an article whose settled tips reach the
    // threshold, on testnet.
    name: 'mint eligible collectibles',
    isDue: mintIsDue,
    start: (ctx) => ctx.scheduler.runAfter(0, internal.nftAutoMint.run, {}),
  },
]

/** Cron, every minute. Returns the names of the jobs it started. */
export const look = internalMutation({
  args: {},
  handler: async (ctx): Promise<string[]> => {
    const now = Date.now()
    const started: string[] = []
    const unasked: string[] = []
    for (const job of JOBS) {
      let due: boolean | BegunRun = true
      try {
        due = await job.isDue(ctx, now)
      } catch (error) {
        unasked.push(job.name)
        console.warn(
          `The look for "${job.name}" failed; the job starts`,
          error instanceof Error ? error.message : String(error)
        )
      }
      if (!due) continue
      await job.start(ctx, due === true ? undefined : due)
      started.push(job.name)
    }
    // The mark only watches: without it the jobs still start, and the health
    // answer tells it after 20 minutes.
    try {
      await markLook(ctx, now, unasked)
    } catch (error) {
      console.warn(
        'The look could not leave its mark; the jobs start all the same',
        error instanceof Error ? error.message : String(error)
      )
    }
    return started
  },
})
