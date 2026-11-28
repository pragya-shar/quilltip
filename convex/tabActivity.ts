/**
 * Read models for the tab screens (issue #449): the reader's recent tab tips
 * with their receipt status, and the writer's tab earnings for the collect
 * panel. Read-only; every figure comes from the tab ledger, which only the
 * event indexer and the acceptance path write (convex/tabs.ts).
 *
 * Settlement health is reported so the UI can say when settlement is off or
 * late, using the same windows as the settler (03-tab-contract.md, sections
 * 3.7 and 3.8): a pair is due 6 h after its oldest receipt, and a pair whose
 * key settle window ends within 2 days is urgent.
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { query, type QueryCtx } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import {
  DAY_LEDGERS,
  receiptNet,
  receiptPaidNet,
  tabAccountForReader,
} from './lib/chain/tabLedger'
import { readTabReadiness } from './lib/chain/tabReadiness'
import { verifiedStellarAddress } from './lib/walletVerification'

/** The settler alerts while unsettled value is this close to its window end. */
export const SETTLE_WINDOW_ALERT_LEDGERS = 2 * DAY_LEDGERS
export const DEFAULT_TIP_LIMIT = 20
export const MAX_TIP_LIMIT = 50

const VOUCHER_SCAN = 1000
const SETTLEMENT_SCAN = 200

type Me = {
  userId: Doc<'users'>['_id']
  address: string
  chain: ReturnType<typeof readChainEnv>
}

async function me(ctx: QueryCtx): Promise<Me | null> {
  const userId = await getAuthUserId(ctx)
  if (!userId) return null
  const chain = readChainEnv()
  const user = await ctx.db.get(userId)
  const address = verifiedStellarAddress(user, chain.passphrase)
  return address ? { userId, address, chain } : null
}

/** The indexer's latest ledger, or null while it is not in step. */
async function latestLedger(
  ctx: QueryCtx,
  chain: Me['chain']
): Promise<number | null> {
  const cursor = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  if (
    !cursor ||
    cursor.chainEpoch !== chain.chainEpoch ||
    cursor.latestLedger <= 0
  ) {
    return null
  }
  return cursor.latestLedger
}

function settlementEnabled(): boolean {
  return process.env.SETTLEMENT_ENABLED?.trim() === 'true'
}

/** True when an unsettled pair's key settle window ends within 2 days. */
function windowEndsSoon(
  vouchers: Doc<'tabVouchers'>[],
  ledger: number | null
): boolean {
  if (ledger === null) return false
  return vouchers.some(
    (row) =>
      row.state === 'ACTIVE' &&
      row.unsettled &&
      row.settleBy !== undefined &&
      row.settleBy - ledger <= SETTLE_WINDOW_ALERT_LEDGERS
  )
}

function oldestUnsettled(vouchers: Doc<'tabVouchers'>[]): number | null {
  let oldest: number | null = null
  for (const row of vouchers) {
    if (row.state !== 'ACTIVE' || !row.unsettled) continue
    const at = row.oldestUnsettledAt
    if (at !== undefined && (oldest === null || at < oldest)) oldest = at
  }
  return oldest
}

async function eventTx(
  ctx: QueryCtx,
  eventId: string | undefined
): Promise<string | null> {
  if (!eventId) return null
  const event = await ctx.db
    .query('chainEvents')
    .withIndex('by_event_id', (q) => q.eq('eventId', eventId))
    .first()
  return event?.txHash ?? null
}

/**
 * The transaction that settled a receipt: its own `TabSettled` event or
 * settlement record when stored, else the pair's latest `TabSettled`, which
 * paid every receipt up to the pair's paid amount.
 */
async function settlementTx(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>,
  vouchers: Doc<'tabVouchers'>[]
): Promise<string | null> {
  const own = await eventTx(ctx, receipt.settledEventId)
  if (own) return own
  if (receipt.settlementId) {
    const settlement = await ctx.db.get(receipt.settlementId)
    if (settlement?.txHash) return settlement.txHash
  }
  const pair = vouchers.find(
    (v) =>
      v.keyId === receipt.keyId && v.writerAddress === receipt.writerAddress
  )
  if (!pair) return null
  const fromEvent = await eventTx(ctx, pair.lastSettledEventId)
  if (fromEvent) return fromEvent
  // Settled by the settler: its confirmed settlement lists the pair.
  const recent = await ctx.db
    .query('tabSettlements')
    .withIndex('by_status', (q) => q.eq('status', 'CONFIRMED'))
    .order('desc')
    .take(SETTLEMENT_SCAN)
  return recent.find((s) => s.voucherIds.includes(pair._id))?.txHash ?? null
}

