/**
 * Read models for the tab screens (issue #449): the reader's recent tab tips
 * with their receipt status, and the writer's tab earnings for the collect
 * panel. Read-only; every figure comes from the tab ledger, which only the
 * event indexer and the acceptance path write (convex/tabs.ts).
 *
 * Settlement health is reported so the UI can say when settlement is off or
 * late, using the same windows as the settler (03-tab-contract.md, sections
 * 3.7 and 3.8): a pair is settled by the run that follows its acceptance, or
 * by the fallback once it is 30 s old, and a pair whose key settle window ends
 * within 2 days is urgent.
 */
import { getAuthUserId } from './lib/liveSession'
import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { query, type QueryCtx } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { DAY_LEDGERS, tabAccountForReader } from './lib/chain/tabLedger'
import { readTabReadiness } from './lib/chain/tabReadiness'
import { CREDITED_PAYEE, creditsOnce } from './lib/creditedPayee'
import {
  indexedPair,
  receiptDisplayStatus,
  settledTxHash,
  settlementExpectation,
} from './lib/moneyViews'
import { receiptArticlePublication } from './lib/publishedArticle'
import { verifiedStellarAddress } from './lib/walletVerification'

/** The settler alerts while unsettled value is this close to its window end. */
export const SETTLE_WINDOW_ALERT_LEDGERS = 2 * DAY_LEDGERS
export const DEFAULT_TIP_LIMIT = 20
export const MAX_TIP_LIMIT = 50

const VOUCHER_SCAN = 1000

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
  /** Who is paid: Quilltip for a text it put up itself. */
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
    const account = await tabAccountForReader(ctx, {
      readerAddress: caller.address,
      tabContractId: caller.chain.tabContractId,
      chainEpoch: caller.chain.chainEpoch,
    })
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
    const credits = creditsOnce(ctx)
    const tips: TabTipRow[] = []
    for (const receipt of latest) {
      const row = await ctx.db.get(receipt.tipRowId)
      const author = await ctx.db.get(receipt.authorId)
      const indexed = await indexedPair(ctx, receipt, row)
      tips.push({
        receiptId: receipt._id,
        status: receiptDisplayStatus(receipt, indexed, row),
        amount: receipt.amount,
        writer: receipt.writerAddress,
        keyId: receipt.keyId,
        seq: receipt.seq,
        articleTitle: row?.articleTitle ?? null,
        articleSlug: row?.articleSlug ?? null,
        authorName: (await credits(receipt.articleId))
          ? CREDITED_PAYEE
          : author
            ? author.name || author.username || null
            : null,
        authorUsername: author?.username ?? null,
        highlight: receipt.highlightId !== undefined,
        acceptedAt: receipt.acceptedAt,
        settledTxHash: await settledTxHash(ctx, receipt, indexed),
      })
    }
    const settleWindowEndsSoon = windowEndsSoon(
      vouchers,
      await latestLedger(ctx, caller.chain)
    )
    const published = receiptArticlePublication(ctx)
    for (const [index, receipt] of latest.entries()) {
      const tip = tips[index]!
      if (tip.authorUsername && !(await published(receipt.articleId))) {
        tip.authorUsername = null
      }
    }
    return {
      settlementEnabled: settlementEnabled(),
      // How long settlement normally takes here: the screens call a tip
      // delayed only past it (`lib/payments/settlement-delay`).
      settlementExpectedWithinMs: settlementExpectation().expectedWithinMs,
      oldestUnsettledAt: oldestUnsettled(vouchers),
      settleWindowEndsSoon,
      tips,
    }
  },
})

/**
 * The writer's tab earnings, summed over the caller's own pairs on their
 * verified address in this epoch from the contract the answer names (amounts
 * of two tokens never add up): settled gross, the platform fee and the
 * writer's net from indexed `TabSettled` events, what still waits for
 * settlement, and what the indexer saw collected through `Claimed`. The
 * amount claimable now is read from the Tab contract by the client.
 * On overflow, `incomplete` marks every pair-derived figure as partial.
 * The panel can still show contract credit and collect. The lifetime
 * per-token net does not give us this address's gross or individual fees.
 */
export const getMyTabEarnings = query({
  args: {},
  handler: async (ctx) => {
    const caller = await me(ctx)
    if (!caller) return null
    const {
      chainEpoch,
      tabContractId,
      network,
      tokenContractId: token,
    } = caller.chain
    // Another writer can also verify this address. Their pending vouchers
    // and indexed earnings must not appear in this account's history.
    const rows =
      tabContractId && token
        ? await ctx.db
            .query('tabVouchers')
            .withIndex('by_writer_chain', (q) =>
              q
                .eq('writerAddress', caller.address)
                .eq('chainEpoch', chainEpoch)
                .eq('tabContractId', tabContractId)
                .eq('authorId', caller.userId)
            )
            .filter((q) =>
              q.and(
                q.eq(q.field('network'), network),
                q.eq(q.field('tokenContractId'), token)
              )
            )
            .take(VOUCHER_SCAN + 1)
        : []
    const incomplete = rows.length > VOUCHER_SCAN
    const vouchers = incomplete ? rows.slice(0, VOUCHER_SCAN) : rows
    let settledGross = BigInt(0)
    let earnedNet = BigInt(0)
    let pendingNet = BigInt(0)
    let unpaidPairs = 0
    let shortfallPairs = 0
    let shortfallNet = BigInt(0)
    let parkedPairs = 0
    let parkedNet = BigInt(0)
    let oldestParkedAt: number | null = null
    for (const row of vouchers) {
      settledGross += BigInt(row.paidOnChain)
      earnedNet += BigInt(row.earnedNet)
      pendingNet += BigInt(row.pendingNet)
      if (row.state === 'UNPAID') unpaidPairs += 1
      if (row.state !== 'ACTIVE' || row.settleQueue !== 'blocked') continue
      if (row.parked) {
        // A settlement skipped it for a reason the settler does not handle:
        // it is tried again about once an hour, a few times.
        parkedPairs += 1
        parkedNet += BigInt(row.pendingNet)
        if (oldestParkedAt === null || row.parked.since < oldestParkedAt) {
          oldestParkedAt = row.parked.since
        }
      } else {
        // Skipped as SHORTFALL: waits for the reader to top up the tab.
        shortfallPairs += 1
        shortfallNet += BigInt(row.pendingNet)
      }
    }
    const earnings = await ctx.db
      .query('authorEarnings')
      .withIndex('by_user', (q) => q.eq('userId', caller.userId))
      .first()
    const collected =
      (token ? earnings?.collectedBaseUnits?.[token] : undefined) ?? '0'
    return {
      writerAddress: caller.address,
      tabContractId,
      tokenContractId: token,
      ...(incomplete ? { incomplete: true as const } : {}),
      pairs: vouchers.length,
      settledGross: settledGross.toString(),
      fee: (settledGross - earnedNet).toString(),
      earnedNet: earnedNet.toString(),
      pendingNet: pendingNet.toString(),
      collected,
      unpaidPairs,
      shortfallPairs,
      shortfallNet: shortfallNet.toString(),
      parkedPairs,
      parkedNet: parkedNet.toString(),
      oldestParkedAt,
      settlementEnabled: settlementEnabled(),
      // How long settlement normally takes here: the screens call a tip
      // delayed only past it (`lib/payments/settlement-delay`).
      settlementExpectedWithinMs: settlementExpectation().expectedWithinMs,
      oldestUnsettledAt: oldestUnsettled(vouchers),
      settleWindowEndsSoon: windowEndsSoon(
        vouchers,
        await latestLedger(ctx, caller.chain)
      ),
    }
  },
})
