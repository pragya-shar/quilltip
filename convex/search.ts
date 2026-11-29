import { v } from 'convex/values'
import { query } from './_generated/server'
import { estimateArticleReadingMinutes } from '../lib/reading-time'
import { isArticleListingReady } from './lib/articleListingReady'
import { firstSentence, openingOf } from './lib/todayOpening'

/** The most articles one search returns (and reads from the index). */
export const SEARCH_LIMIT = 20
/** The longest query text, in characters (the page sends no more). */
export const SEARCH_QUERY_MAX = 100

const resultValidator = v.object({
  articleId: v.id('articles'),
  title: v.string(),
  href: v.string(),
  /** The article's first sentence. */
  first: v.string(),
  writer: v.object({ name: v.string(), username: v.string() }),
  readMinutes: v.number(),
})

/**
 * Published articles matching a query, best match first: one read of the
 * full-text index over title, excerpt, body and tags (`search_listing`),
 * at most SEARCH_LIMIT rows, plus one writer read per row. Writers and
 * lines are not searched here yet.
 */
export const articles = query({
  args: { q: v.string() },
  returns: v.array(resultValidator),
  handler: async (ctx, args) => {
    const q = args.q.replace(/\s+/g, ' ').trim().slice(0, SEARCH_QUERY_MAX)
    if (!q) return []
    const rows = await ctx.db
      .query('articles')
      .withSearchIndex('search_listing', (s) =>
        s.search('searchContent', q).eq('published', true)
      )
      .take(SEARCH_LIMIT)
    const results = []
    for (const article of rows) {
      if (!article.published || !article.slug.trim()) continue
      if (!isArticleListingReady(article)) continue
      const writer = await ctx.db.get(article.authorId)
      const username = writer?.username.trim()
      if (!writer || !username) continue
      const opening = openingOf(article.content)
      const first = opening?.paragraphs[0]
        ? firstSentence(opening.paragraphs[0])
        : (article.excerpt?.trim() ?? '')
      results.push({
        articleId: article._id,
        title: article.title.trim(),
        href: `/${encodeURIComponent(username)}/${encodeURIComponent(article.slug)}`,
        first,
        writer: { name: writer.name?.trim() || username, username },
        readMinutes:
          article.readTime ?? estimateArticleReadingMinutes(article.content),
      })
    }
    return results
  },
})
