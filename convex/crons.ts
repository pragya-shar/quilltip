import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'
import { SETTLE_IDLE_MINUTES } from './lib/chain/settleSchedule'
import { SWEEP_RUNS_PER_DAY } from './shares'
import { TAB_UNACCEPTED_SWEEP } from './lib/chain/tabLedger'
import { TAB_STATE_WATCH_MINUTES } from './chain/tabStateWatch'

// On a quiet backend a run that finds nothing still costs its function calls,
// and the free plan bounds those. scripts/chain/idle-hour.test.ts runs these
// schedules for one quiet hour and fails when it costs more than it should.
const crons = cronJobs()

/** How often a job runs without being asked by the look. */
const LOOKED_JOB_MINUTES = 30

// One look a minute at whether any of the jobs marked "(looked)" below has work.
// It starts those that do (convex/idleLook.ts). Their own schedules are slow:
// they find what the look cannot see, and stand in for it if it fails.
crons.interval('start due jobs', { minutes: 1 }, internal.idleLook.look, {})

// Remove wallet-link challenges a day after they expire.
crons.interval(
  'prune wallet link challenges',
  { hours: 6 },
  internal.walletLink.pruneWalletChallenges
)

crons.interval(
  'prune passkey challenges',
  { hours: 6 },
  internal.passkeys.pruneChallenges,
  {}
)

crons.interval(
  'prune passkey session records',
  { hours: 1 },
  internal.passkeys.pruneSessionBindings,
  {}
)

// Forget per-caller and per-person passkey limits a day after their window.
crons.interval(
  'prune passkey limits',
  { hours: 6 },
  internal.passkeys.pruneLimits,
  {}
)

// Restart passkey account deploys whose attempt died while it held the row,
// or whose one scheduled run was lost before it claimed the account.
crons.interval(
  'sweep stuck passkey deploys',
  { minutes: 10 },
  internal.passkeyAccountStore.sweepStuckDeploys,
  {}
)

// Saved first tips: ends those that may no longer be sent and sends the next
// one. With none saved it reads two empty index ranges.
crons.interval(
  'send saved first tips',
  { minutes: 5 },
  internal.savedTips.pass,
  {}
)

// Refresh the XLM/USD price cache. The browser reads the cached value via
// xlmPrice.getCachedXlmPrice rather than calling Coingecko/Coincap/Binance/
// Kraken directly, which collapses the CSP allowlist and amortises oracle
// hits across all users to one fetch per interval.
crons.interval(
  'refresh xlm price cache',
  { minutes: 5 },
  internal.xlmPrice.refreshXlmPriceCache
)

// The migration checkpoints each bounded batch, starts the next one itself and
// becomes a no-op once complete.
crons.interval(
  'backfill reading room search',
  { hours: 24 },
  internal.readingRoomIndex.backfill
)

// (looked) Payments v2: resolve submissions whose verification window has
// passed (rule (a) through RPC, rule (b) from indexed events, then the expiry
// rule).
crons.interval(
  'recheck pending chain submissions',
  { minutes: LOOKED_JOB_MINUTES },
  internal.chain.submissions.recheckPending
)

// (looked) Tip from wallet: one sweep a minute while any wallet tip is open.
// It finds paid ones by client_ref, ends unsent ones once the network's
// ledgers pass their maxTime, and deletes them; it backs off while RPC fails.
crons.interval(
  'sweep wallet tips',
  { minutes: LOOKED_JOB_MINUTES },
  internal.walletTipSweep.run,
  {}
)

// Payments v2: index contract events (section 6.5). Does nothing until the
// contract IDs and INDEXER_START_LEDGER are set; runs under the indexer lease.
// The look starts it each minute. This one starts it if the look has not.
crons.interval(
  'poll chain events',
  { minutes: 10 },
  internal.chain.indexer.pollIfMissed,
  {}
)

// Payments v2: cache Core, Tab and NFT views. Does nothing until
// CORE_CONTRACT_ID is set.
crons.interval(
  'refresh chain config',
  { hours: 1 },
  internal.chain.config.refreshChainConfig
)

// Logs an alert while tab tips are stopped because the Tab state above has
// not been read for too long, and a warning before that (writes nothing).
crons.interval(
  'watch tab state age',
  { minutes: TAB_STATE_WATCH_MINUTES },
  internal.chain.tabStateWatch.check
)

// (looked) Payments v2: settle due tab vouchers (section 3.8) under the settler
// lease. The fallback for the run an acceptance schedules; it starts that run
// only when something waits. Does nothing unless SETTLEMENT_ENABLED=true and
// TAB_CONTRACT_ID is set.
crons.interval(
  'settle due tab vouchers',
  { minutes: SETTLE_IDLE_MINUTES },
  internal.tabSettler.settleFallback,
  {}
)

