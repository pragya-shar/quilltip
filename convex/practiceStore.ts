/**
 * Records and limits for testnet practice money (`convex/practice.ts`).
 * Internal, except `renewalChallenge` (signed in) and the gate health check.
 *
 * Limits, all checked before the treasury signs anything and before any
 * network read:
 * - a reader's daily and lifetime amount caps, and at most `KEYS_PER_DAY`
 *   new keys for an existing gift (`key`) on new phones; a renewal does not
 *   count: a granted key of this account that ends within a day, or ended at
 *   most `PRACTICE_KEY_DAYS` ago, renewed once, proven by that key's
 *   signature over the new key and a fresh challenge
 *   (`lib/balance/renewal.ts`), while a passkey that controls the account
 *   was used at most `RENEWAL_PASSKEY_DAYS` ago;
 * - a daily treasury budget: practice money committed today (pending and
 *   sent grants) plus this grant may not pass `dailyBudgetStroops`.
 *   Later gifts together may use at most one quarter of it.
 * - per user, `PER_USER_PER_HOUR` and `PER_USER_PER_DAY` calls that pass
 *   the rules and so reach the network.
 * Rules of order, not limits: the first grant (`session`) comes once per
 * account; a gift or a new key only after it; a device key gets one granted
 * key, ever.
 * A new device key's consent (`passkeySessionCredential`): the first grant,
 * a gift that comes with a new key and a key grant that is not a proven
 * renewal take the key only from a session made by the passkey that
 * controls the reader's account, at its registration or a sign-in with it,
 * within `KEY_SESSION_MS`, on an account that signs in with that passkey
 * only; the grant row keeps that passkey's credential id. A gift that
 * raises a live key, and a proven renewal (the old key's own signature),
 * need no such session.
 * The kill switch and the treasury floor are checked by the action.
 */
import {
  assertPracticeBackupAllowed,
  backupMinKeyId,
  backupMinKeyIdForAccount,
  isBackupIntakeClosed,
} from './lib/passkey/backupCut'
import { ConvexError, v } from 'convex/values'
import { StrKey } from '@stellar/stellar-sdk'
import type { Doc, Id } from './_generated/dataModel'
import {
  liveIdentity,
  getAuthSessionId,
  getAuthUserId,
  originLive,
} from './lib/liveSession'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { renewalMessage } from '../lib/balance/renewal'
import { verifyEd25519 } from './lib/chain/voucher'
import { readChainEnv } from './lib/chain/env'
import { openGate } from './lib/passkey/callerGate'
import {
  firstConnection,
  firstGate,
  reserveConnection,
  resolveConnection,
} from './lib/practiceConnection'
import { tokensFor } from './lib/practiceTokens'
import { cachedXlmPrice } from './xlmPrice'
import {
  GRANT_FEE_COMMIT,
  feeBudgetAllows,
  keyDaysInForce,
  practiceConfig,
} from './lib/practiceConfig'
import { MAX_KEY_DAYS, RENEWAL_PASSKEY_DAYS } from './lib/practiceKeyDays'
import {
  DEPLOY_WAIT_CHECKS,
  DEPLOY_WAIT_SHORT_CHECKS,
  DEPLOY_WAIT_SHORT_STEP_MS,
} from './lib/practiceDeployWait'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import {
  addDayFees,
  addGiven,
  addGrantedCents,
  dayFees,
  blocksFirstGrant,
  countsAsGiven,
  currentTotal,
  dayRow,
  openedPractice,
  refillBudgetAllows,
  unprovenClosedFirst,
} from './lib/practiceTotals'
import {
  DAY_LEDGERS,
  currentLedgerEstimate,
  potsOf,
  practiceCentsLeft,
  prepareTabTip,
  tabAccountForReader,
  tabKey,
} from './lib/chain/tabLedger'
import { tipFieldsValidator } from './lib/chain/tipArgs'
import { prepareAnswer } from './lib/chain/tipRequestState'
import { pressOf } from './lib/chain/tipRevision'
import { failHoldsOfGift, signedHoldOfGift } from './lib/chain/firstTipHold'
import {
  endSavedTip,
  giftFailedForTip,
  isWaiting,
  savedTipsEnabled,
  type SavedRow,
} from './lib/chain/savedTip'
import { settledSavedTip } from './lib/chain/savedReader'
import {
  feesKeptForSaved,
  moneyKeptForSaved,
  savedShareAllows,
} from './lib/savedShare'
import { noteStage } from './lib/firstTipStages'
import { forAccountArg, requireForAccount } from './lib/forAccount'
import { verifiedStellarAddress } from './lib/walletVerification'
import { originalCredential, passkeyAccountOf } from './lib/passkey/accountOf'
import {
  NOT_QUEUED_PAUSE_MS,
  askTurn,
  leaveTurn,
  waitsForTurn,
} from './lib/sponsor/turns'

/**
 * A grant is reserved before the deploy only for an account written this
 * recently (ten minutes, the time the newcomer's first tip waits for it).
 * An older account that is still not deployed has stalled: the reader gets
 * `PRACTICE_ACCOUNT_WAITING` (nothing held; ask again once the account is
 * deployed), never `PRACTICE_PENDING` (held, and the server sends it).
 */
export const UNDEPLOYED_ACCOUNT_MS = 10 * 60_000
/**
 * At most this many grants are held at once for accounts not deployed
 * yet, so accounts whose deploy fails or stalls cannot hold the day's
 * budget: with the default budget (about 12 gifts) at least 9 stay for
 * deployed readers. Past it, `PRACTICE_ACCOUNT_WAITING`, and nothing is held.
 */
export const UNDEPLOYED_RESERVATIONS = 3
const ACCOUNT_WAIT = 'Your account is still being set up.'
import {
  passkeyConsent,
  passkeySessionCredential,
} from './lib/passkey/sessionCredential'
import { keyConsentEnded } from './lib/passkey/stopOthers'
import { retryToCome } from './passkeyAccountStore'

/**
 * Whether a passkey that controls the reader's account was last used at most
 * `RENEWAL_PASSKEY_DAYS` ago, by `lastUsedAt` (set at the passkey's
 * registration and moved by each sign-in with it, `passkeys.recordSignIn`;
 * a renewal never moves it). With several such passkeys, the newest use of
 * any of them counts. No such passkey reads as not recent.
 */
async function passkeyUsedRecently(
  ctx: QueryCtx,
  o: { userId: Id<'users'>; reader: string; passphrase: string; now: number }
): Promise<boolean> {
  const last = (
    await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', o.userId))
      .collect()
  )
    .filter(
      (c) =>
        c.account?.contractId === o.reader && c.account.network === o.passphrase
    )
    .reduce((n, c) => Math.max(n, c.lastUsedAt), -Infinity)
  return o.now - last <= RENEWAL_PASSKEY_DAYS * DAY_MS
}

/** A granted key is raised only with this many ledgers (about 5 minutes) left. */
export const RAISE_MARGIN_LEDGERS = 60

function practiceError(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/**
 * A `sent` grant whose event the indexer has not seen after this long is an
 * alert (`PRACTICE_GRANT_NOT_INDEXED`, readiness `grant_not_indexed`).
 */
export const INDEX_WAIT_MS = 30 * 60_000

/** Sent grants whose event the indexer has not stored in time. */
export const unindexedGrants = (ctx: QueryCtx, now: number) =>
  ctx.db
    .query('practiceGrants')
    .withIndex('by_status_indexed', (q) =>
      q
        .eq('status', 'sent')
        .eq('indexedAt', undefined)
        .eq('alertAcknowledgedAt', undefined)
        .lt('updatedAt', now - INDEX_WAIT_MS)
    )
    .take(20)

/** Open alerts: unexplained grant events, and sent grants never indexed. */
export async function openAlerts(ctx: QueryCtx, now: number) {
  const unexplained = await ctx.db
    .query('practiceUnexplained')
    .withIndex('by_acknowledged', (q) => q.eq('acknowledgedAt', undefined))
    .take(20)
  return { unexplained, unindexed: await unindexedGrants(ctx, now) }
}

/** Practice calls per user that may reach the network, per hour and per day. */
export const PER_USER_PER_HOUR = 6
export const PER_USER_PER_DAY = 12
/** New granted keys for an existing gift (`key` grants) per user per UTC day. */
export const KEYS_PER_DAY = 2
/**
 * Later grants (gifts and keys, renewals too) of one reader that may commit
 * a grant fee per UTC day: a gift and two new keys, or renewals in their place.
 */
export const LATER_FEES_PER_DAY = 3

/**
 * The practice limits this code runs with, numbers only: an operator reads
 * them to see which limits are in force (`npx convex run
 * practiceStore:limits`). Internal; it reads no row and returns no setting
 * other than the resolved key life.
 * - `maxKeyDays`: the cap on a granted key's life (`MAX_KEY_DAYS`);
 * - `keyDays`: the key life in force (`PRACTICE_KEY_DAYS`, or the cap when
 *   unset), null when that setting is invalid;
 * - `renewalPasskeyDays`: how long after the last passkey use a key renews
 *   silently (`RENEWAL_PASSKEY_DAYS`);
 * - `keysPerDay`: new keys for new phones per reader per UTC day;
 * - `laterFeesPerDay`: later grants that commit a fee per reader per UTC day;
 * - `deployWaitShortStepMs`, `deployWaitShortChecks`, `deployWaitChecks`: how
 *   a grant reserved before its passkey account's deploy checks for that
 *   deploy (`lib/practiceDeployWait.ts`).
 */
export const limits = internalQuery({
  args: {},
  handler: async (): Promise<{
    maxKeyDays: number
    keyDays: number | null
    renewalPasskeyDays: number
    keysPerDay: number
    laterFeesPerDay: number
    deployWaitShortStepMs: number
    deployWaitShortChecks: number
    deployWaitChecks: number
  }> => ({
    maxKeyDays: MAX_KEY_DAYS,
    keyDays: keyDaysInForce(),
    renewalPasskeyDays: RENEWAL_PASSKEY_DAYS,
    keysPerDay: KEYS_PER_DAY,
    laterFeesPerDay: LATER_FEES_PER_DAY,
    deployWaitShortStepMs: DEPLOY_WAIT_SHORT_STEP_MS,
    deployWaitShortChecks: DEPLOY_WAIT_SHORT_CHECKS,
    deployWaitChecks: DEPLOY_WAIT_CHECKS,
  }),
})
/** A granted key this close to its end (about a day) may be renewed. */
export const RENEW_WITHIN_LEDGERS = DAY_LEDGERS
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

/** The ledger now for a grant, from the event job's own row; null while that
 * job is stopped or its clock is unknown. */
const ledgerForGrant = (
  ctx: QueryCtx,
  account: Doc<'tabAccounts'>,
  now: number
): Promise<number | null> =>
  // Practice money is testnet only (`practiceConfig`).
  currentLedgerEstimate(
    ctx,
    { network: 'TESTNET', chainEpoch: account.chainEpoch },
    now
  ).catch(() => null)

/**
 * The newest live granted key of the reader's account, by the index: a gift
 * raises it, so the reader keeps tipping with no new key. Null when none has
 * `RAISE_MARGIN_LEDGERS` left at `ledger`, or the ledger is unknown (null).
 */
async function liveGrantedKey(
  ctx: QueryCtx,
  account: Doc<'tabAccounts'>,
  ledger: number | null
): Promise<Doc<'tabSessionKeys'> | null> {
  if (ledger === null) return null
  const minKeyId = await backupMinKeyIdForAccount(ctx, account.readerAddress)
  const keys = ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) => q.eq('tabAccountId', account._id))
    .order('desc')
  for await (const key of keys) {
    if (!key.granted || key.revoked) continue
    if (minKeyId !== null && key.keyId < minKeyId) continue
    if (key.validUntilLedger <= ledger + RAISE_MARGIN_LEDGERS) continue
    return key
  }
  return null
}

