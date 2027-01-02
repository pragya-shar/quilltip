/**
 * The off-chain tab ledger (docs/architecture/v2/03-tab-contract.md, sections
 * 3.4 to 3.7; 05-flows-and-admin.md, sections 5.5 to 5.9; 06-app-integration.md,
 * sections 6.2 and 6.3).
 *
 * - `prepareTabTip` and `submitTabTip` implement 5.6. `submitTabTip` enforces
 *   I-22 in one mutation: it re-checks every rule against the current state,
 *   so two submits that race on one tab are serialised by Convex and the
 *   second sees the first one's effect (a changed `seq`, balance or limit).
 * - On-chain facts (balance, key registration, payments) change only through
 *   the Tab event handlers in `tabEventHandlers.ts`; client input never sets
 *   them.
 * - Tab earnings per `(reader, key_id, writer)` follow the cumulative fee rule
 *   (I-31): `earned = netOf(paidOnChain)`, `pending = netOf(cumulative) −
 *   netOf(paidOnChain)` while the pair can settle, else 0.
 */
import {
  assertBackupKeyNotCut,
  isBackupIntakeClosed,
} from '../passkey/backupCut'
import { tipPresentationCopies } from '../profileCopies'
import { ConvexError } from 'convex/values'
import { StrKey } from '@stellar/stellar-sdk'
import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { tabReadyForOperation } from './tabReadiness'
import {
  creditAuthorEarnings,
  newRowTotalsFields,
  roundCents,
  tabShareCents,
} from '../authorEarnings'
import {
  creditTabTipTotals,
  notePairEarned,
  tabPaidDelta,
} from '../lifetimeEarnings'
import {
  isStellarAddressVerified,
  verifiedStellarAddress,
} from '../walletVerification'
import { syncPaidPart, syncReceiptMoney, type PaidPart } from './balanceFigures'
import { syncTipCountsForReceipt } from '../counts/sync'
import { readChainEnv, requireChainV2Enabled, type ChainEnv } from './env'
import { BPS_DENOMINATOR, FEE_BPS } from './fees'
import {
  CLIENT_REF_BYTES,
  highlightIdHex,
  isHexOfLength,
  newClientRefHex,
} from './ids'
import { firstTipHoldsEnabled, liveHoldOf, type HoldRow } from './firstTipHold'
import { liveSavedTip } from './savedReader'
import { sessionLives } from '../liveSession'
import {
  BY_WITHDRAWAL,
  changeRevision,
  idsOfPress,
  isEndedPage,
  isPresentId,
  keepPress,
  lastOtherChange,
  noteEndedByWithdrawal,
  oldId,
  presentRevision,
  pressOfId,
  pressRowOf,
  renewalOf,
  standingOf,
  textOfPrepare,
  type PresentRevision,
  type RenewalRow,
  type RevisionStep,
  type TipPress,
  type TipPressRow,
} from './tipRevision'
import {
  isSavedChoice,
  savedTipsEnabled,
  savedTipsOf,
  toldTipOf,
  type SavedRow,
} from './savedTip'
import {
  canonicalPassage,
  highlightSource,
  type HighlightInput,
} from './tipPrepare'
import type { TabReceiptStatus } from './schema'
import {
  MAX_RECEIPTS_PER_PAIR,
  loadAcceptor,
  networkIdOf,
  receiptLeafHex,
  receiptsRootHex,
  verifyEd25519,
  voucherPayloadBytes,
  type StoredReceipt,
} from './voucher'
import { hexToBytes } from './ids'

type EnvLike = Record<string, string | undefined>

/** Ledgers per day at the 5-second target close time (contracts/shared). */
export const DAY_LEDGERS = 17_280
export const LEDGER_SECONDS = 5
/** The contract accepts vouchers until `valid_until + SETTLE_GRACE`. */
export const SETTLE_GRACE_LEDGERS = 7 * DAY_LEDGERS
/** Convex stops accepting under a key 1 day before `valid_until` (3.5). */
export const ACCEPT_MARGIN_LEDGERS = DAY_LEDGERS
/** Contract maximum key lifetime (3.1). */
export const MAX_KEY_LIFETIME_LEDGERS = 30 * DAY_LEDGERS
/** A prepared tab tip must be submitted within this time. */
export const TAB_PREPARE_TTL_MS = 300_000
export const TIP_CLOSED_MARGIN_MS = 60_000
/**
 * Prepares of one kind (articles, or lines) a reader can have in the time in
 * which one can still be accepted. A prepare reads them all, so they have a
 * limit. Far above what a person can press.
 */
export const MOST_PREPARES = 100
/** In `otherOpen`: more tips than one read takes, so some may be open. */
export const MORE_OPEN = 'more'
/** A cached XLM price older than this is not used to price a tab tip. */
export const TAB_PRICE_MAX_AGE_MS = 30 * 60 * 1000
/**
 * How far ahead of the server's clock a price's time may be: the price is
 * stamped by the action that read it, whose clock can run a little ahead.
 */
export const TAB_PRICE_CLOCK_SKEW_MS = 5_000
/**
 * A reader's limits are set in dollars: the most one tip may be, and the
 * most a day's tips may add up to, converted to XLM at the price the tip is
 * quoted at. `TAB_TIP_MAX_CENTS` and `TAB_DAILY_LIMIT_CENTS` change them.
 */
export const DEFAULT_TAB_TIP_MAX_CENTS = 500
export const DEFAULT_TAB_DAILY_LIMIT_CENTS = 2000
/**
 * Bounds in XLM against a broken price (`TAB_TIP_MAX`, `TAB_DAILY_LIMIT`,
 * base units): 100 XLM a tip and 400 XLM a day, which are $5 and $20 at
 * $0.05 a Lumen. Above that price the dollar limits bind; below it these
 * do, so a price read far too low cannot turn a $5 tip into more than
 * 100 XLM.
 */
export const DEFAULT_TAB_DAILY_LIMIT = BigInt(4_000_000_000)
export const DEFAULT_TAB_TIP_MAX = BigInt(1_000_000_000)
/**
 * Most debit rows one absolute balance may read (`debitsAfter`). Far below
 * Convex's per-transaction read limit, which also has to cover the rest of
 * an indexer page. `TAB_DEBIT_SCAN_LIMIT` lowers it for tests.
 */
export const DEFAULT_DEBIT_SCAN_LIMIT = 1000

function debitScanLimit(): number {
  const value = Number(process.env.TAB_DEBIT_SCAN_LIMIT)
  return Number.isInteger(value) && value > 0
    ? Math.min(value, DEFAULT_DEBIT_SCAN_LIMIT)
    : DEFAULT_DEBIT_SCAN_LIMIT
}

/**
 * Debit rows one mutation may read and delete across all the events it
 * dispatches (an indexer page holds up to 250). Convex caps a transaction
 * at 32,000 documents read and 16,000 written; these leave room for every
 * other read and write of the page. `TAB_DEBIT_READ_BUDGET` lowers the
 * read budget for tests.
 */
export const DEFAULT_DEBIT_READ_BUDGET = 8000
export const DEFAULT_DEBIT_DELETE_BUDGET = 2000

/**
 * Prepares the end of a withdrawal looks at (`noteClosingEnd`): the reader's
 * newest of each kind, and all of them in one mutation. A reader can hold
 * thousands open, and a page that needs more look-ups than Convex allows
 * (4,096) is not stored at all. One prepare takes up to 5, and 250 ends of a
 * withdrawal take 3,501. An older one is refused at its submit.
 */
export const CLOSING_PREPARES = 25
export const DEFAULT_CLOSING_BUDGET = 100

export type DebitBudget = {
  reads: number
  deletes: number
  /** Prepares looked at when a withdrawal ends. */
  closings: number
  /** Read by the first end of a withdrawal, for every other one. */
  renewal?: RenewalRow | null
}

/** A fresh budget for one mutation. */
export function newDebitBudget(): DebitBudget {
  const value = Number(process.env.TAB_DEBIT_READ_BUDGET)
  return {
    reads:
      Number.isInteger(value) && value >= 0
        ? Math.min(value, DEFAULT_DEBIT_READ_BUDGET)
        : DEFAULT_DEBIT_READ_BUDGET,
    deletes: DEFAULT_DEBIT_DELETE_BUDGET,
    closings: DEFAULT_CLOSING_BUDGET,
  }
}

/**
 * Tips of one pair that can wait for their settlement at one time. The event
 * that pays a pair marks each of them in one mutation, and that mutation can
 * read 16 MiB. With the largest rows the app can store, 60 beside 196 paid
 * tips read about 12, and 83 do not fit. Paid tips do not count
 * (`MAX_RECEIPTS_PER_PAIR` counts them all).
 */
export const MAX_WAITING_TIPS = 60

/**
 * Tips of the pairs that one mutation closes unpaid at most, the paid ones
 * too. A pair that is over it alone still goes, alone. With the largest rows
 * the app can store, 100 waiting tips read about 13 of the 16 MiB.
 */
export const MAX_CLOSE_TIPS = 100

/** Covered debit rows deleted per absolute balance (`pruneBalanceDebits`). */
export const DEBIT_PRUNE_BATCH = 500
/** Covered debit rows deleted with each new debit, so a backlog drains. */
export const DEBIT_PRUNE_STEP = 8

const ZERO = BigInt(0)
const STROOPS_PER_XLM = 10_000_000

export function tabError(
  code: string,
  message: string,
  more: { because?: 'withdrawal' } = {}
): never {
  throw new ConvexError({ code, message, ...more })
}

/** A refusal writes nothing, so it brings the reader's present number. */
function revisionError(
  code: string,
  message: string,
  present: PresentRevision,
  more: { because?: 'withdrawal'; earlierTipSent?: true } = {}
): never {
  const { revision: tipRevision } = present
  throw new ConvexError({ code, message, tipRevision, ...more })
}

/** The tip under this id belongs to another press, which this call does not
 * name. Nothing was changed. */
export function anotherPress(): never {
  tabError('TAB_ANOTHER_PRESS', 'Another press has this tip.')
}

// ---------------------------------------------------------------------------
// Numbers and settings

/** `x − floor(x × 250 / 10,000)`: the writer's share of a cumulative amount. */
export function netOf(x: bigint): bigint {
  return x - (x * BigInt(FEE_BPS)) / BigInt(BPS_DENOMINATOR)
}

function big(value: string): bigint {
  return BigInt(value)
}

function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b
}

function positiveSetting(env: EnvLike, name: string, fallback: bigint) {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  if (!/^[1-9][0-9]{0,30}$/.test(raw)) {
    tabError('TAB_CONFIG_INVALID', `${name} must be a positive integer.`)
  }
  return BigInt(raw)
}

export type TabLimits = { dailyLimit: bigint; tipMax: bigint }

function positiveCents(env: EnvLike, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  if (!/^[1-9][0-9]{0,5}$/.test(raw)) {
    tabError('TAB_CONFIG_INVALID', `${name} must be a positive whole cents.`)
  }
  return Number(raw)
}

/** The most rows of one kind that a look at the tips of all readers reads. */
export const MOST_TIP_ROWS = 2_000
/** What such a look leaves of the bytes one transaction may read. A row holds
 * its line, so a few hundred can be as long as thousands of others. */
const TIP_BYTES_LEFT = 4 * 1024 * 1024

/**
 * The tips from a balance in this list, `most` of them at most. A wallet tip
 * waits in the same list and has no number: it is read past, and counts for
 * the rows alone. `more`: the list was not read to its end.
 */
async function balanceTips(
  ctx: QueryCtx,
  list: AsyncIterable<TipRow>,
  most: number
): Promise<{ tips: TipRow[]; more: boolean }> {
  const tips: TipRow[] = []
  let rows = 0
  for await (const row of list) {
    const counts = row.channel === 'tab'
    if (rows === MOST_TIP_ROWS || (counts && tips.length === most))
      return { tips, more: true }
    if (rows % 32 === 0) {
      const { bytesRead } = await ctx.meta.getTransactionMetrics()
      if (bytesRead.remaining < TIP_BYTES_LEFT) return { tips, more: true }
    }
    rows += 1
    if (counts) tips.push(row)
  }
  return { tips, more: false }
}

/** The most tips of one kind that a count of the last day looks at. */
export const MOST_OF_A_DAY = 1_000

/**
 * The tips from a balance that pages prepared since then, by whether the page
 * named a number: null counts as one. A tip with nothing kept of its press was
 * prepared by an earlier release, for one of its pages.
 */
export async function preparesByPage(
  ctx: QueryCtx,
  since: number
): Promise<{ old: number; new: number; more: boolean }> {
  const found = { old: 0, new: 0, more: false }
  for (const table of ['tips', 'highlightTips'] as const) {
    const { tips, more } = await balanceTips(
      ctx,
      ctx.db
        .query(table)
        .withIndex('by_creation_time', (q) => q.gte('_creationTime', since))
        .order('desc'),
      MOST_OF_A_DAY
    )
    if (more) found.more = true
    for (const row of tips) {
      const { seen = 'none' } = (await pressRowOf(ctx, row._id)) ?? {}
      // The server's own, from a held or a saved tip, is no page's press.
      if (seen !== 'server') found[seen === 'none' ? 'old' : 'new'] += 1
    }
  }
  return found
}

/** The most tips of one kind that a renewal of the numbers looks at. */
export const MOST_RENEWAL_TIPS = 200

/**
 * The tips from a balance, of every reader, that may still be accepted: by
 * their time alone, the margin of a submit on its way included. `more`: a
 * list was too long to read to its end, so there may be others.
 */
export async function openPrepares(
  ctx: QueryCtx,
  now: number
): Promise<{ open: number; more: boolean; lastEndsAt: number | null }> {
  const lives = TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS
  const found = { open: 0, more: false, lastEndsAt: null as number | null }
  for (const table of ['tips', 'highlightTips'] as const) {
    const { tips, more } = await balanceTips(
      ctx,
      ctx.db
        .query(table)
        .withIndex('by_status_created', (q) =>
          q.eq('status', 'PREPARED').gte('createdAt', now - lives)
        )
        .order('desc'),
      MOST_RENEWAL_TIPS
    )
    if (more) found.more = true
    for (const row of tips) {
      found.open += 1
      found.lastEndsAt = Math.max(found.lastEndsAt ?? 0, row.createdAt + lives)
    }
  }
  return found
}

/** The events that end a withdrawal, and how many of each a look reads. */
const WITHDRAWAL_ENDS = ['withdraw_cancelled', 'withdrawn']
const MOST_WITHDRAWAL_ENDS = 50

/**
 * Whether the numbers were renewed and no older release did since what changes
 * one here: it changes none, and keeps nothing of a press. A tip it prepared
 * has no row in `tipPresses`, and one it accepted has no acceptance there. The
 * end of a withdrawal does not say which release read it, so after one the
 * numbers do not stand. Only the newest ends by ledger are read: one that was
 * read late can stand behind them unseen. Nor do the numbers stand where the
 * tips since then are too many.
 */
export async function renewalStands(ctx: QueryCtx): Promise<boolean> {
  const { renewedAt } = (await renewalOf(ctx)) ?? {}
  if (renewedAt === undefined) return false
  for (const type of WITHDRAWAL_ENDS) {
    const ends = await ctx.db
      .query('chainEvents')
      .withIndex('by_type_ledger', (q) => q.eq('type', type))
      .order('desc')
      .take(MOST_WITHDRAWAL_ENDS)
    if (ends.some((end) => (end.firstHandledAt ?? 0) >= renewedAt)) return false
  }
  for (const table of ['tips', 'highlightTips'] as const) {
    const { tips, more } = await balanceTips(
      ctx,
      ctx.db
        .query(table)
        .withIndex('by_creation_time', (q) =>
          q.gte('_creationTime', renewedAt)
        ),
      MOST_RENEWAL_TIPS
    )
    if (more) return false
    for (const row of tips) {
      const press = await pressRowOf(ctx, row._id)
      if (!press || (wasAccepted(row) && !press.acceptance)) return false
    }
  }
  return true
}

/** The most first tips saved since then that such a look reads. */
export const MOST_SAVED_SINCE = 50

/**
 * What an older release began since then. While new tips are held back that is
 * nothing, so a tip here says that the pause did not hold all the time. That
 * release keeps nothing of a press: a tip it prepared has no row in
 * `tipPresses`, and nothing leads from the tip that an open page still offers
 * to it. A first tip that was saved before then is none of them, whoever sent
 * it: its names were joined when it was saved. One saved since then counts by
 * its save. `more`: there may be others.
 */
export async function olderTips(
  ctx: QueryCtx,
  since: number
): Promise<{ count: number; more: boolean }> {
  const saved = await ctx.db
    .query('savedTips')
    .withIndex('by_creation_time', (q) => q.gte('_creationTime', since))
    .take(MOST_SAVED_SINCE)
  const found = { count: saved.length, more: saved.length === MOST_SAVED_SINCE }
  for (const table of ['tips', 'highlightTips'] as const) {
    const { tips, more } = await balanceTips(
      ctx,
      ctx.db
        .query(table)
        .withIndex('by_creation_time', (q) => q.gte('_creationTime', since)),
      MOST_RENEWAL_TIPS
    )
    if (more) found.more = true
    for (const row of tips) {
      if (await pressRowOf(ctx, row._id)) continue
      const own = await ctx.db
        .query('savedTips')
        .withIndex('by_request', (q) => q.eq('requestId', row.requestId!))
        .first()
      if (own?.tipRowId !== row._id) found.count += 1
    }
  }
  return found
}

/**
 * Whether an operator holds back new tips (`TAB_NEW_TIPS_PAUSED`,
 * docs/SETUP.md). Any value but `false` does, so a typing fault stops tips and
 * never lets one through.
 */
export function newTipsPaused(env: EnvLike = process.env): boolean {
  return !['', 'false'].includes(env.TAB_NEW_TIPS_PAUSED?.trim() ?? '')
}

/** The daily limit in US cents (`TAB_DAILY_LIMIT_CENTS`). */
export function tabDailyLimitCents(env: EnvLike = process.env): number {
  return positiveCents(
    env,
    'TAB_DAILY_LIMIT_CENTS',
    DEFAULT_TAB_DAILY_LIMIT_CENTS
  )
}

/**
 * The limits in base units: the dollar limits at `priceUsd`, never above
 * the XLM guards. With no price only the guards apply (and no tip is priced
 * without one).
 */
export function tabLimits(
  env: EnvLike = process.env,
  priceUsd: number | null = null
): TabLimits {
  const guards = {
    dailyLimit: positiveSetting(
      env,
      'TAB_DAILY_LIMIT',
      DEFAULT_TAB_DAILY_LIMIT
    ),
    tipMax: positiveSetting(env, 'TAB_TIP_MAX', DEFAULT_TAB_TIP_MAX),
  }
  const tipCents = positiveCents(
    env,
    'TAB_TIP_MAX_CENTS',
    DEFAULT_TAB_TIP_MAX_CENTS
  )
  const dailyCents = positiveCents(
    env,
    'TAB_DAILY_LIMIT_CENTS',
    DEFAULT_TAB_DAILY_LIMIT_CENTS
  )
  if (priceUsd === null || !(priceUsd > 0) || !Number.isFinite(priceUsd))
    return guards
  const min = (a: bigint, b: bigint) => (a < b ? a : b)
  return {
    tipMax: min(guards.tipMax, centsToStroops(tipCents, priceUsd)),
    dailyLimit: min(guards.dailyLimit, centsToStroops(dailyCents, priceUsd)),
  }
}

/**
 * The keys a reader's lists show, in key id order: the newest 200 (each
 * renewal adds one, for the list's history), and the live keys beyond
 * them: not turned off and not ended at the indexer's latest ledger, read
 * through their own index so turned-off or ended keys never fill the
 * slots. Each read is at most 200 rows. Past 200 live keys at once (about
 * 200 devices, since a renewal retires a device's older key) the live keys
 * that end soonest are left out, and show once a newer one is turned off.
 * `ledger` is null when the indexer has no ledger: then no key counts as
 * ended.
 */
export async function listedKeys(
  ctx: QueryCtx,
  accountId: Id<'tabAccounts'>,
  ledger: number | null
): Promise<Doc<'tabSessionKeys'>[]> {
  const newest = await ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) => q.eq('tabAccountId', accountId))
    .order('desc')
    .take(200)
  const live = await ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_live', (q) =>
      q
        .eq('tabAccountId', accountId)
        .eq('revoked', false)
        .gt('validUntilLedger', ledger ?? 0)
    )
    .order('desc')
    .take(200)
  const byId = new Map<number, Doc<'tabSessionKeys'>>()
  for (const key of [...newest, ...live]) byId.set(key.keyId, key)
  return [...byId.values()].sort((a, b) => a.keyId - b.keyId)
}

/** Pairs of the newest keys, read for the list's history. */
export const NEWEST_PAIRS = 200
/** Pairs of live keys, read through their keys. */
export const LIVE_PAIRS = 400

/**
 * The pairs a reader's tab answer lists, in index order (key id, then
 * writer): the pairs of the newest keys, at most 200, for their history,
 * and every pair of the live keys among `keys` (not turned off and not
 * ended at `ledger`), read key by key through `by_pair`, newest key first,
 * so a long history of older pairs never pushes out the pairs a browser
 * still tips through. Past 400 pairs on live keys at once, the pairs of
 * the oldest live keys are left out. A pair row holds up to 256 leaf
 * hashes, so the two reads, at most 600 rows, stay inside a query's read
 * limit. `ledger` is null when the indexer has no ledger: then no key
 * counts as ended.
 */
export async function listedPairs(
  ctx: QueryCtx,
  accountId: Id<'tabAccounts'>,
  keys: Doc<'tabSessionKeys'>[],
  ledger: number | null
): Promise<Doc<'tabVouchers'>[]> {
  const newest = await ctx.db
    .query('tabVouchers')
    .withIndex('by_pair', (q) => q.eq('tabAccountId', accountId))
    .order('desc')
    .take(NEWEST_PAIRS)
  const liveKeyIds = keys
    .filter((k) => !k.revoked && k.validUntilLedger > (ledger ?? 0))
    .map((k) => k.keyId)
    .sort((a, b) => b - a)
  const live: Doc<'tabVouchers'>[] = []
  for (const keyId of liveKeyIds) {
    if (live.length >= LIVE_PAIRS) break
    live.push(
      ...(await ctx.db
        .query('tabVouchers')
        .withIndex('by_pair', (q) =>
          q.eq('tabAccountId', accountId).eq('keyId', keyId)
        )
        .take(LIVE_PAIRS - live.length))
    )
  }
  const byId = new Map<Id<'tabVouchers'>, Doc<'tabVouchers'>>()
  for (const pair of [...newest, ...live]) byId.set(pair._id, pair)
  return [...byId.values()].sort(
    (a, b) =>
      a.keyId - b.keyId ||
      (a.writerAddress < b.writerAddress
        ? -1
        : a.writerAddress > b.writerAddress
          ? 1
          : 0)
  )
}