// (looked) Payments v2: mint the collectible of an article whose settled tips
// reach the threshold (section 6.3), on testnet. Does nothing unless
// NFT_AUTO_MINT_ENABLED=true and the contract IDs are set.
crons.interval(
  'mint eligible collectibles',
  { minutes: LOOKED_JOB_MINUTES },
  internal.nftAutoMint.run,
  {}
)

// Payments v2: tab tips prepared but never accepted (a refused or abandoned
// submit) move from PREPARED to EXPIRED 10 minutes after prepare (#706).
// Bounded per run; does nothing while there are none.
crons.interval(
  'expire unaccepted tab tips',
  { minutes: 10 },
  internal.tabs.expireUnacceptedTips,
  {}
)

// The same job once a day over every PREPARED row older than the cutoff,
// newest first, so rows left behind while the 10-minute job did not run are
// still expired (#706). The same pages of 100; at most 50 pages per table.
crons.interval(
  'sweep unaccepted tab tips',
  { hours: 24 },
  internal.tabs.expireUnacceptedTips,
  { ...TAB_UNACCEPTED_SWEEP }
)

// (looked) Payments v2: credit CONFIRMED and MISMATCH direct and batch tips to
// authorEarnings (section 6.2). Each row is credited once.
crons.interval(
  'sync v2 tip earnings',
  { minutes: LOOKED_JOB_MINUTES },
  internal.tipEarnings.syncV2TipEarnings
)

// Rebuild earnings rows' lifetime totals from their history (#552). Each run
// advances the rows that waited longest by bounded steps and, while rows are
// left, asks for the next run a minute later; it does nothing once every row is
// rebuilt. A new row starts with its totals.
crons.interval(
  'rebuild lifetime earnings totals',
  { hours: 1 },
  internal.earningsTotalsBackfill.run,
  {}
)

// Re-check passage share quotes whose article changed without its reconcile
// call, and delete rows cleared long ago (convex/shares.ts sweep). Hourly, so
// it walks SWEEP_ROWS_PER_DAY (60,000) rows a day. Bounded per step; each step
// that reads a share also writes the sweep's position.
crons.interval(
  'sweep passage share quotes',
  { hours: 24 / SWEEP_RUNS_PER_DAY },
  internal.shares.sweep,
  {}
)

// (looked) Fee sponsor: close requests from the network's answer
// (convex/sponsor.ts reconcile). It runs while the sponsor is off too, so no
// request stays open.
crons.interval(
  'reconcile sponsored calls',
  { minutes: LOOKED_JOB_MINUTES },
  internal.sponsor.reconcile,
  {}
)

// (looked) The initial check is scheduled at dispatch. Recover interrupted
// checks and late answers even when the sponsor stops accepting new adds.
crons.interval(
  'recover checked adds',
  { minutes: LOOKED_JOB_MINUTES },
  internal.sponsorStore.sweepFunding,
  {}
)

// Fee sponsor readiness (convex/sponsor.ts checkReadiness): the secret, the
// floor, the account code and a signed simulation, recorded with a time.
// Entries also run it when the record is stale or the settings changed.
crons.interval(
  'check sponsor readiness',
  { minutes: 10 },
  internal.sponsor.checkReadiness,
  {}
)

// Fenced tab accounts (events possibly handled out of chain order):
// reconcile them against the contract (convex/chain/tabReconcile.ts
// reconcileFenced), a few a call, each fence a bounded number of times.
crons.interval(
  'reconcile fenced tab accounts',
  { minutes: 5 },
  internal.chain.tabReconcile.reconcileFenced,
  {}
)

// (looked) Practice money: close grants from the network's answer
// (convex/practice.ts reconcile). It runs while grants are off too, so no
// grant stays open.
crons.interval(
  'reconcile practice grants',
  { minutes: LOOKED_JOB_MINUTES },
  internal.practice.reconcile,
  {}
)

// Practice treasury readiness (convex/practice.ts checkReadiness): the key,
// the grantor role, the floor plus one gift, recorded with a time.
crons.interval(
  'check practice treasury readiness',
  { minutes: 10 },
  internal.practice.checkReadiness,
  {}
)

// Tip counts: public figures are a daily copy of the running ones
// (convex/counts.ts), so nothing public moves at the moment a tip is made.
crons.daily(
  'publish tip counts',
  { hourUTC: 0, minuteUTC: 15 },
  internal.counts.startSnapshot,
  {}
)

export default crons
