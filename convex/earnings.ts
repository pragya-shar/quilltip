/**
 * The signed-in writer's earnings. Three disjoint
 * figures whose sum is the lifetime total of tips that did not fail:
 *
 * - `pending`: tab tips accepted by the server, not yet paid on chain
 *   (`tabPendingCents`).
 * - `available`: balance tips paid on chain and collectable now. Token
 *   amount: settled tab base units minus collected ones
 *   (`readyToCollectBaseUnits`). Cents: settled tab cents minus collected
 *   ones (`tabEarnedCents - tabCollectedCents`). Cents are sums over every
 *   token; the token amount is of `TOKEN_CONTRACT_ID`. They are the same
 *   tips in both units unless `byToken` is given: the cents of that token
 *   amount are then its own entry's, never these.
 * - `collected`: already in the writer's wallet: collected tab tips plus
 *   tips paid straight to the wallet (`v2EarnedCents`).
 *
 * A tip whose payout failed is in none of the three: it is on hold (the
 * reader's balance ran short; it is paid if the reader adds funds) or not
 * paid, each with its own figure and the reason in `activity.mine`.
 *
 * Every figure is a running total kept by the ledger in the mutation that
 * changes a receipt or indexes a collect (`lib/chain/balanceFigures.ts`),
 * never a scan, so it is exact at any history length. Cents carry
 * 1/10,000 of a cent; the screens floor them to whole cents.
 */
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { internalQuery, query, type QueryCtx } from './_generated/server'
import type { TokenNetwork } from '../lib/tokens/registry'
import { roundCents } from './lib/authorEarnings'
import { collectedCentsOf } from './lib/chain/balanceFigures'
import { readChainEnv } from './lib/chain/env'
import {
  primaryToken,
  tokenCodeOf,
  type TipTokenCode,
} from './lib/chain/tokens'
import {
  settledCentsOf,
  tabSettledOf,
  tokenCents,
} from './lib/lifetimeEarnings'
import { caller, moneyMovesOf, settlementExpectation } from './lib/moneyViews'

const ZERO = BigInt(0)
const big = (value: string | undefined) => (value ? BigInt(value) : ZERO)

/**
 * Ready to collect, in base units, from balance-tip figures only: the tab
 * tips' net paid on chain (the lifetime totals' settled base units, #552)
 * minus what indexed `Claimed` events collected (`collectedBaseUnits`).
 * Wallet tips are never part of it (they were paid straight to the wallet),
 * so it does not read `earnedBaseUnits`. Never below zero for display; a
 * negative value is flagged.
 */
export function readyToCollectBaseUnits(
  row: Doc<'authorEarnings'> | null | undefined,
  token: string
): bigint {
  const left =
    tabSettledOf(row, token).baseUnits - big(row?.collectedBaseUnits?.[token])
  if (left < ZERO) {
    console.warn(
      JSON.stringify({
        code: 'EARNINGS_READY_NEGATIVE',
        userId: row?.userId ?? null,
        token,
        value: left.toString(),
      })
    )
    return ZERO
  }
  return left
}

/**
 * The settled, collected and available balance-tip cents of each token, the
 * deployment's own first. Only for a row with cents of another token; the
 * cents paid straight to the wallet are in none of them.
 */
function centsByTokenOf(
  row: Doc<'authorEarnings'> | null,
  network: TokenNetwork
):
  | {
      token: TipTokenCode | null
      settledCents: number
      collectedCents: number
      availableCents: number
    }[]
  | null {
  const primary = primaryToken()
  if (!row || !primary) return null
  const settled = settledCentsOf(row)
  const collected = collectedCentsOf(row)
  const others = new Set([
    ...Object.keys(settled.byToken ?? {}),
    ...Object.keys(collected.byToken ?? {}),
  ])
  others.delete(primary)
  if (others.size === 0) return null
  return [primary, ...[...others].sort()].map((token) => {
    const settledCents = tokenCents(settled, token, primary)
    const collectedCents = tokenCents(collected, token, primary)
    return {
      token: tokenCodeOf(network, token, primary),
      settledCents,
      collectedCents,
      availableCents: Math.max(0, roundCents(settledCents - collectedCents)),
    }
  })
}

/** How many registration requests `walletsOf` reads before it stops. */
export const WALLET_WALK_CAP = 200

/**
 * Which wallets the writer's articles pay in this chain epoch, from the
 * writer's own registration requests (every article's chain row is made
 * with one, `convex/chain/articles.ts`) and the small chain rows they
 * name; no article itself is read. `earlier` is the address of the newest
 * registered article that is not the verified one (a wallet the writer
 * changed from; tips on it are held for it alone), `current` whether any
 * article pays the verified address, and `complete` false when the walk
 * stopped at `WALLET_WALK_CAP`, so neither can be taken as the whole
 * answer. No address is kept anywhere else once a wallet is replaced
 * (`convex/walletLink.ts`).
 */
