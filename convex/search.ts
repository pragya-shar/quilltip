import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { query, type QueryCtx } from './_generated/server'
import { LIBRARY_TEXTS, pathOf } from '../lib/library/texts'
import { estimateArticleReadingMinutes } from '../lib/reading-time'
import { creditOf, libraryIsOpen, textsToOpen } from './lib/articleCredit'
import { atWord, sentenceSearch } from './lib/searchSentence'
import { isArticleListingReady } from './lib/articleListingReady'
import { getReadingRoomIndexState, token } from './lib/readingRoomIndex'
import { loadTestAccountIds, withoutWriters } from './lib/testAccounts'
import { firstSentence, openingOf } from './lib/todayOpening'

/** The most articles one search returns (and reads from the index). */
export const SEARCH_LIMIT = 20
/** The most writers one search returns. */
export const WRITER_LIMIT = 3
/** The most texts of the Quilltip Library one search returns. */
export const LIBRARY_LIMIT = 3
/** The most writer rows one search reads from each writer index. */
export const WRITER_SCAN = 24
/** The longest query text, in characters (the page sends no more). */
export const SEARCH_QUERY_MAX = 100
/** The most words a query keeps: the full-text index takes no more. */
export const SEARCH_TERMS_MAX = 16
/** The most characters looked at before anything else runs. */
const RAW_MAX = 400

const articleValidator = v.object({
  articleId: v.id('articles'),
  title: v.string(),
  href: v.string(),
  /** The matching sentence when the link names one, else the opening. */
  first: v.string(),
  writer: v.object({ name: v.string(), username: v.string() }),
  readMinutes: v.number(),
})

const writerValidator = v.object({
  name: v.string(),
  username: v.string(),
  href: v.string(),
})

const libraryValidator = v.object({
  title: v.string(),
  author: v.string(),
  href: v.string(),
})

/** The first `max` characters of `text`, counted as the page counts them
 * (code points), never half of one. */
function firstChars(text: string, max: number): string {
  return Array.from(text.slice(0, max * 2))
    .slice(0, max)
    .join('')
}

/** The query as it is searched: at most RAW_MAX characters looked at,
 * whitespace collapsed, at most SEARCH_QUERY_MAX characters (as the page
 * counts them) and SEARCH_TERMS_MAX words. */
export function searchQueryOf(raw: string): string {
  const text = firstChars(raw, RAW_MAX).replace(/\s+/g, ' ').trim()
  return firstChars(text, SEARCH_QUERY_MAX)
    .trim()
    .split(' ')
    .slice(0, SEARCH_TERMS_MAX)
    .join(' ')
}

