/**
 * The signed-in user's tips, newest first.
 *
 * - `role: 'reader'`: the tips this reader sent from the balance.
 * - `role: 'writer'`: the tips this writer received, one entry per tip with
 *   its net and state. The tipper is never named (decision: a tip shows no
 *   reader identity); only the article and the passage are.
 *
 * One entry per `tabReceipts` row (invariant M1 in `lib/moneyViews.ts`).
 */
import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { query, type QueryCtx } from './_generated/server'
import { roundCents, tabShareCents } from './lib/authorEarnings'
import { walletTipsEnabled } from './lib/chain/tipPrepare'
import { unpaidCents } from './lib/chain/balanceFigures'
import {
  CREDITED_PAYEE,
  creditsOnce,
  tipCreditOf,
  type TipCredit,
} from './lib/creditedPayee'
import { receiptArticlePublication } from './lib/publishedArticle'
import { receiptReader } from './lib/receiptParties'
import {
  paidPartOf,
  receiptNet,
  tabAccountForReader,
  tabVoucher,
} from './lib/chain/tabLedger'
import { tokenCodeOf, type TipTokenCode } from './lib/chain/tokens'
import {
  caller,
  indexedPair,
  receiptDisplayStatus,
  moneyStateOf,
  passageParts,
  receiptCents,
  receiptShareCents,
  settledTxHash,
  tipRowOf,
  type MoneyState,
  type NotPaidReason,
} from './lib/moneyViews'

export type ActivityEntry = {
  id: string
  /** Reader-only reconciliation key. Writers identify their entries by id. */
  requestId: string | null
  role: 'reader' | 'writer'
  /** For the reader, who is paid. */
  counterparty: { name: string; username: string | null }
  /** Reader only, and only for a text Quilltip put up itself: what it is and
   * who wrote it. `counterparty` is then Quilltip, which is paid. */
  credit?: TipCredit
  article: {
    id: string
    title: string
    slug: string
    authorUsername: string | null
  }
  /** The tipped line, shortened for a list row; null for the article. */
  passage: string | null
  /** All of the tipped line, only where `passage` is shortened. */
  passageWhole?: string
  /** The tip as the reader chose it, in whole US cents (exact). */
  amountCents: number
  /**
   * The writer's exact share, on the 1/10,000-cent grid of the running
   * figures, never floored: rows show it in their detail, and the totals
   * are sums of these, floored once when shown.
   */
  netCents: number
  /**
   * The part of this tip already paid on chain, in the tip's own cents
   * (exact, same grid): all of it when settled, none when accepted, and for
   * a tip on hold or not paid, what a short payment of its pair covered.
   */
  paidCents: number
  /** The writer's exact share of `paidCents`. */
  paidNetCents: number
  /** The platform's 2.5%: `amountCents - netCents`, exact. */
  feeCents: number
  /** What of the tip is not paid on chain: `amountCents - paidCents`. */
  unpaidCents: number
  /** The writer's share of that: `netCents - paidNetCents`. */
  unpaidNetCents: number
  state: MoneyState
  notPaidReason: NotPaidReason | null
  at: number
  /** Reader only. The public transaction can identify the paying account. */
  txHash: string | null
  /** The exact token amounts, for the detail view. `token` is null for a
   * token contract this deployment does not know (`tokenCodeOf`). */
  baseUnits: { token: TipTokenCode | null; gross: string; net: string }
}

/**
 * What of this receipt its pair has paid on chain, gross and net, and the
 * token the pair is in.
 */
async function paidOf(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>,
  indexed: Doc<'tabVouchers'> | null,
  ownToken: string | null
) {
  const pair =
    indexed ??
    (await tabVoucher(
      ctx,
      receipt.tabAccountId,
      receipt.keyId,
      receipt.writerAddress
    ))
  return {
    ...paidPartOf(receipt, BigInt(pair?.paidOnChain ?? '0')),
    token: tokenCodeOf(receipt.network, pair?.tokenContractId, ownToken),
  }
}