async function walletsOf(
  ctx: QueryCtx,
  userId: Id<'users'>,
  address: string | null,
  chainEpoch: string
): Promise<{ earlier: string | null; current: boolean; complete: boolean }> {
  const requests = await ctx.db
    .query('chainSubmissions')
    .withIndex('by_user_kind_epoch', (q) =>
      q.eq('userId', userId).eq('kind', 'register').eq('chainEpoch', chainEpoch)
    )
    .order('desc')
    .take(WALLET_WALK_CAP + 1)
  const read = new Set<Id<'chainArticles'>>()
  let earlier: string | null = null
  let current = false
  for (const request of requests.slice(0, WALLET_WALK_CAP)) {
    for (const related of request.related) {
      if (related.table !== 'chainArticles' || read.has(related.id)) continue
      read.add(related.id)
      const row = await ctx.db.get(related.id)
      if (row?.status !== 'REGISTERED' || row.chainEpoch !== chainEpoch)
        continue
      if (row.authorAddress === address) current = true
      else earlier ??= row.authorAddress
    }
  }
  return { earlier, current, complete: requests.length <= WALLET_WALK_CAP }
}

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await caller(ctx)
    if (!me) return null
    const row = await ctx.db
      .query('authorEarnings')
      .withIndex('by_user', (q) => q.eq('userId', me.userId))
      .first()
    // A writer has published an article or received a tip; anyone else
    // has no earnings to show (`isWriter` false), not earnings of zero.
    const isWriter =
      !!row ||
      !!(await ctx.db
        .query('articles')
        .withIndex('by_author_published', (q) =>
          q.eq('authorId', me.userId).eq('published', true)
        )
        .first())
    const token = me.chain.tokenContractId ?? ''
    const tab = tabSettledOf(row, token)
    // The oldest tip still on its way, for the lag notice (no row scan).
    const oldestPending = await ctx.db
      .query('tabReceipts')
      .withIndex('by_author_status_accepted', (q) =>
        q.eq('authorId', me.userId).eq('status', 'ACCEPTED')
      )
      .order('asc')
      .first()
    const settled = tab.cents
    const tabCollected = row?.tabCollectedCents ?? 0
    // Running sums of grid values: kept on the grid as shown.
    const pendingCents = roundCents(row?.tabPendingCents ?? 0)
    const availableCents = Math.max(0, roundCents(settled - tabCollected))
    const walletCents = row?.v2EarnedCents ?? 0
    const collectedCents = roundCents(tabCollected + walletCents)
    const byToken = centsByTokenOf(row, me.chain.network)
    const wallets = isWriter
      ? await walletsOf(ctx, me.userId, me.address, me.chain.chainEpoch)
      : { earlier: null, current: false, complete: true }
    return {
      isWriter,
      writerAddress: me.address,
      /** The wallets the writer's articles pay (`walletsOf`). */
      wallets,
      pendingCents,
      availableCents,
      collectedCents,
      totalCents: roundCents(pendingCents + availableCents + collectedCents),
      onHoldCents: roundCents(row?.tabOnHoldCents ?? 0),
      notPaidCents: roundCents(row?.tabNotPaidCents ?? 0),
      pendingCount: row?.tabPendingCount ?? 0,
      /** When the oldest tip still on its way was accepted; null if none. */
      oldestPendingAt: oldestPending?.acceptedAt ?? null,
      settledCount: tab.tipCount,
      onHoldCount: row?.tabOnHoldCount ?? 0,
      notPaidCount: row?.tabNotPaidCount ?? 0,
      baseUnits: {
        token: 'XLM' as const,
        /** Pairs' pending net; includes tips on hold for shortfall. */
        pendingAndOnHold: row?.pendingBaseUnits?.[token] ?? '0',
        /** Ready to collect now. */
        available: readyToCollectBaseUnits(row, token).toString(),
        collected: big(row?.collectedBaseUnits?.[token]).toString(),
      },
      /** The running figures behind the three, for reconciliation. */
      figures: {
        settledCents: settled,
        tabCollectedCents: tabCollected,
        walletCents,
        settledBaseUnits: tab.baseUnits.toString(),
      },
      settlement: settlementExpectation(),
      /** Money in and out besides tips. With the figures, which only an open
       * balance reads: no page asks for it by itself. */
      moves: await moneyMovesOf(
        ctx,
        me,
        Object.keys(row?.collectedBaseUnits ?? {}),
        walletCents > 0
      ),
      ...(byToken ? { byToken } : {}),
    }
  },
})