export type TabTipRow = {
  receiptId: string
  status: Doc<'tabReceipts'>['status']
  /** Gross base units of this tip. */
  amount: string
  writer: string
  keyId: number
  seq: number
  articleTitle: string | null
  articleSlug: string | null
  authorName: string | null
  authorUsername: string | null
  highlight: boolean
  acceptedAt: number
  /** The settlement transaction, once the tip settled through the settler. */
  settledTxHash: string | null
}

/**
 * Whether this deployment settles tab tips. Convex signs acceptances only
 * while `SETTLEMENT_ENABLED=true` (`loadAcceptor`), so while it is off no
 * quick tip is accepted. Needs no tab and no sign-in: the screens state it
 * before a reader opens or tops up a tab.
 *
 * `tabReady`: the keys, settlement and the Tab's state allow opening, top-ups
 * and tab tips now (`tabReadiness.ts`). False also while settlement is off.
 */
export const getTabSettlement = query({
  args: {},
  handler: async (ctx) => ({
    settlementEnabled: settlementEnabled(),
    tabReady: (await readTabReadiness(ctx)).ready,
  }),
})

/**
 * The reader's latest tab tips, newest first, with the settlement health of
 * the reader's tab. Null when the caller has no verified address or no tab.
 */
export const getMyTabTips = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const caller = await me(ctx)
    if (!caller || !caller.chain.tabContractId) return null
    const account = await tabAccountForReader(
      ctx,
      caller.address,
      caller.chain.chainEpoch
    )
    if (!account || account.userId !== caller.userId) return null
    const limit = Math.min(
      Math.max(1, Math.floor(args.limit ?? DEFAULT_TIP_LIMIT)),
      MAX_TIP_LIMIT
    )
    // Newest first from the index: a bounded page however many receipts exist.
    const latest = await ctx.db
      .query('tabReceipts')
      .withIndex('by_account_accepted', (q) =>
        q.eq('tabAccountId', account._id)
      )
      .order('desc')
      .take(limit)
    const vouchers = await ctx.db
      .query('tabVouchers')
      .withIndex('by_pair', (q) => q.eq('tabAccountId', account._id))
      .take(VOUCHER_SCAN)
    const tips: TabTipRow[] = []
    for (const receipt of latest) {
      const row = await ctx.db.get(receipt.tipRowId)
      const author = await ctx.db.get(receipt.authorId)
      const settledTxHash =
        receipt.status === 'SETTLED'
          ? await settlementTx(ctx, receipt, vouchers)
          : null
      tips.push({
        receiptId: receipt._id,
        status: receipt.status,
        amount: receipt.amount,
        writer: receipt.writerAddress,
        keyId: receipt.keyId,
        seq: receipt.seq,
        articleTitle: row?.articleTitle ?? null,
        articleSlug: row?.articleSlug ?? null,
        authorName: author ? author.name || author.username || null : null,
        authorUsername: author?.username ?? null,
        highlight: receipt.highlightId !== undefined,
        acceptedAt: receipt.acceptedAt,
        settledTxHash,
      })
    }
    return {
      settlementEnabled: settlementEnabled(),
      oldestUnsettledAt: oldestUnsettled(vouchers),
      settleWindowEndsSoon: windowEndsSoon(
        vouchers,
        await latestLedger(ctx, caller.chain)
      ),
      tips,
    }
  },
})

/**
 * The writer's tab earnings, summed over every pair that pays the caller's
 * verified address in this epoch: settled gross, the platform fee and the
 * writer's net from indexed `TabSettled` events, what still waits for
 * settlement, and what the indexer saw collected through `Claimed`. The
 * amount claimable now is read from the Tab contract by the client.
 */
