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
import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { v, type Infer } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { query, type QueryCtx } from './_generated/server'
import { textVersion, wordsAnchor } from '../lib/passages/textVersion'
import { wordsBefore } from '../lib/passages/wordsBefore'
import { wordsNow as placeOf } from '../lib/passages/wordsNow'
import { roundCents, tabShareCents } from './lib/authorEarnings'
import { unpaidCents } from './lib/chain/balanceFigures'
import {
  CREDITED_PAYEE,
  creditsOnce,
  tipCreditOf,
  type TipCredit,
} from './lib/creditedPayee'
import {
  getPublishedArticle,
  receiptArticlePublication,
} from './lib/publishedArticle'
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
  waitingForIndex,
  type MoneyState,
  type NotPaidReason,
} from './lib/moneyViews'
import { readShareable } from './shares'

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
   * token contract this deployment does not know (`tokenCodeOf`). For a
   * writer's part of a shared direct tip `gross` is an estimate
   * (`directEntryOf`). */
  baseUnits: { token: TipTokenCode | null; gross: string; net: string }
}

/** What one entry is made of, read before it: every figure is worked out in
 * one place, whichever list the tip stands in. */
type EntryParts = {
  receipt: Doc<'tabReceipts'>
  role: ActivityEntry['role']
  row: Doc<'tips'> | Doc<'highlightTips'> | null
  cents: number
  /** The pair whose indexed payment covers this receipt (`indexedPair`). */
  indexed: Doc<'tabVouchers'> | null
  /** What of the receipt is paid on chain (`paidPartOf`). */
  paid: { gross: bigint; net: bigint }
  token: TipTokenCode | null
  author: Doc<'users'> | null
}

function entryFrom(parts: EntryParts): ActivityEntry {
  const { receipt, role, row, cents, indexed, paid, token, author } = parts
  const { state, reason } = moneyStateOf(
    receiptDisplayStatus(receipt, indexed, row)
  )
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
    txHash: null,
    baseUnits: {
      token,
      gross: receipt.amount,
      net: receiptNet(receipt).toString(),
    },
  }
}