/** One reading of the reader's grants for both the balance and reserve.
 * The by_user index is ordered by the action's clock. A delayed action
 * can insert behind an earlier one, so use database creation order here. */
export async function practiceHistory(
  grants:
    | AsyncIterable<Doc<'practiceGrants'>>
    | Iterable<Doc<'practiceGrants'>>,
  day: string
) {
  let latest: Doc<'practiceGrants'> | undefined
  let started = false
  let keyCapped = false
  let grantWaiting = false
  let keyWaiting = false
  for await (const g of grants) {
    if (!latest || g._creationTime > latest._creationTime) latest = g
    if (openedPractice(g)) started = true
    if (
      g.kind === 'gift' &&
      g.day === day &&
      g.status === 'failed' &&
      g.error === 'PRACTICE_KEY_CAP'
    )
      keyCapped = true
    // A ledger event can precede finish. Until the cents are credited
    // even an indexed grant (or one sending no tokens) is still pending.
    if (waitsForIndex(g) || (g.kind !== 'key' && g.status === 'pending'))
      grantWaiting = true
    if (g.kind === 'key' && notSeenYet(g)) keyWaiting = true
  }
  return {
    started,
    keyCapped,
    grantWaiting,
    keyWaiting,
    latestId: latest?._id,
  }
}

type RefillTarget = { key: Doc<'tabSessionKeys'> | null; refillFor: string }

/** A press is for one account, gift size and key, after one particular
 * reservation. Spending again cannot restore an old offer. The key is the
 * newest live granted key, or a new one the press brings (`key: null`).
 * None while a new key is on its way: the Tab caps that key at the gift it
 * finds, so a raise of the older key landing after it would leave money
 * the newer key cannot spend. `ledgerNow` is asked only for a live key. */
async function refillTarget(
  ctx: QueryCtx,
  account: Doc<'tabAccounts'>,
  history: Awaited<ReturnType<typeof practiceHistory>>,
  cents: number,
  ledgerNow: () => Promise<number | null>,
  to: 'live key' | 'new key'
): Promise<RefillTarget | null> {
  if (
    account.status !== 'OPEN' ||
    !history.started ||
    !history.latestId ||
    history.grantWaiting ||
    history.keyWaiting
  )
    return null
  let key: Doc<'tabSessionKeys'> | null = null
  if (to === 'live key') {
    // The Tab refused to raise that key today. A new key starts afresh.
    if (history.keyCapped) return null
    key = await liveGrantedKey(ctx, account, await ledgerNow())
    if (!key) return null
  }
  return {
    key,
    refillFor: [
      account._id,
      history.latestId,
      key ? key.keyId : 'new',
      cents,
    ].join('.'),
  }
}

type Refusal = { code: string; message: string }

/** The amounts the settings allow (`practiceConfig`), in base units. */
type GrantBudgets = Pick<
  ReturnType<typeof practiceConfig>,
  | 'dailyBudgetStroops'
  | 'totalBudgetStroops'
  | 'readerDailyStroops'
  | 'readerTotalStroops'
>

const sumOf = (rows: Iterable<{ amount: string }>) =>
  [...rows].reduce((n, g) => n + BigInt(g.amount), BigInt(0))

/**
 * One reader's grants that their caps count: every grant of this user and
 * every grant to this reader's address that did not fail.
 */
async function countedGrants(
  ctx: QueryCtx,
  a: { kind: 'session' | 'gift'; reader: string; mine: Doc<'practiceGrants'>[] }
): Promise<Doc<'practiceGrants'>[]> {
  const toReader = await ctx.db
    .query('practiceGrants')
    .withIndex('by_reader', (q) => q.eq('reader', a.reader))
    .collect()
  // The retry of a first grant: an unproven closed first grant of this
  // reader stays out of their caps (by user and by address), or a cap of
  // one gift would lock them out. The day's budget and the totals still
  // count it, and the Tab refuses a second first grant on an account
  // that already has a key.
  const counted = new Map(
    [...a.mine, ...toReader]
      .filter(countsAsGiven)
      .filter((g) => a.kind !== 'session' || !unprovenClosedFirst(g))
      .map((g) => [String(g._id), g])
  )
  return [...counted.values()]
}

/** Why the budgets or this reader's caps refuse a money grant, or null. */
async function amountRefusal(
  ctx: QueryCtx,
  a: {
    kind: 'session' | 'gift'
    counted: Doc<'practiceGrants'>[]
    amount: bigint
    day: string
    budgets: GrantBudgets
    /** Kept of the day for saved first tips (`moneyKeptForSaved`). */
    kept: bigint
  }
): Promise<Refusal | null> {
  const { amount, day, budgets } = a
  // A credit that sends nothing takes nothing of the day.
  const kept = amount > BigInt(0) ? a.kept : BigInt(0)
  const given = await dayRow(ctx, day)
  if (
    BigInt(given?.givenStroops ?? '0') + amount + kept >
      budgets.dailyBudgetStroops ||
    (a.kind === 'gift' &&
      !(await refillBudgetAllows(ctx, day, amount, budgets.dailyBudgetStroops)))
  )
    return {
      code: 'PRACTICE_BUSY',
      message: "Today's practice money is given out. Come back tomorrow.",
    }
  if ((await currentTotal(ctx)) + amount > budgets.totalBudgetStroops)
    return {
      code: 'PRACTICE_BUSY',
      message: 'Practice money is given out for now.',
    }
  const aboveDaily =
    sumOf(a.counted.filter((g) => g.day === day)) + amount >
    budgets.readerDailyStroops
  if (
    sumOf(a.counted) + amount > budgets.readerTotalStroops ||
    (a.kind === 'session' && aboveDaily)
  )
    return {
      code: 'PRACTICE_CAP_REACHED',
      message: 'You have had all the practice money there is for now.',
    }
  if (aboveDaily)
    return {
      code: 'PRACTICE_TODAY_USED',
      message: "You have had today's practice money. Come back tomorrow.",
    }
  return null
}

/** Why the day's fee budget or this reader's share of it refuses, or null. */
async function feeRefusal(
  ctx: QueryCtx,
  a: {
    first: boolean
    mine: Doc<'practiceGrants'>[]
    fee: bigint
    day: string
    budget: bigint
    /** Kept of the day for saved first tips (`feesKeptForSaved`). */
    kept: bigint
  }
): Promise<Refusal | null> {
  if (a.fee <= BigInt(0)) return null
  // One reader's later grants that still commit a fee today: at most
  // `LATER_FEES_PER_DAY`, so one account cannot take the later half alone.
  // A grant closed before it was signed gave its fee back and does not count.
  if (
    !a.first &&
    a.mine.filter(
      (g) =>
        g.kind !== 'session' &&
        g.day === a.day &&
        g.feeStroops !== undefined &&
        (g.status !== 'failed' || g.txHash !== undefined)
    ).length >= LATER_FEES_PER_DAY
  )
    return {
      code: 'PRACTICE_TODAY_USED',
      message: "You have had today's practice money. Come back tomorrow.",
    }
  const fees = await dayFees(ctx, a.day)
  if (
    fees.committed + a.fee + a.kept > a.budget ||
    !feeBudgetAllows({
      first: a.first,
      ...fees,
      fee: a.fee,
      budget: a.budget,
    })
  )
    return {
      code: 'PRACTICE_BUSY',
      message: "Today's practice money is given out. Come back tomorrow.",
    }
  return null
}

/**
 * The practice treasury's last check: whether it still stands, and the Tab's
 * own limits as it read them (null when it could not).
 */
async function lastCheck(ctx: QueryCtx) {
  const row = await ctx.db
    .query('signerReadiness')
    .withIndex('by_service', (q) => q.eq('service', 'practice'))
    .unique()
  const l = row?.grantLimits
  return {
    ready: row?.ready === true,
    limits: l
      ? {
          dailyCap: BigInt(l.dailyCap),
          readerCap: BigInt(l.readerCap),
          keyCap: BigInt(l.keyCap),
        }
      : null,
  }
}

/**
 * Why the Tab itself would refuse this refill, by the limits its admin set
 * on chain, or null. The reader's own limits come first, so a reader who can
 * have no more never reads the day's rows.
 */
async function tabRefusal(
  ctx: QueryCtx,
  a: {
    account: Doc<'tabAccounts'>
    /** The key it raises; null for a new one, capped at the whole gift. */
    key: Doc<'tabSessionKeys'> | null
    counted: Doc<'practiceGrants'>[]
    amount: bigint
    day: string
    /** Kept of the day for saved first tips (`moneyKeptForSaved`). */
    kept: bigint
  }
): Promise<Refusal | null> {
  const gives = a.amount > BigInt(0)
  // Nothing to send to a key that is there: the Tab is not asked.
  if (!gives && a.key) return null
  const { limits } = await lastCheck(ctx)
  if (!limits)
    return {
      code: 'PRACTICE_NOT_READY',
      message: 'The practice treasury is not ready.',
    }
  if (gives && sumOf(a.counted) + a.amount > limits.readerCap)
    return {
      code: 'PRACTICE_CAP_REACHED',
      message: 'You have had all the practice money there is for now.',
    }
  const held = a.key
    ? BigInt(a.key.spendLimit)
    : (await potsOf(ctx, a.account)).gift
  if (held + a.amount > limits.keyCap)
    return {
      code: 'PRACTICE_KEY_NEEDED',
      message: 'Practice money needs a new device key on this phone.',
    }
  const given = gives ? await dayRow(ctx, a.day) : null
  const kept = gives ? a.kept : BigInt(0)
  if (BigInt(given?.givenStroops ?? '0') + a.amount + kept > limits.dailyCap)
    return {
      code: 'PRACTICE_BUSY',
      message: "Today's practice money is given out. Come back tomorrow.",
    }
  return null
}

/** Practice money again, in `balance.session`'s `practice`. */
export type RefillOffer = {
  /** For the phone that holds the live key `refillKeyId`. */
  refillKeyId?: number
  refillFor?: string
  /** For a phone that does not: the press brings a new device key. */
  refillNew?: {
    refillFor: string
    /** Until when (ms) this session may bring that key. Null: it may not,
     * and the reader signs in with the passkey first. */
    signedInUntil: number | null
  }
}

/**
 * Practice money again, as the balance offers it: only when `reserve` would
 * give it now, by the same rules, the Tab's own limits included. A setting
 * or a limit too small for one more gift means no offer, never a press that
 * can only be refused. Not covered, since they change with the press: this
 * reader's request windows. The server does not know which phone asks, so
 * it gives the offer for the live key and the one for a new key together.
 */