async function entryOf(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>,
  role: 'reader' | 'writer',
  ownToken: string | null
): Promise<ActivityEntry> {
  const row = await tipRowOf(ctx, receipt)
  const cents = await receiptCents(ctx, receipt)
  const author = await ctx.db.get(receipt.authorId)
  const indexed = await indexedPair(ctx, receipt, row)
  const { state, reason } = moneyStateOf(
    receiptDisplayStatus(receipt, indexed, row)
  )
  const net = receiptNet(receipt)
  const paid = await paidOf(ctx, receipt, indexed, ownToken)
  const gross = BigInt(receipt.amount)
  const share = receiptShareCents(receipt, cents)
  // The paid part as the lifetime totals count it (#552): the writer's
  // share of the gross part paid, priced with the tip's own quote; the
  // reader's side, the gross part's cents.
  const paidCents = roundCents(cents - unpaidCents(cents, gross, paid.gross))
  const paidNetCents = tabShareCents(cents, paid.gross, gross)
  return {
    id: receipt._id,
    requestId:
      role === 'reader' ? (receipt.requestId ?? row?.requestId ?? null) : null,
    role,
    counterparty:
      role === 'reader'
        ? {
            name: author?.name || author?.username || 'Writer',
            username: author?.username ?? null,
          }
        : { name: 'A reader', username: null },
    article: {
      id: receipt.articleId,
      title: row?.articleTitle ?? 'Article',
      slug: row?.articleSlug ?? '',
      authorUsername: author?.username ?? null,
    },
    ...passageParts(row),
    amountCents: cents,
    netCents: share,
    paidCents,
    paidNetCents,
    feeCents: roundCents(cents - share),
    unpaidCents: roundCents(cents - paidCents),
    unpaidNetCents: roundCents(share - paidNetCents),
    state,
    notPaidReason: reason,
    at: receipt.acceptedAt,
    txHash:
      role === 'reader' ? await settledTxHash(ctx, receipt, indexed) : null,
    baseUnits: {
      token: paid.token,
      gross: receipt.amount,
      net: net.toString(),
    },
  }
}

async function activityPage(
  ctx: QueryCtx,
  receipts: Doc<'tabReceipts'>[],
  role: ActivityEntry['role'],
  ownToken: string | null
) {
  const page = []
  for (const receipt of receipts)
    page.push(await entryOf(ctx, receipt, role, ownToken))

  // The writer of a credited article is Quilltip's own account: only the
  // reader is told who is paid. Read before the links below, which stop
  // when the query has little left to read.
  const credits = creditsOnce(ctx)
  for (const [index, receipt] of role === 'reader' ? receipts.entries() : []) {
    const credit = await credits(receipt.articleId)
    if (!credit) continue
    page[index]!.counterparty = { name: CREDITED_PAYEE, username: null }
    page[index]!.credit = tipCreditOf(credit)
  }

  const published = receiptArticlePublication(ctx)
  for (const [index, receipt] of receipts.entries()) {
    const article = page[index]!.article
    if (article.authorUsername && !(await published(receipt.articleId))) {
      article.authorUsername = null
    }
  }
  return page
}

export const mine = query({
  args: {
    role: v.union(v.literal('reader'), v.literal('writer')),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const empty = { page: [], isDone: true, continueCursor: '' }
    const me = await caller(ctx)
    if (!me) return empty
    const ownToken = me.chain.tokenContractId
    const opts = {
      ...args.paginationOpts,
      numItems: Math.min(Math.max(1, args.paginationOpts.numItems), 50),
    }
    if (args.role === 'reader') {
      if (!me.address || !me.chain.tabContractId) return empty
      const account = await tabAccountForReader(ctx, {
        readerAddress: me.address,
        tabContractId: me.chain.tabContractId,
        chainEpoch: me.chain.chainEpoch,
      })
      if (!account || account.userId !== me.userId) return empty
      const result = await ctx.db
        .query('tabReceipts')
        .withIndex('by_account_accepted', (q) =>
          q.eq('tabAccountId', account._id)
        )
        .order('desc')
        .paginate(opts)
      return {
        ...result,
        page: await activityPage(ctx, result.page, 'reader', ownToken),
      }
    }
    const epoch = me.chain.chainEpoch
    const result = await ctx.db
      .query('tabReceipts')
      .withIndex('by_author_accepted', (q) => q.eq('authorId', me.userId))
      .order('desc')
      .filter((q) => q.eq(q.field('chainEpoch'), epoch))
      .paginate(opts)
    return {
      ...result,
      page: await activityPage(ctx, result.page, 'writer', ownToken),
    }
  },
})