/** `chainArticles` rows one `registrationRequestsCount` call reads: one
 * page. */
export const PROOF_ROW_LIMIT = 50
/**
 * The most documents one `registrationRequestsCount` call touches: the
 * page's rows (with one to spare), for each its latest request and its
 * article, and each owner's requests up to the walk's cap plus one. Below a
 * function's document-read limit (16,384).
 */
export const PROOF_MAX_READS =
  PROOF_ROW_LIMIT + 1 + PROOF_ROW_LIMIT * (2 + WALLET_WALK_CAP + 1)

/**
 * For an operator, page by page after a deploy (internal, counts only):
 * `npx convex run earnings:registrationRequestsCount '{}'`, then again with
 * `'{"cursor":"…"}'` from each answer until its `cursor` is null. Each call
 * reads one page of `chainArticles` and counts, among its registered
 * articles in the current chain epoch, those whose owner has no 'register'
 * request naming them, the requests `walletsOf` finds articles through.
 * `missing` above zero means the earlier-wallet answer can leave an article
 * out. `unchecked` counts articles whose owner has more requests than the
 * walk reads (that walk already answers "not complete"), `ownerless` those
 * whose article is gone, and `capped` says more rows follow this page.
 */
export const registrationRequestsCount = internalQuery({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { chainEpoch } = readChainEnv()
    const page = await ctx.db
      .query('chainArticles')
      .paginate({ cursor: args.cursor ?? null, numItems: PROOF_ROW_LIMIT })
    const rows = page.page
    const requested = new Map<Id<'users'>, Set<Id<'chainArticles'>> | null>()
    let registered = 0
    let missing = 0
    let unchecked = 0
    let ownerless = 0
    for (const row of rows) {
      if (row.chainEpoch !== chainEpoch || row.status !== 'REGISTERED') continue
      registered++
      // The owner, from the row's latest request when it has one (a small
      // document, written only by the article's owner), else the article.
      const last = row.lastSubmissionId
        ? await ctx.db.get(row.lastSubmissionId)
        : null
      const owner =
        last?.userId ?? (await ctx.db.get(row.articleId))?.authorId ?? null
      if (!owner) {
        ownerless++
        continue
      }
      if (!requested.has(owner)) {
        const requests = await ctx.db
          .query('chainSubmissions')
          .withIndex('by_user_kind_epoch', (q) =>
            q
              .eq('userId', owner)
              .eq('kind', 'register')
              .eq('chainEpoch', chainEpoch)
          )
          .take(WALLET_WALK_CAP + 1)
        requested.set(
          owner,
          requests.length > WALLET_WALK_CAP
            ? null
            : new Set(
                requests.flatMap((r) =>
                  r.related.flatMap((x) =>
                    x.table === 'chainArticles' ? [x.id] : []
                  )
                )
              )
        )
      }
      const ids = requested.get(owner)
      if (ids === null) unchecked++
      else if (!ids?.has(row._id)) missing++
    }
    return {
      read: rows.length,
      registered,
      missing,
      unchecked,
      ownerless,
      capped: !page.isDone,
      /** The next page's cursor; null after the last page. */
      cursor: page.isDone ? null : page.continueCursor,
    }
  },
})

/** The most rows `movedWalletsCount` reads: of `authorEarnings`, of recorded
 * payouts and of payout events each, and of balance pairs. */
export const MOVED_ROW_LIMIT = 2_000
export const MOVED_PAIR_LIMIT = 500

/**
 * For an operator (internal, counts only): whether a wallet that went from
 * one account to another makes "Arrived" wrong for either of them.
 *
 * A payout takes everything that arrived for its wallet, and all of it is
 * booked to the account that holds the wallet then. Where some of it was
 * another account's, that one keeps it under "Arrived", and the holder has
 * collected more than it earned:
 *
 * - `accountsCollectedAboveSettled`: accounts booked more than ever arrived
 *   for them, in any token. Their "Arrived" stays zero until new tips pass
 *   the difference.
 * - `walletsOfTwoAccounts`: wallets, of the `wallets` where a tip arrived,
 *   where tips of more than one account did.
 * - `payoutsWithAnotherAccount`: recorded payouts of a wallet where tips of
 *   an account that was not paid arrived too, before the payout or after it.
 *   Never too few: a wallet that was emptied before it moved counts too.
 * - `accountsPaidAboveOwnAtWallet`: accounts, for each such wallet they were
 *   paid from, with payouts there above all of their own tips there. Never too
 *   many: later tips of their own at that wallet hide the difference.
 * - `payoutsOfNoAccount`: payouts of a wallet where tips arrived, booked to
 *   nobody, as no single account held the wallet.
 * - `payoutsWithoutRecord`: the other payouts of such a wallet with no
 *   `tabClaims` row: applied before those rows began, or not applied yet.
 *   None of the numbers above can tell whose they were.
 *
 * All epochs, contracts and tokens, in one snapshot. It throws, with no
 * count, when a table has more rows than its limit or past 7 MiB read: a part
 * of an answer would look like the whole one.
 */