export async function refillOffer(
  ctx: QueryCtx,
  a: {
    account: Doc<'tabAccounts'>
    /** Every grant of this reader. */
    grants: Doc<'practiceGrants'>[]
    history: Awaited<ReturnType<typeof practiceHistory>>
    /** Practice money left, in cents. */
    left: number
    cfg: ReturnType<typeof practiceConfig>
    /** The reader's session and network, for the new key's consent. */
    sessionId: Id<'authSessions'> | null
    passphrase: string
    /** The ledger now as this answer has it (`markedLedger`), or null. */
    ledger: number | null
    now: number
  }
): Promise<RefillOffer> {
  const { account, cfg, now } = a
  if (a.left >= cfg.giftCents) return {}
  const targetOf = (to: 'live key' | 'new key') =>
    refillTarget(
      ctx,
      account,
      a.history,
      cfg.giftCents,
      async () => a.ledger,
      to
    )
  const fresh = await targetOf('new key')
  if (!fresh) return {}
  if (!(await lastCheck(ctx)).ready) return {}
  const price = await cachedXlmPrice(ctx)
  if (!price) return {}
  const day = utcDay(now)
  const amount = await grantTokens(ctx, {
    kind: 'gift',
    left: a.left,
    account,
    cents: cfg.giftCents,
    priceUsd: price.priceUsd,
    marginPct: cfg.marginPct,
    minGrant: cfg.minGrantStroops,
    grants: a.grants,
  })
  const counted = await countedGrants(ctx, {
    kind: 'gift',
    reader: account.readerAddress,
    mine: a.grants,
  })
  const kept = await moneyKeptForSaved(ctx, {
    daily: cfg.dailyBudgetStroops,
    gift: tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct),
    day,
    now,
  })
  const feesKept = await feesKeptForSaved(ctx, {
    feeBudget: cfg.dailyFeeBudgetStroops,
    day,
    now,
  })
  const allowed = async (target: RefillTarget | null) =>
    target &&
    !(await tabRefusal(ctx, {
      account,
      key: target.key,
      counted,
      amount,
      day,
      kept,
    })) &&
    !(await amountRefusal(ctx, {
      kind: 'gift',
      counted,
      amount,
      day,
      kept,
      budgets: cfg,
    })) &&
    !(await feeRefusal(ctx, {
      first: false,
      mine: a.grants,
      // A key that is there and needs no tokens: nothing is sent.
      fee: target.key && amount === BigInt(0) ? BigInt(0) : GRANT_FEE_COMMIT,
      day,
      budget: cfg.dailyFeeBudgetStroops,
      kept: feesKept,
    }))
      ? target
      : null
  const raise = await allowed(await targetOf('live key'))
  const bring = await allowed(fresh)
  if (!raise && !bring) return {}
  const alerts = await openAlerts(ctx, now)
  if (alerts.unexplained.length > 0 || alerts.unindexed.length > 0) return {}
  const consent = await passkeyConsent(ctx, {
    userId: account.userId,
    reader: account.readerAddress,
    passphrase: a.passphrase,
    sessionId: a.sessionId,
    now,
  })
  return {
    ...(raise?.key
      ? { refillKeyId: raise.key.keyId, refillFor: raise.refillFor }
      : {}),
    // Never for an account whose new key `reserve` refuses for good.
    ...(bring && consent !== 'PRACTICE_NOT_PASSKEY'
      ? {
          refillNew: {
            refillFor: bring.refillFor,
            signedInUntil: typeof consent === 'string' ? null : consent.until,
          },
        }
      : {}),
  }
}

/**
 * Whether the settings and the Tab's limits leave room for practice money
 * again, for an operator (`npx convex run practiceStore:refillRoom`). Yes or
 * no only: no setting, amount or price. Each answer is for one gift at the
 * current price; null while practice money is off, its settings do not hold
 * or there is no current price.
 * - `ready`: the last readiness check passed and read the Tab's limits;
 * - `dayShare`: a quarter of the day's budget holds one refill;
 * - `readerDay`, `readerTotal`: one reader's amounts hold the first gift and
 *   one refill, on the same day and in all;
 * - `tabKey`, `tabReader`: the Tab's limits hold the same two for one key and
 *   one reader, as last read (false when they were not read).
 */
export const refillRoom = internalQuery({
  args: {},
  handler: async (
    ctx
  ): Promise<{
    ready: boolean
    dayShare: boolean
    readerDay: boolean
    readerTotal: boolean
    tabKey: boolean
    tabReader: boolean
  } | null> => {
    let cfg: ReturnType<typeof practiceConfig>
    try {
      cfg = practiceConfig()
    } catch {
      return null
    }
    const price = await cachedXlmPrice(ctx)
    if (!price) return null
    const gift = tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct)
    const two = gift * BigInt(2)
    const { ready, limits } = await lastCheck(ctx)
    return {
      ready: ready && limits !== null,
      dayShare: gift <= cfg.dailyBudgetStroops / BigInt(4),
      readerDay: two <= cfg.readerDailyStroops,
      readerTotal: two <= cfg.readerTotalStroops,
      tabKey: limits !== null && two <= limits.keyCap,
      tabReader: limits !== null && two <= limits.readerCap,
    }
  },
})

/**
 * Whether `keyId` is a granted key of `account` that ends within a day, or
 * ended at most `keyDays` days ago (`PRACTICE_KEY_DAYS`, one key's
 * lifetime), by the index: a new key for it is a renewal, not a new phone.
 * A key that ended longer ago is not renewable: the old key's signature
 * alone would otherwise keep a browser renewing for as long as it is kept,
 * in steps of a key's lifetime, with no passkey step ever again. After
 * that bound the reader gets a new key the way a new phone does (a passkey
 * sign-in). An unknown clock reads as not renewable. A revoked key, in the
 * app or on chain, is never renewable, also at or after its registered end:
 * whoever still holds the old browser cannot keep a key the reader revoked.
 * A new key for it is a new phone, which needs the passkey's new session.
 */
async function renewable(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  keyId: number,
  grants: Doc<'practiceGrants'>[],
  now: number,
  keyDays: number
): Promise<boolean> {
  const minKeyId = await backupMinKeyIdForAccount(ctx, account.readerAddress)
  if (minKeyId !== null && keyId < minKeyId) return false
  const key = await tabKey(ctx, account._id, keyId)
  if (!key?.granted || key.revoked) return false
  // The time rule only, by the end the key was registered with (its grant
  // row), never the mirrored end: a revocation, in the app or on chain
  // (which lowers the key's `valid_until`), never opens a renewal outside
  // the count.
  const registered = grants.find(
    (g) =>
      g.status === 'sent' && g.keyId === keyId && g.validUntil !== undefined
  )?.validUntil
  if (registered === undefined) return false
  let ledger: number
  try {
    ledger = await currentLedgerEstimate(
      ctx,
      { network: 'TESTNET', chainEpoch: account.chainEpoch },
      now
    )
  } catch {
    return false
  }
  return (
    registered <= ledger + RENEW_WITHIN_LEDGERS &&
    registered >= ledger - keyDays * DAY_LEDGERS
  )
}

/**
 * The base units a grant sends. The first grant: the cents plus the margin.
 * A daily grant sets the gift's tokens to the value of all cents left plus
 * the margin at this price, reusing what is there: it sends the difference,
 * or nothing when the tokens already cover it or the difference is below the
 * Tab's minimum. So the gift's tokens are never set above the cents left
 * plus the margin at the price used.
 */
async function grantTokens(
  ctx: QueryCtx,
  a: {
    kind: 'session' | 'gift'
    left: number
    account: Doc<'tabAccounts'> | null
    cents: number
    priceUsd: number
    marginPct: number
    minGrant: bigint
    /** Every grant of this reader, for the tokens the mirror never shows. */
    grants: Doc<'practiceGrants'>[]
  }
): Promise<bigint> {
  if (a.kind === 'session') return tokensFor(a.cents, a.priceUsd, a.marginPct)
  const target = tokensFor(a.left + a.cents, a.priceUsd, a.marginPct)
  const mirrored = a.account ? (await potsOf(ctx, a.account)).gift : BigInt(0)
  // Counted as landed (the safe side for the treasury), since the mirror
  // never shows their tokens: a sent grant never indexed whose alert was
  // acknowledged, and a stuck grant an operator closed (`closeStuckGrant`).
  const unseen = sumOf(
    a.grants.filter(
      (g) =>
        g.kind !== 'key' &&
        g.indexedAt === undefined &&
        ((g.status === 'sent' && g.alertAcknowledgedAt !== undefined) ||
          (g.status === 'failed' && g.closedUnknownAt !== undefined))
    )
  )
  const pot = (mirrored > BigInt(0) ? mirrored : BigInt(0)) + unseen
  const need = target - pot
  return need < a.minGrant ? BigInt(0) : need
}

/** Pending, or sent and not indexed, and no operator accounted for it. */
function notSeenYet(g: Doc<'practiceGrants'>): boolean {
  return (
    g.status !== 'failed' &&
    g.indexedAt === undefined &&
    // An operator closed its never-indexed alert: counted as landed.
    g.alertAcknowledgedAt === undefined
  )
}

/**
 * A money grant the index has not seen yet (pending, or sent and not
 * indexed) and no operator accounted for: while a reader has one, a top-up
 * would be sized from a mirror that lacks its tokens, so the next money
 * grant waits (`PRACTICE_INDEX_WAITING`). `balance.session`'s
 * `practice.grantWaiting` reads the same rule.
 */
export function waitsForIndex(g: Doc<'practiceGrants'>): boolean {
  return g.kind !== 'key' && BigInt(g.amount) > BigInt(0) && notSeenYet(g)
}

/** A renewal challenge lives this long. */
export const CHALLENGE_TTL_MS = 5 * 60_000

/**
 * Checks a renewal's proof and returns the key id it renews: the challenge
 * is this user's and unexpired; the previous key is a key of this account
 * with a public key; its signature covers the new key and the challenge.
 * Null when the proof fails. The challenge is deleted here. A failed proof
 * is answered without throwing, so its challenge stays used. A later refusal
 * in `reserve` that throws (`SIGN_IN_AGAIN`, `PRACTICE_TODAY_USED`,
 * `PRACTICE_BUSY`, `PRACTICE_RATE_LIMITED`) rolls the whole mutation back,
 * the delete included: the challenge then stays good until it expires
 * (`CHALLENGE_TTL_MS`), and can only send the same request again.
 */
async function provenRenewal(
  ctx: MutationCtx,
  a: {
    userId: Id<'users'>
    account: Doc<'tabAccounts'>
    passphrase: string
    newKey: string
    renewal: { replaces: number; nonce: string; signature: string }
    now: number
  }
): Promise<number | null> {
  const challenge = await ctx.db
    .query('practiceChallenges')
    .withIndex('by_user', (q) => q.eq('userId', a.userId))
    .unique()
  if (!challenge) return null
  await ctx.db.delete(challenge._id)
  if (challenge.nonce !== a.renewal.nonce || challenge.expiresAt <= a.now) {
    return null
  }
  const key = await tabKey(ctx, a.account._id, a.renewal.replaces)
  if (!key?.publicKey) return null
  const message = renewalMessage({
    passphrase: a.passphrase,
    reader: a.account.readerAddress,
    replaces: a.renewal.replaces,
    newKey: a.newKey,
    nonce: a.renewal.nonce,
  })
  if (!verifyEd25519(key.publicKey, message, a.renewal.signature)) return null
  return a.renewal.replaces
}

/**
 * A fresh value for a gift key renewal to sign, for the signed-in user. It
 * replaces the user's previous one and is used once.
 */