/**
 * One tip the signed-in reader sent, as `mine` lists it, for a tip their
 * loaded list does not hold (a writer can thank an old one). Null, and
 * nothing else, for any other question: another person's receipt, the
 * writer's side of one, one of an earlier epoch, an id that is no receipt's,
 * and signed out.
 */
export const sent = query({
  args: { receiptId: v.string() },
  handler: async (ctx, args): Promise<ActivityEntry | null> => {
    const me = await caller(ctx)
    const id = ctx.db.normalizeId('tabReceipts', args.receiptId)
    const receipt = me && id ? await ctx.db.get(id) : null
    if (!me || !receipt || receipt.chainEpoch !== me.chain.chainEpoch)
      return null
    if ((await receiptReader(ctx, receipt)) !== me.userId) return null
    const [entry] = await activityPage(
      ctx,
      [receipt],
      'reader',
      me.chain.tokenContractId
    )
    return entry ?? null
  },
})

/** At most this many of a reader's own tips on one article are returned. */
export const OWN_TIPS_ON_ARTICLE_LIMIT = 100
/** At most this many receipts are read to fill that page. */
export const OWN_TIPS_SCAN = 500

const ownTipValidator = v.object({
  requestId: v.union(v.string(), v.null()),
  passage: v.union(
    v.null(),
    v.object({
      text: v.string(),
      startOffset: v.number(),
      endOffset: v.number(),
    })
  ),
  amountCents: v.number(),
  state: v.union(v.literal('accepted'), v.literal('on-chain')),
  at: v.number(),
})

/**
 * The signed-in reader's own tips on one article that the server accepted
 * or that are settled, newest first, with each tipped passage's stored text
 * and offsets, so the article can mark the lines this reader tipped after a
 * reload. At most `OWN_TIPS_ON_ARTICLE_LIMIT`, reading at most
 * `OWN_TIPS_SCAN` receipts; `complete` is false when there may be more. Only the caller's own receipts, through their own tab
 * account: no one else's tips and nothing of the writer's.
 */
