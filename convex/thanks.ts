/**
 * A writer's one-tap thanks for a tip, and the writer's notice of tips not
 * yet thanked.
 *
 * - `say`: the receipt's writer thanks it, once, for ever.
 * - `forReceipts`: whether receipts were thanked, answered per receipt only
 *   to its writer or to the reader who owns it.
 * - `pending`: for the signed-in writer, the newest tips not yet thanked.
 * - `received`: for the signed-in reader, the newest thanks for their tips
 *   whose article is public now.
 *
 * Both sides stay anonymous: the writer still sees "A reader", and no read
 * here returns a reader's id, handle, name or a tip amount. Nothing here
 * moves money or writes a count table; `say` writes one `tipThanks` row.
 * They read only `CHAIN_EPOCH` of the chain settings (`currentChainEpoch`),
 * so a bad contract setting elsewhere does not stop them.
 */
import { ConvexError, v } from 'convex/values'
import { getAuthUserId } from '@convex-dev/auth/server'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query, type QueryCtx } from './_generated/server'
import { creditOf } from './lib/articleCredit'
import { currentChainEpoch } from './lib/chain/env'
import { CREDITED_PAYEE, creditsOnce } from './lib/creditedPayee'
import { passagePreview, tipRowOf } from './lib/moneyViews'
import {
  publishedArticleHref,
  receiptCounted,
  receiptReader,
  writerDisplayName,
} from './lib/receiptParties'

/** At most this many receipts in one `forReceipts` call. */
export const THANKS_READ_LIMIT = 50
/** `pending` looks at the writer's newest this many receipts. */
export const PENDING_SCAN = 20
/** `received` looks at the reader's newest this many thanks. */
export const RECEIVED_SCAN = 10

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

async function thanksOf(ctx: QueryCtx, receiptId: Id<'tabReceipts'>) {
  return ctx.db
    .query('tipThanks')
    .withIndex('by_receipt', (q) => q.eq('receiptId', receiptId))
    .first()
}

/**
 * The receipt's writer thanks the tip. Only for a receipt of the current
 * epoch whose tip counts now, also on a repeat. A second call returns the
 * first thanks and writes nothing.
 */
export const say = mutation({
  args: { receiptId: v.id('tabReceipts') },
  returns: v.object({ thankedAt: v.number() }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) refuse('NOT_SIGNED_IN', 'Sign in to say thanks.')
    const receipt = await ctx.db.get(args.receiptId)
    // Another person's receipt reads as one that does not exist.
    if (!receipt || receipt.authorId !== userId)
      refuse('THANKS_NOT_ALLOWED', 'Only the writer of this tip can thank it.')
    if (receipt.chainEpoch !== currentChainEpoch())
      refuse('THANKS_NOT_CURRENT', 'This tip is from an earlier test period.')
    if (!(await receiptCounted(ctx, receipt)))
      refuse('THANKS_NOT_COUNTED', 'This tip did not go through.')
    const existing = await thanksOf(ctx, receipt._id)
    if (existing) return { thankedAt: existing.createdAt }
    const readerUserId = await receiptReader(ctx, receipt)
    if (!readerUserId)
      refuse('THANKS_NOT_COUNTED', 'This tip has no reader account.')
    const createdAt = Date.now()
    await ctx.db.insert('tipThanks', {
      receiptId: receipt._id,
      authorId: userId,
      readerUserId,
      createdAt,
    })
    return { thankedAt: createdAt }
  },
})

const thanksAnswerValidator = v.object({
  receiptId: v.id('tabReceipts'),
  /** Whose question this answers: the receipt's writer or its reader. */
  role: v.union(v.literal('writer'), v.literal('reader')),
  thanked: v.boolean(),
  /**
   * For the reader, once thanked: the writer's public name (their name,
   * else their username), or Quilltip for a text it put up itself. The web
   * shows its first word. Null otherwise.
   */
  writerName: v.union(v.string(), v.null()),
  /** For the reader, once thanked: when it was said, as `received` gives
   * it, so a thanks seen in Balance is over on Today too. Null otherwise. */
  thankedAt: v.union(v.number(), v.null()),
})

/**
 * Whether each receipt was thanked. Each id is answered only when the
 * caller is the receipt's writer or owns its account; other ids, and ids
 * that are not receipts, are left out. At most THANKS_READ_LIMIT ids.
 *
 * A thanks shows only while the tip counts now, by the rule `say` and
 * `pending` use. A tip that no longer counts reads as not thanked; its row
 * is kept, so the thanks shows again if the tip counts again.
 */