export const renewalChallenge = mutation({
  /** The reader whose key it renews: another caller is refused with nothing
   * written (`lib/forAccount.ts`). */
  args: { forAccount: forAccountArg },
  handler: async (ctx, args): Promise<{ nonce: string; expiresAt: number }> => {
    const userId = await getAuthUserId(ctx)
    if (!userId) practiceError('NOT_SIGNED_IN', 'Sign in first.')
    requireForAccount(userId!, args.forAccount)
    if (process.env.PRACTICE_GRANTS_ENABLED?.trim() !== 'true') {
      practiceError('PRACTICE_PAUSED', 'Practice money is paused for now.')
    }
    const bytes = new Uint8Array(32)
    crypto.getRandomValues(bytes)
    const nonce = Array.from(bytes, (b) =>
      b.toString(16).padStart(2, '0')
    ).join('')
    const expiresAt = Date.now() + CHALLENGE_TTL_MS
    const old = await ctx.db
      .query('practiceChallenges')
      .withIndex('by_user', (q) => q.eq('userId', userId!))
      .unique()
    if (old) await ctx.db.patch(old._id, { nonce, expiresAt })
    else
      await ctx.db.insert('practiceChallenges', {
        userId: userId!,
        nonce,
        expiresAt,
      })
    return { nonce, expiresAt }
  },
})

/**
 * The saved first tip this first gift is for (`practice.sendSaved`), checked
 * again in the mutation that reserves it; null for any other grant. The tip
 * must still wait, for this reader, device key and session, with no gift
 * asked for it yet. Another first gift is refused while the reader's tip
 * waits: one press, one tip, and the gift comes with that one.
 */
async function savedTipFor(
  ctx: MutationCtx,
  a: {
    savedTipId?: Id<'savedTips'>
    kind: 'session' | 'gift' | 'key'
    userId: Id<'users'>
    reader: string
    deployed: boolean
    devicePublicKey?: string
    sessionId?: Id<'authSessions'>
    now: number
  }
): Promise<SavedRow | null> {
  if (a.kind !== 'session') return null
  if (!savedTipsEnabled()) {
    if (a.savedTipId)
      practiceError('PRACTICE_TIP_ENDED', 'The saved tip has ended.')
    return null
  }
  const tip = await settledSavedTip(ctx, a.userId, a.now)
  if (!a.savedTipId) {
    if (tip) practiceError('PRACTICE_TIP_SAVED', 'Your first tip is saved.')
    return null
  }
  if (
    tip?._id !== a.savedTipId ||
    tip.grantId ||
    !a.deployed ||
    tip.reader !== a.reader ||
    tip.devicePublicKey !== a.devicePublicKey ||
    tip.sessionId !== a.sessionId
  )
    practiceError('PRACTICE_TIP_ENDED', 'The saved tip has ended.')
  return tip
}

/** Whether a first gift is for a saved tip that no longer waits for it. */
async function savedTipOver(
  ctx: QueryCtx,
  grant: Doc<'practiceGrants'>,
  now: number
): Promise<boolean> {
  if (!grant.savedTipId) return false
  const tip = await ctx.db.get(grant.savedTipId)
  return !tip || !isWaiting(tip, now) || tip.grantId !== grant._id
}

/** Public read, with no account, local bypass, challenge or counter. */
export const firstGateAgrees = query({
  args: { gate: firstGate },
  returns: v.boolean(),
  handler: async (_ctx, { gate }) =>
    (await openGate(process.env, gate, false, Date.now(), 'practice-check')).ok,
})