export const mineOnArticle = query({
  args: { articleId: v.id('articles') },
  returns: v.object({
    tips: v.array(ownTipValidator),
    complete: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const none = { tips: [], complete: true }
    const me = await caller(ctx)
    if (!me || !me.address || !me.chain.tabContractId) return none
    const account = await tabAccountForReader(ctx, {
      readerAddress: me.address,
      tabContractId: me.chain.tabContractId,
      chainEpoch: me.chain.chainEpoch,
    })
    if (!account || account.userId !== me.userId) return none
    // Newest first, reading past tips that are not shown (refused, not
    // paid) until the page is full, and never more than OWN_TIPS_SCAN rows.
    const tips = []
    let read = 0
    let complete = true
    for await (const receipt of ctx.db
      .query('tabReceipts')
      .withIndex('by_account_article', (q) =>
        q.eq('tabAccountId', account._id).eq('articleId', args.articleId)
      )
      .order('desc')) {
      if (read === OWN_TIPS_SCAN || tips.length === OWN_TIPS_ON_ARTICLE_LIMIT) {
        complete = false
        break
      }
      read += 1
      if (receipt.status !== 'ACCEPTED' && receipt.status !== 'SETTLED')
        continue
      const row = await tipRowOf(ctx, receipt)
      const passage =
        row && 'highlightText' in row && row.highlightText
          ? {
              text: row.highlightText,
              startOffset: row.startOffset,
              endOffset: row.endOffset,
            }
          : null
      const status = receiptDisplayStatus(
        receipt,
        await indexedPair(ctx, receipt, row),
        row
      )
      tips.push({
        requestId: receipt.requestId ?? row?.requestId ?? null,
        passage,
        amountCents: await receiptCents(ctx, receipt),
        state:
          status === 'SETTLED' ? ('on-chain' as const) : ('accepted' as const),
        at: receipt.acceptedAt,
      })
    }
    return { tips, complete }
  },
})

/** A writer's credited share of a direct tip's net, as a list entry. */
function directEntryOf(
  credit: Doc<'directTipCredits'>,
  row: Doc<'tips'> | Doc<'highlightTips'>,
  chain: { network: 'TESTNET' | 'MAINNET'; tokenContractId: string | null },
  authorUsername: string | null
): ActivityEntry {
  const gross = BigInt(row.onChainGrossBaseUnits ?? row.grossBaseUnits ?? '0')
  const net = BigInt(row.netBaseUnits ?? '0')
  const share = BigInt(credit.shareBaseUnits)
  // This writer's part of the tip: all of it, or their split of it.
  const part =
    net > BigInt(0) && share < net
      ? Number((share * BigInt(1_000_000)) / net) / 1_000_000
      : 1
  const cents = roundCents(row.amountCents * part)
  const netCents = credit.shareCents
  return {
    id: credit._id,
    requestId: null,
    role: 'writer',
    counterparty: { name: 'A reader', username: null },
    article: {
      id: row.articleId,
      title: row.articleTitle,
      slug: row.articleSlug,
      authorUsername,
    },
    ...passageParts(row),
    amountCents: cents,
    netCents,
    paidCents: cents,
    paidNetCents: netCents,
    feeCents: roundCents(cents - netCents),
    unpaidCents: 0,
    unpaidNetCents: 0,
    // Paid on chain in the verified transaction itself.
    state: 'on-chain',
    notPaidReason: null,
    at: credit.at,
    txHash: null,
    baseUnits: {
      token: tokenCodeOf(chain.network, credit.token, chain.tokenContractId),
      gross: net > BigInt(0) ? ((gross * share) / net).toString() : '0',
      net: credit.shareBaseUnits,
    },
  }
}

/**
 * The signed-in writer's verified direct and batch tips of this epoch (paid
 * straight to the writer's wallet, as from "Tip from wallet"), newest
 * first: one entry per `directTipCredits` row, with this writer's share, so
 * each writer of a split article sees their own part. A standard paginated
 * source; the writer's screen merges it with `mine` by time
 * (lib/payments/mergeWriterLists.ts). Empty while `WALLET_TIPS_ENABLED` is
 * off, so the screen shows what `mine` alone shows.
 */
export const mineDirect = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const empty = { page: [], isDone: true, continueCursor: '' }
    if (!walletTipsEnabled()) return empty
    const me = await caller(ctx)
    if (!me) return empty
    const opts = {
      ...args.paginationOpts,
      numItems: Math.min(Math.max(1, args.paginationOpts.numItems), 50),
    }
    const result = await ctx.db
      .query('directTipCredits')
      .withIndex('by_user_epoch_at', (q) =>
        q.eq('userId', me.userId).eq('chainEpoch', me.chain.chainEpoch)
      )
      .order('desc')
      .paginate(opts)
    const published = receiptArticlePublication(ctx)
    const page: ActivityEntry[] = []
    for (const credit of result.page) {
      const row = (await ctx.db.get(credit.tipId)) as
        | Doc<'tips'>
        | Doc<'highlightTips'>
        | null
      if (!row) continue
      const author = await ctx.db.get(row.authorId)
      const username =
        author?.username && (await published(row.articleId))
          ? author.username
          : null
      page.push(directEntryOf(credit, row, me.chain, username))
    }
    return { ...result, page }
  },
})