/**
 * A request priced in dollars (adding money, a device approval's cap) is
 * prepared only while the cached price is younger than a tip's, by this
 * server's clock: the client converts with that price, so a wrong browser
 * clock cannot make an old price convert.
 */
/**
 * A price a tab request may use: a positive finite figure, read at most
 * `TAB_PRICE_MAX_AGE_MS` ago. A time further ahead than the clock skew, or
 * not a number, is no usable price either.
 */
export function tabPriceIsFresh(
  price: { priceUsd: number; fetchedAt: number },
  now: number
): boolean {
  return (
    price.priceUsd > 0 &&
    Number.isFinite(price.priceUsd) &&
    Number.isFinite(price.fetchedAt) &&
    price.fetchedAt - now <= TAB_PRICE_CLOCK_SKEW_MS &&
    now - price.fetchedAt <= TAB_PRICE_MAX_AGE_MS
  )
}

export async function requireFreshPrice(
  ctx: QueryCtx,
  now: number
): Promise<void> {
  const price = await ctx.db.query('xlmPriceCache').first()
  if (!price || !tabPriceIsFresh(price, now))
    tabError('TAB_PRICE_UNAVAILABLE', 'No current XLM price is available.')
}

/** The UTC day `YYYY-MM-DD` of a timestamp. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

export type TabChain = ChainEnv & {
  tabContractId: string
  tokenContractId: string
}

export function requireTabChain(env?: EnvLike): TabChain {
  const chain = requireChainV2Enabled(env)
  if (!chain.tabContractId || !chain.tokenContractId) {
    tabError(
      'CHAIN_CONFIG_MISSING',
      'TAB_CONTRACT_ID and TOKEN_CONTRACT_ID must be set.'
    )
  }
  return chain as TabChain
}

/**
 * The current ledger, estimated from the indexer cursor. Acceptance is
 * refused while the indexer is stopped, because the balance and key state
 * may then be behind the chain.
 */
export async function currentLedgerEstimate(
  ctx: QueryCtx,
  chain: Pick<ChainEnv, 'network' | 'chainEpoch'>,
  now: number
): Promise<number> {
  const cursor = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  if (
    !cursor ||
    cursor.chainEpoch !== chain.chainEpoch ||
    cursor.status === 'BEHIND_RETENTION' ||
    cursor.status === 'RESET_DETECTED' ||
    cursor.latestLedger <= 0
  ) {
    tabError(
      'TAB_CHAIN_STATE_UNKNOWN',
      'The tab ledger is not in step with the chain. Try again later.'
    )
  }
  const elapsed = Math.max(0, now - cursor.updatedAt)
  return cursor.latestLedger + Math.floor(elapsed / (LEDGER_SECONDS * 1000))
}

// ---------------------------------------------------------------------------
// Lookups

/**
 * The balance contract of a settlement. A row recorded before it named its
 * contract takes it from its own vouchers, which always name theirs: the
 * setting may name another contract since. The setting counts only when none
 * of them exists any more.
 */
export async function contractOfSettlement(
  ctx: QueryCtx,
  settlement: Pick<Doc<'tabSettlements'>, 'tabContractId' | 'voucherIds'>
): Promise<string | null> {
  if (settlement.tabContractId) return settlement.tabContractId
  for (const id of settlement.voucherIds) {
    const voucher = await ctx.db.get(id)
    if (voucher) return voucher.tabContractId
  }
  return readChainEnv().tabContractId
}

/**
 * A reader's account in one balance contract and chain epoch, by that exact
 * key. A reader can hold an account in each, so the caller always names the
 * contract, from the event, the settlement or the request it works for. There
 * is no default here: a caller that forgets the contract does not compile.
 */
export async function tabAccountForReader(
  ctx: QueryCtx,
  of: { readerAddress: string; tabContractId: string; chainEpoch: string }
): Promise<Doc<'tabAccounts'> | null> {
  return ctx.db
    .query('tabAccounts')
    .withIndex('by_reader_contract', (q) =>
      q
        .eq('readerAddress', of.readerAddress)
        .eq('tabContractId', of.tabContractId)
        .eq('chainEpoch', of.chainEpoch)
    )
    .first()
}

export async function tabKey(
  ctx: QueryCtx,
  tabAccountId: Id<'tabAccounts'>,
  keyId: number
): Promise<Doc<'tabSessionKeys'> | null> {
  return ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) =>
      q.eq('tabAccountId', tabAccountId).eq('keyId', keyId)
    )
    .first()
}

export async function tabVoucher(
  ctx: QueryCtx,
  tabAccountId: Id<'tabAccounts'>,
  keyId: number,
  writerAddress: string
): Promise<Doc<'tabVouchers'> | null> {
  return ctx.db
    .query('tabVouchers')
    .withIndex('by_pair', (q) =>
      q
        .eq('tabAccountId', tabAccountId)
        .eq('keyId', keyId)
        .eq('writerAddress', writerAddress)
    )
    .first()
}

export async function pairReceipts(
  ctx: QueryCtx,
  voucher: Pick<Doc<'tabVouchers'>, 'tabAccountId' | 'keyId' | 'writerAddress'>
): Promise<Doc<'tabReceipts'>[]> {
  return ctx.db
    .query('tabReceipts')
    .withIndex('by_pair_seq', (q) =>
      q
        .eq('tabAccountId', voucher.tabAccountId)
        .eq('keyId', voucher.keyId)
        .eq('writerAddress', voucher.writerAddress)
    )
    .take(MAX_RECEIPTS_PER_PAIR + 1)
}

/** The only user that verified `address` on this network, if exactly one. */
export async function uniqueVerifiedUser(
  ctx: QueryCtx,
  address: string,
  passphrase: string
): Promise<Doc<'users'> | null> {
  const matches = (
    await ctx.db
      .query('users')
      .withIndex('by_stellar_address', (q) => q.eq('stellarAddress', address))
      .take(50)
  ).filter((user) => isStellarAddressVerified(user, passphrase))
  return matches.length === 1 ? matches[0]! : null
}

export async function insertTabAccount(
  ctx: MutationCtx,
  args: {
    network: 'TESTNET' | 'MAINNET'
    chainEpoch: string
    userId: Id<'users'>
    readerAddress: string
    tabContractId: string
    now: number
  }
): Promise<Doc<'tabAccounts'>> {
  const id = await ctx.db.insert('tabAccounts', {
    network: args.network,
    chainEpoch: args.chainEpoch,
    userId: args.userId,
    readerAddress: args.readerAddress,
    tabContractId: args.tabContractId,
    status: 'OPEN',
    confirmedBalance: '0',
    outstanding: '0',
    acceptedToday: '0',
    acceptedDay: utcDay(args.now),
    settledSinceBalance: [],
    pendingKeys: [],
    createdAt: args.now,
    updatedAt: args.now,
  })
  return (await ctx.db.get(id))!
}

// ---------------------------------------------------------------------------
// Eligibility (I-22)

type TipCheckArgs = {
  userId: Id<'users'>
  articleId: Id<'articles'>
  keyId: number
  amount: bigint
  /** The tip in US cents, as the reader chose it. */
  amountCents: number
  /** The price the tip was quoted at (the server's cached price at
   * prepare, stored on the tip): the dollar limits use it. */
  priceUsd: number | null
  now: number
  env?: EnvLike
}

export type TipCheck = {
  chain: TabChain
  user: Doc<'users'>
  readerAddress: string
  account: Doc<'tabAccounts'>
  key: Doc<'tabSessionKeys'> & { publicKey: string }
  article: Doc<'articles'>
  chainArticle: Doc<'chainArticles'>
  author: Doc<'users'>
  writerAddress: string
  voucher: Doc<'tabVouchers'> | null
  seq: number
  cumulativeBefore: bigint
  minTip: bigint
  acceptedToday: bigint
  /** Accepted today in cents, before this tip. */
  acceptedTodayCents: number
  /** Tab `acceptor_keys` from the last config refresh, if read. */
  acceptorKeys: string[] | undefined
}

/** Registration survives unpublishing, so check the article itself. */
export async function requirePublishedTipArticle(
  ctx: QueryCtx,
  articleId: Id<'articles'>
): Promise<Doc<'articles'>> {
  const article = await ctx.db.get(articleId)
  if (!article || !article.published) {
    tabError('TAB_ARTICLE_UNKNOWN', 'Article not found.')
  }
  return article
}

/**
 * The article must be published and registered in this epoch, with no
 * self-tip, no splits and a verified payout address. `checkTabTip` runs these checks;
 * a held first tip runs them before its account exists (`firstTips.hold`).
 */
export async function checkTipArticle(
  ctx: QueryCtx,
  chain: Pick<ChainEnv, 'chainEpoch' | 'passphrase'>,
  articleId: Id<'articles'>,
  reader: { userId: Id<'users'>; address: string }
): Promise<{
  article: Doc<'articles'>
  chainArticle: Doc<'chainArticles'>
  author: Doc<'users'>
  writerAddress: string
}> {
  const article = await requirePublishedTipArticle(ctx, articleId)
  const chainArticle = (
    await ctx.db
      .query('chainArticles')
      .withIndex('by_article', (q) => q.eq('articleId', articleId))
      .take(20)
  ).find((row) => row.chainEpoch === chain.chainEpoch)
  if (!chainArticle || chainArticle.status !== 'REGISTERED') {
    tabError(
      'TAB_ARTICLE_NOT_REGISTERED',
      'Tips are not enabled for this article.'
    )
  }
  const writerAddress = chainArticle.authorAddress
  if (article.authorId === reader.userId || writerAddress === reader.address) {
    tabError('TAB_SELF_TIP', 'You cannot tip your own article.')
  }
  if (
    chainArticle.splits.length > 1 ||
    chainArticle.splits.some((s) => s.recipient !== writerAddress)
  ) {
    tabError(
      'TAB_ARTICLE_HAS_SPLITS',
      'This article pays several recipients. Use a direct tip instead.'
    )
  }
  const author = await ctx.db.get(article.authorId)
  if (
    !author ||
    verifiedStellarAddress(author, chain.passphrase) !== writerAddress
  ) {
    tabError(
      'TAB_WRITER_UNVERIFIED',
      "The writer's payout address is not verified."
    )
  }
  return { article, chainArticle, author, writerAddress }
}

/**
 * Every acceptance rule except the signature. Prepare and submit both call
 * it; submit calls it again inside the accepting mutation.
 */
export async function checkTabTip(
  ctx: QueryCtx,
  args: TipCheckArgs
): Promise<TipCheck> {
  const chain = requireTabChain(args.env)
  const config = await ctx.db
    .query('chainConfig')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  if (!config || config.chainEpoch !== chain.chainEpoch || !config.minTip) {
    tabError('CHAIN_CONFIG_MISSING', 'The chain configuration is not loaded.')
  }
  // Keys, settlement and the Tab's state: the check the screens read
  // (`tabReady`), so a tip is not prepared or accepted that cannot settle.
  // With the clock too: a state that is no longer refreshed stops counting
  // here as it does for a top-up, since the Tab may have been paused since.
  if (!tabReadyForOperation(args.env ?? process.env, config, args.now)) {
    tabError('TAB_NOT_READY', 'Quick tips are unavailable right now.')
  }
  const minTip = BigInt(config.minTip)
  // No limit is ever computed without the tip's price.
  if (
    args.priceUsd === null ||
    !(args.priceUsd > 0) ||
    !Number.isFinite(args.priceUsd)
  ) {
    tabError('TAB_PRICE_UNAVAILABLE', 'No current XLM price is available.')
  }
  const limits = tabLimits(args.env, args.priceUsd)
  const dailyCents = tabDailyLimitCents(args.env)

  const user = await ctx.db.get(args.userId)
  const readerAddress = verifiedStellarAddress(user, chain.passphrase)
  if (!user || !readerAddress) {
    tabError('TAB_READER_UNVERIFIED', 'Verify your Stellar wallet first.')
  }

  const account = await tabAccountForReader(ctx, {
    readerAddress,
    tabContractId: chain.tabContractId,
    chainEpoch: chain.chainEpoch,
  })
  if (!account || account.userId !== user._id) {
    tabError('TAB_NO_ACCOUNT', 'Open a tab first.')
  }
  if (account.status !== 'OPEN') {
    tabError(
      account.status === 'CLOSING' ? 'TAB_CLOSING' : 'TAB_CLOSED',
      'This tab is closing and accepts no new tips.'
    )
  }
  if (
    account.reconcileRequired ||
    account.orderFence ||
    (await isBackupIntakeClosed(ctx, user._id))
  ) {
    tabError(
      'TAB_RECONCILE_PENDING',
      'The tab balance is being checked against Stellar. Tip from your wallet for now.'
    )
  }
  // The voucher binds the Tab contract. The reader's balance lives in the
  // account's contract, so a voucher for any other contract could never settle.
  if (
    account.tabContractId !== chain.tabContractId ||
    (config.tabContractId !== undefined &&
      config.tabContractId !== chain.tabContractId)
  ) {
    tabError(
      'TAB_CONTRACT_MISMATCH',
      'The tab contract changed. Tips are paused until the tab ledger is reset.'
    )
  }

  const { article, chainArticle, author, writerAddress } =
    await checkTipArticle(ctx, chain, args.articleId, {
      userId: user._id,
      address: readerAddress,
    })

  const key = await tabKey(ctx, account._id, args.keyId)
  if (!key || !key.publicKey) {
    tabError('TAB_KEY_UNKNOWN', 'This session key is not registered.')
  }
  if (key.revoked) tabError('TAB_KEY_REVOKED', 'This session key is revoked.')
  await assertBackupKeyNotCut(ctx, user._id, args.keyId)
  const ledger = await currentLedgerEstimate(ctx, chain, args.now)
  if (ledger + ACCEPT_MARGIN_LEDGERS >= key.validUntilLedger) {
    tabError(
      'TAB_KEY_EXPIRED',
      'This session key has expired. Register a new key.'
    )
  }

  if (args.amount < minTip) {
    tabError('TAB_BELOW_MINIMUM', 'The tip is below the minimum.')
  }
  if (args.amount > limits.tipMax) {
    tabError('TAB_ABOVE_TIP_MAX', 'The tip is above the tab tip maximum.')
  }
  const sameDay = account.acceptedDay === utcDay(args.now)
  const acceptedToday = sameDay ? big(account.acceptedToday) : ZERO
  // The day's total in the tips' own cents; an account from before the
  // field reads its base units at this tip's price.
  const acceptedTodayCents = !sameDay
    ? 0
    : (account.acceptedTodayCents ??
      centsFromBaseUnits(acceptedToday, args.priceUsd))
  if (
    acceptedTodayCents + args.amountCents > dailyCents ||
    // The XLM guard only: the dollar limit is the line above.
    acceptedToday + args.amount > tabLimits(args.env, null).dailyLimit
  ) {
    tabError('TAB_DAILY_LIMIT', 'The daily tab limit is reached.')
  }

  const voucher = await tabVoucher(ctx, account._id, args.keyId, writerAddress)
  if (voucher && voucher.state !== 'ACTIVE') {
    tabError('TAB_PAIR_CLOSED', 'This key can no longer tip this writer.')
  }
  // The contract groups tips by payout address, not Quilltip author.
  // Never add a second author's receipt to the first author's voucher.
  if (voucher && voucher.authorId !== article.authorId) {
    tabError(
      'TAB_WRITER_UNVERIFIED',
      'This payout cannot receive a quick tip for this writer.'
    )
  }
  const seq = (voucher?.seq ?? 0) + 1
  if (seq > MAX_RECEIPTS_PER_PAIR) {
    tabError('TAB_RECEIPT_CAP', 'Register a new session key to keep tipping.')
  }
  // A pair's tips are paid in their order, so the one that stands
  // `MAX_WAITING_TIPS` before this one answers for all that wait.
  if (voucher && seq > MAX_WAITING_TIPS) {
    const before = await ctx.db
      .query('tabReceipts')
      .withIndex('by_pair_seq', (q) =>
        q
          .eq('tabAccountId', account._id)
          .eq('keyId', args.keyId)
          .eq('writerAddress', writerAddress)
          .eq('seq', seq - MAX_WAITING_TIPS)
      )
      .first()
    if (before && big(before.cumulativeAfter) > big(voucher.paidOnChain)) {
      tabError(
        'TAB_NOT_READY',
        'Too many tips to this writer still wait for their settlement.'
      )
    }
  }
  // Two pots, as the contract settles them: a granted key spends the gift
  // only, any other key the reader's own money only. Each tip is held to its
  // own pot less what that pot already owes, so every accepted tip settles in
  // full in any order.
  const pots = await potsOf(ctx, account)
  const overKey = big(key.acceptedTotal) + args.amount > big(key.spendLimit)
  // Practice money counted in cents (the figure the reader sees): the cents
  // decide, and the tokens, which carry a margin for the price, must still
  // fit the gift, the key's cap and the balance. A tip within the cents
  // whose tokens no longer fit waits for the next grant, which restores them.
  if (key.granted && args.amountCents !== undefined) {
    const cents = await practiceCentsLeft(ctx, user._id)
    if (cents !== null) {
      if (args.amountCents > cents) {
        tabError(
          'TAB_OVER_GIFT',
          'Your practice money is spent. Add money to keep tipping.'
        )
      }
      if (
        args.amount > pots.gift ||
        overKey ||
        args.amount > readerSpendable(account)
      ) {
        tabError(
          'TAB_GIFT_TOPPING_UP',
          'Practice money is topping up. Try again tomorrow.'
        )
      }
    }
  }
  if (args.amount > readerSpendable(account)) {
    tabError('TAB_OVER_BALANCE', 'The tab balance is too low. Top up first.')
  }
  if (overKey) {
    tabError('TAB_OVER_KEY_LIMIT', "The session key's spend limit is reached.")
  }
  if (key.granted) {
    if (args.amount > pots.gift) {
      tabError(
        'TAB_OVER_GIFT',
        'Your practice money is spent. Add money to keep tipping.'
      )
    }
  } else if (args.amount > pots.own) {
    tabError('TAB_OVER_BALANCE', 'The tab balance is too low. Top up first.')
  }

  return {
    chain,
    user,
    readerAddress,
    account,
    key: key as TipCheck['key'],
    article,
    chainArticle,
    author,
    writerAddress,
    voucher,
    seq,
    cumulativeBefore: voucher ? big(voucher.cumulative) : ZERO,
    minTip,
    acceptedToday,
    acceptedTodayCents,
    acceptorKeys: config.tabAcceptorKeys,
  }
}

// ---------------------------------------------------------------------------
// Prepare (5.6 step 1)

export type PreparedTabTip = {
  prepareId: Id<'tips'> | Id<'highlightTips'>
  tabContractId: string
  readerAddress: string
  writer: string
  keyId: number
  seq: number
  cumulativeBefore: string
  amount: string
  receipt: StoredReceipt
  /** Leaf hashes of seq 1 to `seq − 1`, in order. */
  leafHashes: string[]
  /** Unix ms; submit before this. */
  expiresAt: number
  existing: boolean
}

export function validRequestId(requestId: string): boolean {
  return (
    requestId.length > 0 &&
    requestId.length <= 100 &&
    /^[A-Za-z0-9_-]+$/.test(requestId)
  )
}

/** US cents a base-unit amount is worth at `priceUsd` per XLM, floored. */
export function centsFromBaseUnits(base: bigint, priceUsd: number): number {
  if (base <= ZERO || !(priceUsd > 0) || !Number.isFinite(priceUsd)) return 0
  return Math.floor((Number(base) * priceUsd * 100) / STROOPS_PER_XLM)
}

/** Base units for a USD cent amount at `priceUsd` per XLM (rounded down). */
export function centsToStroops(amountCents: number, priceUsd: number): bigint {
  if (
    !Number.isSafeInteger(amountCents) ||
    amountCents < 1 ||
    amountCents > 1_000_000
  ) {
    tabError('TAB_INVALID_AMOUNT', 'Invalid tip amount.')
  }
  const stroops = Math.floor((amountCents * STROOPS_PER_XLM) / (priceUsd * 100))
  // A price so small that the amount overflows is no usable price either.
  if (
    !(priceUsd > 0) ||
    !Number.isFinite(priceUsd) ||
    !Number.isFinite(stroops)
  ) {
    tabError('TAB_PRICE_UNAVAILABLE', 'No XLM price is available.')
  }
  return BigInt(stroops)
}

/** The largest US cent amount `centsToStroops` accepts at this price. */
const MAX_TIP_CENTS = 1_000_000

/**
 * The largest whole-cent tip whose base units at `priceUsd` stay within
 * `maxBaseUnits` (the same rounding as `centsToStroops`), or 0 when even one
 * cent is above it.
 */
export function maxCentsWithin(maxBaseUnits: bigint, priceUsd: number): number {
  if (!(priceUsd > 0) || !Number.isFinite(priceUsd)) return 0
  const fits = (c: number) => {
    const stroops = Math.floor((c * STROOPS_PER_XLM) / (priceUsd * 100))
    return Number.isFinite(stroops) && BigInt(stroops) <= maxBaseUnits
  }
  if (!fits(1)) return 0
  if (fits(MAX_TIP_CENTS)) return MAX_TIP_CENTS
  // `centsToStroops` never decreases as cents grow: search the boundary.
  let low = 1
  let high = MAX_TIP_CENTS
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (fits(mid)) low = mid
    else high = mid
  }
  return low
}

/**
 * The tab tip limits a reader's next quick tip is checked against, as raw
 * values: nothing here depends on the time, because a subscribed query does
 * not re-run as time passes. Pages of earlier releases apply the UTC day and
 * the price's age with their own clock and explain an amount above a limit
 * before they prepare anything.
 */