export const reserve = internalMutation({
  args: {
    gate: firstGate,
    refillFor: v.optional(v.string()),
    retryHoldId: v.optional(v.id('firstTipHolds')),
    requestId: v.optional(v.string()),
    /**
     * Only a saved first tip's gift (`practice.sendSaved`): the passkey
     * approved it when the tip was saved, and the tip's own checks stand in
     * for the ten-minute session and the connection's proof.
     */
    savedTipId: v.optional(v.id('savedTips')),
    userId: v.id('users'),
    kind: v.union(v.literal('session'), v.literal('gift'), v.literal('key')),
    /** Practice money this grant gives, in US cents (0 for `key`). */
    cents: v.number(),
    /** The tokens' margin over the cents, in percent (`PRACTICE_PRICE_MARGIN_PCT`). */
    marginPct: v.number(),
    /** A grant smaller than this sends nothing (the Tab's `min_deposit`). */
    minGrantStroops: v.string(),
    devicePublicKey: v.optional(v.string()),
    /** `key` only: the proof that this browser held the key it renews. */
    renewal: v.optional(
      v.object({
        replaces: v.number(),
        nonce: v.string(),
        signature: v.string(),
      })
    ),
    /** The caller's session, for a new device key (`passkeySessionCredential`). */
    sessionId: v.optional(v.id('authSessions')),
    passphrase: v.string(),
    /** The balance contract the treasury grants on (`TAB_CONTRACT_ID`). */
    tabContractId: v.string(),
    chainEpoch: v.string(),
    dailyBudgetStroops: v.string(),
    totalBudgetStroops: v.string(),
    readerDailyStroops: v.string(),
    readerTotalStroops: v.string(),
    /** Grant fees allowed per UTC day, for everyone (`PRACTICE_DAILY_FEE_BUDGET_STROOPS`). */
    dailyFeeBudgetStroops: v.string(),
    /** `PRACTICE_KEY_DAYS`: how long ago a renewable key may have ended. */
    keyDays: v.number(),
    /**
     * Only a renewal (`practice.grantKey`): a key request that is not a
     * proven renewal of a renewable key is refused, not taken as a new phone.
     */
    renewOnly: v.optional(v.boolean()),
    now: v.number(),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | {
        grantId: Id<'practiceGrants'>
        reader: string
        raiseKeyId: number | null
        /** True when the call registers a new granted key for `devicePublicKey`. */
        newKey: boolean
        /** Base units to send; 0 when the gift's tokens already cover it. */
        amount: string
        /** False while the passkey account's deploy is not recorded yet. */
        deployed: boolean
      }
    /** Answered without throwing, so what it used up stays used. */
    | { refused: 'PRACTICE_RENEWAL_INVALID' | 'PRACTICE_NOT_RENEWABLE' }
    /** The same browser asked again: its grant, and nothing reserved. */
    | { replay: DeviceReplay }
    /** The balance already has a whole gift. No new reservation. */
    | { alreadyFull: true }
  > => {
    const user = await ctx.db.get(args.userId)
    if (!(await originLive(ctx, args)))
      practiceError('SIGN_IN_AGAIN', 'Sign in again.')
    await assertPracticeBackupAllowed(
      ctx,
      args.userId,
      args.sessionId,
      args.kind,
      args.renewal?.replaces
    )
    // The same browser asking again gets that grant, or "still pending",
    // before any rule below: another device key for the first grant is
    // refused further on.
    const replay = args.devicePublicKey
      ? await readDeviceReplay(ctx, {
          userId: args.userId,
          devicePublicKey: args.devicePublicKey,
          kind: args.kind,
          day: utcDay(args.now),
          refillFor: args.refillFor,
          passphrase: args.passphrase,
        })
      : null
    if (
      replay?.status === 'pending' ||
      (replay?.status === 'sent' && replay.txHash)
    ) {
      return { replay }
    }
    // The price the grant's tokens are worked out at; a key grant moves none.
    let priceUsd = 0
    if (args.kind !== 'key') {
      const price = await cachedXlmPrice(ctx)
      if (!price) {
        practiceError('PRACTICE_PRICE_UNAVAILABLE', 'No current XLM price.')
      }
      priceUsd = price.priceUsd
    }
    // The reader is the user's passkey account: its verified address once
    // the deploy is recorded, or the account row before that, so the grant
    // is reserved at once and sent once the account is deployed.
    const verified = verifiedStellarAddress(user, args.passphrase)
    const passkey =
      verified && StrKey.isValidContract(verified)
        ? null
        : await passkeyAccountOf(ctx, args.userId, args.passphrase)
    const reader =
      verified && StrKey.isValidContract(verified)
        ? verified
        : (passkey?.contractId ?? null)
    const deployed = passkey === null || passkey.deployed
    if (!reader || !StrKey.isValidContract(reader)) {
      practiceError(
        'PRACTICE_NOT_PASSKEY',
        'Practice money goes to a passkey account.'
      )
    }
    // First, whatever became of the account: a reader whose tip is saved is
    // told so.
    const saved = await savedTipFor(ctx, { ...args, reader, deployed })
    // Before the deploy, only for an account whose deploy is under way and
    // was written minutes ago, and only while few such grants are held.
    if (!deployed) {
      // The fee is over the cap: said now, though a retry is to come.
      if (passkey!.feeOverCap) {
        practiceError(
          'PRACTICE_ACCOUNT_FEE',
          'Stellar testnet fees are higher than Quilltip can pay right now, so your account did not open.'
        )
      }
      if (passkey!.stage === 'failed') {
        // A failure with an automatic retry to come is not the end yet.
        if (await retryToCome(ctx, passkey!, args.now)) {
          practiceError('PRACTICE_ACCOUNT_WAITING', ACCOUNT_WAIT)
        }
        practiceError(
          'PRACTICE_ACCOUNT_FAILED',
          'Your account did not open. Try again.'
        )
      }
      if (args.now - passkey!.createdAt > UNDEPLOYED_ACCOUNT_MS) {
        practiceError('PRACTICE_ACCOUNT_WAITING', ACCOUNT_WAIT)
      }
      const held = await ctx.db
        .query('practiceGrants')
        .withIndex('by_status_updated', (q) => q.eq('status', 'pending'))
        .filter((q) => q.eq(q.field('beforeDeploy'), true))
        .take(UNDEPLOYED_RESERVATIONS)
      if (held.length >= UNDEPLOYED_RESERVATIONS) {
        practiceError('PRACTICE_ACCOUNT_WAITING', ACCOUNT_WAIT)
      }
    }
    // An unexplained grant on chain, or a sent grant never seen there,
    // stops practice money until an operator acknowledges it.
    const alerts = await openAlerts(ctx, args.now)
    if (alerts.unexplained.length > 0 || alerts.unindexed.length > 0) {
      practiceError('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
    }
    const allMine = await ctx.db
      .query('practiceGrants')
      .withIndex('by_user', (q) => q.eq('userId', args.userId))
      .collect()
    // Grants that count as given; a grant closed as unknown counts as landed.
    const mine = allMine.filter(countsAsGiven)
    // A first grant closed as unknown and not proven does not block a new
    // one: the Tab refuses that one if the first did land (`GrantAccountInUse`,
    // recorded by `recordStartProven`). It stays counted as given either way.
    const first = mine.find(blocksFirstGrant)
    if (args.kind === 'session' && first) {
      practiceError(
        'PRACTICE_ALREADY_STARTED',
        'Your practice money was already given.'
      )
    }
    const credentialId = saved
      ? saved.credentialId
      : args.kind === 'session'
        ? await passkeySessionCredential(ctx, {
            userId: args.userId,
            reader,
            passphrase: args.passphrase,
            sessionId: args.sessionId,
            now: args.now,
          })
        : null
    const today = utcDay(args.now)
    const connection =
      args.kind === 'session' && !saved
        ? await firstConnection(ctx, {
            gate: args.gate,
            requestId: args.requestId,
            retryHoldId: args.retryHoldId,
            // The index orders this reader's grants by creation. Never fall
            // back to an earlier refusal on another device or connection.
            previous: allMine.filter((g) => g.kind === 'session').pop(),
            reader,
            sessionId: args.sessionId,
            devicePublicKey: args.devicePublicKey,
            chainEpoch: args.chainEpoch,
            tabContractId: args.tabContractId,
            day: today,
          })
        : null
    const day = connection?.day ?? today
    const history =
      args.kind === 'gift' ? await practiceHistory(allMine, day) : null
    if (args.kind !== 'session' && !mine.some(openedPractice)) {
      practiceError(
        'PRACTICE_NOT_STARTED',
        'Your first practice money comes with your first tip.'
      )
    }
    // A device key gets one granted key, ever.
    if (
      args.kind !== 'session' &&
      args.devicePublicKey &&
      mine.some((g) => g.devicePublicKey === args.devicePublicKey)
    ) {
      practiceError(
        'PRACTICE_KEY_USED',
        'This device key already has practice money. Make a new one.'
      )
    }
    let raiseKeyId: number | null = null
    let newKey = args.kind !== 'gift'
    let renews: number | null = null
    let amount = BigInt(0)
    if (args.kind === 'key') {
      const account = await tabAccountForReader(ctx, {
        readerAddress: reader,
        tabContractId: args.tabContractId,
        chainEpoch: args.chainEpoch,
      })
      // The Tab caps this key at the gift it finds. A later gift still on its
      // way raises another key, so this one waits until the index sees it
      // (`refillTarget` holds the other order).
      if (mine.some((g) => g.kind === 'gift' && waitsForIndex(g))) {
        practiceError(
          'PRACTICE_INDEX_WAITING',
          'Waiting for Stellar testnet to confirm your last practice money.'
        )
      }
      if (!account || BigInt(account.gift ?? '0') <= BigInt(0)) {
        practiceError('PRACTICE_NO_GIFT', 'Your practice money is spent.')
      }
      if (args.renewal) {
        const proven = await provenRenewal(ctx, {
          userId: args.userId,
          account,
          passphrase: args.passphrase,
          newKey: args.devicePublicKey ?? '',
          renewal: args.renewal,
          now: args.now,
        })
        // A failed proof is answered without throwing, so the used
        // challenge stays used.
        if (proven === null) return { refused: 'PRACTICE_RENEWAL_INVALID' }
        // A silent renewal also needs a recent passkey use: the reader
        // confirms with the passkey at least every `RENEWAL_PASSKEY_DAYS`.
        // Past it the request is not a renewal; after a passkey sign-in the
        // same request renews again.
        if (
          (await renewable(
            ctx,
            account,
            proven,
            mine,
            args.now,
            args.keyDays
          )) &&
          !mine.some((g) => g.replaces === proven) &&
          (await passkeyUsedRecently(ctx, {
            userId: args.userId,
            reader,
            passphrase: args.passphrase,
            now: args.now,
          }))
        ) {
          renews = proven
        }
      }
      // Only a renewal: a request that is not a proven renewal of a
      // renewable key (no proof, a key already replaced, not due, ended
      // more than `keyDays` ago, or no passkey use within
      // `RENEWAL_PASSKEY_DAYS`) is refused here, before any count, fee or
      // rate window is used, and never becomes a new phone. Answered without
      // throwing, so the used challenge stays used.
      if (args.renewOnly && renews === null) {
        return { refused: 'PRACTICE_NOT_RENEWABLE' }
      }
      const minKeyId = await backupMinKeyId(ctx, args.userId)
      if (
        renews === null &&
        mine.filter(
          (g) =>
            g.kind === 'key' &&
            g.day === day &&
            g.replaces === undefined &&
            (minKeyId === null || g.keyId === undefined || g.keyId >= minKeyId)
        ).length >= KEYS_PER_DAY
      ) {
        practiceError(
          'PRACTICE_TODAY_USED',
          'Practice money works on two new phones a day, and this is the third today.'
        )
      }
    } else {
      // Older callers cannot distinguish another press from a retry.
      // They retain the original one-grant limit.
      const refill = args.kind === 'gift' && args.refillFor !== undefined
      if (!refill && mine.some((g) => g.kind !== 'key' && g.day === day)) {
        practiceError(
          'PRACTICE_TODAY_USED',
          'You already received practice money today.'
        )
      }
      // A money grant of this reader not indexed yet (pending, or sent and
      // not seen): the gift's mirror lacks its tokens, so a top-up now
      // would send them again. Nothing is held; ask again once it is seen
      // (`PRACTICE_INDEX_WAITING`, never `PRACTICE_PENDING`, which means a
      // reservation the server sends).
      if (refill ? history?.grantWaiting : mine.some(waitsForIndex)) {
        practiceError(
          'PRACTICE_INDEX_WAITING',
          'Waiting for Stellar testnet to confirm your last practice money.'
        )
      }
      const left =
        args.kind === 'gift' ? await practiceCentsLeft(ctx, args.userId) : null
      if (refill && left !== null && left >= args.cents)
        return { alreadyFull: true }
      const account = history
        ? await tabAccountForReader(ctx, {
            readerAddress: reader,
            tabContractId: args.tabContractId,
            chainEpoch: args.chainEpoch,
          })
        : null
      let refillTo: RefillTarget | null = null
      if (history) {
        if (refill) {
          const target =
            account && account.userId === args.userId && left !== null
              ? await refillTarget(
                  ctx,
                  account,
                  history,
                  args.cents,
                  () => ledgerForGrant(ctx, account, args.now),
                  args.devicePublicKey === undefined ? 'live key' : 'new key'
                )
              : null
          if (!target || target.refillFor !== args.refillFor)
            practiceError(
              'PRACTICE_REFILL_CHANGED',
              'Your practice money or device changed. Check your balance again.'
            )
          refillTo = target
          if (target.key) raiseKeyId = target.key.keyId
          else newKey = true
        } else {
          // The original device setup flow may register a new key when
          // there is none to raise or the Tab refused a raise today.
          const live =
            account && !history.keyCapped
              ? await liveGrantedKey(
                  ctx,
                  account,
                  await ledgerForGrant(ctx, account, args.now)
                )
              : null
          if (live) raiseKeyId = live.keyId
          else if (args.devicePublicKey) newKey = true
          else
            practiceError(
              'PRACTICE_KEY_NEEDED',
              'Practice money needs a new device key on this phone.'
            )
        }
      }
      amount = await grantTokens(ctx, {
        kind: args.kind,
        left: left ?? 0,
        account,
        cents: args.cents,
        priceUsd,
        marginPct: args.marginPct,
        minGrant: BigInt(args.minGrantStroops),
        grants: allMine,
      })
      const counted = await countedGrants(ctx, {
        kind: args.kind,
        reader,
        mine,
      })
      const daily = BigInt(args.dailyBudgetStroops)
      if (saved) {
        // The gift backs exactly the amount that was signed, or nothing.
        if (amount < BigInt(saved.amount))
          practiceError(
            'PRACTICE_GIFT_TOO_SMALL',
            'The gift no longer covers the saved tip.'
          )
        if (
          !(await savedShareAllows(ctx, {
            daily,
            feeBudget: BigInt(args.dailyFeeBudgetStroops),
            gift: amount,
            day,
          }))
        )
          practiceError(
            'PRACTICE_BUSY',
            "Today's share for saved tips is given out."
          )
      }
      const kept = saved
        ? BigInt(0)
        : await moneyKeptForSaved(ctx, {
            daily,
            gift: tokensFor(args.cents, priceUsd, args.marginPct),
            day,
            now: args.now,
          })
      // `refillOffer` makes the same checks, so a press it offered is
      // refused here only when something changed since.
      const refusal =
        (refillTo && account
          ? await tabRefusal(ctx, {
              account,
              key: refillTo.key,
              counted,
              amount,
              day,
              kept,
            })
          : null) ??
        (await amountRefusal(ctx, {
          kind: args.kind,
          counted,
          amount,
          day,
          kept,
          budgets: {
            dailyBudgetStroops: daily,
            totalBudgetStroops: BigInt(args.totalBudgetStroops),
            readerDailyStroops: BigInt(args.readerDailyStroops),
            readerTotalStroops: BigInt(args.readerTotalStroops),
          },
        }))
      if (refusal) practiceError(refusal.code, refusal.message)
    }
    // A gift with a new key, or a new key that is not a proven renewal,
    // registers a key as the first grant does: the same consent.
    const keyCredentialId =
      credentialId ??
      (newKey && renews === null
        ? await passkeySessionCredential(ctx, {
            userId: args.userId,
            reader,
            passphrase: args.passphrase,
            sessionId: args.sessionId,
            now: args.now,
          })
        : null)
    // Every grant that signs commits the most its envelope may cost against
    // the day's fee budget, for everyone: key grants too, which no money
    // budget counts. Only a gift that raises a live key with its tokens
    // already there sends nothing (`practice.grant`), so it commits nothing.
    // Later grants may commit at most half the budget (`feeBudgetAllows`).
    const sends = !(
      args.kind === 'gift' &&
      amount === BigInt(0) &&
      raiseKeyId !== null
    )
    const fee = sends ? GRANT_FEE_COMMIT : BigInt(0)
    const feeRefused = await feeRefusal(ctx, {
      first: args.kind === 'session',
      mine: allMine,
      fee,
      day,
      budget: BigInt(args.dailyFeeBudgetStroops),
      kept: saved
        ? BigInt(0)
        : await feesKeptForSaved(ctx, {
            feeBudget: BigInt(args.dailyFeeBudgetStroops),
            day,
            now: args.now,
          }),
    })
    if (feeRefused) practiceError(feeRefused.code, feeRefused.message)
    // Only calls that passed every rule above reach the network.
    for (const [key, limit, windowMs] of [
      [`practice:hour:${args.userId}`, PER_USER_PER_HOUR, HOUR_MS],
      [`practice:day:${args.userId}`, PER_USER_PER_DAY, DAY_MS],
    ] as const) {
      const r = await consumeFixedWindow(ctx, key, limit, windowMs, args.now)
      if (!r.ok) {
        practiceError(
          'PRACTICE_RATE_LIMITED',
          `Too many requests. Try again in ${Math.ceil(r.retryAfterMs / 60_000)} min.`
        )
      }
    }
    if (amount > BigInt(0)) await addGiven(ctx, day, amount, saved !== null)
    if (fee > BigInt(0))
      await addDayFees(ctx, day, fee, args.kind, saved !== null)
    // The cents are counted from the first grant, before it is confirmed:
    // a tip taken before its confirmation is recorded is counted as spent
    // against zero cents, so it is refused and the figure never reads more
    // than can be tipped. The grant's cents are added when it is confirmed.
    if (args.kind === 'session')
      await ensurePracticeCents(ctx, args.userId, args.now)
    const grantId = await ctx.db.insert('practiceGrants', {
      userId: args.userId,
      reader,
      kind: args.kind,
      amount: amount.toString(),
      ...(fee > BigInt(0) ? { feeStroops: fee.toString() } : {}),
      ...(args.kind !== 'key' ? { cents: args.cents } : {}),
      ...(newKey && args.devicePublicKey
        ? { devicePublicKey: args.devicePublicKey }
        : {}),
      ...(raiseKeyId !== null ? { keyId: raiseKeyId } : {}),
      ...(renews !== null ? { replaces: renews } : {}),
      ...(!deployed ? { beforeDeploy: true } : {}),
      // The session that consented to a new key, checked again at the send.
      ...(args.sessionId ? { sessionId: args.sessionId } : {}),
      ...(keyCredentialId !== null ? { credentialId: keyCredentialId } : {}),
      ...(saved ? { savedTipId: saved._id } : {}),
      expectedEvent: raiseKeyId !== null ? 'gift_granted' : 'session_granted',
      day,
      // With no transaction there is no later event to recover from.
      // Commit the cents and the final row together, even if the action dies.
      status: sends ? 'pending' : 'sent',
      ...(!sends ? { indexedAt: args.now } : {}),
      createdAt: args.now,
      updatedAt: args.now,
    })
    if (saved) await ctx.db.patch(saved._id, { grantId, updatedAt: args.now })
    if (!sends) await addGrantedCents(ctx, args.userId, args.cents, args.now)
    // Existing requests returned before any budget check. A refusal
    // rolls back this entire reservation, including its fees and windows.
    if (connection) {
      await reserveConnection(ctx, {
        ...connection,
        amount,
        budget: BigInt(args.dailyBudgetStroops),
        grantId,
      })
    }
    // A hold signed before its gift is reserved is ready now (a hold signed
    // after it says so at its signature, `firstTips.sign`).
    if (
      args.kind === 'session' &&
      args.devicePublicKey &&
      (await signedHoldOfGift(ctx, {
        userId: args.userId,
        devicePublicKey: args.devicePublicKey,
        now: args.now,
      }))
    )
      noteStage('hold_ready')
    return {
      grantId,
      reader,
      raiseKeyId,
      newKey,
      deployed,
      amount: amount.toString(),
    }
  },
})

/** The mutation clock starts and checks the claim. After any wait for
 * deployment the run claims again, then reads the treasury sequence once
 * (at most 10 s). Only the current holder can reserve the envelope before
 * expiry. A late reply cannot displace a newer holder. */
export const SIGN_CLAIM_TTL_MS = 15_000

/**
 * Claims a grant for one run to sign (internal), with the checks that come
 * right before signing: no open alert, and the session the grant was asked
 * from still there, its consent not ended by a stop. `closed`: signed, sent
 * or closed meanwhile, so nothing is signed for it here. `busy`: another
 * run holds a live claim and signs it. Only the claiming run signs;
 * `markSigned` refuses any other.
 *
 * The treasury sends one gift at a time (`lib/sponsor/turns.ts`). `turn`:
 * another gift has the turn, so this one waits in line with no claim, and
 * its turn starts the run that sends it. `beside`: the account's deploy is not
 * recorded yet. Until it is signed the claim comes without the turn
 * (`turn: false`), which is asked for with the claim after the wait: a gift
 * that waits for its account holds up no other.
 */
export const claimToSign = internalMutation({
  args: {
    grantId: v.id('practiceGrants'),
    claim: v.string(),
    beside: v.optional(v.boolean()),
    now: v.number(),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | { ok: true; turn?: false }
    | { ok: false; why: 'closed' }
    | { ok: false; why: 'busy' }
    | { ok: false; why: 'turn' }
    | {
        ok: false
        why: 'refused'
        code: 'PRACTICE_NOT_READY' | 'SIGN_IN_AGAIN' | 'PRACTICE_TIP_ENDED'
      }
  > => {
    const now = Date.now()
    const row = await ctx.db.get(args.grantId)
    if (!row || row.status !== 'pending' || row.txHash) {
      return { ok: false, why: 'closed' }
    }
    if (
      row.signClaim !== undefined &&
      row.signClaim !== args.claim &&
      now - (row.signClaimAt ?? 0) < SIGN_CLAIM_TTL_MS
    ) {
      return { ok: false, why: 'busy' }
    }
    const { unexplained, unindexed } = await openAlerts(ctx, now)
    if (unexplained.length > 0 || unindexed.length > 0) {
      return { ok: false, why: 'refused', code: 'PRACTICE_NOT_READY' }
    }
    // A reader who signed out meanwhile has no device key left in that
    // browser; the gift comes with a new key at their next sign-in.
    if (!(await originLive(ctx, row))) {
      return { ok: false, why: 'refused', code: 'SIGN_IN_AGAIN' }
    }
    if (await keyConsentEnded(ctx, row)) {
      return { ok: false, why: 'refused', code: 'SIGN_IN_AGAIN' }
    }
    if (await isBackupIntakeClosed(ctx, row.userId)) {
      return { ok: false, why: 'refused', code: 'PRACTICE_NOT_READY' }
    }
    if (await savedTipOver(ctx, row, now)) {
      return { ok: false, why: 'refused', code: 'PRACTICE_TIP_ENDED' }
    }
    const turn = !args.beside || (await deploySent(ctx, row.reader))
    if (!turn) await leaveTurn(ctx, row._id)
    else {
      const asked = await askTurn(ctx, {
        account: 'treasury',
        ref: row._id,
        run: { kind: 'gift', grantId: row._id },
      })
      if (!asked.turn) {
        if (row.signClaim === args.claim)
          await ctx.db.patch(row._id, {
            signClaim: undefined,
            signClaimAt: undefined,
          })
        return { ok: false, why: 'turn' }
      }
    }
    await ctx.db.patch(args.grantId, {
      signClaim: args.claim,
      signClaimAt: now,
    })
    return { ok: true, ...(turn ? {} : { turn }) }
  },
})

/** Gives a claim back (internal): its run stopped before signing. */
export const releaseClaim = internalMutation({
  args: { grantId: v.id('practiceGrants'), claim: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.grantId)
    if (!row || row.txHash || row.signClaim !== args.claim) return
    await ctx.db.patch(args.grantId, {
      signClaim: undefined,
      signClaimAt: undefined,
    })
  },
})

/**
 * Whether a grant was signed or sent (internal). A run that signed nothing
 * answers "wait" when another run did, never a refusal.
 */
export const grantSignedOrSent = internalQuery({
  args: { grantId: v.id('practiceGrants') },
  handler: async (ctx, args): Promise<boolean> => {
    const row = await ctx.db.get(args.grantId)
    return row !== null && (row.status === 'sent' || row.txHash !== undefined)
  },
})

/**
 * Reserve the final envelope before signing. The hash closes the claim
 * permanently even if the action dies before it can sign or submit.
 * Older actions already in flight record their hash after signing.
 */
export const markSigned = internalMutation({
  args: {
    grantId: v.id('practiceGrants'),
    txHash: v.string(),
    beforeSign: v.optional(v.literal(true)),
    maxTime: v.number(),
    /** The run's claim (`claimToSign`), when it took one. */
    claim: v.optional(v.string()),
    /** The new key's last ledger, as the signed call registers it, from the
     * node's latest ledger. */
    validUntil: v.optional(v.number()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.grantId)
    if (!row || row.status !== 'pending' || row.txHash) {
      practiceError('PRACTICE_BAD_STATE', 'The grant is not awaiting signing.')
    }
    if (!(await originLive(ctx, row)))
      practiceError('SIGN_IN_AGAIN', 'Sign in again.')
    if (row.signClaim !== args.claim || (args.beforeSign && !args.claim)) {
      practiceError('PRACTICE_BAD_STATE', 'The grant is not awaiting signing.')
    }
    const now = Date.now()
    if (
      args.beforeSign &&
      (row.signClaimAt === undefined ||
        now - row.signClaimAt >= SIGN_CLAIM_TTL_MS)
    ) {
      // Release the unsigned reservation in the same write that checked
      // ownership. Throwing here would undo the release.
      await failGrant(ctx, row, { error: 'PRACTICE_CLAIM_EXPIRED', now })
      return 'expired' as const
    }
    // A stop from another device since the claim: nothing is signed yet.
    if (args.beforeSign && (await keyConsentEnded(ctx, row))) {
      practiceError('SIGN_IN_AGAIN', 'Sign in again with your passkey.')
    }
    if (args.beforeSign && (await isBackupIntakeClosed(ctx, row.userId))) {
      practiceError(
        'PRACTICE_NOT_READY',
        'Passkey recovery is in progress. Practice money resumes once recovery finishes.'
      )
    }
    // The reader took the saved tip back since the claim.
    if (args.beforeSign && (await savedTipOver(ctx, row, now))) {
      practiceError('PRACTICE_TIP_ENDED', 'The saved tip has ended.')
    }
    // A send with no upper time bound is a fault: it could land at any
    // time, so its outcome could never be proved. Refused here, before the
    // signature, so nothing is sent.
    if (!Number.isSafeInteger(args.maxTime) || !(args.maxTime > 0)) {
      practiceError(
        'PRACTICE_NO_TIME_BOUND',
        'The signed grant has no upper time bound.'
      )
    }
    await ctx.db.patch(args.grantId, {
      txHash: args.txHash,
      maxTime: args.maxTime,
      ...(args.validUntil !== undefined ? { validUntil: args.validUntil } : {}),
      signedAt: Math.floor(Date.now() / 1000),
      updatedAt: args.now,
    })
  },
})

export const finish = internalMutation({
  args: {
    grantId: v.id('practiceGrants'),
    /** The transaction that landed; absent with `noSend`. */
    txHash: v.optional(v.string()),
    /**
     * A later gift whose tokens were already there: nothing was sent, so
     * there is no event to index and no transaction to look up. `reserve`
     * closes such a gift itself. This serves an action of the build before
     * that is still running at a deploy.
     */
    noSend: v.optional(v.boolean()),
    keyId: v.optional(v.number()),
    ledger: v.optional(v.number()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.grantId)
    if (!row || row.status !== 'pending') return
    if (args.noSend && !(await originLive(ctx, row)))
      practiceError('SIGN_IN_AGAIN', 'Sign in again.')
    if (!args.noSend && !args.txHash) {
      practiceError('PRACTICE_BAD_STATE', 'A sent grant needs its transaction.')
    }
    // Only a gift that raises a live key sends nothing: no money, no hash,
    // no new device key, and the raised key's id.
    if (
      args.noSend &&
      (BigInt(row.amount) !== BigInt(0) ||
        row.txHash ||
        row.devicePublicKey ||
        row.keyId === undefined)
    ) {
      practiceError('PRACTICE_BAD_STATE', 'This grant sends money.')
    }
    await ctx.db.patch(args.grantId, {
      status: 'sent',
      ...(args.txHash ? { txHash: args.txHash } : {}),
      // Nothing on chain to wait for: never a never-indexed alert.
      ...(args.noSend ? { indexedAt: args.now } : {}),
      ...(args.keyId !== undefined ? { keyId: args.keyId } : {}),
      ...(args.ledger !== undefined ? { ledger: args.ledger } : {}),
      updatedAt: args.now,
    })
    await leaveTurn(ctx, row._id)
    await resolveConnection(ctx, row, 'keep')
    // The cents count once, when the grant is confirmed.
    if (row.cents) await addGrantedCents(ctx, row.userId, row.cents, args.now)
  },
})

/**
 * The first tip's prepare, run by `practice.grantFirst` once its grant is
 * sent and indexed: the same `prepareTabTip` that `tabs.prepareTip` runs,
 * for the same user, request id and fields, with the granted key. Any
 * refusal throws, writes nothing, and the page prepares as before
 * (`tabs.prepareTip`, the same request id). Only `tabs.submitTip` accepts
 * the tip.
 */
export const prepareFirstTip = internalMutation({
  args: {
    userId: v.id('users'),
    keyId: v.number(),
    ...tipFieldsValidator,
  },
  handler: async (ctx, args) => {
    const caller = await liveIdentity(ctx)
    if (!caller || caller.userId !== args.userId)
      throw new Error('Not authenticated')
    const { seenRevision, pressId, firstPressId, ...tip } = args
    return prepareAnswer(
      ctx,
      await prepareTabTip(ctx, {
        ...tip,
        press: pressOf({ seenRevision, pressId, firstPressId }),
        sessionId: caller.sessionId,
        now: Date.now(),
      })
    )
  },
})

async function ensurePracticeCents(
  ctx: MutationCtx,
  userId: Id<'users'>,
  now: number
) {
  const row = await ctx.db
    .query('practiceCents')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique()
  if (!row) {
    await ctx.db.insert('practiceCents', {
      userId,
      grantedCents: 0,
      spentCents: 0,
      updatedAt: now,
    })
  }
}

/**
 * Closes a grant as failed and returns its amount to the day's budget, and,
 * when nothing was signed or the node did not queue it (`noFee`), its fee
 * commitment to the day's fee budget, once: the row then holds no fee, and
 * asking again makes a new grant with its own commitment. A
 * grant with a hash may still land, so it stays pending unless `force` (the
 * network's answer is FAILED, or its time bound passed with no answer).
 */
export const fail = internalMutation({
  args: {
    grantId: v.id('practiceGrants'),
    error: v.string(),
    force: v.optional(v.boolean()),
    /** Signed, and known to charge no fee: the node did not queue it. */
    noFee: v.optional(v.boolean()),
    /** With `force`: the hash the caller signed or read. A row that holds
     * another hash is not the caller's to close. */
    txHash: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.grantId)
    if (!row || row.status !== 'pending') return
    if (row.txHash && !args.force) return
    if (row.txHash && args.txHash !== undefined && row.txHash !== args.txHash)
      return
    await failGrant(ctx, row, args)
  },
})

export async function failGrant(
  ctx: MutationCtx,
  row: Doc<'practiceGrants'>,
  args: { error: string; now: number; noFee?: boolean }
) {
  await leaveTurn(ctx, row._id, args.noFee ? NOT_QUEUED_PAUSE_MS : 0)
  // The indexer saw this grant's event: it landed, whatever the RPC says
  // now. It closes as sent, and its amount stays counted.
  if (row.indexedAt !== undefined) {
    console.error(
      JSON.stringify({
        code: 'PRACTICE_FAIL_REFUSED_INDEXED',
        txHash: row.txHash ?? null,
      })
    )
    await ctx.db.patch(row._id, { status: 'sent', updatedAt: args.now })
    await resolveConnection(ctx, row, 'keep')
    // It landed: its cents count, as `finish` would have counted them.
    if (row.cents) await addGrantedCents(ctx, row.userId, row.cents, args.now)
    return
  }
  // Before the status changes, so a first seeding of the total counts it.
  const forSaved = row.savedTipId !== undefined
  await addGiven(ctx, row.day, -BigInt(row.amount), forSaved)
  // Nothing signed, or not queued by the node (`NotQueued`): no fee can be
  // charged, so the commitment goes back. Any other signed grant closed by
  // force keeps it (a failed transaction pays).
  const feeBack = !row.txHash || args.noFee === true
  await resolveConnection(
    ctx,
    row,
    args.noFee ? 'not-queued' : feeBack ? 'unsent' : 'keep'
  )
  if (feeBack && row.feeStroops) {
    await addDayFees(ctx, row.day, -BigInt(row.feeStroops), row.kind, forSaved)
  }
  await ctx.db.patch(row._id, {
    // With a hash, the row itself says whether it still holds a fee
    // (`LATER_FEES_PER_DAY` counts those).
    ...(row.txHash && feeBack ? { feeStroops: undefined } : {}),
    status: 'failed',
    error: args.error.slice(0, 200),
    updatedAt: args.now,
  })
  // Its saved tip still waits: another gift may be asked for it.
  await giftFailedForTip(ctx, row, args.now)
  // A first gift refused for good can never back the first tip held for
  // its device key: that hold fails now, so the reader is not kept
  // waiting. One the node did not queue may still be asked again, so its
  // hold waits (`firstTips.check`).
  if (row.kind === 'session' && row.devicePublicKey && !args.noFee) {
    await failHoldsOfGift(ctx, {
      userId: row.userId,
      devicePublicKey: row.devicePublicKey,
      failure: args.error,
      now: args.now,
    })
  }
}

/** Pending grants older than `olderThanMs`, oldest first, from any day. */
export const readOpenGrants = (
  ctx: QueryCtx,
  args: { now: number; olderThanMs: number }
) =>
  ctx.db
    .query('practiceGrants')
    .withIndex('by_status_updated', (q) =>
      q.eq('status', 'pending').lt('updatedAt', args.now - args.olderThanMs)
    )
    .take(50)

export const openGrants = internalQuery({
  args: { now: v.number(), olderThanMs: v.number() },
  handler: async (ctx, args) => {
    const rows = await readOpenGrants(ctx, args)
    return rows.map((r) => ({
      grantId: r._id,
      kind: r.kind,
      txHash: r.txHash ?? null,
      maxTime: r.maxTime ?? 0,
      signedAt: r.signedAt ?? 0,
      updatedAt: r.updatedAt,
    }))
  },
})

/**
 * The user's grant made for this same device key, so asking again from the
 * same browser answers with that grant (or "still pending") instead of
 * making another. `session` looks only at the first grant. Null otherwise.
 *
 * A refill answers only the press that made it, on any day: its offer named
 * the reader's last grant, which is the one before it. A key that already
 * has practice money and comes with a later offer is no retry.
 */
async function readDeviceReplay(
  ctx: QueryCtx,
  args: {
    userId: Id<'users'>
    devicePublicKey: string
    kind: 'session' | 'gift' | 'key'
    /** `YYYY-MM-DD` (UTC): a daily grant replays only today's. */
    day: string
    /** The offer the press was for (`refillTarget`). */
    refillFor?: string
    passphrase: string
  }
) {
  const rows = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', args.userId))
    .collect()
  // Only the same call again: the same kind, and for a gift the same press,
  // or the same day from a caller that names none. Another use of the key is
  // refused by `reserve`.
  const samePress = (g: Doc<'practiceGrants'>) => {
    if (args.refillFor === undefined) return g.day === args.day
    const before = rows
      .filter((other) => other._creationTime < g._creationTime)
      .sort((a, b) => b._creationTime - a._creationTime)[0]
    return !!before && args.refillFor.split('.')[1] === before._id
  }
  const row = rows.find(
    (g) =>
      g.status !== 'failed' &&
      g.kind === args.kind &&
      g.devicePublicKey === args.devicePublicKey &&
      (args.kind !== 'gift' || samePress(g))
  )
  if (!row) return null
  const account = await passkeyAccountOf(ctx, args.userId, args.passphrase)
  const here = account?.contractId === row.reader ? account : null
  return {
    // A first grant can land before its account's deploy is recorded:
    // until then no tip can be accepted from it. An account that no longer
    // names the grant's address never opens there.
    account:
      row.kind !== 'session' || here?.deployed
        ? ('open' as const)
        : !here
          ? ('failed' as const)
          : here.feeOverCap
            ? ('fee' as const)
            : here.stage === 'failed' && !here.willRetry
              ? ('failed' as const)
              : ('opening' as const),
    kind: row.kind,
    status: row.status,
    txHash: row.txHash ?? null,
    ledger: row.ledger ?? null,
    amount: row.amount,
    keyId: row.keyId ?? null,
    validUntil: row.validUntil ?? null,
  }
}

export type DeviceReplay = NonNullable<
  Awaited<ReturnType<typeof readDeviceReplay>>
>

/** `readDeviceReplay` for an action: what a grant sent beside its account's
 * deploy answers (`practice.grantSteps`). `reserve` reads it itself. */
export const deviceReplay = internalQuery({
  args: {
    userId: v.id('users'),
    devicePublicKey: v.string(),
    kind: v.union(v.literal('session'), v.literal('gift'), v.literal('key')),
    day: v.string(),
    passphrase: v.string(),
  },
  handler: async (ctx, args): Promise<DeviceReplay | null> =>
    readDeviceReplay(ctx, args),
})

/**
 * The user's own passkey account, when this ask can be its first ask for
 * practice money: made minutes ago, asked from a session that account's
 * passkey made (`passkeySessionCredential`), and no first grant asked
 * before (a replay, or one `reserve` answers without a new grant). Null
 * otherwise. Whoever runs the account's deploy does not matter here.
 */
async function firstAskAccount(
  ctx: QueryCtx,
  args: {
    userId: Id<'users'>
    sessionId?: Id<'authSessions'>
    passphrase: string
    now: number
  }
) {
  const passkey = await passkeyAccountOf(ctx, args.userId, args.passphrase)
  if (!passkey || args.now - passkey.createdAt > UNDEPLOYED_ACCOUNT_MS) {
    return null
  }
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', args.userId))
    .collect()
  if (grants.some((g) => g.kind === 'session' && g.status !== 'failed')) {
    return null
  }
  try {
    await passkeySessionCredential(ctx, {
      userId: args.userId,
      reader: passkey.contractId,
      passphrase: args.passphrase,
      sessionId: args.sessionId,
      now: args.now,
    })
  } catch {
    return null
  }
  return passkey
}

/**
 * Marks a new passkey account's first ask for practice money, once per
 * account (`practiceFirstAsks`), for the signed-in caller: `first` for the
 * one ask that may read the treasury beside its reservation
 * (`practice.grantFirst`), `first_deployed` for that ask when the account is
 * already deployed (its send reads the treasury's account again itself, so
 * that read is not asked early), `no` for every other ask. The gate is
 * `firstAskAccount`, whoever runs the account's deploy. Two asks at once
 * both read the account's empty index range: one commits, the other runs
 * again and sees that row, so asks repeated or in parallel never mark twice.
 */
export const markFirstAsk = internalMutation({
  args: {
    passphrase: v.string(),
    now: v.number(),
    /** The reader the ask is for: another caller is not marked. */
    forAccount: forAccountArg,
  },
  handler: async (ctx, args): Promise<'first' | 'first_deployed' | 'no'> => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return 'no'
    if (args.forAccount !== userId) return 'no'
    const sessionId = (await getAuthSessionId(ctx)) ?? undefined
    const passkey = await firstAskAccount(ctx, {
      userId,
      ...(sessionId ? { sessionId } : {}),
      passphrase: args.passphrase,
      now: args.now,
    })
    if (!passkey) return 'no'
    const marked = await ctx.db
      .query('practiceFirstAsks')
      .withIndex('by_reader', (q) => q.eq('reader', passkey.contractId))
      .first()
    if (marked) return 'no'
    await ctx.db.insert('practiceFirstAsks', {
      reader: passkey.contractId,
      userId,
      at: args.now,
    })
    return passkey.deployed ? 'first_deployed' : 'first'
  },
})