export const movedWalletsCount = internalQuery({
  args: {},
  handler: async (ctx) => {
    const counts = {
      accounts: 0,
      accountsCollectedAboveSettled: 0,
      pairs: 0,
      wallets: 0,
      walletsOfTwoAccounts: 0,
      payouts: 0,
      payoutsWithAnotherAccount: 0,
      accountsPaidAboveOwnAtWallet: 0,
      payoutsOfNoAccount: 0,
      payoutsWithoutRecord: 0,
    }
    const incomplete = () => new Error('Incomplete wallet count. No count.')
    /** After each table too: its last rows can be fewer than 32, and long. */
    const budget = async () => {
      const { bytesRead } = await ctx.meta.getTransactionMetrics()
      if (bytesRead.used > 7 * 1024 * 1024) throw incomplete()
    }
    let read = 0
    const within = async (rows: number, limit: number) => {
      if (rows > limit) throw incomplete()
      if (++read % 32 === 0) await budget()
    }
    const key = (...parts: string[]) => JSON.stringify(parts)

    for await (const row of ctx.db.query('authorEarnings')) {
      await within(++counts.accounts, MOVED_ROW_LIMIT)
      if (
        Object.entries(row.collectedBaseUnits ?? {}).some(
          ([token, collected]) =>
            big(collected) > tabSettledOf(row, token).baseUnits
        )
      )
        counts.accountsCollectedAboveSettled++
    }
    await budget()

    /** By wallet, in one token of one epoch, and by account: what arrived
     * there for it, and what it was paid from there. */
    type ByWallet = Map<string, Map<Id<'users'>, bigint>>
    const arrived: ByWallet = new Map()
    const paid: ByWallet = new Map()
    const add = (to: ByWallet, wallet: string, id: Id<'users'>, by: bigint) => {
      const of = to.get(wallet) ?? new Map<Id<'users'>, bigint>()
      to.set(wallet, of.set(id, (of.get(id) ?? ZERO) + by))
    }
    /** The same wallets by the contract that holds the money. */
    const held = new Set<string>()
    for await (const pair of ctx.db.query('tabVouchers')) {
      await within(++counts.pairs, MOVED_PAIR_LIMIT)
      const earned = big(pair.earnedNet)
      if (earned <= ZERO) continue
      const { chainEpoch, writerAddress } = pair
      const wallet = key(chainEpoch, pair.tokenContractId, writerAddress)
      add(arrived, wallet, pair.authorId, earned)
      held.add(key(chainEpoch, pair.tabContractId, writerAddress))
    }
    await budget()
    counts.wallets = arrived.size
    for (const { size } of arrived.values())
      if (size > 1) counts.walletsOfTwoAccounts++

    const recorded = new Set<string>()
    for await (const payout of ctx.db.query('tabClaims')) {
      await within(++counts.payouts, MOVED_ROW_LIMIT)
      recorded.add(key(payout.chainEpoch, payout.eventId))
      const wallet = key(payout.chainEpoch, payout.token, payout.recipient)
      const of = arrived.get(wallet)
      if (!of) continue
      add(paid, wallet, payout.userId, big(payout.amount))
      if ([...of.keys()].some((account) => account !== payout.userId))
        counts.payoutsWithAnotherAccount++
    }
    await budget()
    for (const [wallet, of] of paid)
      for (const [account, amount] of of)
        if (amount > (arrived.get(wallet)!.get(account) ?? ZERO))
          counts.accountsPaidAboveOwnAtWallet++

    let events = 0
    for await (const event of ctx.db
      .query('chainEvents')
      .withIndex('by_type_ledger', (q) => q.eq('type', 'claimed'))) {
      await within(++events, MOVED_ROW_LIMIT)
      const { chainEpoch, contractId, eventId } = event
      if (
        !held.has(key(chainEpoch, contractId, `${event.topics[1]}`)) ||
        recorded.has(key(chainEpoch, eventId))
      )
        continue
      if (event.handled === 'orphan') counts.payoutsOfNoAccount++
      else counts.payoutsWithoutRecord++
    }
    await budget()
    return counts
  },
})