export type TabTipLimitsView = {
  /** Base units: the per-tip dollar cap at `priceUsd`, within `TAB_TIP_MAX`. */
  tipMax: string
  /** Base units; the XLM guard `TAB_DAILY_LIMIT` alone. */
  dailyLimit: string
  /** The daily limit in US cents (`TAB_DAILY_LIMIT_CENTS`). */
  dailyLimitCents: number
  /** Base units accepted on `acceptedDay` (UTC `YYYY-MM-DD`). */
  acceptedToday: string
  /**
   * US cents accepted on `acceptedDay`, as the server counts them. An
   * account from before the cents total reads its base units at `priceUsd`;
   * null then when there is no price.
   */
  acceptedTodayCents: number | null
  acceptedDay: string
  /** Base units; the chain minimum, or null before the config is loaded. */
  minTip: string | null
  /** The cached price prepare converts with, or null when there is none. */
  priceUsd: number | null
  /** When that price was fetched; prepare refuses it after `priceMaxAgeMs`. */
  priceFetchedAt: number | null
  priceMaxAgeMs: number
  /** The largest whole-cent tip within `tipMax` at `priceUsd`. */
  tipMaxCents: number | null
}

export async function tabTipLimitsView(
  ctx: QueryCtx,
  args: {
    network: ChainEnv['network']
    chainEpoch: string
    account: Pick<
      Doc<'tabAccounts'>,
      'acceptedDay' | 'acceptedToday' | 'acceptedTodayCents'
    >
    env?: EnvLike
  }
): Promise<TabTipLimitsView | null> {
  const price = await ctx.db.query('xlmPriceCache').first()
  const usable =
    !!price && price.priceUsd > 0 && Number.isFinite(price.priceUsd)
  let limits: TabLimits
  let guards: TabLimits
  let dailyLimitCents: number
  try {
    limits = tabLimits(args.env, usable ? price.priceUsd : null)
    guards = tabLimits(args.env, null)
    dailyLimitCents = tabDailyLimitCents(args.env)
  } catch {
    return null
  }
  const config = await ctx.db
    .query('chainConfig')
    .withIndex('by_network', (q) => q.eq('network', args.network))
    .first()
  const minTip =
    config && config.chainEpoch === args.chainEpoch && config.minTip
      ? config.minTip
      : null
  return {
    tipMax: limits.tipMax.toString(),
    dailyLimit: guards.dailyLimit.toString(),
    dailyLimitCents,
    acceptedToday: args.account.acceptedToday,
    acceptedTodayCents:
      args.account.acceptedTodayCents ??
      (usable
        ? centsFromBaseUnits(BigInt(args.account.acceptedToday), price.priceUsd)
        : null),
    acceptedDay: args.account.acceptedDay,
    minTip,
    priceUsd: usable ? price.priceUsd : null,
    priceFetchedAt: usable ? price.fetchedAt : null,
    priceMaxAgeMs: TAB_PRICE_MAX_AGE_MS,
    tipMaxCents: usable ? maxCentsWithin(limits.tipMax, price.priceUsd) : null,
  }
}

type TipRow = Doc<'tips'> | Doc<'highlightTips'>

function expectedReceipt(row: TipRow): StoredReceipt {
  const prep = row.tabPrepare!
  return {
    amount: row.grossBaseUnits!,
    articleId: row.chainArticleKey!,
    clientRef: row.clientRef!,
    contentHash: prep.contentHash,
    cumulativeAfter: (
      big(prep.cumulativeBefore) + big(row.grossBaseUnits!)
    ).toString(),
    highlightId: row.chainHighlightKey ?? null,
    seq: prep.seq,
  }
}

async function prepareResponse(
  ctx: QueryCtx,
  row: TipRow,
  existing: boolean
): Promise<PreparedTabTip> {
  const prep = row.tabPrepare!
  const account = await ctx.db.get(prep.tabAccountId)
  const voucher = account
    ? await tabVoucher(ctx, account._id, prep.keyId, row.expectedAuthorAddress!)
    : null
  return {
    prepareId: row._id,
    tabContractId: account?.tabContractId ?? '',
    readerAddress: row.expectedTipperAddress!,
    writer: row.expectedAuthorAddress!,
    keyId: prep.keyId,
    seq: prep.seq,
    cumulativeBefore: prep.cumulativeBefore,
    amount: row.grossBaseUnits!,
    receipt: expectedReceipt(row),
    // Leaf hashes only ever grow, so the prefix stays valid.
    leafHashes: (voucher?.leafHashes ?? []).slice(0, prep.seq - 1),
    expiresAt: row.createdAt + TAB_PREPARE_TTL_MS,
    existing,
  }
}

export async function tipRowByRequest(
  ctx: QueryCtx,
  requestId: string
): Promise<TipRow | null> {
  const tip = await ctx.db
    .query('tips')
    .withIndex('by_request', (q) => q.eq('requestId', requestId))
    .first()
  if (tip) return tip
  return ctx.db
    .query('highlightTips')
    .withIndex('by_request', (q) => q.eq('requestId', requestId))
    .first()
}

/** The same sequence cannot be accepted twice for a writer and key. */
export async function sequenceTaken(ctx: QueryCtx, row: TipRow) {
  const prep = row.tabPrepare
  if (!prep || !row.expectedAuthorAddress) return false
  const pair = await tabVoucher(
    ctx,
    prep.tabAccountId,
    prep.keyId,
    row.expectedAuthorAddress
  )
  return !!pair && pair.seq >= prep.seq
}

/** Atomically close only a prepare that can no longer be submitted.
 * An acceptance wins the race even if its response never reached the device. */
async function prepareOwner(ctx: QueryCtx, prepareId: TipRow['_id']) {
  return ctx.db
    .query('tabPrepareOwners')
    .withIndex('by_prepare', (q) => q.eq('prepareId', prepareId))
    .unique()
}
/** Whether the open prepare was made in this session. */
export async function preparedInSession(
  ctx: MutationCtx,
  prepareId: TipRow['_id'],
  sessionId: Id<'authSessions'> | null | undefined
) {
  return (await prepareOwner(ctx, prepareId))?.sessionId === sessionId
}
export async function requireOriginatingSession(
  ctx: MutationCtx,
  prepareId: TipRow['_id'],
  sessionId: Id<'authSessions'> | null | undefined
) {
  const owner = await prepareOwner(ctx, prepareId)
  if (!owner || owner.sessionId !== sessionId)
    tabError(
      'TAB_PREPARE_EXPIRED',
      'This preparation belongs to another session.'
    )
  return owner
}
async function removePrepareOwner(ctx: MutationCtx, prepareId: TipRow['_id']) {
  const owner = await prepareOwner(ctx, prepareId)
  if (owner) await ctx.db.delete(owner._id)
}
export async function releaseTabPrepare(ctx: MutationCtx, row: TipRow) {
  if (
    row.channel !== 'tab' ||
    !row.tabPrepare ||
    row.tabReceiptId ||
    !row.clientRef
  )
    return false
  if (row.status === 'EXPIRED') return true
  if (row.status !== 'PREPARED') return false
  const receipt = await ctx.db
    .query('tabReceipts')
    .withIndex('by_client_ref', (q) => q.eq('clientRef', row.clientRef!))
    .first()
  if (receipt) return false
  const now = Date.now()
  await removePrepareOwner(ctx, row._id)
  await patchTipRow(ctx, row._id, {
    status: 'EXPIRED',
    failureReason: TAB_NOT_ACCEPTED,
    processedAt: now,
    updatedAt: now,
  })
  return true
}

/**
 * Whether the press behind this tip is older than the end of its account's
 * last withdrawal, by the chain's clock (`tabClosings`, whole seconds). A
 * prepare made again before the signature (`replacesRequestId`) belongs to
 * the press of the prepare it replaced. Such a refresh can be younger than a
 * withdrawal the index had not read yet, so the prepares it replaced count.
 */
async function pressedBeforeClosing(
  ctx: QueryCtx,
  row: TipRow,
  readerId: Id<'users'>,
  press: TipPressRow | null
) {
  const closing = await ctx.db
    .query('tabClosings')
    .withIndex('by_account', (q) =>
      q.eq('tabAccountId', row.tabPrepare!.tabAccountId)
    )
    .unique()
  if (!closing) return false
  const until = (closing.ledgerCloseTime + 1) * 1000
  // A press that names itself keeps the moment of its first prepare. It is
  // asked for that alone: it can have taken over the tip of an older press.
  if (press?.pressId !== undefined) return press.firstAt < until
  if (row.createdAt < until) return true
  let first = row
  const choice = choiceOf(row, readerId)
  for (const earlier of await tabChoiceRows(ctx, readerId, choice, 0, 8))
    if (
      earlier.replacedByRequestId &&
      earlier.replacedByRequestId === first.requestId
    )
      first = earlier
  return first.createdAt < until
}

/**
 * The end of a withdrawal was read (cancelled or paid out): the reader's
 * balance was closing until that ledger closed. While it was, every submit
 * was refused. An open prepare from a press before the end can no longer be
 * sent, also by a page that slept through the closing. The newest ones are
 * closed here, in the transaction that opens the balance again (within
 * `budget`), and `submitTabTip` refuses each older one. A tip accepted before
 * stays accepted. An end read late (a backfill) closes only the prepares
 * older than its ledger.
 */
export async function noteClosingEnd(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  ledgerCloseTime: number,
  now: number,
  budget: DebitBudget = newDebitBudget()
) {
  const noted = await ctx.db
    .query('tabClosings')
    .withIndex('by_account', (q) => q.eq('tabAccountId', account._id))
    .unique()
  if (noted && noted.ledgerCloseTime >= ledgerCloseTime) return
  if (noted) await ctx.db.patch(noted._id, { ledgerCloseTime })
  else
    await ctx.db.insert('tabClosings', {
      tabAccountId: account._id,
      ledgerCloseTime,
    })
  // A press that waited through the withdrawal is no tip after it.
  const present = await presentRevision(ctx, account.userId, budget.renewal)
  budget.renewal = present.renewal
  await changeRevision(ctx, account.userId, now, undefined, present)
  // An older prepare has ended by its own time limit.
  for (const table of ['tips', 'highlightTips'] as const) {
    const most = Math.min(CLOSING_PREPARES, budget.closings)
    if (most <= 0) return
    // No filter: it would read every row the reader has.
    const newest: TipRow[] = await ctx.db
      .query(table)
      .withIndex('by_tipper_channel_created', (q) =>
        q
          .eq('tipperId', account.userId)
          .eq('channel', 'tab')
          .gte('createdAt', now - TAB_PREPARE_TTL_MS)
      )
      .order('desc')
      .take(most)
    budget.closings -= newest.length
    for (const row of newest) {
      if (
        row.status !== 'PREPARED' ||
        row.tabPrepare?.tabAccountId !== account._id
      )
        continue
      const press = await pressRowOf(ctx, row._id)
      if (
        (await pressedBeforeClosing(ctx, row, account.userId, press)) &&
        (await releaseTabPrepare(ctx, row)) &&
        press
      )
        await noteEndedByWithdrawal(ctx, press)
    }
  }
}

/** A held first tip's quote and reference (`prepareTabTip`'s `held`). */
export type HeldQuote = {
  holdId: Id<'firstTipHolds'>
  clientRef: string
  priceUsd: number
  source: string
  fetchedAt: number
}

/** A saved first tip's quote and reference (`prepareTabTip`'s `saved`). */
export type SavedQuote = Omit<HeldQuote, 'holdId'> & {
  tipId: Id<'savedTips'>
  /** The first press of the tip, where its page named one. */
  firstPressId?: string
}

/**
 * The passage a tip names, in its canonical form, and its highlight key:
 * the same for a prepare and for a held first tip's receipt.
 */
export async function tipPassage(
  article: Doc<'articles'>,
  highlight: HighlightInput,
  onTextMismatch?: () => never
): Promise<{
  passage: ReturnType<typeof canonicalPassage>
  highlightKey: string
}> {
  let passage: ReturnType<typeof canonicalPassage>
  try {
    passage = canonicalPassage(
      article,
      highlight,
      undefined,
      'reader',
      onTextMismatch
    )
  } catch (error) {
    if (error instanceof ConvexError && error.data.code === 'HIGHLIGHT_INVALID')
      tabError('INVALID_PREPARE', 'Invalid highlight.')
    throw error
  }
  const highlightKey = await highlightIdHex(
    highlightSource(
      article.slug,
      passage.startOffset,
      passage.endOffset,
      passage.highlightText
    )
  )
  return { passage, highlightKey }
}

/** The latest attempts on the same article or passage, for one reader.
 * Also used for an interrupted replacement, after the live window. */
export function tabChoiceRows(
  ctx: QueryCtx,
  userId: Id<'users'>,
  {
    articleId,
    amountCents,
    highlight,
  }: {
    articleId: Id<'articles'>
    amountCents: number
    highlight?: HighlightInput | null
  },
  since: number,
  limit: number
) {
  return highlight
    ? ctx.db
        .query('highlightTips')
        .withIndex('by_tab_choice', (q) =>
          q
            .eq('tipperId', userId)
            .eq('channel', 'tab')
            .eq('articleId', articleId)
            .eq('amountCents', amountCents)
            .eq('startOffset', highlight.startOffset)
            .eq('endOffset', highlight.endOffset)
            .gte('createdAt', since)
        )
        .order('desc')
        .take(limit)
    : ctx.db
        .query('tips')
        .withIndex('by_tab_choice', (q) =>
          q
            .eq('tipperId', userId)
            .eq('channel', 'tab')
            .eq('articleId', articleId)
            .eq('amountCents', amountCents)
            .gte('createdAt', since)
        )
        .order('desc')
        .take(limit)
}

/** The tip's own reader, article, amount and line: what the reader chose. */
function isChoice(
  row: TipRow,
  args: {
    userId: Id<'users'>
    articleId: Id<'articles'>
    amountCents: number
    highlight?: HighlightInput | null
  }
): boolean {
  return (
    row.tipperId === args.userId &&
    row.channel === 'tab' &&
    row.articleId === args.articleId &&
    row.amountCents === args.amountCents &&
    (args.highlight
      ? 'startOffset' in row &&
        row.startOffset === args.highlight.startOffset &&
        row.endOffset === args.highlight.endOffset &&
        row.highlightText === args.highlight.text
      : !('startOffset' in row))
  )
}

/** Whether a submit can still accept this prepared tip: the submit's own
 * limit and its own question about the session, not the row's status alone. */
async function canBeAccepted(
  ctx: QueryCtx,
  row: TipRow,
  now: number
): Promise<boolean> {
  if (row.status !== 'PREPARED' || now > row.createdAt + TAB_PREPARE_TTL_MS)
    return false
  const owner = await prepareOwner(ctx, row._id)
  return (
    !!owner &&
    !!row.tipperId &&
    sessionLives(ctx, { userId: row.tipperId, sessionId: owner.sessionId })
  )
}

/** The same, with the submit's question about a withdrawal, which closes only
 * the newer prepares by itself. */
async function submitWouldTake(
  ctx: QueryCtx,
  { row, press }: PressedTip,
  readerId: Id<'users'>,
  now: number
): Promise<boolean> {
  return (
    (await canBeAccepted(ctx, row, now)) &&
    !(await pressedBeforeClosing(ctx, row, readerId, press))
  )
}

/** Closes a prepared tip that its submit would refuse whatever is signed: its
 * time is over, its session has ended, or a withdrawal ended it and closed
 * only the newer ones. True once it is closed; never with a receipt. */
async function closeIfUnsendable(
  ctx: MutationCtx,
  row: TipRow,
  readerId: Id<'users'>,
  now: number
): Promise<boolean> {
  if (!(await canBeAccepted(ctx, row, now))) return releaseTabPrepare(ctx, row)
  const press = await pressRowOf(ctx, row._id)
  if (!(await pressedBeforeClosing(ctx, row, readerId, press))) return false
  if (!(await releaseTabPrepare(ctx, row))) return false
  if (press) await noteEndedByWithdrawal(ctx, press)
  return true
}

/** Whether a submit was accepted for this row, also where its receipt cannot
 * be read. */
function wasAccepted(row: TipRow): boolean {
  return (
    !!row.tabReceiptId ||
    !['PREPARED', 'EXPIRED', 'FAILED'].includes(row.status)
  )
}

/** The reader's newest tips of one kind, up to the limit of one read. */
async function newestTips(
  ctx: QueryCtx,
  table: 'tips' | 'highlightTips',
  userId: Id<'users'>,
  since: number
): Promise<TipRow[]> {
  // No filter: it would read every row and not count them.
  return ctx.db
    .query(table)
    .withIndex('by_tipper_channel_created', (q) =>
      q.eq('tipperId', userId).eq('channel', 'tab').gte('createdAt', since)
    )
    .order('desc')
    .take(MOST_PREPARES)
}

/**
 * The reader's other tips that stood at the step of this tip's press: made
 * before it, and still open now or accepted at or after it. A press that
 * waited is no tip beside one of them. A later tip is not named: it was
 * compared with this one. The moment of a tip is the one of its press, not of
 * its row, which can be a later prepare of the same press. A saved first tip
 * is named until its reader was told that it was sent (`untoldSavedTip`).
 */
async function otherOpenTips(
  ctx: QueryCtx,
  userId: Id<'users'>,
  own: { row: TipRow; steppedAt: number },
  now: number
): Promise<Pick<PressAnswer, 'otherOpen' | 'sameSavedTip'>> {
  const since = own.steppedAt - TAB_PREPARE_TTL_MS - TIP_CLOSED_MARGIN_MS
  const open: string[] = []
  for (const table of ['tips', 'highlightTips'] as const) {
    const rows = await newestTips(ctx, table, userId, since)
    // Older ones may be open too.
    if (rows.length === MOST_PREPARES) open.push(MORE_OPEN)
    for (const row of rows) {
      if (row._id === own.row._id || !row.requestId) continue
      const accepted = wasAccepted(row)
      if (!accepted && !(await canBeAccepted(ctx, row, now))) continue
      const press = await pressRowOf(ctx, row._id)
      if ((press?.steppedAt ?? row.createdAt) > own.steppedAt) continue
      if (accepted) {
        const id =
          row.tabReceiptId &&
          ctx.db.normalizeId('tabReceipts', row.tabReceiptId)
        const at =
          press?.acceptance?.at ?? (id && (await ctx.db.get(id))?.acceptedAt)
        // No known moment: it counts as open.
        if (typeof at === 'number' && at < own.steppedAt) continue
      }
      open.push(row.requestId)
    }
  }
  const saved = await untoldSavedTip(ctx, userId, own.steppedAt)
  if (saved) open.push(saved.requestId)
  return {
    otherOpen: [...new Set(open)],
    // The balance number alone cannot show that the reader saw the
    // result of this automatic payment, especially on another device.
    ...(saved && isChoice(own.row, saved)
      ? { sameSavedTip: saved.requestId }
      : {}),
  }
}

/**
 * The reader's saved first tip, when it was sent before the step of this
 * tip's press and its reader was not told so at that step. Quilltip sent it by
 * itself: a press that waited may have been made for the same tip.
 *
 * It is the very one that `savedTips.mine` tells as sent. Another one is never
 * told, so it would stop such presses for good. One told later is still named,
 * so that a repeat after a lost answer hears the same. A press from before that
 * word whose step comes after it is stopped by the number (`savedTips.seen`).
 */
async function untoldSavedTip(
  ctx: QueryCtx,
  userId: Id<'users'>,
  steppedAt: number
): Promise<SavedRow | null> {
  const row = toldTipOf(await savedTipsOf(ctx, userId))
  if (!row) return null
  // Its own two times first: once its reader was told, no more is read.
  const { sentAt, seenAt } = row
  if (sentAt !== undefined && sentAt > steppedAt) return null
  if (seenAt !== undefined && seenAt < steppedAt) return null
  return (await isToldAsSent(ctx, row)) ? row : null
}

/** Only the original reader can reach this row. The other tab needs its exact
 * id, never a guess based on the latest similar receipt. */
function earlierTip(row: TipRow): never {
  throw new ConvexError({
    code: 'TAB_TIP_PENDING',
    message: 'Checking the earlier tip.',
    ...(row.requestId ? { earlierRequestId: row.requestId } : {}),
  })
}

/** Whether this tip was not accepted and nobody can send it, or one in its
 * place, any more. Only asks, where `releaseTabPrepare` closes it. */
async function hasEnded(ctx: QueryCtx, row: TipRow, now: number) {
  if (row.tabReceiptId || row.replacedByRequestId || !row.clientRef)
    return false
  const receipt = await ctx.db
    .query('tabReceipts')
    .withIndex('by_client_ref', (q) => q.eq('clientRef', row.clientRef!))
    .first()
  if (receipt) return false
  if (row.status === 'EXPIRED') return true
  return (
    row.status === 'PREPARED' &&
    (now > row.createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS ||
      (await sequenceTaken(ctx, row)))
  )
}

/** The newest tips of one choice that a refused press asks about. */
const REFUSED_CHOICE_ROWS = 20

/**
 * A stale press cannot tell whether a similar tip was sent. Name one only
 * when its acceptance, or the word of a saved first tip, made the current
 * number. This is a read: it neither acknowledges the tip nor ends the press.
 */
async function earlierTipSent(
  ctx: QueryCtx,
  args: PrepareArgs,
  present: PresentRevision,
  pressId: string
): Promise<boolean> {
  const { row, renewal, revision } = present
  // A prepare, a renewal or no change at all cannot prove a payment.
  if (!row || row.changedBy !== undefined) return false
  const saved = toldTipOf(await savedTipsOf(ctx, args.userId))
  const seen = saved?.seenAt
  // The saved tip has no revision of its own. The same mutation wrote
  // seenAt and changed the number. A tie or a clock that went backwards
  // cannot identify that change, nor can a word from before a renewal.
  if (
    saved?.status === 'sent' &&
    seen !== undefined &&
    seen === lastOtherChange(present, pressId) &&
    seen > (row.otherChangedAt ?? 0) &&
    seen > (renewal?.renewedAt ?? 0) &&
    isSavedChoice(saved, args) &&
    saved.tipRowId &&
    (await holdReceiptState(ctx, saved)) === 'accepted'
  ) {
    const tip = await ctx.db.get(saved.tipRowId)
    if (tip && isChoice(tip, args)) return true
  }

  // An ordinary acceptance keeps the exact number, including its renewal.
  // The index omits the selected text, so compare the full choice here.
  const choices = await tabChoiceRows(
    ctx,
    args.userId,
    args,
    0,
    REFUSED_CHOICE_ROWS
  )
  for (const tip of choices) {
    if (!tip.clientRef || !isChoice(tip, args)) continue
    const press = await pressRowOf(ctx, tip._id)
    if (press?.acceptance?.to !== revision) continue
    const known = await acceptanceKnown(ctx, { row: tip, press })
    return !!known && typeof known === 'object'
  }
  return false
}