/**
 * The account row whose first deploy a first grant's ask starts at once,
 * before its reservation (internal), or null. Only for an ask `reserve`
 * would take on who asks: the user's own passkey account, not deployed, no
 * deploy attempted yet (the deploy its scheduled run sends anyway), made
 * minutes ago, asked from a session that account's passkey made
 * (`passkeySessionCredential`), and no first grant asked before (a replay,
 * or one `reserve` answers without a new grant). The deploy's claim still
 * takes the first attempt only (`passkeyAccountStore.claimDeploy`).
 */
export const firstGrantDeployRow = internalQuery({
  args: {
    userId: v.id('users'),
    sessionId: v.optional(v.id('authSessions')),
    passphrase: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId)
    const verified = verifiedStellarAddress(user, args.passphrase)
    if (verified && StrKey.isValidContract(verified)) return null
    const passkey = await firstAskAccount(ctx, args)
    if (!passkey || passkey.stage !== 'pending') return null
    const row = await originalCredential(ctx, args.userId)
    const account = row?.account
    if (
      !row ||
      !account ||
      account.contractId !== passkey.contractId ||
      account.network !== args.passphrase ||
      account.stage !== 'pending' ||
      account.attempts !== 0 ||
      // Given back once: the scheduled run and its retries own it.
      account.givenBack
    )
      return null
    return row._id
  },
})