export const getMyTabEarnings = query({
  args: {},
  handler: async (ctx) => {
    const caller = await me(ctx)
    if (!caller) return null
    const vouchers = (
      await ctx.db
        .query('tabVouchers')
        .withIndex('by_writer', (q) => q.eq('writerAddress', caller.address))
        .take(VOUCHER_SCAN)
    ).filter((row) => row.chainEpoch === caller.chain.chainEpoch)
    let settledGross = BigInt(0)
    let earnedNet = BigInt(0)
    let pendingNet = BigInt(0)
    let unpaidPairs = 0
    let shortfallPairs = 0
    let shortfallNet = BigInt(0)
    for (const row of vouchers) {
      settledGross += BigInt(row.paidOnChain)
      earnedNet += BigInt(row.earnedNet)
      pendingNet += BigInt(row.pendingNet)
      if (row.state === 'UNPAID') unpaidPairs += 1
      // Skipped as SHORTFALL: waits for the reader to top up the tab.
      if (row.state === 'ACTIVE' && row.settleQueue === 'blocked') {
        shortfallPairs += 1
        shortfallNet += BigInt(row.pendingNet)
      }
    }
    const token = caller.chain.tokenContractId
    const earnings = await ctx.db
      .query('authorEarnings')
      .withIndex('by_user', (q) => q.eq('userId', caller.userId))
      .first()
    const collected =
      (token ? earnings?.collectedBaseUnits?.[token] : undefined) ?? '0'
    return {
      writerAddress: caller.address,
      tabContractId: caller.chain.tabContractId,
      tokenContractId: token,
      pairs: vouchers.length,
      settledGross: settledGross.toString(),
      fee: (settledGross - earnedNet).toString(),
      earnedNet: earnedNet.toString(),
      pendingNet: pendingNet.toString(),
      collected,
      unpaidPairs,
      shortfallPairs,
      shortfallNet: shortfallNet.toString(),
      settlementEnabled: settlementEnabled(),
      oldestUnsettledAt: oldestUnsettled(vouchers),
      settleWindowEndsSoon: windowEndsSoon(
        vouchers,
        await latestLedger(ctx, caller.chain)
      ),
    }
  },
})

// ---------------------------------------------------------------------------
// The writer's tab tips waiting to settle (#740)

export const WAITING_TIP_LIMIT = 20
export const MAX_WAITING_TIP_LIMIT = 50

/** Receipt states that can still settle: accepted, or skipped as `SHORTFALL`. */
const WAITING_STATUSES = ['ACCEPTED', 'SHORTFALL'] as const

/**
 * The most documents one page reads: `limit + 1` receipts for each waiting
 * state, then for each listed receipt its tip row and at most one pair (a
 * pair is read once per page). The caller's user row is read before this.
 */
export function waitingTipsReadBound(limit: number): number {
  return WAITING_STATUSES.length * (limit + 1) + 2 * limit
}

/**
 * The position after the last row of a page. Convex orders an index by its
 * fields, then `_creationTime`, so two receipts accepted in the same
 * millisecond still have one order.
 */
export type WaitingTabTipCursor = { acceptedAt: number; creationTime: number }

export type WaitingTabTipRow = {
  receiptId: Id<'tabReceipts'>
  acceptedAt: number
  articleTitle: string | null
  articleSlug: string | null
  /** The tipped passage, for a passage tip. */
  passage: string | null
  /**
   * The writer's share not paid yet, in base units, under the cumulative fee
   * rule: over a pair's waiting receipts it sums to the pair's `pendingNet`.
   */
  share: string
  /**
   * `short`: the reader's tab ran short and the pair waits for a deposit
   * (`settleQueue` `blocked`, as `getMyTabEarnings` counts shortfall). The
   * receipt's own status stays `SHORTFALL` after the deposit, so it is not
   * used here.
   */
  state: 'settling' | 'short'
}

export type WaitingTabTipsPage = {
  tips: WaitingTabTipRow[]
  /** Pass as `before` for the next page; null when there is none. */
  next: WaitingTabTipCursor | null
}

const cursorValidator = v.object({
  acceptedAt: v.number(),
  creationTime: v.number(),
})

function newestFirst(a: Doc<'tabReceipts'>, b: Doc<'tabReceipts'>): number {
  return b.acceptedAt - a.acceptedAt || b._creationTime - a._creationTime
}

/**
 * One page of a writer's waiting tab tips, newest first: both waiting states
 * read from `by_writer_epoch_status_accepted` below the cursor and merged.
 * Nothing about the reader is returned (#740): on a short pair it would tell
 * the writer which reader ran short. Bounded by `waitingTipsReadBound`.
 */