async function entryOf(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>,
  role: ActivityEntry['role'],
  ownToken: string | null
): Promise<ActivityEntry> {
  const row = await tipRowOf(ctx, receipt)
  const cents = await receiptCents(ctx, receipt)
  const author = await ctx.db.get(receipt.authorId)
  const indexed = await indexedPair(ctx, receipt, row)
  const pair =
    indexed ??
    (await tabVoucher(
      ctx,
      receipt.tabAccountId,
      receipt.keyId,
      receipt.writerAddress
    ))
  const entry = entryFrom({
    receipt,
    role,
    row,
    cents,
    indexed,
    paid: paidPartOf(receipt, BigInt(pair?.paidOnChain ?? '0')),
    token: tokenCodeOf(receipt.network, pair?.tokenContractId, ownToken),
    author,
  })
  if (role === 'reader')
    entry.txHash = await settledTxHash(ctx, receipt, indexed)
  return entry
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

/**
 * One tip a writer received, with the words it was given for: every field
 * the writer gets, and no other. The ones that name a reader's side in
 * `ActivityEntry` can hold only what is written here.
 */
const tippedWordsValidator = v.object({
  id: v.id('tabReceipts'),
  requestId: v.null(),
  role: v.literal('writer'),
  counterparty: v.object({ name: v.literal('A reader'), username: v.null() }),
  article: v.object({
    id: v.id('articles'),
    title: v.string(),
    slug: v.string(),
    authorUsername: v.null(),
  }),
  passage: v.union(v.string(), v.null()),
  passageWhole: v.optional(v.string()),
  amountCents: v.number(),
  netCents: v.number(),
  paidCents: v.number(),
  paidNetCents: v.number(),
  feeCents: v.number(),
  unpaidCents: v.number(),
  unpaidNetCents: v.number(),
  state: v.union(
    v.literal('accepted'),
    v.literal('on-chain'),
    v.literal('not-paid')
  ),
  notPaidReason: v.union(
    v.literal('shortfall'),
    v.literal('expired'),
    v.literal('rejected'),
    v.literal('reset'),
    v.null()
  ),
  at: v.number(),
  txHash: v.null(),
  baseUnits: v.object({
    token: v.union(v.literal('XLM'), v.literal('USDC'), v.null()),
    gross: v.string(),
    net: v.string(),
  }),
  /** What it was given for (`tippedOn`). `unknown`: for words, and which ones
   * is not known. It is no tip on the whole article. */
  on: v.union(v.literal('words'), v.literal('article'), v.literal('unknown')),
  /** Names the tipped sentences, the same for every tip on them; null for a
   * tip that is not `on` known words. So are `passage` and `start`. */
  line: v.union(v.string(), v.null()),
  /** Where the words began in the text of then, to keep an article's order. */
  start: v.union(v.number(), v.null()),
  /** Whether the paid part has been paid out to this writer since. Null: it
   * cannot be told, or the payout was not recorded for this writer. */
  out: v.union(v.boolean(), v.null()),
  /** The writer's exact share of the part paid on chain, in base units. */
  paidNetUnits: v.string(),
})
export type TippedWordsEntry = Infer<typeof tippedWordsValidator>

/**
 * What a tip was given for, by its receipt and its own row together. The
 * receipt says whether there were words, and which; the row has their text.
 * Words are named only where both agree, also on the article and its writer.
 */
function tippedOn(
  receipt: Doc<'tabReceipts'>,
  row: Doc<'tips'> | Doc<'highlightTips'> | null
):
  | { on: 'words'; words: Doc<'highlightTips'> }
  | { on: 'article' | 'unknown'; words: null } {
  const words = row && 'highlightText' in row ? row : null
  if (!receipt.highlightId)
    return { on: words ? 'unknown' : 'article', words: null }
  return words &&
    words.chainHighlightKey === receipt.highlightId &&
    words.articleId === receipt.articleId &&
    words.authorId === receipt.authorId &&
    words.highlightText.trim()
    ? { on: 'words', words }
    : { on: 'unknown', words: null }
}

/** At most this many payouts are looked at for one page of tips. */
const CLAIMS_READ = 50

/**
 * Finds the payout that took a tip: the first one of its address, in its
 * token, after the event it arrived with. A payout takes everything that has
 * arrived for its address, whoever holds it then. So the first one counts and
 * not the newest: the address can have gone to another account in between.
 *
 * Null when there is none, undefined when `CLAIMS_READ` ended the search.
 * Asked oldest first, one read answers for every tip up to the next payout.
 * (Pocket's two totals use the average price of what was paid out, so between
 * two payouts at two prices these sums can differ from them by that
 * difference in cents; the token amounts do not.)
 */
function payoutFinder(ctx: QueryCtx) {
  const found: {
    key: string
    from: string
    claim: Doc<'tabClaims'> | null
  }[] = []
  let left = CLAIMS_READ
  return async (
    receipt: Doc<'tabReceipts'>,
    token: string
  ): Promise<Doc<'tabClaims'> | null | undefined> => {
    const { network, chainEpoch, writerAddress } = receipt
    // Of a part paid tip no event is kept, and an old one can lack it: then
    // any payout at all is the answer.
    const from = receipt.settledEventId ?? ''
    const key = `${writerAddress} ${token}`
    const known = found.find(
      (each) =>
        each.key === key &&
        each.from <= from &&
        (!each.claim || from < each.claim.eventId)
    )
    if (known) return known.claim
    // An event id begins with its ledger, in the high 32 bits.
    const ledger = from ? Number(BigInt(from.split('-')[0]!) >> BigInt(32)) : 0
    let claim: Doc<'tabClaims'> | null = null
    for await (const next of ctx.db
      .query('tabClaims')
      .withIndex('by_epoch_recipient_ledger', (q) =>
        q
          .eq('chainEpoch', chainEpoch)
          .eq('recipient', writerAddress)
          .gte('ledger', ledger)
      )) {
      // Two payouts in one ledger: the earlier event is the first one.
      if (claim && next.ledger > claim.ledger) break
      if (left-- <= 0) return undefined
      if (
        next.eventId > from &&
        next.network === network &&
        next.token === token &&
        BigInt(next.amount) > BigInt(0) &&
        (!claim || next.eventId < claim.eventId)
      )
        claim = next
    }
    found.push({ key, from, claim })
    return claim
  }
}

/**
 * The signed-in writer's own balance tips with the words they were given
 * for, newest first: all articles, or one of them. Only while the writer has
 * the list open, one page on each press.
 *
 * Each entry is the one `mine` gives the writer for the same tip, except
 * `article.authorUsername`, which is always null: no article is read here.
 * A tip that failed with nothing paid is left out of its page; it earned
 * nothing. Tips paid straight from a wallet are in `mineDirect`.
 *
 * At most four documents a tip (the receipt, its tip, the count that names
 * its sentences, and the pair's voucher for a tip on hold or part paid),
 * three more reads for one paid within the hour. Of payouts, `CLAIMS_READ`
 * and one more for each time they are searched.
 */
export const tippedWords = query({
  args: {
    articleId: v.union(v.id('articles'), v.null()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(tippedWordsValidator),
  handler: async (ctx, args) => {
    const page: TippedWordsEntry[] = []
    const me = await caller(ctx)
    if (!me) return { page, isDone: true, continueCursor: '' }
    const { chainEpoch, tokenContractId: ownToken } = me.chain
    const { articleId } = args
    const opts = {
      ...args.paginationOpts,
      numItems: Math.min(Math.max(1, args.paginationOpts.numItems), 50),
    }
    const receipts = ctx.db.query('tabReceipts')
    const result = await (
      articleId
        ? receipts.withIndex('by_epoch_article_accepted', (q) =>
            q.eq('chainEpoch', chainEpoch).eq('articleId', articleId)
          )
        : receipts.withIndex('by_author_accepted', (q) =>
            q.eq('authorId', me.userId)
          )
    )
      .order('desc')
      .paginate(opts)
    // Told apart here and not by a filter, which would read on through every
    // receipt it leaves out: a page reads no more than it was asked for.
    const own = result.page.filter(
      (r) => r.authorId === me.userId && r.chainEpoch === chainEpoch
    )
    // Another writer's article: the answer is the same with tips and without.
    if (articleId && !own.length)
      return { page, isDone: true, continueCursor: '' }
    // Test periods follow one another: with the first tip of an earlier one,
    // this one's are all told.
    const isDone =
      result.isDone || (!articleId && own.length < result.page.length)

    const payoutOf = payoutFinder(ctx)
    const verifiedAt = me.user.stellarAddressVerifiedAt ?? Infinity
    const paidOut = async (
      receipt: Doc<'tabReceipts'>,
      token: string | undefined
    ): Promise<boolean | null> => {
      const claim = token ? await payoutOf(receipt, token) : undefined
      if (claim === undefined) return null
      if (claim)
        return receipt.settledEventId && claim.userId === me.userId
          ? true
          : null
      // A payout is recorded for the account that holds the address, and not
      // at all while none does. So that there was none is known only where
      // this writer has held it since before the tip.
      return receipt.writerAddress === me.address &&
        verifiedAt <= receipt.acceptedAt
        ? false
        : null
    }

    // Oldest first, for `payoutFinder`.
    for (const receipt of own.reverse()) {
      const row = await tipRowOf(ctx, receipt)
      const settled = receipt.status === 'SETTLED'
      const waiting = settled && waitingForIndex(row)
      const indexed = waiting ? await indexedPair(ctx, receipt, row) : null
      // An accepted tip has no part paid and a settled one is paid whole. The
      // pair's voucher lists every tip in it, so it is read for others only.
      const pair =
        receipt.status === 'ACCEPTED' || (settled && (!waiting || indexed))
          ? indexed
          : await tabVoucher(
              ctx,
              receipt.tabAccountId,
              receipt.keyId,
              receipt.writerAddress
            )
      const paid = paidPartOf(
        receipt,
        settled && !waiting
          ? BigInt(receipt.cumulativeAfter)
          : BigInt(pair?.paidOnChain ?? '0')
      )
      const token = pair?.tokenContractId ?? row?.tokenContractId
      const entry = entryFrom({
        receipt,
        role: 'writer',
        row,
        cents: await receiptCents(ctx, receipt),
        indexed,
        paid,
        token: tokenCodeOf(receipt.network, token, ownToken),
        author: null,
      })
      const arrived = paid.gross > BigInt(0)
      if (
        entry.state === 'not-paid' &&
        entry.notPaidReason !== 'shortfall' &&
        !arrived
      )
        continue
      const { on, words } = tippedOn(receipt, row)
      const counted =
        words &&
        (await ctx.db
          .query('tipCountEntries')
          .withIndex('by_source_row', (q) =>
            q.eq('source', 'highlightTips').eq('rowId', words._id)
          )
          .first())
      // Field by field: one added to the shared entry later stays out.
      page.push({
        id: receipt._id,
        requestId: null,
        role: 'writer',
        counterparty: { name: 'A reader', username: null },
        article: {
          id: receipt.articleId,
          ...(row && row.articleId !== receipt.articleId
            ? { title: 'Article', slug: '' }
            : { title: entry.article.title, slug: entry.article.slug }),
          authorUsername: null,
        },
        passage: words && entry.passage,
        ...(words && entry.passageWhole !== undefined
          ? { passageWhole: entry.passageWhole }
          : {}),
        amountCents: entry.amountCents,
        netCents: entry.netCents,
        paidCents: entry.paidCents,
        paidNetCents: entry.paidNetCents,
        feeCents: entry.feeCents,
        unpaidCents: entry.unpaidCents,
        unpaidNetCents: entry.unpaidNetCents,
        state: entry.state,
        notPaidReason: entry.notPaidReason,
        at: entry.at,
        txHash: null,
        baseUnits: entry.baseUnits,
        on,
        line: words
          ? (counted?.passageId ?? `highlight:${words.highlightId}`)
          : null,
        start: words ? words.startOffset : null,
        paidNetUnits: paid.net.toString(),
        out:
          arrived && entry.state !== 'accepted'
            ? await paidOut(receipt, token)
            : false,
      })
    }
    return { ...result, isDone, page: page.reverse() }
  },
})

/** Where the words of one tip stand in the article now. */
const wordsNowValidator = v.union(
  /** `href` opens the article at the words. `after`: the few words before
   * them, to tell the place from another with the same words. */
  v.object({
    at: v.literal('here'),
    href: v.string(),
    after: v.union(v.string(), v.null()),
  }),
  /** `href` opens the article at its top. `whole`: the tip was on the whole
   * article. `unknown`: the text is too large to look for words in, or which
   * words they were is not known. */
  v.object({
    at: v.union(
      v.literal('twice'),
      v.literal('changed'),
      v.literal('gone'),
      v.literal('whole'),
      v.literal('unknown')
    ),
    href: v.string(),
  }),
  v.object({ at: v.literal('unpublished') })
)
export type WordsNowAnswer = Infer<typeof wordsNowValidator>

/**
 * A published text is locked (`isArticleLocked`), so the text of now is the
 * one of `publishedAt`, and a tip begun after it was given on this text. Not
 * a tip begun this soon after: the two written at the same moment keep no
 * order. `updatedAt` cannot say it: a collectible or the permanent copy moves
 * it too. (The receipt's own `contentHash` is the registered text, which can
 * be older than the one the reader saw.)
 */
const PUBLISH_SETTLES_MS = 10_000

/**
 * Where the words of one tip stand now, for the writer who received it. Read
 * for the one line they open: it reads the article. Null, and nothing else,
 * for any other question: another writer's tip, one of an earlier epoch, an
 * id that is no receipt's, and signed out.
 */
export const wordsNow = query({
  args: { receiptId: v.string() },
  returns: v.union(wordsNowValidator, v.null()),
  handler: async (ctx, args): Promise<WordsNowAnswer | null> => {
    const me = await caller(ctx)
    const id = ctx.db.normalizeId('tabReceipts', args.receiptId)
    const receipt = me && id ? await ctx.db.get(id) : null
    if (
      !me ||
      !receipt ||
      receipt.authorId !== me.userId ||
      receipt.chainEpoch !== me.chain.chainEpoch
    )
      return null
    const article = await getPublishedArticle(ctx, receipt.articleId)
    const name = me.user.username.trim()
    const slug = article?.authorId === me.userId ? article.slug.trim() : ''
    const href =
      name && slug
        ? `/${encodeURIComponent(name)}/${encodeURIComponent(slug)}`
        : null
    if (!article || !href) return { at: 'unpublished' }
    const row = await tipRowOf(ctx, receipt)
    const { on, words } = tippedOn(receipt, row)
    if (!words) return { at: on === 'article' ? 'whole' : 'unknown', href }
    const text = readShareable(article.content)
    if (!text) return { at: 'unknown', href }
    const counted = await ctx.db
      .query('tipCountEntries')
      .withIndex('by_source_row', (q) =>
        q.eq('source', 'highlightTips').eq('rowId', words._id)
      )
      .first()
    const place = await placeOf(article._id, text, {
      text: words.highlightText,
      startOffset: words.startOffset,
      endOffset: words.endOffset,
      passageId: counted?.passageId ?? null,
      sameVersion:
        article.publishedAt !== undefined &&
        article.publishedAt < words.createdAt - PUBLISH_SETTLES_MS,
    })
    if (place.at !== 'here') return { at: place.at, href }
    const { startOffset, endOffset } = place
    const version = textVersion(text.canonical.text)
    return {
      at: 'here',
      href: `${href}#${wordsAnchor({ version, startOffset, endOffset })}`,
      after: wordsBefore(text.canonical, startOffset),
    }
  },
})

/**
 * A writer's credited share of a direct tip's net, as a list entry.
 *
 * Only the share is a figure of the ledger (`baseUnits.net`, and `netCents` as
 * it was credited). Core takes one fee from the whole tip and names no gross
 * and no fee for one writer. Where the tip was shared, `baseUnits.gross`,
 * `amountCents` and `feeCents` are worked out from the share: estimates of
 * this writer's part. The gross is rounded down, so those of one tip can add
 * up to less than the tip, by less than one base unit for each writer. Never
 * add them into a total, and never call them exact.
 */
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
 * (lib/payments/mergeWriterLists.ts). `WALLET_TIPS_ENABLED` refuses new
 * wallet tips; what a wallet paid stays listed, as the earnings count it.
 */
export const mineDirect = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const empty = { page: [], isDone: true, continueCursor: '' }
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
