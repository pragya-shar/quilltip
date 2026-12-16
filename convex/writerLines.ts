/**
 * A writer's own tipped lines: every line of theirs that was tipped, with
 * its one figure and no floor. Private to the writer.
 *
 * The public reads (`convex/passages.ts`) show a line only from two
 * contributors. A writer whose line moved one reader should still learn
 * which line it was, so these reads show the writer every tipped line.
 *
 * - **Who:** the signed-in caller, for their own articles only, and only
 *   the lines whose tips paid them. Anyone else, signed in or not, gets
 *   nothing, and cannot tell an article that has no tipped line from one
 *   that is not theirs.
 * - **What:** a count with its label, the same one figure the public reads
 *   use (`readers` when every counted tip there is from a known signed-in
 *   reader, otherwise `tips`). No reader, no time, no amount, and no word on
 *   which lines the public also sees.
 * - **When it moves:** once a day. These reads read the writer's own copy
 *   (`writerLineSnapshots`), written by the daily run beside the public
 *   copies, so a count never changes at the moment of a tip.
 * - **Order:** by the count, high to low, then by passage id, which does
 *   not follow time. Lines with the same count in the same article come in
 *   reading order.
 * - **Current text only**, as for the public reads: a line shows only where
 *   its text is in the published article now, exactly once.
 * - **Bounded:** a fixed number of rows per read, whatever the caller asks
 *   for, and at most `MAX_ARTICLES_PER_READ` articles.
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { v } from 'convex/values'
import type { Id } from './_generated/dataModel'
import { query } from './_generated/server'
import { MAX_ARTICLE_LINES, articleReader, currentLine } from './passages'

/** Rows one `mine` page reads; each can read one article. */
export const MAX_OWN_LINES_PAGE = 8

/** The rows a page asks for: a whole number from 1 to the page limit. */
export function ownLinesPageSize(numItems: number): number {
  const whole = Math.floor(numItems)
  return whole >= 1 ? Math.min(MAX_OWN_LINES_PAGE, whole) : 1
}

const figuresValidator = {
  label: v.union(v.literal('tips'), v.literal('readers')),
  count: v.number(),
}

/**
 * Every tipped line of one of the caller's published articles, in reading
 * order, for the marks and line figures the writer sees on their own
 * article. Empty unless the caller is the article's author, and a line
 * shows only when its tips paid the caller.
 */
export const forArticle = query({
  args: { articleId: v.id('articles') },
  returns: v.object({
    lines: v.array(
      v.object({
        passageId: v.string(),
        startOffset: v.number(),
        endOffset: v.number(),
        ...figuresValidator,
      })
    ),
  }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return { lines: [] }
    const entry = await articleReader(ctx).get(args.articleId)
    if (!entry || entry.article.authorId !== userId) return { lines: [] }
    const rows = await ctx.db
      .query('writerLineSnapshots')
      .withIndex('by_article_count', (q) =>
        q.eq('articleId', args.articleId).gt('count', 0)
      )
      .order('desc')
      .take(MAX_ARTICLE_LINES)
    const lines = []
    for (const stats of rows) {
      // The copy belongs to the writer the tips paid, not to whoever holds
      // the article now.
      if (stats.authorId !== userId) continue
      const line = currentLine(stats, entry.text)
      if (!line) continue
      lines.push({
        passageId: stats.passageId,
        startOffset: line.startOffset,
        endOffset: line.endOffset,
        label: stats.label,
        count: stats.count,
      })
    }
    lines.sort((a, b) => a.startOffset - b.startOffset)
    return { lines }
  },
})

type OwnLine = {
  passageId: string
  articleId: Id<'articles'>
  text: string
  startOffset: number
  endOffset: number
  article: { title: string; slug: string; href: string }
  label: 'tips' | 'readers'
  count: number
}

/**
 * Lines with the same count: an article's lines together, in reading order;
 * articles in the order their first line came, which is passage id order.
 * Nothing here follows time.
 */
export function inReadingOrder<
  T extends { count: number; articleId: string; startOffset: number },
>(items: T[]): T[] {
  const out: T[] = []
  let from = 0
  while (from < items.length) {
    let to = from + 1
    while (to < items.length && items[to]!.count === items[from]!.count) to++
    const byArticle = new Map<string, T[]>()
    for (const item of items.slice(from, to)) {
      const group = byArticle.get(item.articleId)
      if (group) group.push(item)
      else byArticle.set(item.articleId, [item])
    }
    for (const group of byArticle.values()) {
      out.push(...group.sort((a, b) => a.startOffset - b.startOffset))
    }
    from = to
  }
  return out
}

/**
 * The caller's own tipped lines across their published articles, for the
 * writer's view of their page: the most tipped first. A page reads at most
 * `MAX_OWN_LINES_PAGE` rows and can hold fewer items than it read, because
 * lines not in their article's current text are left out. Signed out: an
 * empty, finished page.
 *
 * The row limit holds for every range a caller can name: a page whose range
 * holds more rows comes back cut, with the status and cursor a paging client
 * uses to split it in two.
 */
export const mine = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(
    v.object({
      passageId: v.string(),
      articleId: v.id('articles'),
      text: v.string(),
      startOffset: v.number(),
      endOffset: v.number(),
      article: v.object({
        title: v.string(),
        slug: v.string(),
        href: v.string(),
      }),
      ...figuresValidator,
    })
  ),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) {
      return { page: [] as OwnLine[], isDone: true, continueCursor: '' }
    }
    const opts = {
      ...args.paginationOpts,
      numItems: ownLinesPageSize(args.paginationOpts.numItems),
      // An end cursor names a range of any size, and a page a client keeps
      // open can grow: this caps the rows read whatever the range.
      maximumRowsRead: MAX_OWN_LINES_PAGE,
    }
    const page = await ctx.db
      .query('writerLineSnapshots')
      .withIndex('by_author_count', (q) =>
        q.eq('authorId', userId).gt('count', 0)
      )
      .order('desc')
      .paginate(opts)
    const articles = articleReader(ctx)
    const items: OwnLine[] = []
    for (const stats of page.page) {
      const entry = await articles.get(stats.articleId)
      // The article must be the caller's now, not only when it was tipped.
      if (!entry || entry.article.authorId !== userId) continue
      const line = currentLine(stats, entry.text)
      if (!line) continue
      const author = await ctx.db.get(entry.article.authorId)
      const username = author?.username ?? entry.article.authorUsername
      items.push({
        passageId: stats.passageId,
        articleId: stats.articleId,
        ...line,
        article: {
          title: entry.article.title,
          slug: entry.article.slug,
          href: `/${username}/${entry.article.slug}`,
        },
        label: stats.label,
        count: stats.count,
      })
    }
    return { ...page, page: inReadingOrder(items) }
  },
})
