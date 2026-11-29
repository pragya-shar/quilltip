import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { query, type QueryCtx } from './_generated/server'
import { estimateArticleReadingMinutes } from '../lib/reading-time'
import { isArticleListingReady } from './lib/articleListingReady'
import { getReadingRoomIndexState, token } from './lib/readingRoomIndex'
import { firstSentence, openingOf } from './lib/todayOpening'

/** The most articles one search returns (and reads from the index). */
export const SEARCH_LIMIT = 20
/** The most writers one search returns. */
export const WRITER_LIMIT = 3
/** The most writer rows one search reads from each writer index. */
export const WRITER_SCAN = 24
/** The longest query text, in characters (the page sends no more). */
export const SEARCH_QUERY_MAX = 100

const articleValidator = v.object({
  articleId: v.id('articles'),
  title: v.string(),
  href: v.string(),
  /** The article's first sentence. */
  first: v.string(),
  writer: v.object({ name: v.string(), username: v.string() }),
  readMinutes: v.number(),
})

const writerValidator = v.object({
  name: v.string(),
  username: v.string(),
  href: v.string(),
})

function normalized(raw: string) {
  return raw.replace(/\s+/g, ' ').trim().slice(0, SEARCH_QUERY_MAX)
}

/**
 * Published articles matching a query, best match first: one read of the
 * full-text index over title, excerpt, body and tags (`search_listing`;
 * the last word matches as a prefix), at most SEARCH_LIMIT rows, plus one
 * writer read per row.
 */
async function articlesFor(ctx: QueryCtx, q: string) {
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
}

/** How well a writer matches: 0 is best. Undefined when a word is missing. */
function writerRank(user: Doc<'users'>, terms: string[]) {
  const handle = user.username.toLowerCase()
  const name = (user.name ?? '').toLowerCase()
  const text = `${name} ${handle}`
  if (!terms.every((term) => text.includes(term))) return undefined
  const whole = terms.join(' ')
  if (handle === whole || name === whole) return 0
  if (handle.startsWith(terms[0]!)) return 1
  if (name.split(' ').some((word) => word.startsWith(terms[0]!))) return 2
  return 3
}

/**
 * Writers with at least one published article whose name or handle has
 * every word of the query, best match first, at most WRITER_LIMIT. Two
 * bounded reads of at most WRITER_SCAN rows each: handles that start with
 * the longest word (`users.by_username_lower`), then, once the reading
 * index is complete, the writer index by a fragment of that word
 * (`readingRoomWriters.by_grams`, name and handle), which finds a word
 * inside a name. Each candidate costs one user read and, from the handle
 * read, one article index read.
 */
async function writersFor(ctx: QueryCtx, q: string) {
  const terms = q.toLowerCase().split(' ').filter(Boolean)
  const longest = [...terms].sort((a, b) => b.length - a.length)[0]
  if (!longest) return []
  const candidates = new Map<Id<'users'>, boolean>()
  const byHandle = await ctx.db
    .query('users')
    .withIndex('by_username_lower', (r) =>
      r.gte('usernameLower', longest).lt('usernameLower', `${longest}￿`)
    )
    .take(WRITER_SCAN)
  for (const user of byHandle) candidates.set(user._id, false)
  if ((await getReadingRoomIndexState(ctx))?.complete) {
    const needle = token(longest.slice(0, 3).split(''))
    const byGrams = await ctx.db
      .query('readingRoomWriters')
      .withSearchIndex('by_grams', (s) => s.search('grams', needle))
      .take(WRITER_SCAN)
    // A writer index row exists only while its writer has a published
    // article, so these need no article read.
    for (const row of byGrams) candidates.set(row.authorId, true)
  }
  const ranked: { rank: number; user: Doc<'users'> }[] = []
  for (const [id, publishes] of candidates) {
    const user = await ctx.db.get(id)
    const username = user?.username.trim()
    if (!user || !username) continue
    const rank = writerRank(user, terms)
    if (rank === undefined) continue
    if (!publishes) {
      const published = await ctx.db
        .query('articles')
        .withIndex('by_author_published', (r) =>
          r.eq('authorId', id).eq('published', true)
        )
        .first()
      if (!published) continue
    }
    ranked.push({ rank, user })
  }
  ranked.sort(
    (a, b) => a.rank - b.rank || a.user.username.localeCompare(b.user.username)
  )
  return ranked.slice(0, WRITER_LIMIT).map(({ user }) => {
    const username = user.username.trim()
    return {
      name: user.name?.trim() || username,
      username,
      href: `/${encodeURIComponent(username)}`,
    }
  })
}

/**
 * One search over writers and articles, for the search page and for
 * results as a person types. The query is cut to SEARCH_QUERY_MAX
 * characters with whitespace collapsed; an empty query reads nothing.
 */
export const find = query({
  args: { q: v.string() },
  returns: v.object({
    writers: v.array(writerValidator),
    articles: v.array(articleValidator),
  }),
  handler: async (ctx, args) => {
    const q = normalized(args.q)
    if (!q) return { writers: [], articles: [] }
    return {
      writers: await writersFor(ctx, q),
      articles: await articlesFor(ctx, q),
    }
  },
})