/**
 * Names an earlier tip in place of a refusal that a page reads as "You were
 * not charged", and writes nothing. The reader means the tip, not the id: the
 * same one may have gone out under another id that this page does not know. So
 * a tip of these words and this amount that was accepted, was replaced or can
 * still be accepted is named, and a list too long to read to its end is not
 * called uncharged either.
 */
async function nameEarlierTip(
  ctx: QueryCtx,
  args: {
    userId: Id<'users'>
    articleId: Id<'articles'>
    amountCents: number
    highlight?: HighlightInput | null
    replacesRequestId?: string
    now: number
  }
): Promise<void> {
  const named =
    args.replacesRequestId === undefined
      ? null
      : await tipRowByRequest(ctx, args.replacesRequestId)
  const newest = await tabChoiceRows(
    ctx,
    args.userId,
    args,
    0,
    REFUSED_CHOICE_ROWS
  )
  for (const row of named?.tipperId === args.userId
    ? [named, ...newest]
    : newest)
    if (!(await hasEnded(ctx, row, args.now))) earlierTip(row)
  if (newest.length === REFUSED_CHOICE_ROWS)
    tabError('TAB_TIP_PENDING', 'Checking the earlier tip.')
  // A saved first tip has no row here until it is sent.
  const saved = await liveSavedTip(ctx, args.userId, args.now)
  if (saved && isSavedChoice(saved, args))
    tabError('TAB_FIRST_TIP_HELD', 'Your first tip is still on its way.')
}

/** A press from before the reader's withdrawal ends with it; only a new press
 * tips after it. Not TAB_PREPARE_EXPIRED: a page answers that with one more
 * prepare. */
function endedByWithdrawal(): never {
  tabError(
    'TAB_STALE_PREPARE',
    'The balance was closing after this tip was pressed. Press again.',
    BY_WITHDRAWAL
  )
}

/** What a page that names its press gets with a prepared tip. */
export type PressAnswer = {
  /** The change of the number that this press's prepare made. */
  revision: RevisionStep
  /** How long ago the last change by another press was, before this one. */
  otherChangeAgoMs: number | null
  /** The request ids of the reader's other tips that may still be sent, and
   * of a saved first tip that was sent and that the reader was not told of. */
  otherOpen: string[]
  /** The request id of that saved tip, when it was for the same article,
   * amount and exact passage as this one. */
  sameSavedTip?: string
}

async function pressResponse(
  ctx: QueryCtx,
  row: TipRow,
  press: Pick<TipPressRow, 'step' | 'steppedAt' | 'beforeAt'>,
  existing: boolean,
  now: number
): Promise<PreparedTabTip & PressAnswer> {
  return {
    ...(await prepareResponse(ctx, row, existing)),
    revision: press.step,
    otherChangeAgoMs:
      press.beforeAt === null ? null : Math.max(0, now - press.beforeAt),
    ...(await otherOpenTips(
      ctx,
      row.tipperId!,
      { row, steppedAt: press.steppedAt },
      now
    )),
  }
}

/** The press goes on with a tip that was accepted: it is that tip. */
export type AcceptedAsk = {
  accepted: {
    row: TipRow
    receipt: Doc<'tabReceipts'>
    /** The step its acceptance made. Null: accepted by an earlier release. */
    revision: RevisionStep | null
  }
}

/** A tip and what is kept of its press. */
type PressedTip = { row: TipRow; press: TipPressRow | null }

/** So many tips and first presses of one tip are read, both counted together.
 * Beyond it nothing is concluded. */
export const MOST_OF_ONE_PRESS = 20

/** The first press of a tip. */
function firstPressOf({ row, press }: PressedTip): string {
  return press?.firstPressId ?? pressOfId(row.requestId!)
}

/** What a call knows of the tip it goes on with. */
type OfferedTip = {
  /** The tips that it brings. */
  brought?: readonly PressedTip[]
  press?: Pick<TipPress, 'id' | 'first'>
  /** Its request id and the one it replaces, where there is no tip under it.
   * Each can be all that is known of an offered tip, so it stands for a first
   * press like any other. */
  newId?: string
  lostId?: string
  /** No tip is made in this call, and the one that is made later knows its
   * first press alone: both ids are joined with it now, whatever they lead
   * to. */
  kept?: boolean
}

/** The tips of one offered tip, the newest first, and the call's request id
 * where nothing leads from it and nothing joins it. */
type OneTip = { tips: PressedTip[]; unjoined: string[] }

/**
 * Every tip that was made for one offered tip, under whatever id. Null: not
 * all of them can be read.
 *
 * Three ways lead from one to the next: the first press that a tip keeps, the
 * tip that took its place (`replacedByRequestId`), and two first presses that
 * were joined. A tip that an earlier release prepared keeps no first press.
 * Its request id stands for it (`pressOfId`), so each first press is looked up
 * as a request id too.
 *
 * What is found here is one tip from now on, whichever of the first presses is
 * named next: those that nothing joins yet are joined. An id that gets its tip
 * in this call needs no join, for that tip leads on. A saved tip has no row
 * until the server accepts it, so there both ids are joined (`kept`). A refusal
 * writes nothing, and the next call finds the same.
 */
async function tipsOfOnePress(
  ctx: MutationCtx,
  choice: Parameters<typeof isChoice>[1],
  { brought = [], press, newId, lostId, kept }: OfferedTip
): Promise<OneTip | null> {
  const { userId } = choice
  /** It goes on with nothing: all that is its own, the call brings. */
  const isFirst = press?.first === press?.id
  const [newName, lostName] = [newId, lostId].map((id) => id && pressOfId(id))
  const unjoined: string[] = []
  const tips = new Map<string, PressedTip>()
  const firsts = new Set<string>()
  const joins: Doc<'joinedPresses'>[] = []
  const tooMany = () => tips.size + firsts.size > MOST_OF_ONE_PRESS
  /** This tip and each one that took the place of the one before it. */
  const add = async (found: PressedTip): Promise<boolean> => {
    let tip = found
    while (!tips.has(tip.row.requestId!)) {
      tips.set(tip.row.requestId!, tip)
      firsts.add(firstPressOf(tip))
      if (tooMany()) return false
      const next = tip.row.replacedByRequestId
      if (next === undefined || tips.has(next)) return true
      const row = await tipRowByRequest(ctx, next)
      if (!row || !isChoice(row, choice)) return false
      tip = { row, press: await pressRowOf(ctx, row._id) }
    }
    return true
  }
  for (const tip of brought) if (!(await add(tip))) return null
  if (press) firsts.add(press.first)
  if (lostName) firsts.add(lostName)
  if (newName) firsts.add(newName)
  // It grows while it is read.
  for (const first of firsts) {
    if (tooMany()) return null
    let leadsOn = false
    const presses = await ctx.db
      .query('tipPresses')
      .withIndex('by_first_press', (q) =>
        q.eq('userId', userId).eq('firstPressId', first)
      )
      .order('desc')
      .take(MOST_OF_ONE_PRESS + 1)
    if (presses.length > MOST_OF_ONE_PRESS) return null
    for (const each of presses) {
      const row = await ctx.db.get(each.prepareId)
      if (row && isChoice(row, choice))
        if (!(await add({ row, press: each }))) return null
    }
    const own = isFirst && first === press?.id
    for (const id of own ? [] : idsOfPress(first)) {
      if (id === newId || id === lostId) continue
      leadsOn ||= tips.has(id)
      if (tips.has(id)) continue
      const row = await tipRowByRequest(ctx, id)
      if (!row || !isChoice(row, choice)) continue
      leadsOn = true
      if (!(await add({ row, press: await pressRowOf(ctx, row._id) })))
        return null
    }
    const joined = [
      ...(await ctx.db
        .query('joinedPresses')
        .withIndex('by_first', (q) =>
          q.eq('userId', userId).eq('firstPressId', first)
        )
        .take(MOST_OF_ONE_PRESS)),
      ...(await ctx.db
        .query('joinedPresses')
        .withIndex('by_other', (q) =>
          q.eq('userId', userId).eq('otherPressId', first)
        )
        .take(MOST_OF_ONE_PRESS)),
    ]
    for (const { firstPressId, otherPressId } of joined)
      firsts.add(firstPressId).add(otherPressId)
    joins.push(...joined)
    leadsOn ||= presses.length > 0 || joined.length > 0
    if (first === newName && first !== press?.first && !leadsOn && !kept)
      unjoined.push(first)
  }
  if (tooMany()) return null
  const joinable = [...firsts].filter((first) => !unjoined.includes(first))
  await joinPresses(ctx, userId, joinable, joins)
  return {
    tips: [...tips.values()].sort(
      (one, other) => other.row._creationTime - one.row._creationTime
    ),
    unjoined,
  }
}

/** Joins the first of these with each other one that no join leads to yet. */
async function joinPresses(
  ctx: MutationCtx,
  userId: Id<'users'>,
  [firstPressId, ...others]: readonly string[],
  joins: readonly Doc<'joinedPresses'>[] = []
): Promise<void> {
  if (!others.length) return
  const reached = new Set([firstPressId!])
  const follow = () => {
    // It grows while it is read.
    for (const name of reached)
      for (const join of joins)
        if (join.firstPressId === name) reached.add(join.otherPressId)
        else if (join.otherPressId === name) reached.add(join.firstPressId)
  }
  follow()
  for (const otherPressId of others) {
    if (reached.has(otherPressId)) continue
    await ctx.db.insert('joinedPresses', {
      userId,
      firstPressId: firstPressId!,
      otherPressId,
    })
    reached.add(otherPressId)
    follow()
  }
}

/** So many of the newest joins a look counts, and so many of them it asks. */
export const MOST_JOINS = 1_000
export const MOST_JOINS_ASKED = 20

/** Every write of a look that must change nothing ends in this. */
const LOOKS_ONLY = new Error('This look writes nothing.')

/** The tips that this first press leads to with no join. */
async function tipsOfFirst(
  ctx: QueryCtx,
  userId: Id<'users'>,
  first: string
): Promise<TipRow[]> {
  const presses = await ctx.db
    .query('tipPresses')
    .withIndex('by_first_press', (q) =>
      q.eq('userId', userId).eq('firstPressId', first)
    )
    .take(MOST_OF_ONE_PRESS)
  const rows = [
    ...(await Promise.all(presses.map((each) => ctx.db.get(each.prepareId)))),
    ...(await Promise.all(
      idsOfPress(first).map((id) => tipRowByRequest(ctx, id))
    )),
  ]
  return rows.flatMap((row) =>
    row?.tipperId === userId && row.channel === 'tab' ? [row] : []
  )
}

/**
 * Asks the newest joins, of every reader, with the question of a prepare:
 * does a press that goes on with one of the two find the tip of the other?
 * Asked is the one with no tip of its own, for which only the join leads on.
 * Writes nothing.
 *
 * - `answered`: it does, or a prepare makes no second tip for other reasons;
 * - `noTip`: nothing was prepared for either of them;
 * - `silent`: it does not. So is a question that would have to write a join:
 *   what it reached was not joined before.
 *
 * Only joins made up to `until`, so that a later look asks the same ones.
 */
export async function askJoins(ctx: MutationCtx, until: number) {
  const refuse = () => {
    throw LOOKS_ONLY
  }
  const writes = { insert: refuse, patch: refuse, replace: refuse }
  const looks: MutationCtx = {
    ...ctx,
    db: { ...ctx.db, ...writes, delete: refuse },
  }
  const joins = await ctx.db
    .query('joinedPresses')
    .withIndex('by_creation_time', (q) => q.lte('_creationTime', until))
    .order('desc')
    .take(MOST_JOINS + 1)
  const found = { asked: 0, answered: 0, noTip: 0, silent: 0 }
  for (const join of joins.slice(0, MOST_JOINS_ASKED)) {
    const { bytesRead } = await ctx.meta.getTransactionMetrics()
    if (bytesRead.remaining < 2 * TIP_BYTES_LEFT) break
    found.asked += 1
    const { userId, firstPressId, otherPressId } = join
    let from = firstPressId
    let wanted = await tipsOfFirst(ctx, userId, otherPressId)
    if (wanted.length === 0) {
      from = otherPressId
      wanted = await tipsOfFirst(ctx, userId, firstPressId)
    }
    const [tip] = wanted
    if (!tip) {
      found.noTip += 1
      continue
    }
    const choice = choiceOf(tip, userId)
    const press = { id: '', first: from }
    const tips = await tipsOfOnePress(looks, choice, { press }).then(
      (all) => all && new Set<string>(all.tips.map((each) => each.row._id)),
      (error) => {
        if (error !== LOOKS_ONLY) throw error
        return new Set<string>()
      }
    )
    const leadsOn =
      !tips ||
      wanted.every((row) => !isChoice(row, choice) || tips.has(row._id))
    found[leadsOn ? 'answered' : 'silent'] += 1
  }
  return {
    count: Math.min(joins.length, MOST_JOINS),
    more: joins.length > MOST_JOINS,
    newestAt: joins[0]?._creationTime ?? null,
    ...found,
  }
}

/** What the reader chose with this tip. */
function choiceOf(row: TipRow, userId: Id<'users'>) {
  return {
    userId,
    articleId: row.articleId,
    amountCents: row.amountCents!,
    highlight:
      'startOffset' in row
        ? {
            startOffset: row.startOffset,
            endOffset: row.endOffset,
            text: row.highlightText,
          }
        : null,
  }
}

/** What the receipt says of a tip's acceptance. Null: it has none. */
async function acceptanceKnown(
  ctx: QueryCtx,
  { row, press }: PressedTip
): Promise<AcceptedAsk | 'failed' | 'unclear' | null> {
  const receipt = await ctx.db
    .query('tabReceipts')
    .withIndex('by_client_ref', (q) => q.eq('clientRef', row.clientRef!))
    .first()
  if (!receipt && !wasAccepted(row)) return null
  const result = receipt && (await tabReceiptEvidence(ctx, row, receipt))
  if (!result) return 'unclear'
  if (result.state === 'failed') return 'failed'
  return {
    accepted: { row, receipt: receipt!, revision: acceptanceOf(press) },
  }
}

/**
 * Whether a closed tip is gone for good: no other one that was made for the
 * same offered tip has a receipt or can still be accepted. Closes nothing.
 */
export async function goneForGood(
  ctx: MutationCtx,
  closed: PressedTip,
  readerId: Id<'users'>
): Promise<boolean> {
  const { row } = closed
  const found = await tipsOfOnePress(ctx, choiceOf(row, readerId), {
    brought: [closed],
  })
  if (!found) return false
  const now = Date.now()
  for (const tip of found.tips)
    if (
      (await acceptanceKnown(ctx, tip)) !== null ||
      (await submitWouldTake(ctx, tip, readerId, now))
    )
      return false
  return true
}

/**
 * The tips of a first press, for one more that is not prepared yet.
 * `open`: one can still be accepted, for minutes. `over`: one has an end, or
 * no more can be learned, however long it waits. Null: there is none of them.
 *
 * `ids`: what the page brings beside its press.
 */
export async function otherTipsOf(
  ctx: MutationCtx,
  choice: Parameters<typeof isChoice>[1],
  press: Pick<TipPress, 'id' | 'first'>,
  now: number,
  ids: { requestId?: string; replacesRequestId?: string } = {}
): Promise<'over' | 'open' | null> {
  const { replacesRequestId: replaces } = ids
  const row =
    replaces === undefined ? null : await tipRowByRequest(ctx, replaces)
  const found = await tipsOfOnePress(ctx, choice, {
    press,
    newId: ids.requestId,
    lostId: replaces,
    kept: true,
    brought:
      row && isChoice(row, choice)
        ? [{ row, press: await pressRowOf(ctx, row._id) }]
        : [],
  })
  if (!found) return 'over'
  let open = false
  for (const tip of found.tips) {
    if (await acceptanceKnown(ctx, tip)) return 'over'
    open ||= await submitWouldTake(ctx, tip, choice.userId, now)
  }
  return open ? 'open' : null
}

export type PrepareArgs = {
  sessionId: Id<'authSessions'> | undefined
  userId: Id<'users'>
  requestId: string
  replacesRequestId?: string
  articleId: Id<'articles'>
  keyId: number
  amountCents: number
  highlight?: HighlightInput | null
  /**
   * Only a held first tip's acceptance (`firstTips.accept`): the hold it
   * accepts, with the price and client reference the reader signed. The
   * price must still be fresh; every other rule applies as for any tip.
   */
  held?: HeldQuote
  /**
   * Only a saved first tip's acceptance (`savedTips.accept`): the same,
   * except that its price is the one of the day the reader signed it. The
   * amount stays exactly that; every limit still applies to it.
   */
  saved?: SavedQuote
  /** Missing for a page of an earlier release: nothing is compared then. */
  press?: TipPress
  now: number
  env?: EnvLike
}

/**
 * A press is no tip when another tip was prepared or accepted, or a
 * withdrawal ended, between its finger and its prepare, and its page did not
 * know of that (`TAB_TIP_CROSSED`). The comparison and the new row are one
 * mutation, so of two tips at the same moment only one passes.
 *
 * A row belongs to one press. The same press gets its row again, as after a
 * lost answer, and is not compared twice. Another one takes it over only by
 * naming that press, and is compared like any press.
 *
 * A tip that is offered again keeps its first press, under every id it gets.
 * So a press that goes on with it finds what became of it, whoever went on
 * with it before: one offered tip is never two.
 */
