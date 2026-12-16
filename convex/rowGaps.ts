/**
 * What an operator reads after a deploy, before the reader loop's screens go
 * out (internal, read only): how many stored rows the loop's reads would
 * miss because they are older than the tables those reads use.
 *
 *   npx convex run rowGaps:read '{}'
 *   npx convex run rowGaps:read '{"from": <the last answer>}'   until `done`
 *
 * Each call reads one small page and answers with the running totals, so the
 * last answer holds the totals of the whole pass. The answer has counts, a
 * section name and the database's own page cursor only: no id, name, handle,
 * amount or title. Rows written during the pass may or may not be counted.
 *
 * What brings a total back to 0:
 * - `publishedWithoutDeskRow`, `publishedDeskRowDiffers`, and a title in
 *   `deskRowsOverBound`: `write.backfillDeskRows`. A slug in it is the
 *   article's own address, which no backfill changes.
 * - `countingReceiptsNotCounted`: `counts.backfill`.
 * - `receiptsNotReachable`: no backfill.
 * A backfill that finished before runs again only with `restart`.
 */
import { v, type Infer } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { internalQuery, type QueryCtx } from './_generated/server'
import { ARTICLE_SLUG_MAX_LENGTH } from './lib/articleSlug'
import { FULL_TAB_STATUSES, paidPartCents } from './lib/counts/sync'
import {
  receiptCounted,
  receiptOfRequest,
  receiptReader,
} from './lib/receiptParties'
import type { TipRow } from './lib/tipReads'
import { deskRowMatches } from './lib/write/deskRow'
import { TITLE_MAX_LENGTH } from './lib/write/document'

/**
 * Rows one call pages. A function may read 16 MiB and a document is at most
 * 1 MiB, so a call reads at most about half of that:
 * - `articles`: 4 articles and the desk row of each, 4 × 2 MiB = 8 MiB (a
 *   desk row from before its title was cut can be as large as its article);
 * - `deskRows`: 4 desk rows, 4 MiB;
 * - `receipts`: 4 receipts, and for each its tip row, read once for the count
 *   rule and once more by the request lookup, 4 × 2 MiB = 8 MiB; plus, for
 *   each, the receipt again, its account, its pair's voucher (at most 256
 *   leaf hashes) and its count entry, which only the backend writes and
 *   which are a few KiB.
 */
export const GAP_PAGE = 4

const answerValidator = v.object({
  /** True on the last answer: `totals` then covers every row. */
  done: v.boolean(),
  section: v.union(
    v.literal('articles'),
    v.literal('deskRows'),
    v.literal('receipts')
  ),
  cursor: v.union(v.string(), v.null()),
  /** Rows paged so far: published articles, desk rows and receipts. */
  rows: v.object({
    articles: v.number(),
    deskRows: v.number(),
    receipts: v.number(),
  }),
  totals: v.object({
    /** Published articles with no desk row. */
    publishedWithoutDeskRow: v.number(),
    /** Published articles whose desk row differs from the article. */
    publishedDeskRowDiffers: v.number(),
    /** Desk rows, drafts included, with a title or a slug over its bound. */
    deskRowsOverBound: v.number(),
    /** Receipts the count rule counts that have no live count entry. */
    countingReceiptsNotCounted: v.number(),
    /** Accepted receipts whose own reader `supporters.mine` cannot answer
     * because their tip's request id does not lead to them. */
    receiptsNotReachable: v.number(),
  }),
})
type Answer = Infer<typeof answerValidator>

const START: Answer = {
  done: false,
  section: 'articles',
  cursor: null,
  rows: { articles: 0, deskRows: 0, receipts: 0 },
  totals: {
    publishedWithoutDeskRow: 0,
    publishedDeskRowDiffers: 0,
    deskRowsOverBound: 0,
    countingReceiptsNotCounted: 0,
    receiptsNotReachable: 0,
  },
}

const NEXT = {
  articles: 'deskRows',
  deskRows: 'receipts',
  receipts: null,
} as const

/**
 * Whether the receipt's state counts, by the rule of the counts sync
 * (`convex/lib/counts/sync.ts`): in full while accepted or settled, else
 * once its pair paid some of it on chain.
 */