export const forReceipts = query({
  args: { receiptIds: v.array(v.string()) },
  returns: v.array(thanksAnswerValidator),
  handler: async (ctx, args) => {
    if (args.receiptIds.length > THANKS_READ_LIMIT)
      refuse('TOO_MANY_RECEIPTS', `At most ${THANKS_READ_LIMIT} receipts.`)
    const userId = await getAuthUserId(ctx)
    if (!userId) return []
    const answers: (typeof thanksAnswerValidator)['type'][] = []
    const seen = new Set<string>()
    const credits = creditsOnce(ctx)
    for (const raw of args.receiptIds) {
      const receiptId = ctx.db.normalizeId('tabReceipts', raw)
      if (!receiptId || seen.has(receiptId)) continue
      seen.add(receiptId)
      const receipt = await ctx.db.get(receiptId)
      if (!receipt) continue
      const role =
        (await receiptReader(ctx, receipt)) === userId
          ? ('reader' as const)
          : receipt.authorId === userId
            ? ('writer' as const)
            : null
      if (!role) continue
      const said = await thanksOf(ctx, receiptId)
      const thanked = !!said && (await receiptCounted(ctx, receipt))
      let writerName: string | null = null
      let thankedAt: number | null = null
      if (thanked && role === 'reader') {
        const writer = await ctx.db.get(receipt.authorId)
        writerName = (await credits(receipt.articleId))
          ? CREDITED_PAYEE
          : writer
            ? writerDisplayName(writer)
            : null
        thankedAt = said.createdAt
      }
      answers.push({ receiptId, role, thanked, writerName, thankedAt })
    }
    return answers
  },
})

/**
 * The writer's notice: among their newest PENDING_SCAN receipts, those of
 * the current epoch whose tip counts and that are not thanked. Returns how
 * many, when the newest of them was accepted, its article and the words it
 * was for (none for a tip on the whole article), as Balance shows them; null
 * when there are none or the caller is signed out. When the writer last looked
 * is kept on their device, not here.
 */
export const pending = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      count: v.number(),
      newestAt: v.number(),
      article: v.object({
        title: v.string(),
        /** The article's public link; null while it is not published. */
        href: v.union(v.string(), v.null()),
      }),
      passage: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const epoch = currentChainEpoch()
    const receipts = await ctx.db
      .query('tabReceipts')
      .withIndex('by_author_accepted', (q) => q.eq('authorId', userId))
      .order('desc')
      .take(PENDING_SCAN)
    let count = 0
    let newest: Doc<'tabReceipts'> | null = null
    for (const receipt of receipts) {
      if (receipt.chainEpoch !== epoch) continue
      if (!(await receiptCounted(ctx, receipt))) continue
      if (await thanksOf(ctx, receipt._id)) continue
      count += 1
      newest ??= receipt
    }
    if (!newest) return null
    const article = await ctx.db.get(newest.articleId)
    const writer = await ctx.db.get(userId)
    return {
      count,
      newestAt: newest.acceptedAt,
      article: {
        title: article?.title.trim() || 'Article',
        href: publishedArticleHref(article, writer),
      },
      passage: passagePreview(await tipRowOf(ctx, newest)),
    }
  },
})

/**
 * The reader's notice: among the newest RECEIVED_SCAN thanks for their tips,
 * the newest whose receipt is of the current epoch, whose tip counts now (by
 * the rule `forReceipts` and `pending` use) and whose article has a public
 * link now. Returns when it was said, the reader's own receipt it was said
 * for (`activity.sent` answers it), its writer's public name and its article;
 * null when there is none or the caller is signed out. When the reader last
 * looked is kept on their device, not here. No amount and no count.
 */
export const received = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      newestAt: v.number(),
      receiptId: v.id('tabReceipts'),
      /** The writer's public name (their name, else their username), or
       * Quilltip for a text it put up itself. The web shows its first
       * word. */
      writerName: v.string(),
      article: v.object({ title: v.string(), href: v.string() }),
    })
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const epoch = currentChainEpoch()
    const thanks = await ctx.db
      .query('tipThanks')
      .withIndex('by_reader_created', (q) => q.eq('readerUserId', userId))
      .order('desc')
      .take(RECEIVED_SCAN)
    for (const row of thanks) {
      const receipt = await ctx.db.get(row.receiptId)
      if (!receipt || receipt.chainEpoch !== epoch) continue
      if (!(await receiptCounted(ctx, receipt))) continue
      const article = await ctx.db.get(receipt.articleId)
      const writer = await ctx.db.get(receipt.authorId)
      // An article that is unpublished or gone: the next thanks may link.
      const href = publishedArticleHref(article, writer)
      if (!article || !writer || !href) continue
      return {
        newestAt: row.createdAt,
        receiptId: receipt._id,
        writerName: (await creditOf(ctx, article._id))
          ? CREDITED_PAYEE
          : writerDisplayName(writer),
        article: { title: article.title.trim() || 'Article', href },
      }
    }
    return null
  },
})