export async function prepareTabTip(
  ctx: MutationCtx,
  args: PrepareArgs & { press?: undefined }
): Promise<PreparedTabTip>
export async function prepareTabTip(
  ctx: MutationCtx,
  args: PrepareArgs
): Promise<PreparedTabTip | (PreparedTabTip & PressAnswer) | AcceptedAsk>
export async function prepareTabTip(
  ctx: MutationCtx,
  args: PrepareArgs
): Promise<PreparedTabTip | (PreparedTabTip & PressAnswer) | AcceptedAsk> {
  // While the user's first tip is held (signed), no other tip is prepared:
  // one press, one tip, and the bar offers no second tip before it is sent.
  // A hold not signed yet blocks nothing: the page may never sign it, and
  // `firstTips.sign` refuses it once another tip exists. With held tips off,
  // no hold is live and every tip goes through today's path.
  const enabled = firstTipHoldsEnabled(args.env ?? process.env)
  const hold = await liveHoldOf(ctx, args.userId, args.now)
  if (args.held) {
    if (
      !enabled ||
      !hold ||
      hold._id !== args.held.holdId ||
      hold.status !== 'held' ||
      !isHexOfLength(args.held.clientRef, CLIENT_REF_BYTES)
    ) {
      tabError('HOLD_NOT_LIVE', 'The held tip can no longer be sent.')
    }
  } else if (!enabled && hold) {
    // Close it atomically with the new prepare. Re-enabling the switch
    // before the next scheduled check cannot revive the original tip.
    await ctx.db.patch(hold._id, {
      status: 'failed',
      failure: 'HOLD_OFF',
      updatedAt: args.now,
    })
  } else if (hold?.status === 'held') {
    tabError('TAB_FIRST_TIP_HELD', 'Your first tip is still on its way.')
  }
  // A saved first tip, once its gift is on its way, is the account's next
  // tip: nothing else takes its place. Before that it blocks no tip here.
  if (savedTipsEnabled(args.env ?? process.env)) {
    const saved = await liveSavedTip(ctx, args.userId, args.now)
    if (args.saved) {
      if (
        !saved?.grantId ||
        saved._id !== args.saved.tipId ||
        saved.requestId !== args.requestId ||
        !isHexOfLength(args.saved.clientRef, CLIENT_REF_BYTES)
      )
        tabError('HOLD_NOT_LIVE', 'The saved tip can no longer be sent.')
    } else if (saved?.grantId) {
      tabError('TAB_FIRST_TIP_HELD', 'Your first tip is still on its way.')
    }
  } else if (args.saved) {
    tabError('HOLD_NOT_LIVE', 'The saved tip can no longer be sent.')
  }
  if (!validRequestId(args.requestId)) {
    tabError(
      'INVALID_PREPARE',
      'requestId must be 1 to 100 letters, digits, "-" or "_".'
    )
  }
  if (
    !Number.isInteger(args.keyId) ||
    args.keyId < 0 ||
    args.keyId > 0xffffffff
  ) {
    tabError('INVALID_PREPARE', 'Invalid key id.')
  }
  const { press, now } = args
  const signed = args.held ?? args.saved
  const replacing = args.replacesRequestId !== undefined
  if (press && replacing && !validRequestId(args.replacesRequestId!))
    tabError('INVALID_PREPARE', 'Invalid replacesRequestId.')
  const existing = await tipRowByRequest(ctx, args.requestId)
  if (existing && !isChoice(existing, args))
    tabError('INVALID_PREPARE', 'requestId belongs to another request.')

  const present = await presentRevision(ctx, args.userId)
  let replacedRow: TipRow | null = null
  let lostId: string | undefined
  if (replacing) {
    const named = await tipRowByRequest(ctx, args.replacesRequestId!)
    if (!named) lostId = args.replacesRequestId
    else if (isChoice(named, args)) replacedRow = named
    else if (press && !existing)
      tabError('TAB_TIP_PENDING', 'Checking the earlier tip.')
  }
  const existingPress = existing && (await pressRowOf(ctx, existing._id))
  const replacedRowPress =
    replacedRow && (await pressRowOf(ctx, replacedRow._id))
  const brought: PressedTip[] = []
  if (existing) brought.push({ row: existing, press: existingPress })
  if (replacedRow) brought.push({ row: replacedRow, press: replacedRowPress })
  const isBrought = ({ row }: PressedTip) =>
    brought.some((tip) => tip.row._id === row._id)
  const newId = existing ? undefined : args.requestId
  const offered: OfferedTip = { brought, press, newId, lostId }

  if (press) {
    const found = await tipsOfOnePress(ctx, args, offered)
    if (!found) tabError('TAB_TIP_PENDING', 'Checking the earlier tip.')
    const { tips, unjoined } = found
    const known = []
    for (const tip of tips) {
      const end = await acceptanceKnown(ctx, tip)
      if (end && typeof end === 'object') {
        // No tip is made under these ids: only a join leads on from them.
        await joinPresses(ctx, args.userId, [firstPressOf(tip), ...unjoined])
        return end
      }
      known.push(end)
    }
    if (known.includes('unclear'))
      tabError('TAB_TIP_PENDING', 'Checking the original acceptance.')
    if (known[0] === 'failed')
      tabError(TAB_NOT_ACCEPTED, 'This tip did not go through.')
    // One that can still be sent is taken over by naming its press, and only
    // under its own id. One that nobody can send any more is as good as named.
    for (const tip of tips) {
      const isNamed = standingOf(tip.press?.pressId, press) !== 'other'
      if (isNamed && isBrought(tip)) continue
      if (!(await submitWouldTake(ctx, tip, args.userId, now))) continue
      if (!isNamed || !tip.press?.pressId) anotherPress()
      earlierTip(tip.row)
    }
  } else if (!signed && !(existing && wasAccepted(existing))) {
    // A page of an earlier release goes on with a tip as it always did, but
    // not beside another one that was made for the same offered tip. That is
    // said before the end of its own: told of that end, the page would ask
    // under one more id, and a page that is loaded in between keeps only that
    // one.
    const found = await tipsOfOnePress(ctx, args, offered)
    if (!found) tabError('TAB_TIP_PENDING', 'Checking the earlier tip.')
    for (const tip of found.tips) {
      if (isBrought(tip)) continue
      const end = await acceptanceKnown(ctx, tip)
      if (end && end !== 'failed')
        tabError('TAB_TIP_PENDING', 'Checking the earlier tip.')
      if (await submitWouldTake(ctx, tip, args.userId, now)) earlierTip(tip.row)
    }
  }

  // A page of an earlier release names no press, and finds the ids of newer
  // pages on the list that they share. To a word it does not know it says "You
  // were not charged.", and that is true only of a tip that nobody can send any
  // more. So one that was accepted or can still be sent, from whatever session,
  // is an earlier tip to it, and one that has ended it may renew. The same for
  // a tip of another key. Its own open tip it gets as ever, and an accepted one
  // under its own id with this key too: its submit gets the receipt. Asked
  // before all that would call an accepted tip "not charged", an id from before
  // a renewal among them.
  const isAsEver = (tip: PressedTip) =>
    tip.press?.pressId === undefined && tip.row.tabPrepare?.keyId === args.keyId
  const isRepeat =
    !!existing &&
    wasAccepted(existing) &&
    existing.tabPrepare?.keyId === args.keyId
  if (!press && !isRepeat) {
    for (const tip of brought) {
      const isOpen = await submitWouldTake(ctx, tip, args.userId, now)
      const isOwn =
        isOpen &&
        isAsEver(tip) &&
        (await preparedInSession(ctx, tip.row._id, args.sessionId))
      if (wasAccepted(tip.row) || (isOpen && !isOwn)) earlierTip(tip.row)
    }
    const [tip] = brought
    if (
      tip?.press?.pressId !== undefined &&
      (await pressedBeforeClosing(ctx, tip.row, args.userId, tip.press))
    )
      endedByWithdrawal()
    if (tip && existing && !isAsEver(tip))
      revisionError('TAB_PREPARE_EXPIRED', 'The prepared tip expired.', present)
  }

  // The tip this press has or takes: the one under its id, else the one it
  // replaces. One that was replaced, or has an end, is nothing to replace.
  const over =
    replacedRow &&
    (replacedRow.replacedByRequestId !== undefined ||
      replacedRow.tabReceiptId !== undefined)
  const own = existing ?? (press && !over ? replacedRow : null)
  const ownPress = existing ? existingPress : own && replacedRowPress
  /** The moments of this press, where the tip it names was replaced already. */
  const kept =
    !own && press && replacedRowPress?.pressId === press.id
      ? replacedRowPress
      : null
  const again = !!own && ownPress?.pressId === press?.id
  /** The first press that the tip of this call keeps. */
  const firstPressId = brought[0]
    ? firstPressOf(brought[0])
    : (press?.first ?? args.saved?.firstPressId ?? pressOfId(args.requestId))

  // An id from before a renewal makes no tip and takes none over: this
  // database may have lost the tip that was sent under it. Nor does a page of
  // an earlier release make a new one, once those have ended; what it prepared
  // before goes on. The server's own rows are not asked, and an accepted tip is
  // answered as it always was.
  const isOld = existing
    ? !wasAccepted(existing) && textOfPrepare(ownPress) !== present.text
    : isEndedPage(present.renewal, press) ||
      !isPresentId(args.requestId, present.text, press)
  if (!signed && isOld) {
    // A page of an earlier release reads that as "You were not charged".
    if (!press) await nameEarlierTip(ctx, args)
    oldId(present, press)
  }

  /** Whether the press's own tip still stands. A replacement for another key
   * does not go on under the first one's comparison. */
  const stands =
    !!press &&
    !!own &&
    (await canBeAccepted(ctx, own, now)) &&
    (await preparedInSession(ctx, own._id, args.sessionId))
  const sameKey = own?.tabPrepare?.keyId === args.keyId
  /** The only change since that tip was prepared is its own prepare. */
  const only = !again && ownPress?.step.to === present.revision
  if (press) {
    const crossed = again
      ? !(stands && (existing || sameKey)) &&
        ownPress!.step.to !== present.revision
      : press.seen !== null &&
        press.seen !== present.revision &&
        !(only && press.seen === ownPress!.step.from)
    if (crossed)
      revisionError(
        'TAB_TIP_CROSSED',
        'This press sent nothing. Check Balance for earlier tips.',
        present,
        again && ownPress!.endedBy
          ? BY_WITHDRAWAL
          : (await earlierTipSent(ctx, args, present, press.id))
            ? { earlierTipSent: true }
            : {}
      )
  }

  if (existing) {
    if (existing.status === 'EXPIRED' || (press && !(stands && sameKey)))
      revisionError('TAB_PREPARE_EXPIRED', 'The prepared tip expired.', present)
    if (existing.status === 'PREPARED')
      await requireOriginatingSession(ctx, existing._id, args.sessionId)
    if (!press) return prepareResponse(ctx, existing, true)
    if (again) return pressResponse(ctx, existing, ownPress!, true, now)
    const change = await changeRevision(
      ctx,
      args.userId,
      now,
      press.id,
      present
    )
    if (!change) throw new ConvexError('SESSION_RETIRED')
    const taken = {
      pressId: press.id,
      step: change.step,
      steppedAt: change.at,
      beforeAt: only ? ownPress!.beforeAt : change.otherAt,
      firstAt: change.at,
    }
    if (ownPress) await ctx.db.patch(ownPress._id, taken)
    else
      await keepPress(ctx, {
        prepareId: existing._id,
        userId: args.userId,
        firstPressId,
        seen: 'none',
        ...taken,
      })
    return pressResponse(ctx, existing, taken, true, now)
  }

  // Before the price, the balance and a closing, which would say "not charged"
  // of a tip that nobody asked about yet.
  if (!signed && newTipsPaused(args.env)) {
    await nameEarlierTip(ctx, args)
    tabError('TAB_NOT_READY', 'New tips are paused.')
  }
  const price = signed
    ? {
        priceUsd: signed.priceUsd,
        source: signed.source,
        fetchedAt: signed.fetchedAt,
      }
    : await ctx.db.query('xlmPriceCache').first()
  if (
    !price ||
    (!args.saved && now - price.fetchedAt > TAB_PRICE_MAX_AGE_MS) ||
    (args.held && !tabPriceIsFresh(price, now))
  ) {
    tabError('TAB_PRICE_UNAVAILABLE', 'No current XLM price is available.')
  }
  const amount = centsToStroops(args.amountCents, price.priceUsd)
  const check = await checkTabTip(ctx, {
    userId: args.userId,
    articleId: args.articleId,
    keyId: args.keyId,
    amount,
    amountCents: args.amountCents,
    priceUsd: price.priceUsd,
    now,
    env: args.env,
  })

  // A second device can be one subscription update behind. A new request
  // for the same selection must not race the first one, even on another key.
  // Read the live window inside this mutation so concurrent inserts conflict.
  const line = args.highlight
    ? await tipPassage(
        check.article,
        args.highlight,
        // A reload helps only a new press. Held and saved tips keep their own outcome.
        press && !signed
          ? () =>
              tabError(
                'TAB_WORDS_CHANGED',
                'The selected words no longer match the article.'
              )
          : undefined
      )
    : null
  /** The same words of the same article, from the same balance. */
  const isSame = (row: TipRow) =>
    row.articleId === args.articleId &&
    row.amountCents === args.amountCents &&
    row.tokenContractId === check.chain.tokenContractId &&
    row.chainEpoch === check.chain.chainEpoch &&
    row.tabPrepare?.tabAccountId === check.account._id &&
    row.tabPrepare.contentHash === check.chainArticle.contentHash &&
    row.chainHighlightKey === line?.highlightKey
  const newest = await newestTips(
    ctx,
    line ? 'highlightTips' : 'tips',
    args.userId,
    now - TAB_PREPARE_TTL_MS - TIP_CLOSED_MARGIN_MS
  )
  const pending: TipRow[] = []
  for (const row of newest) {
    if (row.status !== 'PREPARED' || !isSame(row)) continue
    // A page that names its press replaces the tip it names, no other.
    if (press && row._id === own?._id) continue
    // The tip that a page of an earlier release replaces is judged below, by
    // its own words. Any other one that nobody can send any more is closed.
    const isNamed = !press && row.requestId === args.replacesRequestId
    if (!isNamed && (await closeIfUnsendable(ctx, row, args.userId, now)))
      continue
    pending.push(row)
  }
  // The caller may replace its own unsigned prepare once the ledger asks
  // for a refresh. The same mutation invalidates it and creates its successor.
  // An accepted predecessor or a different press must never be superseded.
  let prior: TipRow | undefined = pending[0]
  if (!press && replacing && !prior) {
    // A reload can arrive after the original unsigned prepare expired or
    // was released. Only the newest identical choice may be replaced.
    // The new row supersedes it atomically, so two resumes cannot win.
    const [last] = await tabChoiceRows(ctx, args.userId, args, 0, 1)
    if (
      last &&
      last.requestId === args.replacesRequestId &&
      (last.status === 'EXPIRED' ||
        (last.status === 'PREPARED' &&
          now > last.createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS)) &&
      isSame(last) &&
      (!args.highlight ||
        ('highlightText' in last && last.highlightText === args.highlight.text))
    )
      prior = last
  }
  const full = newest.length >= MOST_PREPARES
  if (pending.length > 1 || (!press && replacing && !prior && !full)) {
    tabError('TAB_TIP_PENDING', 'Checking the earlier tip.')
  }
  /** The tip that this one replaces, and the press row it had. */
  const replaced = press ? own : replacing ? (prior ?? null) : null
  const replacedPress = press
    ? ownPress
    : replaced && (await pressRowOf(ctx, replaced._id))
  if (
    prior &&
    prior !== replaced &&
    (!(await sequenceTaken(ctx, prior)) ||
      !(await releaseTabPrepare(ctx, prior)))
  )
    earlierTip(prior)
  /** As a page reads the tip that took another's place (`stateOf`): the same
   * words, key and addresses. */
  const inItsPlace =
    !!replaced &&
    isSame(replaced) &&
    replaced.tabPrepare?.keyId === args.keyId &&
    replaced.expectedAuthorAddress === check.writerAddress &&
    replaced.expectedTipperAddress === check.readerAddress
  /** Asked before the tip is closed here. */
  const stood = !!replaced && (await canBeAccepted(ctx, replaced, now))
  if (replaced) {
    // Nobody can send a tip of a session that ended.
    if (replaced.status === 'PREPARED' && (!press || stood))
      await requireOriginatingSession(ctx, replaced._id, args.sessionId)
    // Another key or address stops only a tip that can still be sent.
    const canRetire =
      replaced.requestId === args.replacesRequestId &&
      replaced.replacedByRequestId === undefined &&
      (press ||
        inItsPlace ||
        !(await submitWouldTake(
          ctx,
          { row: replaced, press: replacedPress },
          args.userId,
          now
        )))
    if (!canRetire || !(await releaseTabPrepare(ctx, replaced)))
      earlierTip(replaced)
    // The page makes this prepare again by itself.
    if (
      (!press || again) &&
      (await pressedBeforeClosing(ctx, replaced, args.userId, replacedPress))
    )
      endedByWithdrawal()
  }
  // Not all of them were read, so nothing is said of an earlier one.
  if (full)
    throw new ConvexError({
      code: 'TAB_NOT_READY',
      message: 'Quick tips are unavailable right now.',
      reason: 'too_many_prepares',
    })

  if (!args.sessionId) throw new ConvexError('SESSION_RETIRED')
  const clientRef = signed?.clientRef ?? newClientRefHex()
  const tabPrepare = {
    tabAccountId: check.account._id,
    keyId: args.keyId,
    seq: check.seq,
    cumulativeBefore: check.cumulativeBefore.toString(),
    contentHash: check.chainArticle.contentHash,
    contentVersion: check.chainArticle.contentVersion,
  }
  const common = {
    articleId: check.article._id,
    tipperId: check.user._id,
    authorId: check.article.authorId,
    articleTitle: check.article.title,
    articleSlug: check.article.slug,
    ...tipPresentationCopies({
      tipperName: check.user.name || check.user.username,
      tipperAvatar: check.user.avatar,
      authorName: check.author.name || check.author.username,
      authorAvatar: check.author.avatar,
    }),
    amountUsd: args.amountCents / 100,
    amountCents: args.amountCents,
    quotePriceUsd: price.priceUsd,
    quoteSource: price.source,
    quoteFetchedAt: price.fetchedAt,
    status: 'PREPARED',
    contractVersion: 'v2' as const,
    channel: 'tab' as const,
    clientRef,
    tokenContractId: check.chain.tokenContractId,
    grossBaseUnits: amount.toString(),
    chainArticleKey: check.chainArticle.articleKey,
    expectedTipperAddress: check.readerAddress,
    expectedAuthorAddress: check.writerAddress,
    requestId: args.requestId,
    chainEpoch: check.chain.chainEpoch,
    stellarNetwork: check.chain.network,
    maxTime: Math.floor((now + TAB_PREPARE_TTL_MS) / 1000),
    tabPrepare,
    createdAt: now,
    updatedAt: now,
  }

  let rowId: Id<'tips'> | Id<'highlightTips'>
  if (line) {
    const { passage, highlightKey } = line
    rowId = await ctx.db.insert('highlightTips', {
      ...common,
      highlightId: highlightKey.slice(0, 28),
      ...passage,
      chainHighlightKey: highlightKey,
    })
  } else {
    rowId = await ctx.db.insert('tips', common)
  }
  await ctx.db.insert('tabPrepareOwners', {
    prepareId: rowId,
    sessionId: args.sessionId,
  })
  // Only the explicit pre-sign refresh continues this press. A stale
  // sequence retired for a different press must not point at that press. With
  // other words or another key the old one is closed, and no more is said.
  if (replaced && inItsPlace) {
    await patchTipRow(ctx, replaced._id, {
      replacedByRequestId: args.requestId,
    })
  }

  // The same press goes on: its step, its moments and what stood then stay.
  // Every other new tip changes the reader's number. A page of an earlier
  // release names no press: its next one replaces a tip that has ended too,
  // and is a tip of its own then. The moments stay with it, so that a press
  // that waited hears of it, and a withdrawal ends it, as before.
  let of: Pick<
    TipPressRow,
    'pressId' | 'step' | 'steppedAt' | 'beforeAt' | 'firstAt'
  >
  if (replacedPress && (press ? again : stood)) {
    const { pressId, step, steppedAt, beforeAt, firstAt } = replacedPress
    of = { pressId, step, steppedAt, beforeAt, firstAt }
  } else {
    // A tip that an earlier release prepared keeps no press: it was pressed
    // when it was made.
    const made = replaced?.createdAt ?? now
    const before = press
      ? kept
      : (replacedPress ?? (replaced && { steppedAt: made, firstAt: made }))
    const change = await changeRevision(
      ctx,
      args.userId,
      now,
      press?.id,
      present
    )
    if (!change) throw new ConvexError('SESSION_RETIRED')
    of = {
      pressId: press?.id,
      step: change.step,
      steppedAt: before?.steppedAt ?? change.at,
      beforeAt: only ? ownPress!.beforeAt : change.otherAt,
      firstAt: before?.firstAt ?? change.at,
    }
  }
  await keepPress(ctx, {
    prepareId: rowId,
    userId: args.userId,
    firstPressId,
    seen: signed
      ? 'server'
      : !press
        ? 'none'
        : press.seen === null
          ? 'null'
          : 'number',
    ...of,
  })
  const row = (await ctx.db.get(rowId))!
  return press
    ? pressResponse(ctx, row, of, false, now)
    : prepareResponse(ctx, row, false)
}

// ---------------------------------------------------------------------------
// Submit (5.6 step 3)

export type AcceptedVoucher = {
  tabContractId: string
  reader: string
  writer: string
  keyId: number
  publicKey: string
  cumulative: string
  receiptsRoot: string
  signature: string
  acceptor: string
  acceptanceSignature: string
}

export type SubmittedTabTip = {
  status: 'ACCEPTED'
  receiptId: Id<'tabReceipts'>
  receipt: StoredReceipt
  leafHashes: string[]
  voucher: AcceptedVoucher
  /** True when an earlier identical submit accepted it. */
  alreadyAccepted: boolean
  /** The change of the reader's number that this acceptance made, also when a
   * repeat asks. Null: an earlier release prepared or accepted the tip. */
  revision: RevisionStep | null
}

function sameReceipt(a: StoredReceipt, b: StoredReceipt): boolean {
  return (
    a.amount === b.amount &&
    a.articleId === b.articleId &&
    a.clientRef === b.clientRef &&
    a.contentHash === b.contentHash &&
    a.cumulativeAfter === b.cumulativeAfter &&
    (a.highlightId ?? null) === (b.highlightId ?? null) &&
    a.seq === b.seq
  )
}

function storedReceiptOf(r: Doc<'tabReceipts'>): StoredReceipt {
  return {
    amount: r.amount,
    articleId: r.articleKey,
    clientRef: r.clientRef,
    contentHash: r.contentHash,
    cumulativeAfter: r.cumulativeAfter,
    highlightId: r.highlightId ?? null,
    seq: r.seq,
  }
}

/** What became of the receipt of a first tip that Quilltip accepted itself: a
 * held one (`firstTips`), or a saved one (`savedTips`). Null when it is not
 * clear. */
export async function holdReceiptState(
  ctx: QueryCtx,
  row: Pick<
    HoldRow,
    | 'receiptId'
    | 'tipRowId'
    | 'network'
    | 'amountCents'
    | 'reader'
    | 'userId'
    | 'requestId'
    | 'articleId'
    | 'amount'
    | 'writerAddress'
    | 'clientRef'
    | 'chainEpoch'
  >
) {
  if (!row.receiptId || !row.tipRowId) return null
  const receipt = await ctx.db.get(row.receiptId)
  const tip = await ctx.db.get(row.tipRowId)
  if (
    !receipt ||
    !tip ||
    receipt.network !== row.network ||
    tip.amountCents !== row.amountCents ||
    tip.expectedTipperAddress !== row.reader ||
    tip.tipperId !== row.userId ||
    tip.requestId !== row.requestId ||
    receipt.articleId !== row.articleId ||
    receipt.amount !== row.amount ||
    receipt.writerAddress !== row.writerAddress ||
    receipt.clientRef !== row.clientRef ||
    receipt.chainEpoch !== row.chainEpoch
  )
    return null
  return (await tabReceiptEvidence(ctx, tip, receipt))?.state ?? null
}

/** Whether a saved first tip was sent, as its reader is told: one that was
 * sent and closed unpaid since is not told as sent any more. */
export async function isToldAsSent(
  ctx: QueryCtx,
  row: SavedRow
): Promise<boolean> {
  return (
    row.status === 'sent' && (await holdReceiptState(ctx, row)) !== 'failed'
  )
}

/** Both sides of the atomic acceptance must describe the same payment. */
function matchesTabReceipt(row: TipRow, receipt: Doc<'tabReceipts'>): boolean {
  const prep = row.tabPrepare
  return (
    !!prep &&
    row.channel === 'tab' &&
    row._id === receipt.tipRowId &&
    row.tabReceiptId === receipt._id &&
    row.articleId === receipt.articleId &&
    row.authorId === receipt.authorId &&
    row.expectedAuthorAddress === receipt.writerAddress &&
    row.stellarNetwork === receipt.network &&
    row.chainEpoch === receipt.chainEpoch &&
    prep.tabAccountId === receipt.tabAccountId &&
    prep.keyId === receipt.keyId &&
    (receipt.requestId === undefined || row.requestId === receipt.requestId) &&
    (receipt.amountCents === undefined ||
      row.amountCents === receipt.amountCents) &&
    !!row.grossBaseUnits &&
    sameReceipt(expectedReceipt(row), storedReceiptOf(receipt))
  )
}

// A held tip, a lost submit and a new device all need the same evidence.
// The receipt alone cannot establish the reader, asset or cumulative history.
export async function tabReceiptEvidence(
  ctx: QueryCtx,
  row: TipRow,
  r: Doc<'tabReceipts'>
) {
  if (!matchesTabReceipt(row, r) || row.status !== r.status) return null
  const account = await ctx.db.get(r.tabAccountId)
  const pair = await tabVoucher(ctx, r.tabAccountId, r.keyId, r.writerAddress)
  if (
    !account ||
    account.userId !== row.tipperId ||
    account.readerAddress !== row.expectedTipperAddress ||
    account.network !== r.network ||
    account.chainEpoch !== r.chainEpoch ||
    !pair ||
    !pair.tokenContractId ||
    pair.tokenContractId !== row.tokenContractId ||
    pair.tabContractId !== account.tabContractId ||
    pair.readerAddress !== account.readerAddress ||
    pair.chainEpoch !== r.chainEpoch ||
    pair.network !== r.network ||
    pair.authorId !== row.authorId ||
    pair.seq < r.seq ||
    pair.leafHashes[r.seq - 1] !== r.leafHash ||
    BigInt(pair.cumulative) < BigInt(r.cumulativeAfter)
  )
    return null
  // A pair may close after a prefix was paid. The terminal state applies
  // only to the unpaid suffix whose receipt and tip closed with the pair.
  if (
    r.status === 'UNPAID' ||
    r.status === 'VOID_RESET' ||
    r.status === 'REJECTED'
  ) {
    return pair.state === r.status &&
      big(pair.paidOnChain) < big(r.cumulativeAfter)
      ? { state: 'failed' as const }
      : null
  }
  return { state: 'accepted' as const, pair }
}