async function stateCounts(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>
): Promise<boolean> {
  if (FULL_TAB_STATUSES.has(receipt.status)) return true
  const pair = await ctx.db
    .query('tabVouchers')
    .withIndex('by_pair', (q) =>
      q
        .eq('tabAccountId', receipt.tabAccountId)
        .eq('keyId', receipt.keyId)
        .eq('writerAddress', receipt.writerAddress)
    )
    .first()
  const paid = paidPartCents(receipt, BigInt(pair?.paidOnChain ?? '0'), 0)
  return paid.gross > BigInt(0)
}

/**
 * Whether the counts sync reads this receipt for the tip row: the row is a
 * balance tip that names the receipt, or names none and shares its client
 * reference. A row that does not is never counted, so a sync adds nothing.
 */
function rowLeadsTo(
  ctx: QueryCtx,
  row: TipRow | null,
  receipt: Doc<'tabReceipts'>
): boolean {
  if (row?.channel !== 'tab') return false
  const named = row.tabReceiptId
    ? ctx.db.normalizeId('tabReceipts', row.tabReceiptId)
    : null
  return named
    ? named === receipt._id
    : row.clientRef !== undefined && row.clientRef === receipt.clientRef
}

/**
 * Whether the receipt's reader gets to it as `supporters.mine` does: by the
 * tip's request id, through either lookup, past both ownership checks.
 */
async function reachable(
  ctx: QueryCtx,
  row: TipRow | null,
  receipt: Doc<'tabReceipts'>
): Promise<boolean> {
  const requestId = row?.requestId ?? receipt.requestId
  if (!row || requestId === undefined) return false
  const found = await receiptOfRequest(ctx, requestId)
  return (
    found?._id === receipt._id &&
    (await receiptReader(ctx, receipt)) === row.tipperId
  )
}

export const read = internalQuery({
  args: { from: v.optional(answerValidator) },
  returns: answerValidator,
  handler: async (ctx, args): Promise<Answer> => {
    const from = args.from ?? START
    if (from.done) return from
    const { section } = from
    const rows = { ...from.rows }
    const totals = { ...from.totals }
    const opts = { numItems: GAP_PAGE, cursor: from.cursor }
    let isDone: boolean
    let continueCursor: string
    if (section === 'articles') {
      const page = await ctx.db
        .query('articles')
        .withIndex('by_published', (q) => q.eq('published', true))
        .paginate(opts)
      for (const article of page.page) {
        const row = await ctx.db
          .query('deskRows')
          .withIndex('by_article', (q) => q.eq('articleId', article._id))
          .first()
        if (!row) totals.publishedWithoutDeskRow++
        else if (!deskRowMatches(row, article)) totals.publishedDeskRowDiffers++
      }
      rows.articles += page.page.length
      ;({ isDone, continueCursor } = page)
    } else if (section === 'deskRows') {
      const page = await ctx.db.query('deskRows').paginate(opts)
      for (const row of page.page)
        if (
          row.title.length > TITLE_MAX_LENGTH ||
          row.slug.length > ARTICLE_SLUG_MAX_LENGTH
        )
          totals.deskRowsOverBound++
      rows.deskRows += page.page.length
      ;({ isDone, continueCursor } = page)
    } else {
      const page = await ctx.db.query('tabReceipts').paginate(opts)
      for (const receipt of page.page) {
        if (!(await stateCounts(ctx, receipt))) continue
        const row = await ctx.db.get(receipt.tipRowId)
        if (
          rowLeadsTo(ctx, row, receipt) &&
          !(await receiptCounted(ctx, receipt))
        )
          totals.countingReceiptsNotCounted++
        if (!(await reachable(ctx, row, receipt))) totals.receiptsNotReachable++
      }
      rows.receipts += page.page.length
      ;({ isDone, continueCursor } = page)
    }
    const next = isDone ? NEXT[section] : section
    return {
      done: next === null,
      section: next ?? section,
      cursor: isDone ? null : continueCursor,
      rows,
      totals,
    }
  },
})