/** The sponsor's deploy of this address was simulated within its cap, signed
 * and recorded for its send, and it has not failed. */
async function deploySent(ctx: QueryCtx, reader: string): Promise<boolean> {
  const calls = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_reader', (q) => q.eq('reader', reader))
    .order('desc')
    .take(10)
  return calls.some(
    (d) =>
      d.call === 'deploy' &&
      d.txHash !== undefined &&
      (d.status === 'pending' || d.status === 'sent')
  )
}

/**
 * A grant reserved while the passkey account was not deployed yet, as the
 * continuation needs it (internal): null unless it is still pending and
 * unsigned.
 */
export const reservedGrant = internalQuery({
  args: { grantId: v.id('practiceGrants'), passphrase: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.grantId)
    if (!row || row.status !== 'pending' || row.txHash) return null
    const account = await passkeyAccountOf(ctx, row.userId, args.passphrase)
    return {
      userId: row.userId,
      kind: row.kind,
      reader: row.reader,
      amount: row.amount,
      devicePublicKey: row.devicePublicKey ?? null,
      raiseKeyId: row.keyId ?? null,
      // The account row must still name the reserved address.
      deployed:
        account !== null &&
        account.contractId === row.reader &&
        account.deployed,
      deploySent: await deploySent(ctx, row.reader),
      // Its account or the gift itself waits in line: its turn starts a run.
      waits:
        (await waitsForTurn(ctx, row.reader)) ||
        (await waitsForTurn(ctx, row._id)),
      gone: account === null || account.contractId !== row.reader,
      // Failed with no retry left; a retry to come keeps the send waiting,
      // unless the deploy's fee is over its cap (`feeOverCap`).
      failed:
        account !== null &&
        account.contractId === row.reader &&
        account.stage === 'failed' &&
        (!account.willRetry || account.feeOverCap === true),
      feeOverCap: account?.feeOverCap === true,
    }
  },
})