async function replayAccepted(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>,
  press: TipPressRow | null
): Promise<SubmittedTabTip> {
  const account = await ctx.db.get(receipt.tabAccountId)
  const key = await tabKey(ctx, receipt.tabAccountId, receipt.keyId)
  const leaves = (await pairReceipts(ctx, receipt))
    .filter((r) => r.seq <= receipt.seq)
    .map((r) => r.leafHash)
  return {
    status: 'ACCEPTED',
    receiptId: receipt._id,
    receipt: storedReceiptOf(receipt),
    leafHashes: leaves,
    voucher: {
      tabContractId: account?.tabContractId ?? '',
      reader: account?.readerAddress ?? '',
      writer: receipt.writerAddress,
      keyId: receipt.keyId,
      publicKey: key?.publicKey ?? '',
      cumulative: receipt.cumulativeAfter,
      receiptsRoot: receipt.receiptsRoot,
      signature: receipt.voucherSignature,
      acceptor: receipt.acceptorPublicKey,
      acceptanceSignature: receipt.acceptanceSignature,
    },
    alreadyAccepted: true,
    revision: acceptanceOf(press),
  }
}

function acceptanceOf(press: TipPressRow | null): RevisionStep | null {
  const step = press?.acceptance
  return step ? { from: step.from, to: step.to } : null
}

function isReceiptShape(value: unknown): value is StoredReceipt {
  const r = value as StoredReceipt
  return (
    !!r &&
    typeof r.amount === 'string' &&
    typeof r.articleId === 'string' &&
    typeof r.clientRef === 'string' &&
    typeof r.contentHash === 'string' &&
    typeof r.cumulativeAfter === 'string' &&
    (r.highlightId === null || typeof r.highlightId === 'string') &&
    typeof r.seq === 'number'
  )
}

export async function submitTabTip(
  ctx: MutationCtx,
  args: {
    sessionId: Id<'authSessions'> | undefined
    userId: Id<'users'>
    prepareId: Id<'tips'> | Id<'highlightTips'>
    receipt: StoredReceipt
    signature: string
    /** The press that signed. A page can leave it out: it does so while an
     * earlier release answers it. */
    pressId?: string
    now: number
    env?: EnvLike
  }
): Promise<SubmittedTabTip> {
  const row = (await ctx.db.get(args.prepareId)) as TipRow | null
  if (
    !row ||
    row.tipperId !== args.userId ||
    row.channel !== 'tab' ||
    !row.tabPrepare
  ) {
    tabError('TAB_PREPARE_NOT_FOUND', 'Prepared tip not found.')
  }
  const signature = args.signature.toLowerCase()
  if (!isHexOfLength(signature, 64)) {
    tabError('TAB_INVALID_SIGNATURE', 'The voucher signature is malformed.')
  }

  // The voucher of a press whose tip another one took over is not accepted
  // for it, also when the other one's was.
  const press = await pressRowOf(ctx, row._id)
  const isOther = args.pressId !== undefined && args.pressId !== press?.pressId
  // Idempotency on the client reference: the same submit returns the same
  // acceptance; any other voucher for an accepted reference is refused.
  const accepted = await ctx.db
    .query('tabReceipts')
    .withIndex('by_client_ref', (q) => q.eq('clientRef', row.clientRef!))
    .first()
  if (accepted) {
    if (accepted.tipRowId === row._id) {
      const result = await tabReceiptEvidence(ctx, row, accepted)
      if (!result)
        tabError('TAB_TIP_PENDING', 'Checking the original acceptance.')
      if (result.state === 'failed')
        tabError(TAB_NOT_ACCEPTED, 'This tip did not go through.')
    }
    if (
      accepted.tipRowId === row._id &&
      accepted.voucherSignature === signature &&
      isReceiptShape(args.receipt) &&
      sameReceipt(args.receipt, storedReceiptOf(accepted))
    ) {
      // One tip has one voucher. A call that names no press gets its receipt.
      if (isOther && press?.pressId !== undefined) anotherPress()
      return replayAccepted(ctx, accepted, press)
    }
    tabError('TAB_DUPLICATE_REFERENCE', 'This tip was already accepted.')
  }
  if (
    row.tabReceiptId ||
    ['ACCEPTED', 'SETTLED', 'SHORTFALL'].includes(row.status)
  )
    tabError('TAB_TIP_PENDING', 'Checking the original acceptance.')
  if (isOther || (args.pressId === undefined && press?.pressId !== undefined))
    anotherPress()
  if (row.status !== 'PREPARED') {
    tabError(
      'TAB_PREPARE_NOT_FOUND',
      'Prepared tip not found.',
      press?.endedBy ? BY_WITHDRAWAL : {}
    )
  }
  const owner = await requireOriginatingSession(ctx, row._id, args.sessionId)
  if (args.now > row.createdAt + TAB_PREPARE_TTL_MS) {
    tabError(
      'TAB_PREPARE_EXPIRED',
      'The prepared tip expired. Prepare it again.'
    )
  }
  // The end of a withdrawal closes the newest prepares only, so each one is
  // asked here too. A held or saved first tip is prepared in this mutation.
  if (
    row.createdAt < args.now &&
    (await pressedBeforeClosing(ctx, row, args.userId, press))
  )
    tabError('TAB_PREPARE_NOT_FOUND', 'Prepared tip not found.', BY_WITHDRAWAL)

  const receipt = expectedReceipt(row)
  if (!isReceiptShape(args.receipt) || !sameReceipt(args.receipt, receipt)) {
    tabError(
      'TAB_RECEIPT_MISMATCH',
      'The receipt differs from the prepared tip.'
    )
  }
  const amount = big(receipt.amount)
  const prep = row.tabPrepare
  const check = await checkTabTip(ctx, {
    userId: args.userId,
    articleId: row.articleId,
    keyId: prep.keyId,
    amount,
    amountCents: row.amountCents,
    priceUsd: row.quotePriceUsd ?? null,
    now: args.now,
    env: args.env,
  })
  if (
    check.account._id !== prep.tabAccountId ||
    check.article.authorId !== row.authorId ||
    check.writerAddress !== row.expectedAuthorAddress ||
    check.readerAddress !== row.expectedTipperAddress ||
    check.chainArticle.articleKey !== row.chainArticleKey ||
    check.chainArticle.contentHash !== prep.contentHash ||
    check.seq !== prep.seq ||
    check.cumulativeBefore !== big(prep.cumulativeBefore)
  ) {
    tabError(
      'TAB_STALE_PREPARE',
      'The tab changed since prepare. Prepare again.'
    )
  }

  const leafHash = receiptLeafHex(receipt)
  const leafHashes = [...(check.voucher?.leafHashes ?? []), leafHash]
  const receiptsRoot = receiptsRootHex(leafHashes)
  const cumulative = big(receipt.cumulativeAfter)
  const payload = voucherPayloadBytes({
    tab: check.chain.tabContractId,
    networkId: networkIdOf(check.chain.passphrase),
    reader: check.readerAddress,
    writer: check.writerAddress,
    keyId: prep.keyId,
    publicKey: hexToBytes(check.key.publicKey),
    cumulative,
    receiptsRoot: hexToBytes(receiptsRoot),
  })
  if (!verifyEd25519(check.key.publicKey, payload, signature)) {
    tabError('TAB_INVALID_SIGNATURE', 'The voucher signature is not valid.')
  }
  const acceptor = loadAcceptor(args.env)
  // A countersignature from a key the Tab does not list would leave the
  // writer without the `settle_own` recourse.
  if (!check.acceptorKeys?.includes(acceptor.publicKey)) {
    tabError(
      'TAB_ACCEPTOR_MISMATCH',
      'Tab tips are paused while the acceptor key is checked.'
    )
  }
  const acceptanceSignature = acceptor.sign(payload)
  const now = args.now

  const receiptId = await ctx.db.insert('tabReceipts', {
    network: check.chain.network,
    chainEpoch: check.chain.chainEpoch,
    tabAccountId: check.account._id,
    keyId: prep.keyId,
    writerAddress: check.writerAddress,
    authorId: check.article.authorId,
    articleId: check.article._id,
    articleKey: receipt.articleId,
    ...(receipt.highlightId ? { highlightId: receipt.highlightId } : {}),
    seq: receipt.seq,
    amount: receipt.amount,
    cumulativeAfter: receipt.cumulativeAfter,
    clientRef: receipt.clientRef,
    contentHash: receipt.contentHash,
    leafHash,
    tipRowId: row._id,
    status: 'ACCEPTED',
    receiptsRoot,
    voucherSignature: signature,
    acceptorPublicKey: acceptor.publicKey,
    acceptanceSignature,
    acceptedAt: now,
    amountCents: row.amountCents,
    ...(check.key.granted ? { granted: true } : {}),
    ...(row.requestId ? { requestId: row.requestId } : {}),
    createdAt: now,
    updatedAt: now,
  })

  const voucherFields = {
    cumulative: cumulative.toString(),
    receiptsRoot,
    leafHashes,
    signature,
    acceptance: {
      acceptor: acceptor.publicKey,
      signature: acceptanceSignature,
    },
    seq: receipt.seq,
    settleBy: check.key.validUntilLedger + SETTLE_GRACE_LEDGERS,
    acceptedAt: now,
    updatedAt: now,
  }
  let voucherId: Id<'tabVouchers'>
  if (check.voucher) {
    voucherId = check.voucher._id
    const paid = big(check.voucher.paidOnChain)
    await ctx.db.patch(voucherId, {
      ...voucherFields,
      unsettled: paid < cumulative,
      oldestUnsettledAt: check.voucher.oldestUnsettledAt ?? now,
    })
    await refreshSettleQueue(ctx, voucherId, now)
  } else {
    voucherId = await ctx.db.insert('tabVouchers', {
      network: check.chain.network,
      chainEpoch: check.chain.chainEpoch,
      tabAccountId: check.account._id,
      tabContractId: check.chain.tabContractId,
      tokenContractId: check.chain.tokenContractId,
      readerAddress: check.readerAddress,
      keyId: prep.keyId,
      writerAddress: check.writerAddress,
      authorId: check.article.authorId,
      ...voucherFields,
      paidOnChain: '0',
      unsettled: true,
      oldestUnsettledAt: now,
      settleQueue: 'ready',
      state: 'ACTIVE',
      earnedNet: '0',
      pendingNet: '0',
    })
  }

  await ctx.db.patch(check.key._id, {
    acceptedTotal: (big(check.key.acceptedTotal) + amount).toString(),
    updatedAt: now,
  })
  await ctx.db.patch(check.account._id, {
    outstanding: (big(check.account.outstanding) + amount).toString(),
    acceptedToday: (check.acceptedToday + amount).toString(),
    acceptedTodayCents: check.acceptedTodayCents + row.amountCents,
    acceptedDay: utcDay(now),
    updatedAt: now,
  })
  await ctx.db.delete(owner._id)
  await patchTipRow(ctx, row._id, {
    status: 'ACCEPTED',
    tabReceiptId: receiptId,
    updatedAt: now,
  })
  await recomputePairEarnings(ctx, voucherId, now)
  await syncReceiptMoneyFor(ctx, receiptId, now)
  // A tip that an earlier release prepared keeps no step: its page knows of
  // none, and none is made up for it later.
  const change = await changeRevision(ctx, args.userId, now)
  if (press && change)
    await ctx.db.patch(press._id, {
      acceptance: { ...change.step, at: change.at },
    })

  return {
    status: 'ACCEPTED',
    receiptId,
    receipt,
    leafHashes,
    voucher: {
      tabContractId: check.chain.tabContractId,
      reader: check.readerAddress,
      writer: check.writerAddress,
      keyId: prep.keyId,
      publicKey: check.key.publicKey,
      cumulative: cumulative.toString(),
      receiptsRoot,
      signature,
      acceptor: acceptor.publicKey,
      acceptanceSignature,
    },
    alreadyAccepted: false,
    revision: press && change ? change.step : null,
  }
}

async function patchTipRow(
  ctx: MutationCtx,
  id: Id<'tips'> | Id<'highlightTips'>,
  patch: Partial<Doc<'tips'>> & Partial<Doc<'highlightTips'>>
): Promise<void> {
  const tipsId = ctx.db.normalizeId('tips', id)
  if (tipsId) await ctx.db.patch(tipsId, patch as Partial<Doc<'tips'>>)
  else {
    await ctx.db.patch(
      id as Id<'highlightTips'>,
      patch as Partial<Doc<'highlightTips'>>
    )
  }
}

// ---------------------------------------------------------------------------
// Tab tips that were never accepted (#706)

/**
 * Time after `TAB_PREPARE_TTL_MS` before a prepared tab tip is expired. A
 * submit is refused once `now > createdAt + TAB_PREPARE_TTL_MS`, so after
 * this margin no submit can still accept the tip.
 */
export const TAB_UNACCEPTED_MARGIN_MS = 300_000
/** `failureReason` of a prepared tab tip that expired without acceptance. */
export const TAB_NOT_ACCEPTED = 'TAB_NOT_ACCEPTED'
/**
 * Index rows read in one expiry step (one page of one table). The scan reads
 * no other tip rows, so a step reads at most this many rows from
 * `by_status_created` plus one `tabReceipts` lookup per tab row in the page,
 * whatever the size of `tips` and `highlightTips`.
 */
export const TAB_UNACCEPTED_PAGE = 100

/**
 * How far back before the cutoff a scheduled pass looks. A stale tab row is
 * caught within one cron interval (10 minutes) of crossing the cutoff, so a
 * day is ample; a row the pass keeps or passes falls out of the window after
 * a day. An operator can pass a wider window once (`lookbackMs`).
 */
export const TAB_UNACCEPTED_LOOKBACK_MS = 24 * 60 * 60 * 1000
/** Pages read per table in one pass: 5 × 100 = 500 index rows at most. */
export const TAB_UNACCEPTED_MAX_PAGES = 5
/**
 * The daily catch-up pass: no lower bound on the window (every `PREPARED`
 * row older than the cutoff, back to the first one), so a row left behind
 * while the 10-minute job did not run (a paused deployment, an outage, a
 * broken deploy) is expired within a day of the job running again. It reads
 * newest first, so the rows of the latest gap come first and rows that stay
 * `PREPARED` for good (kept rows, wallet rows the recheck flags) sit at the
 * old end. Its calls read the same pages of 100, at most 50 pages (5,000
 * index rows) per table per day. Rows that stay `PREPARED` are re-read every
 * day, so the cap sets the daily cost however large that pile grows; with
 * newest first it does not limit which stale rows are reached. The cap
 * warning fires on any day it is reached; a larger backlog is the operator
 * run's job (`maxPages` as an argument).
 */
export const TAB_UNACCEPTED_SWEEP = {
  lookbackMs: Number.MAX_SAFE_INTEGER,
  maxPages: 50,
  order: 'desc',
} as const

/** Rows created before this can no longer be accepted (`createdAt < cutoff`). */
export function unacceptedTabTipCutoff(now: number): number {
  return now - TAB_PREPARE_TTL_MS - TAB_UNACCEPTED_MARGIN_MS
}

export type UnacceptedTabTipsPage = {
  /** Index rows this page read (at most `numItems`). */
  read: number
  expired: number
  /** Tab rows still `PREPARED` that have a receipt: left alone, and logged. */
  kept: Array<Id<'tips'> | Id<'highlightTips'>>
  /** Where the next page starts, or null when the table is done. */
  continueCursor: string | null
}

/**
 * One page of the expiry of tab tips that were prepared but never accepted
 * (#706). Prepare reserves nothing and every refused submit rolls back, so a
 * tab row still `PREPARED` after `TAB_PREPARE_TTL_MS` plus
 * `TAB_UNACCEPTED_MARGIN_MS` moved no value and can no longer be accepted:
 * it becomes `EXPIRED` with `TAB_NOT_ACCEPTED`.
 *
 * The page is `numItems` rows of `by_status_created` with status `PREPARED`
 * and `from <= createdAt < cutoff`, oldest first, with no filter, so the
 * read is bounded by `numItems`. Rows of other channels (wallet tips
 * awaiting the submission recheck) and rows that are kept are read and
 * passed: the cursor moves past them, so they never use up a later page.
 *
 * A row is kept when it has a `tabReceiptId` or a receipt for its
 * `clientRef`. Acceptance writes the receipt and sets the row `ACCEPTED` in
 * one mutation, so a kept row means the row and its receipt are out of step
 * (for example after a partial restore); the caller logs it.
 */
export async function expireUnacceptedTabTipsPage(
  ctx: MutationCtx,
  args: {
    table: 'tips' | 'highlightTips'
    from: number
    cutoff: number
    cursor: string | null
    numItems: number
    now: number
    /** `asc` (oldest first) for the 10-minute job, `desc` for the sweep. */
    order: 'asc' | 'desc'
  }
): Promise<UnacceptedTabTipsPage> {
  const page = await ctx.db
    .query(args.table)
    .withIndex('by_status_created', (q) =>
      q
        .eq('status', 'PREPARED')
        .gte('createdAt', args.from)
        .lt('createdAt', args.cutoff)
    )
    .order(args.order)
    .paginate({ cursor: args.cursor, numItems: args.numItems })
  let expired = 0
  const kept: UnacceptedTabTipsPage['kept'] = []
  for (const row of page.page as TipRow[]) {
    if (row.channel !== 'tab' || row.status !== 'PREPARED') continue
    const receipt =
      row.tabReceiptId ??
      (row.clientRef
        ? await ctx.db
            .query('tabReceipts')
            .withIndex('by_client_ref', (q) =>
              q.eq('clientRef', row.clientRef!)
            )
            .first()
        : null)
    if (receipt) {
      kept.push(row._id)
      continue
    }
    await removePrepareOwner(ctx, row._id)
    await patchTipRow(ctx, row._id, {
      status: 'EXPIRED',
      failureReason: TAB_NOT_ACCEPTED,
      processedAt: args.now,
      updatedAt: args.now,
    })
    expired += 1
  }
  return {
    read: page.page.length,
    expired,
    kept,
    continueCursor: page.isDone ? null : page.continueCursor,
  }
}

// ---------------------------------------------------------------------------
// Earnings (section 6.2)

function addToRecord(
  record: Record<string, string> | undefined,
  token: string,
  delta: bigint
): Record<string, string> {
  const current = record?.[token] ? big(record[token]) : ZERO
  return { ...record, [token]: (current + delta).toString() }
}

/**
 * Records a `Claimed` event as applied, or returns false when its record
 * exists (the event was applied before). The caller adds the amount to
 * collected earnings only when this returns true.
 */
export async function recordClaim(
  ctx: MutationCtx,
  args: {
    doc: Pick<
      Doc<'chainEvents'>,
      'network' | 'chainEpoch' | 'eventId' | 'txHash' | 'ledger'
    >
    recipient: string
    userId: Id<'users'>
    token: string
    amount: bigint
    source: Doc<'tabClaims'>['source']
    now: number
  }
): Promise<boolean> {
  const existing = await ctx.db
    .query('tabClaims')
    .withIndex('by_epoch_event', (q) =>
      q.eq('chainEpoch', args.doc.chainEpoch).eq('eventId', args.doc.eventId)
    )
    .first()
  if (existing) return false
  await ctx.db.insert('tabClaims', {
    network: args.doc.network,
    chainEpoch: args.doc.chainEpoch,
    eventId: args.doc.eventId,
    txHash: args.doc.txHash,
    ledger: args.doc.ledger,
    recipient: args.recipient,
    userId: args.userId,
    token: args.token,
    amount: args.amount.toString(),
    source: args.source,
    createdAt: args.now,
  })
  return true
}

/** Adds base-unit deltas to a user's `authorEarnings` row. */
export async function adjustBaseUnitEarnings(
  ctx: MutationCtx,
  args: {
    userId: Id<'users'>
    token: string
    earned?: bigint
    pending?: bigint
    collected?: bigint
    now: number
  }
): Promise<void> {
  const earned = args.earned ?? ZERO
  const pending = args.pending ?? ZERO
  const collected = args.collected ?? ZERO
  if (earned === ZERO && pending === ZERO && collected === ZERO) return
  const row = await ctx.db
    .query('authorEarnings')
    .withIndex('by_user', (q) => q.eq('userId', args.userId))
    .first()
  if (!row) {
    await ctx.db.insert('authorEarnings', {
      userId: args.userId,
      totalEarnedUsd: 0,
      totalEarnedCents: 0,
      availableBalanceUsd: 0,
      availableBalanceCents: 0,
      pendingBalanceUsd: 0,
      pendingBalanceCents: 0,
      withdrawnUsd: 0,
      withdrawnCents: 0,
      tipCount: 0,
      ...(earned !== ZERO
        ? { earnedBaseUnits: { [args.token]: earned.toString() } }
        : {}),
      ...(pending !== ZERO
        ? { pendingBaseUnits: { [args.token]: pending.toString() } }
        : {}),
      ...(collected !== ZERO
        ? { collectedBaseUnits: { [args.token]: collected.toString() } }
        : {}),
      ...(await newRowTotalsFields(ctx, args.userId, args.now)),
      createdAt: args.now,
      updatedAt: args.now,
    })
    return
  }
  await ctx.db.patch(row._id, {
    ...(earned !== ZERO
      ? {
          earnedBaseUnits: addToRecord(row.earnedBaseUnits, args.token, earned),
        }
      : {}),
    ...(pending !== ZERO
      ? {
          pendingBaseUnits: addToRecord(
            row.pendingBaseUnits,
            args.token,
            pending
          ),
        }
      : {}),
    ...(collected !== ZERO
      ? {
          collectedBaseUnits: addToRecord(
            row.collectedBaseUnits,
            args.token,
            collected
          ),
        }
      : {}),
    updatedAt: args.now,
  })
}

/** The pair's earned and pending net, from the cumulative formulas. */
export function pairFigures(
  v: Pick<Doc<'tabVouchers'>, 'paidOnChain' | 'cumulative' | 'state'>
) {
  const paid = big(v.paidOnChain)
  const earned = netOf(paid)
  const pending =
    v.state === 'ACTIVE'
      ? netOf(maxBig(big(v.cumulative), paid)) - earned
      : ZERO
  return { earned, pending }
}

/**
 * Recomputes the pair's figures and applies the difference to the writer's
 * `authorEarnings`, so repeated calls are idempotent.
 */