/** Lower case with accents removed, so "cafe" matches "Café". */
function folded(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/**
 * Published articles matching a query, best match first: one read of the
 * full-text index over title, excerpt, body and tags (`search_listing`;
 * the last word matches as a prefix), at most SEARCH_LIMIT rows, plus one
 * writer read per row. A refused read (a query the index cannot take)
 * finds nothing. Articles of `hidden` writers take none of the places, nor,
 * while the Library is `open`, does a text Quilltip put up itself: its account
 * did not write it, whether that account is hidden or not. The read then goes
 * on past it, one row at a time.
 */
async function articlesFor(
  ctx: QueryCtx,
  q: string,
  hidden: ReadonlySet<Id<'users'>>,
  open: boolean
) {
  const rows: Doc<'articles'>[] = []
  try {
    const matching = withoutWriters(
      ctx.db
        .query('articles')
        .withSearchIndex('search_listing', (s) =>
          s.search('searchContent', q).eq('published', true)
        ),
      hidden
    )
    for await (const article of matching) {
      if (open && (await creditOf(ctx, article._id))) continue
      if (rows.push(article) === SEARCH_LIMIT) break
    }
  } catch {
    return []
  }
  const results = []
  const match = sentenceSearch(q)
  const terms = writerTerms(q)
  for (const article of rows) {
    if (!article.published || !article.slug.trim()) continue
    if (!isArticleListingReady(article)) continue
    const writer = await ctx.db.get(article.authorId)
    const username = writer?.username.trim()
    if (!writer || !username) continue
    // A bio often comes at the end. Readers looking for the writer
    // should start at the opening, even when their name is in the text.
    const identity = folded([writer.name ?? '', username].join(' '))
    const namesWriter =
      terms.length > 0 && terms.every((term) => atWord(identity, term))
    const found = namesWriter ? null : match(article)
    const opening = found ? null : openingOf(article.content)
    const first = opening?.paragraphs[0]
      ? firstSentence(opening.paragraphs[0])
      : (article.excerpt?.trim() ?? '')
    results.push({
      articleId: article._id,
      title: article.title.trim(),
      href: `/${encodeURIComponent(username)}/${encodeURIComponent(article.slug)}${found?.fragment ?? ''}`,
      first: found?.first ?? first,
      writer: { name: writer.name?.trim() || username, username },
      readMinutes:
        article.readTime ?? estimateArticleReadingMinutes(article.content),
    })
  }
  return results
}

function writerTerms(q: string) {
  return folded(q)
    .split(' ')
    .map((term) => term.replace(/^[@＠]+/, ''))
    .filter(Boolean)
}

/** How well a writer matches: 0 is best. Undefined when a word is missing.
 * Accents and case do not count. */
function writerRank(user: Doc<'users'>, terms: string[]) {
  const handle = folded(user.username)
  const name = folded(user.name ?? '')
  const text = `${name} ${handle}`
  if (!terms.every((term) => text.includes(term))) return undefined
  const whole = terms.join(' ')
  if (handle === whole || name === whole) return 0
  if (handle.startsWith(terms[0]!)) return 1
  if (name.split(' ').some((word) => word.startsWith(terms[0]!))) return 2
  return 3
}

/** Every 3-character piece of a word as the writer index stores it (the
 * word itself when shorter), at most SEARCH_TERMS_MAX. */
function piecesOf(word: string): string[] {
  const chars = word.split('')
  if (chars.length <= 3) return [token(chars)]
  const pieces = new Set<string>()
  for (let at = 0; at + 3 <= chars.length; at++)
    pieces.add(token(chars.slice(at, at + 3)))
  return [...pieces].slice(0, SEARCH_TERMS_MAX)
}

/** The most words of a query the writer index is searched by, one read
 * each, longest first. */
export const WRITER_WORDS_MAX = 3

/**
 * What the writer index is searched by: for each word of the query, longest
 * first (the earlier word on a tie), its 3-character pieces as typed and
 * without accents; at most WRITER_WORDS_MAX words and SEARCH_TERMS_MAX
 * pieces in all, each search under the index's term limit.
 */
export function writerSearchTermsOf(words: string[]): string[][] {
  const searches: string[][] = []
  let left = SEARCH_TERMS_MAX
  const order = words
    .map((word, at) => ({ word, at }))
    .sort((a, b) => b.word.length - a.word.length || a.at - b.at)
  for (const { word } of order) {
    if (searches.length === WRITER_WORDS_MAX || left === 0) break
    const pieces = [
      ...new Set([...piecesOf(word), ...piecesOf(folded(word))]),
    ].slice(0, left)
    left -= pieces.length
    searches.push(pieces)
  }
  return searches
}

/** A writer has an article the lists may show. */
async function publishes(ctx: QueryCtx, id: Id<'users'>, indexed: boolean) {
  if (indexed)
    // The writer index holds a row exactly while the writer has one.
    return !!(await ctx.db
      .query('readingRoomWriters')
      .withIndex('by_author', (r) => r.eq('authorId', id))
      .first())
  const rows = await ctx.db
    .query('articles')
    .withIndex('by_author_published', (r) =>
      r.eq('authorId', id).eq('published', true)
    )
    .take(3)
  return rows.some((row) => !!row.slug.trim() && isArticleListingReady(row))
}

/**
 * Writers with at least one article the lists may show, whose name or
 * handle has every word of the query (accents and case aside), best match
 * first, at most WRITER_LIMIT. Once the reading index is complete: one
 * read of the writer index (`readingRoomWriters.by_grams`, name and handle)
 * by every 3-character piece of the longest word, as typed and without
 * accents, at most WRITER_SCAN rows. Always: handles that start with the
 * longest word (`users.by_username_lower`), at most WRITER_SCAN, each
 * checked for a listable article. A leading "@" is ignored. Test accounts
 * (`hidden` holds their ids) are left out of both reads.
 */
async function writersFor(
  ctx: QueryCtx,
  q: string,
  indexed: boolean,
  hidden: ReadonlySet<Id<'users'>>
) {
  const terms = writerTerms(q)
  const raw = q
    .toLowerCase()
    .split(' ')
    .map((term) => term.replace(/^[@＠]+/, ''))
    .filter(Boolean)
  const longest = [...raw].sort((a, b) => b.length - a.length)[0]
  if (!longest || terms.length === 0) return []
  // A candidate from the writer index publishes by construction; one
  // found by handle is checked.
  const candidates = new Map<Id<'users'>, boolean>()
  if (indexed) {
    // One read per word, longest first, by its pieces as typed and without
    // accents (the index holds both), so a rare word finds its writer past
    // a common one. Known limit: a single word shared by more than
    // WRITER_SCAN writers can miss one; their handle still finds them.
    try {
      for (const pieces of writerSearchTermsOf(raw)) {
        const rows = await withoutWriters(
          ctx.db
            .query('readingRoomWriters')
            .withSearchIndex('by_grams', (s) =>
              s.search('grams', pieces.join(' '))
            ),
          hidden
        ).take(WRITER_SCAN)
        for (const row of rows) candidates.set(row.authorId, true)
      }
    } catch {
      // A search the index refuses: the handle rows below still answer.
    }
  }
  // Handles that start with the word, so an exact handle is always found,
  // also for a writer whose name is too long for the index. The rows are
  // read before the check for a listable article, so before the index is
  // complete, many handles with nothing published can take the 24 places.
  const byHandle = await ctx.db
    .query('users')
    .withIndex('by_username_lower', (r) =>
      r.gte('usernameLower', longest).lt('usernameLower', `${longest}\uffff`)
    )
    .filter((r) => r.neq(r.field('isTestAccount'), true))
    .take(WRITER_SCAN)
  for (const user of byHandle)
    if (!candidates.has(user._id)) candidates.set(user._id, false)
  const ranked: { rank: number; user: Doc<'users'> }[] = []
  for (const [id, listed] of candidates) {
    const user = await ctx.db.get(id)
    if (!user?.username.trim()) continue
    const rank = writerRank(user, terms)
    if (rank === undefined) continue
    if (!listed && !(await publishes(ctx, id, indexed))) continue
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

const libraryWords = (text: string) =>
  folded(text)
    .replace(/æ/g, 'ae')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
const LIBRARY_INDEX = LIBRARY_TEXTS.map((text) => ({
  words: libraryWords(`${text.title} ${text.author}`),
  text,
}))

/**
 * Texts of the Quilltip Library whose title and author hold every word of
 * the query, each from the start of a word, and that can be opened now. From
 * the list: with no match it reads nothing. The caller asks first whether the
 * Library is open. `articlesFor` leaves these texts out.
 */
async function libraryFor(ctx: QueryCtx, q: string) {
  const terms = libraryWords(q)
  if (terms.length === 0) return []
  const matching = LIBRARY_INDEX.filter(({ words }) =>
    terms.every((term) => words.some((word) => word.startsWith(term)))
  ).map(({ text }) => text)
  return (await textsToOpen(ctx, matching))
    .slice(0, LIBRARY_LIMIT)
    .map((text) => ({
      title: text.title,
      author: text.author,
      href: pathOf(text),
    }))
}

/**
 * One search over writers and articles, for the search page and for
 * results as a person types (`searchQueryOf` shapes the query; an empty
 * one reads nothing). `incomplete`: the reading index is still being
 * built, so writers are found by handle only and the page says Search is
 * not fully ready when it finds nothing. Test accounts and their articles
 * are never found.
 */
export const find = query({
  args: { q: v.string() },
  returns: v.object({
    writers: v.array(writerValidator),
    articles: v.array(articleValidator),
    /** Apart from the articles: nobody on Quilltip wrote these. Null while
     * the Library is not open: the page then names none. */
    library: v.union(v.array(libraryValidator), v.null()),
    incomplete: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const q = searchQueryOf(args.q)
    if (!q)
      return { writers: [], articles: [], library: null, incomplete: false }
    const indexed = (await getReadingRoomIndexState(ctx))?.complete === true
    const hidden = await loadTestAccountIds(ctx)
    const open = await libraryIsOpen(ctx)
    return {
      writers: await writersFor(ctx, q, indexed, hidden),
      articles: await articlesFor(
        ctx,
        q.replace(/(^|\s)[@＠]+/g, '$1'),
        hidden,
        open
      ),
      library: open ? await libraryFor(ctx, q) : null,
      incomplete: !indexed,
    }
  },
})