/** Whether the reader has a first grant closed as unknown and not proven. */
export const hasUnprovenClosedFirst = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, args): Promise<boolean> =>
    (
      await ctx.db
        .query('practiceGrants')
        .withIndex('by_user', (q) => q.eq('userId', args.userId))
        .collect()
    ).some(unprovenClosedFirst),
})

/**
 * The Tab proved that a first grant of this reader closed as unknown did
 * land: its key 0 is a granted key (`is_granted_key`), read after the Tab
 * refused a retry with `GrantAccountInUse`. Marks it proven
 * (`startProvenAt`), so its reader counts as started; nothing is reopened in
 * the budgets (it counted as given all along). Returns false when the
 * reader has no such grant.
 */
export const recordStartProven = internalMutation({
  args: { userId: v.id('users'), now: v.number() },
  handler: async (ctx, args): Promise<boolean> => {
    const rows = await ctx.db
      .query('practiceGrants')
      .withIndex('by_user', (q) => q.eq('userId', args.userId))
      .collect()
    let proven = false
    for (const g of rows) {
      if (unprovenClosedFirst(g)) {
        await ctx.db.patch(g._id, { startProvenAt: args.now })
        proven = true
      }
    }
    if (proven) {
      console.log(JSON.stringify({ code: 'PRACTICE_START_PROVEN' }))
    }
    return proven
  },
})

/**
 * False when the grant's originating session is no longer live (missing,
 * deleted, expired, or invalid binding), or when a stop from another device
 * ended its consent to a new key; true otherwise.
 */
export const grantSessionLive = internalQuery({
  args: { grantId: v.id('practiceGrants') },
  handler: async (ctx, args): Promise<boolean> => {
    const row = await ctx.db.get(args.grantId)
    if (!row || !(await originLive(ctx, row))) return false
    return !(await keyConsentEnded(ctx, row))
  },
})

/** Counts of open alerts (`openAlerts`), for readiness and the cron's log. */
export const alertState = internalQuery({
  args: { now: v.number() },
  handler: (ctx, args) => readAlertState(ctx, args.now),
})

async function readAlertState(ctx: QueryCtx, now: number) {
  const { unexplained, unindexed } = await openAlerts(ctx, now)
  return {
    unexplained: unexplained.length,
    unindexed: unindexed.length,
    /** Public identifiers only: event ids and transaction hashes. */
    unexplainedEvents: unexplained.map((u) => u.eventId),
    unindexedHashes: unindexed.map((g) => g.txHash ?? ''),
  }
}

/** The stored state the treasury's readiness check asks for, in one call. */
export const checkState = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, args) => ({
    alerts: await readAlertState(ctx, args.now),
    price: await cachedXlmPrice(ctx),
  }),
})

/**
 * Closes alerts after an operator has looked into them (internal): the
 * unexplained grant events named, and the sent grants named by transaction
 * hash whose event was never indexed. `note` says what was found.
 *
 *   bunx convex run practiceStore:acknowledgeAlerts '{"eventIds":["…"],"note":"…"}'
 */
/** How far past a grant's time bound the index must be before it is closed. */
export const STUCK_CLOSE_MARGIN_S = 10 * 60

/**
 * Closes a grant that stays pending after its time bound, because the
 * network's history moved past it before the reconciler could prove an
 * outcome (internal, for an operator; never callable by a reader).
 *
 * Only when the index's ledger clock (the current epoch's cursor,
 * `lastLedgerCloseTime`) is more than `STUCK_CLOSE_MARGIN_S` past the
 * grant's time bound: a ledger that starts before the bound can still
 * include the transaction, so the server's clock is never enough. Never a
 * grant whose event was already seen: the normal path closes that one.
 * A first grant closed this way can be tried again by its reader: if the
 * first did land, the Tab refuses the retry (`recordStartProven`).
 *
 * It closes as failed with an unknown outcome (`PRACTICE_CLOSED_UNKNOWN`)
 * and counts as landed everywhere: its amount stays in the caps, the day's
 * budget and the totals, and the next top-up counts its tokens. Its cents
 * are not credited. It ends the reader's wait, and fails the first tip held
 * for its device key. If its event is indexed later, the indexer reopens it
 * as sent and credits only its cents; the failed hold stays failed.
 *
 *   bunx convex run practiceStore:closeStuckGrant '{"txHash":"…","note":"…"}'
 */
export const closeStuckGrant = internalMutation({
  args: { txHash: v.string(), note: v.string() },
  handler: async (ctx, args) => {
    const note = args.note.trim().slice(0, 500)
    if (!note) practiceError('PRACTICE_INVALID', 'A note is required.')
    const row = await ctx.db
      .query('practiceGrants')
      .withIndex('by_tx_hash', (q) => q.eq('txHash', args.txHash))
      .first()
    if (
      !row ||
      row.status !== 'pending' ||
      row.indexedAt !== undefined ||
      row.maxTime === undefined ||
      !(row.maxTime > 0)
    ) {
      practiceError(
        'PRACTICE_BAD_STATE',
        'Only a pending grant, not seen by the index, with a time bound can be closed.'
      )
    }
    // The ledger clock of the current epoch's index, never the server's.
    const chain = readChainEnv()
    const cursor = (
      await ctx.db
        .query('chainCursor')
        .withIndex('by_network', (q) => q.eq('network', 'TESTNET'))
        .collect()
    ).find((c) => c.chainEpoch === chain.chainEpoch)
    if (
      !cursor ||
      !(cursor.lastLedgerCloseTime > row.maxTime + STUCK_CLOSE_MARGIN_S)
    ) {
      practiceError(
        'PRACTICE_BAD_STATE',
        "The index has not passed this grant's time bound by enough yet."
      )
    }
    const now = Date.now()
    await resolveConnection(ctx, row, 'keep')
    // No amount goes back: it counts as landed (`countsAsGiven`).
    await ctx.db.patch(row._id, {
      status: 'failed',
      error: 'PRACTICE_CLOSED_UNKNOWN',
      closedUnknownAt: now,
      alertNote: note,
      updatedAt: now,
    })
    // Closed for good, as any refused first gift: the first tip held for
    // its device key fails now, and Quilltip never asks for another first
    // gift on its own (`firstTips.check` asks only for a held hold).
    if (row.kind === 'session' && row.devicePublicKey) {
      await failHoldsOfGift(ctx, {
        userId: row.userId,
        devicePublicKey: row.devicePublicKey,
        failure: 'PRACTICE_CLOSED_UNKNOWN',
        now,
      })
    }
    // Whether its gift landed is not known: a saved tip never asks for a
    // second one, and ends unsent.
    const savedTip = row.savedTipId ? await ctx.db.get(row.savedTipId) : null
    if (savedTip) await endSavedTip(ctx, savedTip, 'other', now)
    console.log(
      JSON.stringify({
        code: 'PRACTICE_GRANT_CLOSED_UNKNOWN',
        txHash: args.txHash,
      })
    )
    return { closed: true }
  },
})

export const acknowledgeAlerts = internalMutation({
  args: {
    eventIds: v.optional(v.array(v.string())),
    txHashes: v.optional(v.array(v.string())),
    note: v.string(),
  },
  handler: async (ctx, args) => {
    const note = args.note.trim().slice(0, 500)
    if (!note) practiceError('PRACTICE_INVALID', 'A note is required.')
    const now = Date.now()
    let events = 0
    let grants = 0
    for (const eventId of args.eventIds ?? []) {
      const row = await ctx.db
        .query('practiceUnexplained')
        .withIndex('by_event', (q) => q.eq('eventId', eventId))
        .unique()
      if (row && row.acknowledgedAt === undefined) {
        await ctx.db.patch(row._id, { acknowledgedAt: now, note })
        events++
      }
    }
    for (const txHash of args.txHashes ?? []) {
      const row = await ctx.db
        .query('practiceGrants')
        .withIndex('by_tx_hash', (q) => q.eq('txHash', txHash))
        .first()
      if (
        row &&
        row.status === 'sent' &&
        row.indexedAt === undefined &&
        row.alertAcknowledgedAt === undefined
      ) {
        await ctx.db.patch(row._id, {
          alertAcknowledgedAt: now,
          alertNote: note,
        })
        grants++
      }
    }
    console.log(
      JSON.stringify({
        code: 'PRACTICE_ALERT_ACKNOWLEDGED',
        eventIds: args.eventIds ?? [],
        txHashes: args.txHashes ?? [],
        events,
        grants,
      })
    )
    return { events, grants }
  },
})

/** True when the index has seen this grant's event (`indexedAt`). */
export const grantSeen = internalQuery({
  args: { grantId: v.id('practiceGrants') },
  handler: async (ctx, args): Promise<boolean> =>
    (await ctx.db.get(args.grantId))?.indexedAt !== undefined,
})

/** True when the index has applied every event up to `ledger`. */
export const indexedThrough = internalQuery({
  args: { ledger: v.number(), chainEpoch: v.string() },
  handler: async (ctx, args): Promise<boolean> => {
    // Practice money is testnet only (`practiceConfig`); the current
    // epoch's cursor, never another epoch's.
    const cursor = (
      await ctx.db
        .query('chainCursor')
        .withIndex('by_network', (q) => q.eq('network', 'TESTNET'))
        .collect()
    ).find((c) => c.chainEpoch === args.chainEpoch)
    return cursor !== undefined && cursor.lastLedger >= args.ledger
  },
})