export async function recomputePairEarnings(
  ctx: MutationCtx,
  voucherId: Id<'tabVouchers'>,
  now: number
): Promise<void> {
  const voucher = await ctx.db.get(voucherId)
  if (!voucher) return
  const { earned, pending } = pairFigures(voucher)
  const dEarned = earned - big(voucher.earnedNet)
  const dPending = pending - big(voucher.pendingNet)
  if (dEarned === ZERO && dPending === ZERO) return
  await ctx.db.patch(voucherId, {
    earnedNet: earned.toString(),
    pendingNet: pending.toString(),
  })
  await adjustBaseUnitEarnings(ctx, {
    userId: voucher.authorId,
    token: voucher.tokenContractId,
    earned: dEarned,
    pending: dPending,
    now,
  })
  // A rebuild of the writer's lifetime totals in progress needs the change
  // (#552); the totals themselves count settled receipts, not pair payments.
  if (dEarned !== ZERO) await notePairEarned(ctx, voucher, dEarned)
}

// ---------------------------------------------------------------------------
// Receipt states

/**
 * The writer's net of the part of a receipt that the pair's `paid` amount
 * covers (#552). The receipt spans `cumulativeAfter − amount` to
 * `cumulativeAfter` of the pair's cumulative amount, so over a pair's receipts
 * this sums to `netOf(paid)`; a fully paid receipt gives `receiptNet`.
 */
export function receiptPaidNet(
  r: Pick<Doc<'tabReceipts'>, 'amount' | 'cumulativeAfter'>,
  paid: bigint
): bigint {
  const after = big(r.cumulativeAfter)
  const before = after - big(r.amount)
  if (paid <= before) return ZERO
  return netOf(paid < after ? paid : after) - netOf(before)
}

/**
 * Credits the writers' lifetime tab totals with what each receipt of the pair
 * gained when its paid amount grew from `oldPaid` to `newPaid` (#552). It runs
 * once per paid range, so a replayed or repeated settlement adds nothing.
 */
async function creditTabPaidRange(
  ctx: MutationCtx,
  voucher: Doc<'tabVouchers'>,
  oldPaid: bigint,
  newPaid: bigint
): Promise<void> {
  for (const receipt of await pairReceipts(ctx, voucher)) {
    const before = paidPartOf(receipt, oldPaid)
    const after = paidPartOf(receipt, newPaid)
    if (after.net === before.net && after.gross === before.gross) continue
    const row = (await ctx.db.get(receipt.tipRowId)) as TipRow | null
    // The running figures: on hold, reserved, and collects held ahead.
    await syncPaidPart(ctx, receipt, {
      amountCents: receipt.amountCents ?? row?.amountCents ?? 0,
      before,
      after,
      token: voucher.tokenContractId,
      now: Date.now(),
    })
    // The paid part counts even if the rest of the tip is never paid.
    await syncTipCountsForReceipt(ctx, receipt._id)
    if (!row) continue
    await creditTabTipTotals(
      ctx,
      receipt.authorId,
      ctx.db.normalizeId('tips', row._id) ? 'tips' : 'highlightTips',
      row,
      tabPaidDelta(
        row.amountCents,
        big(receipt.amount),
        voucher.tokenContractId,
        before,
        after
      )
    )
  }
}

/** What of a receipt a pair's paid amount covers, gross and net. */
export function paidPartOf(
  r: Pick<Doc<'tabReceipts'>, 'amount' | 'cumulativeAfter'>,
  paid: bigint
): PaidPart {
  const after = big(r.cumulativeAfter)
  const before = after - big(r.amount)
  const gross =
    paid <= before ? ZERO : paid < after ? paid - before : big(r.amount)
  return { gross, net: receiptPaidNet(r, paid) }
}

/** The writer's net for one receipt under the cumulative fee rule. */
export function receiptNet(
  r: Pick<Doc<'tabReceipts'>, 'amount' | 'cumulativeAfter'>
) {
  const after = big(r.cumulativeAfter)
  return netOf(after) - netOf(after - big(r.amount))
}

/**
 * Brings the running money figures (`balanceFigures.ts`) and the tip counts
 * (`convex/lib/counts/sync.ts`) in step with the receipt's current status.
 * Acceptance and every status change call it.
 */
export async function syncReceiptMoneyFor(
  ctx: MutationCtx,
  receiptId: Id<'tabReceipts'>,
  now: number
): Promise<void> {
  await syncReceiptMoneyOnly(ctx, receiptId, now)
  await syncTipCountsForReceipt(ctx, receiptId, now)
}

async function syncReceiptMoneyOnly(
  ctx: MutationCtx,
  receiptId: Id<'tabReceipts'>,
  now: number
): Promise<void> {
  const receipt = await ctx.db.get(receiptId)
  if (!receipt || receipt.moneyAppliedStatus === receipt.status) return
  const amountCents =
    receipt.amountCents ??
    ((await ctx.db.get(receipt.tipRowId)) as TipRow | null)?.amountCents ??
    0
  const pair = await tabVoucher(
    ctx,
    receipt.tabAccountId,
    receipt.keyId,
    receipt.writerAddress
  )
  await syncReceiptMoney(ctx, receipt, {
    amountCents,
    paid: paidPartOf(receipt, big(pair?.paidOnChain ?? '0')),
    token: pair?.tokenContractId ?? '',
    now,
  })
}

async function setReceiptStatus(
  ctx: MutationCtx,
  receipt: Doc<'tabReceipts'>,
  status: TabReceiptStatus,
  now: number,
  extra: Partial<Doc<'tabReceipts'>> = {}
): Promise<void> {
  if (receipt.status === status) return
  await ctx.db.patch(receipt._id, { status, updatedAt: now, ...extra })
  await syncReceiptMoneyFor(ctx, receipt._id, now)
  const row = (await ctx.db.get(receipt.tipRowId)) as TipRow | null
  if (!row) return
  if (status === 'SETTLED' && row.earningsAppliedAt === undefined) {
    // Display figures only; base-unit earnings come from the pair formulas.
    const net = receiptNet(receipt)
    const gross = big(receipt.amount)
    const cents = tabShareCents(row.amountCents, gross, gross)
    await creditAuthorEarnings(ctx, {
      authorId: receipt.authorId,
      articleId: receipt.articleId,
      articleTitle: row.articleTitle,
      shareCents: cents,
      now,
    })
    await patchTipRow(ctx, row._id, {
      status,
      grossBaseUnits: receipt.amount,
      netBaseUnits: net.toString(),
      feeBaseUnits: (gross - net).toString(),
      earningsAppliedAt: now,
      updatedAt: now,
    })
    return
  }
  await patchTipRow(ctx, row._id, { status, updatedAt: now })
}

/** The settler queue a pair belongs in (see `tabVouchers.settleQueue`). */
export function settleQueueOf(
  v: Pick<
    Doc<'tabVouchers'>,
    'state' | 'paidOnChain' | 'cumulative' | 'settlementId' | 'settleQueue'
  >
): NonNullable<Doc<'tabVouchers'>['settleQueue']> {
  if (v.state !== 'ACTIVE' || big(v.paidOnChain) >= big(v.cumulative)) {
    return 'done'
  }
  if (v.settlementId) return 'inflight'
  return v.settleQueue === 'blocked' ? 'blocked' : 'ready'
}

/**
 * Recomputes `settleQueue`. `block` parks a pair after a `SHORTFALL` skip
 * until the reader deposits; `unblock` releases it.
 */
export async function refreshSettleQueue(
  ctx: MutationCtx,
  voucherId: Id<'tabVouchers'>,
  now: number,
  opts: { block?: boolean; unblock?: boolean } = {}
): Promise<void> {
  const v = await ctx.db.get(voucherId)
  if (!v) return
  const base = opts.unblock
    ? { ...v, settleQueue: 'ready' as const }
    : opts.block
      ? { ...v, settleQueue: 'blocked' as const }
      : v
  const queue = settleQueueOf(base)
  if (queue !== v.settleQueue) {
    await ctx.db.patch(voucherId, { settleQueue: queue, updatedAt: now })
  }
}

/**
 * Applies the pair's paid amount to its receipts: `cumulative_after ≤ paid`
 * becomes `SETTLED`; accepted receipts up to `shortfallUpTo` that stay unpaid
 * become `SHORTFALL`. Then refreshes the pair's unsettled flags.
 */
export async function applyPairPayment(
  ctx: MutationCtx,
  voucherId: Id<'tabVouchers'>,
  args: {
    shortfallUpTo?: bigint
    event?: { id: string; from: bigint; to: bigint }
    now: number
  }
): Promise<void> {
  const voucher = (await ctx.db.get(voucherId))!
  const paid = big(voucher.paidOnChain)
  let oldestUnsettledAt: number | undefined
  for (const receipt of await pairReceipts(ctx, voucher)) {
    const after = big(receipt.cumulativeAfter)
    const live = receipt.status === 'ACCEPTED' || receipt.status === 'SHORTFALL'
    // An RPC confirmation can advance paid before indexing. Attach the
    // event that paid this receipt's last unit, even on a late or out-of-
    // order event. Never apply earnings or a debit a second time.
    const event = args.event
    const settlement =
      event && event.from < after && after <= event.to
        ? { settledEventId: event.id }
        : null
    if (live && after <= paid) {
      await setReceiptStatus(
        ctx,
        receipt,
        'SETTLED',
        args.now,
        settlement ?? {}
      )
      continue
    }
    if (receipt.status === 'SETTLED' && settlement && !receipt.settledEventId) {
      await ctx.db.patch(receipt._id, { ...settlement, updatedAt: args.now })
    }
    if (
      receipt.status === 'ACCEPTED' &&
      args.shortfallUpTo !== undefined &&
      after <= args.shortfallUpTo
    ) {
      await setReceiptStatus(ctx, receipt, 'SHORTFALL', args.now)
    }
    if (
      live &&
      (oldestUnsettledAt === undefined ||
        receipt.acceptedAt < oldestUnsettledAt)
    ) {
      oldestUnsettledAt = receipt.acceptedAt
    }
  }
  const unsettled = voucher.state === 'ACTIVE' && paid < big(voucher.cumulative)
  await ctx.db.patch(voucherId, {
    unsettled,
    oldestUnsettledAt: unsettled ? oldestUnsettledAt : undefined,
    updatedAt: args.now,
  })
  await refreshSettleQueue(ctx, voucherId, args.now)
}

/** Accepted amount of a pair that is still owed: `max(0, cumulative − paid)`. */
export function pairOutstanding(
  v: Pick<Doc<'tabVouchers'>, 'cumulative' | 'paidOnChain'>
) {
  const owed = big(v.cumulative) - big(v.paidOnChain)
  return owed > ZERO ? owed : ZERO
}

export type PaidRange = { from: string; to: string }

/** Adds `[from, to]` to sorted, merged ranges; an overlap counts once. */
export function addPaidRange(
  ranges: readonly PaidRange[],
  from: bigint,
  to: bigint
): PaidRange[] {
  const spans = [
    ...ranges.map((r) => [big(r.from), big(r.to)] as const),
    ...(to > from ? [[from, to] as const] : []),
  ].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const merged: Array<[bigint, bigint]> = []
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1]
    if (last && a <= last[1]) {
      if (b > last[1]) last[1] = b
    } else {
      merged.push([a, b])
    }
  }
  return merged.map(([a, b]) => ({ from: a.toString(), to: b.toString() }))
}

function rangesTotal(ranges: readonly PaidRange[]): bigint {
  return ranges.reduce((sum, r) => sum + big(r.to) - big(r.from), ZERO)
}

/** The pair's indexed ranges; a row without them counts as fully indexed. */
function indexedRangesOf(
  v: Pick<Doc<'tabVouchers'>, 'indexedPaid' | 'paidOnChain'>
): PaidRange[] {
  if (v.indexedPaid) return v.indexedPaid
  return big(v.paidOnChain) > ZERO ? [{ from: '0', to: v.paidOnChain }] : []
}

// An RPC acknowledgement can precede the event and indexers may see
// disjoint ranges. Only the whole interval of this receipt counts.
export function receiptIsIndexed(
  voucher: Doc<'tabVouchers'>,
  receipt: Doc<'tabReceipts'>
) {
  const to = big(receipt.cumulativeAfter)
  const from = to - big(receipt.amount)
  // Older receipts can lack a per-receipt event id even after the
  // indexer filled this exact interval. Never borrow a later event id.
  return (
    receipt.status === 'SETTLED' &&
    big(voucher.paidOnChain) >= to &&
    (voucher.indexedPaid !== undefined || !!receipt.settledEventId) &&
    indexedRangesOf(voucher).some((r) => big(r.from) <= from && big(r.to) >= to)
  )
}

/**
 * A ledger amount that must not be negative. A negative value means the
 * stored figures disagree; it is logged as `CHAIN_TAB_LEDGER_NEGATIVE` for
 * review and stored as zero, which only ever enlarges the reserve.
 */
function flagNegative(
  value: bigint,
  field: string,
  ids: Record<string, string>
): bigint {
  if (value >= ZERO) return value
  console.error(
    JSON.stringify({
      code: 'CHAIN_TAB_LEDGER_NEGATIVE',
      field,
      value: value.toString(),
      ...ids,
    })
  )
  return ZERO
}

/** Paid per the settler's record, not yet debited by an indexed event. */
function unindexedOf(
  voucherId: Id<'tabVouchers'>,
  paid: bigint,
  ranges: readonly PaidRange[]
): bigint {
  return flagNegative(paid - rangesTotal(ranges), 'pair.unindexed', {
    voucherId,
  })
}

/**
 * The reader's practice money left in US cents (`practiceCents`): confirmed
 * grants less granted-key tips accepted or paid. Null when the reader has
 * never had a grant counted in cents.
 */
export async function practiceCentsLeft(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<number | null> {
  const row = await ctx.db
    .query('practiceCents')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique()
  if (!row) return null
  return Math.max(0, roundCents(row.grantedCents - row.spentCents))
}

/**
 * What the account's granted keys (`grant_session`, `grant_gift` with a new
 * key) still draw on the gift: accepted and unsettled on pairs that can
 * still settle, plus settled amounts whose event is not indexed yet (the
 * contract has already lowered its gift; the mirror has not).
 */
export async function grantedReserved(
  ctx: QueryCtx,
  tabAccountId: Id<'tabAccounts'>
): Promise<bigint> {
  let owed = ZERO
  const keys = ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) => q.eq('tabAccountId', tabAccountId))
  for await (const key of keys) {
    if (!key.granted) continue
    const pairs = ctx.db
      .query('tabVouchers')
      .withIndex('by_pair', (q) =>
        q.eq('tabAccountId', tabAccountId).eq('keyId', key.keyId)
      )
    for await (const pair of pairs) {
      if (pair.state === 'ACTIVE') owed += pairOutstanding(pair)
      owed += pairUnindexed(pair)
    }
  }
  return owed
}

export type Pots = {
  /** What a granted key may still take: the gift less what it owes. */
  gift: bigint
  /** What any other key may still take: own money less what it owes. */
  own: bigint
}

/**
 * The account's two pots, each less what is reserved against it. The gift
 * is never counted above the balance. Not clamped: a negative pot accepts
 * no tip.
 */
export async function potsOf(
  ctx: QueryCtx,
  account: Pick<
    Doc<'tabAccounts'>,
    '_id' | 'gift' | 'confirmedBalance' | 'outstanding' | 'settledUnindexed'
  >
): Promise<Pots> {
  const balance = big(account.confirmedBalance)
  const stored = big(account.gift ?? '0')
  const gift = stored < balance ? stored : balance
  const granted = gift > ZERO ? await grantedReserved(ctx, account._id) : ZERO
  const reserved = reservedOf(account)
  return {
    gift: gift - granted,
    own: balance - gift - (reserved - granted),
  }
}

/**
 * What the reader's balance must still cover: accepted and unsettled
 * (`outstanding`), plus settled amounts whose debit the indexer has not
 * applied to `confirmedBalance` yet (`settledUnindexed`).
 */
export function reservedOf(
  account: Pick<Doc<'tabAccounts'>, 'outstanding' | 'settledUnindexed'>
): bigint {
  return big(account.outstanding) + big(account.settledUnindexed ?? '0')
}

/**
 * The reader's spendable tab amount in base units:
 * `confirmedBalance − outstanding − settledUnindexed`.
 *
 * The one definition of the figure. The tab tip check (`TAB_OVER_BALANCE`)
 * and every read model that shows it (`getMyTab.available`) call this, so
 * the screen and the acceptance rule cannot disagree. It is not clamped: a
 * negative result means the tab is over-committed (for example after a
 * withdrawal, before unpaid pairs close) and accepts no tab tip.
 */
export function readerSpendable(
  account: Pick<
    Doc<'tabAccounts'>,
    'confirmedBalance' | 'outstanding' | 'settledUnindexed'
  >
): bigint {
  return big(account.confirmedBalance) - reservedOf(account)
}

/**
 * Records a `TabSettled` debit of `confirmedBalance`, or returns false when
 * it is already counted: the event is older than the applied absolute
 * balance (which includes it), or its row exists (a replay or a
 * re-dispatch). Rows written before `tabBalanceDebits` live in
 * `settledSinceBalance` and are checked too.
 */
export async function recordBalanceDebit(
  ctx: MutationCtx,
  account: Pick<
    Doc<'tabAccounts'>,
    '_id' | 'balanceEventId' | 'settledSinceBalance'
  >,
  eventId: string,
  gross: bigint,
  now: number,
  budget: DebitBudget = newDebitBudget()
): Promise<boolean> {
  if (account.balanceEventId && eventId < account.balanceEventId) return false
  if (account.settledSinceBalance.some((s) => s.eventId === eventId)) {
    return false
  }
  const existing = await ctx.db
    .query('tabBalanceDebits')
    .withIndex('by_account_event', (q) =>
      q.eq('tabAccountId', account._id).eq('eventId', eventId)
    )
    .first()
  if (existing) return false
  await ctx.db.insert('tabBalanceDebits', {
    tabAccountId: account._id,
    eventId,
    gross: gross.toString(),
    createdAt: now,
  })
  if (account.balanceEventId) {
    await pruneBalanceDebits(
      ctx,
      account._id,
      account.balanceEventId,
      DEBIT_PRUNE_STEP,
      budget
    )
  }
  return true
}

/**
 * The debits applied after `eventId` that an absolute balance from that
 * event does not include: rows after it, and legacy `settledSinceBalance`
 * entries after it. Null when there are more rows than one transaction may
 * read (`DEFAULT_DEBIT_SCAN_LIMIT`): the caller then applies no balance at
 * all, never a partial one.
 */
export async function debitsAfter(
  ctx: MutationCtx,
  account: Pick<Doc<'tabAccounts'>, '_id' | 'settledSinceBalance'>,
  eventId: string,
  budget: DebitBudget = newDebitBudget()
): Promise<bigint | null> {
  // Per event, and what is left of the mutation's budget.
  const limit = Math.max(0, Math.min(debitScanLimit(), budget.reads))
  const rows = await ctx.db
    .query('tabBalanceDebits')
    .withIndex('by_account_event', (q) =>
      q.eq('tabAccountId', account._id).gt('eventId', eventId)
    )
    .take(limit + 1)
  budget.reads = Math.max(0, budget.reads - rows.length)
  if (rows.length > limit) return null
  return [
    ...account.settledSinceBalance.filter((s) => s.eventId > eventId),
    ...rows,
  ].reduce((total, s) => total + big(s.gross), ZERO)
}

/**
 * Deletes debit rows older than the applied absolute balance: it includes
 * them, and a re-dispatch of their events is skipped by id. At most
 * `DEBIT_PRUNE_BATCH` per call; rows left over are never read again and go
 * with a later balance.
 */
export async function pruneBalanceDebits(
  ctx: MutationCtx,
  tabAccountId: Id<'tabAccounts'>,
  beforeEventId: string,
  limit = DEBIT_PRUNE_BATCH,
  budget: DebitBudget = newDebitBudget()
): Promise<number> {
  const take = Math.max(0, Math.min(limit, budget.deletes))
  if (take === 0) return 0
  const rows = await ctx.db
    .query('tabBalanceDebits')
    .withIndex('by_account_event', (q) =>
      q.eq('tabAccountId', tabAccountId).lt('eventId', beforeEventId)
    )
    .take(take)
  for (const row of rows) await ctx.db.delete(row._id)
  budget.deletes -= rows.length
  return rows.length
}

/**
 * The account's `settledUnindexed` set to `value`, with the time it last
 * rose above 0 (`settledUnindexedSince`) kept for the operations check.
 */
export function unindexedPatch(
  account: Pick<
    Doc<'tabAccounts'>,
    'settledUnindexed' | 'settledUnindexedSince'
  >,
  value: bigint,
  now: number
): Pick<Doc<'tabAccounts'>, 'settledUnindexed' | 'settledUnindexedSince'> {
  const before = big(account.settledUnindexed ?? '0')
  return {
    settledUnindexed: value.toString(),
    settledUnindexedSince:
      value === ZERO
        ? undefined
        : before === ZERO || account.settledUnindexedSince === undefined
          ? now
          : account.settledUnindexedSince,
  }
}

/** The pair's paid amount not yet covered by indexed ranges. */
export function pairUnindexed(
  v: Pick<Doc<'tabVouchers'>, '_id' | 'indexedPaid' | 'paidOnChain'>
): bigint {
  return unindexedOf(v._id, big(v.paidOnChain), indexedRangesOf(v))
}

/**
 * Marks `[0, paidOnChain]` of a pair as indexed without a balance debit and
 * lowers the account's `settledUnindexed` by what that releases. Only for a
 * gap whose debit `confirmedBalance` already includes: an absolute balance
 * from a later ledger, or a balance read from the chain. Returns the amount
 * released (0 when the pair has no gap).
 */
export async function releasePairReserve(
  ctx: MutationCtx,
  voucherId: Id<'tabVouchers'>,
  now: number
): Promise<bigint> {
  const voucher = await ctx.db.get(voucherId)
  if (!voucher) return ZERO
  const gap = pairUnindexed(voucher)
  if (gap === ZERO) return ZERO
  const paid = big(voucher.paidOnChain)
  await ctx.db.patch(voucher._id, {
    indexedPaid: addPaidRange(indexedRangesOf(voucher), ZERO, paid),
    paidLedger: undefined,
    updatedAt: now,
  })
  const account = await ctx.db.get(voucher.tabAccountId)
  if (account) {
    const unindexed = flagNegative(
      big(account.settledUnindexed ?? '0') - gap,
      'account.settledUnindexed',
      { tabAccountId: account._id, voucherId: voucher._id }
    )
    await ctx.db.patch(account._id, {
      ...unindexedPatch(account, unindexed, now),
      updatedAt: now,
    })
  }
  return gap
}