export async function readWaitingTabTips(
  ctx: QueryCtx,
  writer: { writerAddress: string; chainEpoch: string },
  args: { before?: WaitingTabTipCursor; limit?: number }
): Promise<WaitingTabTipsPage> {
  const limit = Math.min(
    Math.max(1, Math.floor(args.limit ?? WAITING_TIP_LIMIT)),
    MAX_WAITING_TIP_LIMIT
  )
  const before = args.before
  const candidates: Doc<'tabReceipts'>[] = []
  for (const status of WAITING_STATUSES) {
    const take = limit + 1
    let rows: Doc<'tabReceipts'>[] = []
    if (before) {
      // Accepted in the cursor's millisecond, created before its row.
      rows = await ctx.db
        .query('tabReceipts')
        .withIndex('by_writer_epoch_status_accepted', (q) =>
          q
            .eq('writerAddress', writer.writerAddress)
            .eq('chainEpoch', writer.chainEpoch)
            .eq('status', status)
            .eq('acceptedAt', before.acceptedAt)
            .lt('_creationTime', before.creationTime)
        )
        .order('desc')
        .take(take)
    }
    if (rows.length < take) {
      const older = await ctx.db
        .query('tabReceipts')
        .withIndex('by_writer_epoch_status_accepted', (q) => {
          const same = q
            .eq('writerAddress', writer.writerAddress)
            .eq('chainEpoch', writer.chainEpoch)
            .eq('status', status)
          return before ? same.lt('acceptedAt', before.acceptedAt) : same
        })
        .order('desc')
        .take(take - rows.length)
      rows = rows.concat(older)
    }
    candidates.push(...rows)
  }
  candidates.sort(newestFirst)
  const page = candidates.slice(0, limit)
  const last = page[page.length - 1]
  const next =
    candidates.length > limit && last
      ? { acceptedAt: last.acceptedAt, creationTime: last._creationTime }
      : null

  const pairs = new Map<string, Doc<'tabVouchers'> | null>()
  const tips: WaitingTabTipRow[] = []
  for (const receipt of page) {
    const key = `${receipt.tabAccountId}:${receipt.keyId}`
    let pair = pairs.get(key)
    if (pair === undefined) {
      pair = await ctx.db
        .query('tabVouchers')
        .withIndex('by_pair', (q) =>
          q
            .eq('tabAccountId', receipt.tabAccountId)
            .eq('keyId', receipt.keyId)
            .eq('writerAddress', receipt.writerAddress)
        )
        .first()
      pairs.set(key, pair)
    }
    // A pair that will not settle counts nothing as waiting (`pairFigures`).
    if (!pair || pair.state !== 'ACTIVE') continue
    const row = await ctx.db.get(receipt.tipRowId)
    const share =
      receiptNet(receipt) - receiptPaidNet(receipt, BigInt(pair.paidOnChain))
    tips.push({
      receiptId: receipt._id,
      acceptedAt: receipt.acceptedAt,
      articleTitle: row?.articleTitle ?? null,
      articleSlug: row?.articleSlug ?? null,
      passage: row && 'highlightText' in row ? row.highlightText : null,
      share: share.toString(),
      state: pair.settleQueue === 'blocked' ? 'short' : 'settling',
    })
  }
  return { tips, next }
}

/**
 * The caller's tab tips waiting to settle, newest first (#740): accepted,
 * not yet paid on chain, so not in earnings or the received tips. Keyed like
 * `getMyTabEarnings`, by the caller's verified address in this epoch, so the
 * rows add up to its `pendingNet`. Test accounts (`users.isTestAccount`) see
 * their own rows, as they see their earnings; only usage metrics leave them
 * out. Null when signed out; an empty page without a verified address.
 */
export const getMyWaitingTabTips = query({
  args: {
    before: v.optional(cursorValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<WaitingTabTipsPage | null> => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const chain = readChainEnv()
    const address = verifiedStellarAddress(
      await ctx.db.get(userId),
      chain.passphrase
    )
    if (!address) return { tips: [], next: null }
    return readWaitingTabTips(
      ctx,
      { writerAddress: address, chainEpoch: chain.chainEpoch },
      args
    )
  },
})