/**
 * Releases the reserve of each pair whose unindexed payments all happened
 * before the account's absolute balance (`paidLedger < balanceLedger`): that
 * balance already includes their debits, so a lost `TabSettled` no longer
 * keeps spendable low. When the event arrives later, it is older than the
 * applied balance (no debit) and its range is already indexed (no release),
 * so nothing is counted twice. Pairs with an unknown `paidLedger`, and
 * accounts without a `balanceLedger`, are left to a reconciliation.
 */
export async function releaseIncludedReserves(
  ctx: MutationCtx,
  tabAccountId: Id<'tabAccounts'>,
  args: { now: number; eventId?: string; voucherId?: Id<'tabVouchers'> }
): Promise<void> {
  const account = await ctx.db.get(tabAccountId)
  if (!account || account.balanceLedger === undefined) return
  if (big(account.settledUnindexed ?? '0') === ZERO) return
  const balanceLedger = account.balanceLedger
  const vouchers = args.voucherId
    ? [await ctx.db.get(args.voucherId)].filter(
        (v): v is Doc<'tabVouchers'> => v !== null
      )
    : await ctx.db
        .query('tabVouchers')
        .withIndex('by_pair', (q) => q.eq('tabAccountId', tabAccountId))
        .collect()
  const released: Doc<'tabReserveReleases'>['pairs'] = []
  for (const voucher of vouchers) {
    if (voucher.paidLedger === undefined) continue
    if (voucher.paidLedger >= balanceLedger) continue
    // A granted key's settled reserve holds the gift down until its
    // `TabSettled` is indexed (its gift debit) or a reconciliation reads the
    // contract's gift: a balance includes the debit, the gift mirror does not.
    if ((await tabKey(ctx, tabAccountId, voucher.keyId))?.granted) continue
    const amount = await releasePairReserve(ctx, voucher._id, args.now)
    if (amount === ZERO) continue
    released.push({
      voucherId: voucher._id,
      keyId: voucher.keyId,
      writerAddress: voucher.writerAddress,
      paidBefore: voucher.paidOnChain,
      paidAfter: voucher.paidOnChain,
      released: amount.toString(),
    })
  }
  if (released.length === 0) return
  const after = (await ctx.db.get(tabAccountId))!
  await recordReserveRelease(ctx, {
    account,
    after,
    source: 'balance_event',
    ledger: balanceLedger,
    ...(args.eventId ? { eventId: args.eventId } : {}),
    pairs: released,
    now: args.now,
  })
}

/** Stores and logs one reserve release (`tabReserveReleases`). */
export async function recordReserveRelease(
  ctx: MutationCtx,
  args: {
    account: Doc<'tabAccounts'>
    after: Doc<'tabAccounts'>
    source: Doc<'tabReserveReleases'>['source']
    ledger: number
    eventId?: string
    pairs: Doc<'tabReserveReleases'>['pairs']
    note?: string
    now: number
  }
): Promise<void> {
  const row = {
    network: args.account.network,
    chainEpoch: args.account.chainEpoch,
    tabAccountId: args.account._id,
    source: args.source,
    ledger: args.ledger,
    ...(args.eventId ? { eventId: args.eventId } : {}),
    pairs: args.pairs,
    balanceBefore: args.account.confirmedBalance,
    balanceAfter: args.after.confirmedBalance,
    settledUnindexedBefore: args.account.settledUnindexed ?? '0',
    settledUnindexedAfter: args.after.settledUnindexed ?? '0',
    spendableBefore: readerSpendable(args.account).toString(),
    spendableAfter: readerSpendable(args.after).toString(),
    ...(args.note ? { note: args.note } : {}),
    createdAt: args.now,
  }
  await ctx.db.insert('tabReserveReleases', row)
  console.info(
    JSON.stringify({
      code: 'CHAIN_TAB_RESERVE_RELEASED',
      ...row,
      pairs: row.pairs.map((p) => ({ ...p, voucherId: String(p.voucherId) })),
      tabAccountId: String(row.tabAccountId),
    })
  )
}

/**
 * Applies a settled payment to a pair, from the settler's own transaction
 * result or from an indexed `TabSettled` event (`indexedGross` set): the
 * first to arrive raises `paidOnChain` (it only grows) and moves the paid
 * amount from the account's `outstanding` to `settledUnindexed`. The event
 * debits `confirmedBalance` and clears the same amount from
 * `settledUnindexed`, by paid range, so the order and repetition of the two
 * never change spendable (`confirmedBalance − outstanding − settledUnindexed`).
 *
 * `sourceLedger` is the ledger of the transaction or event that reports the
 * payment, a ledger at or after the payment. It bounds the pair's unindexed
 * gap (`paidLedger`), so a later absolute balance can release it
 * (`releaseIncludedReserves`).
 */
export async function applyPairSettlement(
  ctx: MutationCtx,
  args: {
    voucherId: Id<'tabVouchers'>
    paidAfter: bigint
    /** The voucher's cumulative amount on chain; above `paidAfter` is a shortfall. */
    cumulative: bigint
    eventId?: string
    /** `TabSettled.gross`: the event's debit, `[paidAfter − gross, paidAfter]`. */
    indexedGross?: bigint
    /** Ledger of the transaction or event that reports this payment. */
    sourceLedger?: number
    now: number
  }
): Promise<void> {
  const voucher = await ctx.db.get(args.voucherId)
  if (!voucher) return
  const oldPaid = big(voucher.paidOnChain)
  const newPaid = args.paidAfter > oldPaid ? args.paidAfter : oldPaid
  const oldRanges = indexedRangesOf(voucher)
  const newRanges =
    args.indexedGross !== undefined && args.indexedGross > ZERO
      ? addPaidRange(
          oldRanges,
          args.paidAfter - args.indexedGross,
          args.paidAfter
        )
      : oldRanges
  const gapBefore = unindexedOf(voucher._id, oldPaid, oldRanges)
  const gapAfter = unindexedOf(voucher._id, newPaid, newRanges)
  const unindexedDelta = gapAfter - gapBefore
  const rangesChanged =
    voucher.indexedPaid === undefined ||
    rangesTotal(newRanges) !== rangesTotal(oldRanges)
  // A ledger at or after every payment in the gap. The contract's paid
  // amount only grows, so the ledger at which it reached `newPaid` bounds
  // every payment in [0, newPaid]. Without a source ledger the gap's age is
  // unknown and only a reconciliation releases it.
  // A ledger of 0 or below is not a real ledger (an RPC answer without
  // one): treat it as unknown rather than as older than every balance.
  const sourceLedger =
    args.sourceLedger !== undefined && args.sourceLedger > 0
      ? args.sourceLedger
      : undefined
  const paidLedger =
    gapAfter === ZERO
      ? undefined
      : newPaid > oldPaid
        ? sourceLedger
        : voucher.paidLedger
  if (newPaid > oldPaid || rangesChanged || paidLedger !== voucher.paidLedger) {
    await ctx.db.patch(voucher._id, {
      ...(newPaid > oldPaid ? { paidOnChain: newPaid.toString() } : {}),
      indexedPaid: newRanges,
      paidLedger,
      ...(args.eventId &&
      newPaid > oldPaid &&
      (!voucher.lastSettledEventId || voucher.lastSettledEventId < args.eventId)
        ? { lastSettledEventId: args.eventId }
        : {}),
      updatedAt: args.now,
    })
  }
  const account = await ctx.db.get(voucher.tabAccountId)
  if (account) {
    const owedDelta =
      newPaid > oldPaid && voucher.state === 'ACTIVE'
        ? pairOutstanding(voucher) -
          pairOutstanding({
            cumulative: voucher.cumulative,
            paidOnChain: newPaid.toString(),
          })
        : ZERO
    if (owedDelta !== ZERO || unindexedDelta !== ZERO) {
      const ids = { tabAccountId: account._id, voucherId: voucher._id }
      const outstanding = flagNegative(
        big(account.outstanding) - owedDelta,
        'account.outstanding',
        ids
      )
      const unindexed = flagNegative(
        big(account.settledUnindexed ?? '0') + unindexedDelta,
        'account.settledUnindexed',
        ids
      )
      await ctx.db.patch(account._id, {
        outstanding: outstanding.toString(),
        ...unindexedPatch(account, unindexed, args.now),
        updatedAt: args.now,
      })
    }
  }
  if (newPaid > oldPaid) {
    const key = await tabKey(ctx, voucher.tabAccountId, voucher.keyId)
    if (key) {
      await ctx.db.patch(key._id, {
        spentOnChain: (big(key.spentOnChain) + newPaid - oldPaid).toString(),
        updatedAt: args.now,
      })
    }
    await creditTabPaidRange(ctx, voucher, oldPaid, newPaid)
  }
  await applyPairPayment(ctx, voucher._id, {
    shortfallUpTo:
      args.paidAfter < args.cumulative ? args.cumulative : undefined,
    ...(args.eventId && args.indexedGross && args.indexedGross > ZERO
      ? {
          event: {
            id: args.eventId,
            from: args.paidAfter - args.indexedGross,
            to: args.paidAfter,
          },
        }
      : {}),
    now: args.now,
  })
  // A short payment used the reader's whole balance or the key's headroom:
  // nothing more is payable until the reader deposits, so the pair waits as
  // after a `SHORTFALL` skip. Not when this is an older payment than the
  // pair's paid amount, or a newer absolute balance is already applied
  // (a deposit after the payment may cover the rest).
  if (
    args.paidAfter < args.cumulative &&
    args.paidAfter === newPaid &&
    account &&
    !balanceAppliedSince(account, args.eventId, sourceLedger)
  ) {
    await refreshSettleQueue(ctx, voucher._id, args.now, { block: true })
  }
  await recomputePairEarnings(ctx, voucher._id, args.now)
  // The settler's record of a payment can arrive after an absolute balance
  // from a later ledger: that balance already includes the debit.
  if (gapAfter > ZERO && paidLedger !== undefined) {
    await releaseIncludedReserves(ctx, voucher.tabAccountId, {
      now: args.now,
      voucherId: voucher._id,
    })
  }
}

/**
 * Whether the account's applied absolute balance is from after a payment:
 * after its event (`eventId`), or from its ledger or a later one
 * (`sourceLedger`, the settler's record). Unknown counts as after, so a
 * pair is never parked on a guess.
 */
function balanceAppliedSince(
  account: Pick<Doc<'tabAccounts'>, 'balanceEventId' | 'balanceLedger'>,
  eventId: string | undefined,
  sourceLedger: number | undefined
): boolean {
  if (!account.balanceEventId) return false
  if (eventId !== undefined) return account.balanceEventId > eventId
  if (sourceLedger === undefined || account.balanceLedger === undefined) {
    return true
  }
  return account.balanceLedger >= sourceLedger
}

type ClosedState = 'UNPAID' | 'VOID_RESET' | 'REJECTED'

async function closePair(
  ctx: MutationCtx,
  voucher: Doc<'tabVouchers'>,
  state: ClosedState,
  now: number,
  extra: Partial<Doc<'tabVouchers'>> = {}
): Promise<void> {
  if (voucher.state !== 'ACTIVE') return
  const paid = big(voucher.paidOnChain)
  for (const receipt of await pairReceipts(ctx, voucher)) {
    const live = receipt.status === 'ACCEPTED' || receipt.status === 'SHORTFALL'
    if (live && big(receipt.cumulativeAfter) > paid) {
      await setReceiptStatus(ctx, receipt, state, now)
    }
  }
  const owed = pairOutstanding(voucher)
  await ctx.db.patch(voucher._id, {
    ...extra,
    state,
    unsettled: false,
    oldestUnsettledAt: undefined,
    settleQueue: 'done',
    settlementId: undefined,
    updatedAt: now,
  })
  const account = await ctx.db.get(voucher.tabAccountId)
  if (account && owed > ZERO) {
    const outstanding = flagNegative(
      big(account.outstanding) - owed,
      'account.outstanding',
      { tabAccountId: account._id, voucherId: voucher._id }
    )
    await ctx.db.patch(account._id, {
      outstanding: outstanding.toString(),
      updatedAt: now,
    })
  }
  await recomputePairEarnings(ctx, voucher._id, now)
}

/**
 * Excludes a pair whose voucher would abort a settlement (a failing
 * signature check or a simulation error), for review. Its receipts become
 * `REJECTED`, and the reader's reservation is released.
 */
export async function rejectPair(
  ctx: MutationCtx,
  voucherId: Id<'tabVouchers'>,
  reason: string,
  now: number
): Promise<boolean> {
  const voucher = await ctx.db.get(voucherId)
  if (!voucher || voucher.state !== 'ACTIVE') return false
  await closePair(ctx, voucher, 'REJECTED', now, {
    rejectedReason: reason.slice(0, 500),
  })
  return true
}

/** What one mutation closed so far, over all its queries and contracts. */
export type ClosedSoFar = { pairs: number; tips: number }

/**
 * Closes these pairs in their order while they fit in one mutation: at most
 * `limit` pairs and `MAX_CLOSE_TIPS` tips, but always the first. Returns
 * whether a pair is left.
 */
async function closeWhatFits(
  ctx: MutationCtx,
  pairs: AsyncIterable<Doc<'tabVouchers'>>,
  state: ClosedState,
  args: { limit: number; now: number; done: ClosedSoFar }
): Promise<boolean> {
  const { done } = args
  const fitting: Doc<'tabVouchers'>[] = []
  let more = false
  for await (const pair of pairs) {
    more =
      done.pairs >= args.limit ||
      (done.pairs > 0 && done.tips + pair.seq > MAX_CLOSE_TIPS)
    if (more) break
    fitting.push(pair)
    done.pairs++
    done.tips += pair.seq
  }
  for (const pair of fitting) await closePair(ctx, pair, state, args.now)
  return more
}

/** Closes a pair as `UNPAID` (the contract reported its key gone or expired). */
export async function closeUnpaidPair(
  ctx: MutationCtx,
  voucherId: Id<'tabVouchers'>,
  now: number
): Promise<void> {
  const voucher = await ctx.db.get(voucherId)
  if (voucher) await closePair(ctx, voucher, 'UNPAID', now)
}

// An indexer mutation can apply several events. Seek by the stable pair
// identity so this also works when another handler has already paginated.
const PAIR_BATCH = 50
type PairPosition = { keyId: number; writerAddress: string }

async function accountPairsAfter(
  ctx: QueryCtx,
  accountId: Id<'tabAccounts'>,
  after?: PairPosition
) {
  const rows = after
    ? await ctx.db
        .query('tabVouchers')
        .withIndex('by_pair', (q) =>
          q
            .eq('tabAccountId', accountId)
            .eq('keyId', after.keyId)
            .gt('writerAddress', after.writerAddress)
        )
        .take(PAIR_BATCH + 1)
    : []
  if (rows.length <= PAIR_BATCH) {
    rows.push(
      ...(await ctx.db
        .query('tabVouchers')
        .withIndex('by_pair', (q) => {
          const account = q.eq('tabAccountId', accountId)
          return after ? account.gt('keyId', after.keyId) : account
        })
        .take(PAIR_BATCH + 1 - rows.length))
    )
  }
  return rows
}

/** Closes expired unpaid pairs. Each continuation uses the original event ledger. */
export async function resolveUnpaidPairs(
  ctx: MutationCtx,
  accountId: Id<'tabAccounts'>,
  ledger: number,
  now: number,
  after?: PairPosition
): Promise<number> {
  const rows = await accountPairsAfter(ctx, accountId, after)
  let closed = 0
  let receipts = 0
  let key: Doc<'tabSessionKeys'> | null = null
  for (const [i, row] of rows.entries()) {
    // Closing can update every receipt, tip and count for a pair.
    if (
      i === PAIR_BATCH ||
      (closed > 0 && receipts + row.seq > MAX_CLOSE_TIPS)
    ) {
      const { keyId, writerAddress } = rows[i - 1]!
      await ctx.scheduler.runAfter(0, internal.tabs.continueUnpaidPairs, {
        accountId,
        ledger,
        after: { keyId, writerAddress },
      })
      break
    }
    if (
      row.state !== 'ACTIVE' ||
      row.settlementId ||
      pairOutstanding(row) === ZERO
    )
      continue
    if (key?.keyId !== row.keyId) key = await tabKey(ctx, accountId, row.keyId)
    if (!key || ledger <= key.validUntilLedger + SETTLE_GRACE_LEDGERS) continue
    await closePair(ctx, row, 'UNPAID', now)
    receipts += row.seq
    closed++
  }
  return closed
}

/**
 * Closes pairs whose settle window ended before `ledger`, oldest window
 * first, through `by_queue_settle_by`. Pairs in a settlement that is still
 * open are left until it finishes. Bounded per mutation: `done` says what it
 * closed already, for another contract.
 */
export async function sweepExpiredPairs(
  ctx: MutationCtx,
  args: {
    ledger: number
    limit: number
    now: number
    /** Only the pairs of one contract and epoch; every pair without it. */
    of?: {
      tabContractId: string
      chainEpoch: string
      /** Only pairs with no unsettled receipt accepted before this (ms). */
      acceptedFrom?: number
    }
    done?: ClosedSoFar
  }
): Promise<{ closed: number; more: boolean }> {
  const { of, limit, now, done = { pairs: 0, tips: 0 } } = args
  const before = done.pairs
  let more = false
  for (const queue of ['ready', 'blocked'] as const) {
    const pairs = ctx.db.query('tabVouchers')
    more = await closeWhatFits(
      ctx,
      of
        ? pairs
            .withIndex('by_contract_settle_by', (q) =>
              q
                .eq('tabContractId', of.tabContractId)
                .eq('chainEpoch', of.chainEpoch)
                .eq('settleQueue', queue)
                .lt('settleBy', args.ledger)
            )
            .filter((q) =>
              of.acceptedFrom === undefined
                ? true
                : q.gte(q.field('oldestUnsettledAt'), of.acceptedFrom)
            )
        : pairs.withIndex('by_queue_settle_by', (q) =>
            q.eq('settleQueue', queue).lt('settleBy', args.ledger)
          ),
      'UNPAID',
      { limit, now, done }
    )
    if (more) break
  }
  return { closed: done.pairs - before, more }
}

/** Keeps `settleBy` in step with the key's `valid_until` (revocation lowers it). */
export async function updateKeySettleBy(
  ctx: MutationCtx,
  accountId: Id<'tabAccounts'>,
  keyId: number,
  validUntilLedger: number,
  now: number,
  afterWriter?: string
): Promise<void> {
  const settleBy = validUntilLedger + SETTLE_GRACE_LEDGERS
  const vouchers = await ctx.db
    .query('tabVouchers')
    .withIndex('by_pair', (q) => {
      const key = q.eq('tabAccountId', accountId).eq('keyId', keyId)
      return afterWriter === undefined
        ? key
        : key.gt('writerAddress', afterWriter)
    })
    .take(PAIR_BATCH + 1)
  for (const v of vouchers.slice(0, PAIR_BATCH)) {
    if (v.settleBy === undefined || v.settleBy > settleBy) {
      await ctx.db.patch(v._id, { settleBy, updatedAt: now })
    }
  }
  if (vouchers.length > PAIR_BATCH) {
    await ctx.scheduler.runAfter(0, internal.tabs.continueKeyDeadline, {
      accountId,
      keyId,
      validUntilLedger,
      afterWriter: vouchers[PAIR_BATCH - 1]!.writerAddress,
    })
  }
}

/** A deposit can rescue a parked pair even after its timed retries
 * are exhausted. Paginate only from the
 * standalone continuation, since the indexer may handle several deposits. */
export async function unblockAccountPairs(
  ctx: MutationCtx,
  accountId: Id<'tabAccounts'>,
  now: number,
  depositId: string,
  cursor?: string | null
): Promise<void> {
  const blocked = ctx.db
    .query('tabVouchers')
    .withIndex('by_account_queue', (q) =>
      q.eq('tabAccountId', accountId).eq('settleQueue', 'blocked')
    )
  const batch =
    cursor === undefined
      ? null
      : await blocked.paginate({ cursor, numItems: PAIR_BATCH })
  const vouchers = batch?.page ?? (await blocked.take(PAIR_BATCH + 1))
  for (const v of vouchers.slice(0, PAIR_BATCH)) {
    // Backfill and follow-up pages can run after a newer shortfall.
    // A new acceptance or a shorter key window can change updatedAt
    // without a new block. Compare the events that actually blocked it.
    if (
      (v.parked && v.parked.since > now) ||
      (v.lastSkipEventId && v.lastSkipEventId > depositId) ||
      (v.lastSettledEventId && v.lastSettledEventId > depositId)
    )
      continue
    if (v.parked?.retryAt != null) {
      await ctx.db.patch(v._id, { parked: { ...v.parked, retryAt: null } })
    }
    await refreshSettleQueue(ctx, v._id, Math.max(now, v.updatedAt), {
      unblock: true,
    })
  }
  if (batch ? !batch.isDone : vouchers.length > PAIR_BATCH) {
    await ctx.scheduler.runAfter(0, internal.tabs.continueShortfalls, {
      accountId,
      now,
      depositId,
      cursor: batch?.continueCursor ?? null,
    })
  }
}

/**
 * `VOID_RESET` (section 7.4, testnet reset): unsettled pairs of a closed
 * chain epoch. Bounded per call; returns whether more may remain.
 */
export async function voidEpochPairs(
  ctx: MutationCtx,
  args: { chainEpoch: string; limit: number; now: number }
): Promise<{ voided: number; more: boolean }> {
  const done: ClosedSoFar = { pairs: 0, tips: 0 }
  const more = await closeWhatFits(
    ctx,
    ctx.db
      .query('tabVouchers')
      .withIndex('by_epoch_state', (q) =>
        q.eq('chainEpoch', args.chainEpoch).eq('state', 'ACTIVE')
      ),
    'VOID_RESET',
    { limit: args.limit, now: args.now, done }
  )
  return { voided: done.pairs, more }
}

// ---------------------------------------------------------------------------
// Settlement inputs (for the settler, #465)

/** A voucher in the shape `Tab.settle` and `settle_own` take, hex-encoded. */
export function settlementVoucher(
  voucher: Doc<'tabVouchers'>,
  publicKey: string | undefined
): AcceptedVoucher {
  return {
    tabContractId: voucher.tabContractId,
    reader: voucher.readerAddress,
    writer: voucher.writerAddress,
    keyId: voucher.keyId,
    publicKey: publicKey ?? '',
    cumulative: voucher.cumulative,
    receiptsRoot: voucher.receiptsRoot,
    signature: voucher.signature,
    acceptor: voucher.acceptance.acceptor,
    acceptanceSignature: voucher.acceptance.signature,
  }
}

export function isAddress(value: string): boolean {
  return StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value)
}
