import { v } from 'convex/values'
import { getAuthUserId } from './lib/liveSession'
import { query, type QueryCtx } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { estimateArticleReadingMinutes } from '../lib/reading-time'
import { isArticleListingReady } from './lib/articleListingReady'
import { isLibraryText, libraryIsOpen } from './lib/articleCredit'
import { articleTipPayee } from './lib/articleTips'
import { readChainEnv } from './lib/chain/env'
import {
  CANDIDATE_PAGE,
  CANDIDATE_PAGES,
  SKIP_READ_LIMIT,
  MORE_LIMIT,
  MIN_WORDS_AFTER_OPENING,
  cleanExclude,
  countWords,
  compareForWindow,
  firstSentence,
  fallbackOpeningOf,
  minutesLeft,
  openingOf,
  readAnchor,
  shorterOpeningsOf,
  windowOf,
} from './lib/todayOpening'
import { readingForm } from './lib/readingForm'
import {
  loadTestAccountIds,
  placesOf,
  publishedAround,
  type Place,
} from './lib/testAccounts'

const authorValidator = v.object({ name: v.string(), username: v.string() })

const moreValidator = v.object({
  articleId: v.string(),
  title: v.string(),
  href: v.string(),
  /** The article's first sentence. */
  first: v.string(),
  author: authorValidator,
  readMinutes: v.number(),
})

const openingValidator = v.object({
  articleId: v.string(),
  title: v.string(),
  href: v.string(),
  author: authorValidator,
  publishedAt: v.number(),
  readMinutes: v.number(),
  paragraphs: v.array(v.string()),
  continues: v.boolean(),
  /** "Read more": the article at the first paragraph not shown, or the
   * article itself when the opening is the whole of it. */
  readMoreHref: v.string(),
  /** Minutes left after the shown paragraphs; 0 when they are the whole article. */
  minutesLeft: v.number(),
  /** The first words not shown, drawn faded under the opening; empty when
   * the article does not continue. */
  peek: v.string(),
  /** The shorter openings, one per SHORTER_WORDS budget, for a phone too
   * short for this one: the body's first `words` words, with their own
   * Read more, minutes left and faded line. */
  shorter: v.array(
    v.object({
      words: v.number(),
      /** The cut ends inside a sentence: "…" follows the last word. */
      ellipsis: v.boolean(),
      readMoreHref: v.string(),
      minutesLeft: v.number(),
      peek: v.string(),
    })
  ),
})

export const openingResultValidator = v.object({
  window: v.object({
    index: v.number(),
    startsAt: v.number(),
    endsAt: v.number(),
  }),
  opening: v.union(openingValidator, v.null()),
  more: v.array(moreValidator),
  /** The Quilltip Library is open: Today may lead to it. */
  library: v.boolean(),
  /** Of the articles in `exclude`, those Today leads nobody back to. Absent
   * when there is none. */
  notOffered: v.optional(v.array(v.string())),
})

type Candidate = {
  article: Doc<'articles'>
  opening: NonNullable<ReturnType<typeof openingOf>>
  /** The article's reading form (`readingForm`), the page's document. */
  form: NonNullable<ReturnType<typeof readingForm>>
  /** The fallback opening: Read more goes to the article's top. */
  top?: boolean
}

/**
 * One candidate per writer among the articles published in [from, before),
 * newest first, added to `byWriter`: their newest article that the reader
 * has not finished and that may open Today, else their newest unfinished
 * one, else their newest (a writer already there keeps their place unless
 * an older article outranks it). Pages are read until `wanted`
 * writers are found and `opener.found` holds (a candidate that may open
 * Today was seen), or `pages` pages were read; returns the pages read.
 * Both passes of a call share CANDIDATE_PAGES, so a call reads at most
 * CANDIDATE_PAGE × CANDIDATE_PAGES (200) article documents.
 *
 * A page after the first starts at the last page's oldest time, inclusive,
 * and skips what it already saw, so articles published in the same
 * millisecond are not lost. When a whole page shares one time and brings
 * nothing new, the next page starts just before that time, so the read
 * never stalls (articles of that millisecond beyond the page are passed).
 *
 * Articles of `hidden` writers take no place in a page. Those at `places` are
 * not even loaded (`publishedAround`).
 */
async function candidates(
  ctx: QueryCtx,
  range: { from: number | null; before: number },
  wanted: number,
  byWriter: Map<string, Candidate>,
  pages: number,
  fallback: { newest: Candidate | null },
  opener: { found: boolean; check: (c: Candidate) => Promise<boolean> },
  finished: ReadonlySet<string>,
  hidden: ReadonlySet<Id<'users'>>,
  places: readonly Place[]
): Promise<number> {
  // An older article of a writer takes their place when the held one is
  // finished and it is not, or when both are unfinished and only it may
  // open Today (tips on, enough left to read).
  const outranks = async (older: Candidate, held: Candidate) => {
    const heldDone = finished.has(held.article._id)
    if (finished.has(older.article._id)) return false
    if (heldDone) return true
    return !(await opener.check(held)) && (await opener.check(older))
  }
  const seen = new Set<string>()
  let bound = { time: range.before, inclusive: false }
  let read = 0
  while (read < pages) {
    const { time, inclusive } = bound
    read++
    const docs: Doc<'articles'>[] = []
    for await (const article of publishedAround(ctx, places, {
      from: range.from ?? undefined,
      before: time,
      inclusive,
    })) {
      if (hidden.has(article.authorId)) continue
      if (docs.push(article) === CANDIDATE_PAGE) break
    }
    let fresh = 0
    for (const article of docs) {
      if (seen.has(article._id)) continue
      seen.add(article._id)
      fresh++
      if (article.publishedAt === undefined || !article.published) continue
      if (!article.slug.trim() || !isArticleListingReady(article)) continue
      // Newest first: once a fallback is held, an older article of a writer
      // already in `byWriter` can serve only by outranking the held one. It
      // cannot when the held one is unfinished and may open Today
      // (`outranks`), so then it is not read further.
      const heldNow = byWriter.get(article.authorId)
      if (
        heldNow &&
        fallback.newest &&
        !finished.has(heldNow.article._id) &&
        (await opener.check(heldNow))
      )
        continue
      // The reading form: Read more's anchor names the page's own block and
      // sentence. Past the reading limits the page cannot show it.
      const form = readingForm(article.content)
      if (!form) continue
      const opening = openingOf(form)
      if (!opening) {
        // Not one the rule opens (one paragraph): the newest such article
        // opens Today only when nothing else can.
        const short = fallbackOpeningOf(form)
        if (
          short &&
          (!fallback.newest ||
            article.publishedAt > fallback.newest.article.publishedAt!)
        )
          fallback.newest = { article, opening: short, form }
        continue
      }
      const candidate = { article, opening, form }
      const held = byWriter.get(article.authorId)
      if (held && !(await outranks(candidate, held))) continue
      byWriter.set(article.authorId, candidate)
      if (!opener.found) opener.found = await opener.check(candidate)
    }
    if (docs.length < CANDIDATE_PAGE) break
    if (byWriter.size >= wanted && opener.found) break
    const oldest = docs[docs.length - 1]!.publishedAt
    if (oldest === undefined) break
    bound = { time: oldest, inclusive: fresh > 0 }
  }
  return read
}

/**
 * The article that opens Today, and a short list of what to read after it.
 * Public: returns only published articles, public fields, no notes, no
 * money. Deterministic for a given `at` and `exclude`, so the server render
 * and a reader with no script see the same page. The rule is in
 * convex/lib/todayOpening.ts.
 *
 * `at` is the moment (ms) the caller renders for. `exclude` lists article
 * ids the reader opened or finished (from their browser's cookies). Such an
 * article opens Today only when no other candidate is left, and it is not
 * listed in More to read.
 *
 * The opening: among the articles not excluded, the first in the hour's
 * order that a reader can tip and read on in (tips on, a writer who can
 * receive, at least MIN_WORDS_AFTER_OPENING words after the opening), else
 * the newest of them; only when every candidate is excluded, the first
 * excluded one that qualifies, else the newest. The read goes on, within
 * CANDIDATE_PAGES (at most 200 articles), until a candidate not excluded
 * qualifies.
 *
 * Test accounts' articles are never on Today, for any reader. The browser
 * keeps the reader's own places ("Your place"), so the answer names those of
 * `exclude` that stand under such an account (`notOffered`), a Library text
 * aside. They are found among `places`, so of one account the 20 newest.
 */
export const opening = query({
  args: {
    at: v.number(),
    exclude: v.optional(v.array(v.string())),
  },
  returns: openingResultValidator,
  handler: async (ctx, args) => {
    const at = Number.isFinite(args.at) ? args.at : 0
    const window = windowOf(at)
    const skip = cleanExclude(args.exclude)
    const hidden = await loadTestAccountIds(ctx)
    const places = await placesOf(ctx, hidden)

    // Enough writers for the opening and the list, plus some skipped ones
    // (at most 20 count toward the read; the rest only reorder).
    const wanted = 1 + MORE_LIMIT + Math.min(skip.size, SKIP_READ_LIMIT)
    // An article may open Today when a reader can tip it and read on in it:
    // its tips are on and its writer can receive (`articleTipPayee`), and
    // at least MIN_WORDS_AFTER_OPENING words follow its opening (counted
    // from the document this read already loaded).
    const chain = readChainEnv()
    const writers = new Map<string, Doc<'users'> | null>()
    const writerOf = async (id: Doc<'articles'>['authorId']) => {
      if (!writers.has(id)) writers.set(id, await ctx.db.get(id))
      return writers.get(id)!
    }
    const verdicts = new Map<string, boolean>()
    const eligible = async ({ article, opening: text }: Candidate) => {
      const known = verdicts.get(article._id)
      if (known !== undefined) return known
      let ok = text.totalWords - text.shownWords >= MIN_WORDS_AFTER_OPENING
      if (ok) {
        const writer = await writerOf(article.authorId)
        ok =
          !!writer?.username.trim() &&
          'payee' in (await articleTipPayee(ctx, article, chain, writer))
      }
      verdicts.set(article._id, ok)
      return ok
    }
    // The read goes on, within its pages, until an article the reader has
    // not finished may open Today, so one is not hidden behind recent
    // articles that cannot.
    const opener = {
      found: false,
      check: (c: Candidate) =>
        skip.has(c.article._id) ? Promise.resolve(false) : eligible(c),
    }

    // Articles published before this hour began come first, in the hour's
    // order, so the opening holds for the hour once one exists.
    const before = new Map<string, Candidate>()
    const fallback: { newest: Candidate | null } = { newest: null }
    const used = await candidates(
      ctx,
      { from: null, before: window.startsAt },
      wanted,
      before,
      CANDIDATE_PAGES,
      fallback,
      opener,
      skip,
      hidden,
      places
    )
    const compare = compareForWindow(window.index)
    const ranked = [...before.values()].sort((a, b) =>
      compare(a.article._id, b.article._id)
    )
    // Too few: the hour's own articles, up to `at`, follow, newest first, so
    // Today is never empty while an eligible article is published. In an
    // hour with no older article, the newest opens Today.
    if ((before.size < wanted || !opener.found) && used < CANDIDATE_PAGES) {
      const today = new Map(before)
      await candidates(
        ctx,
        { from: window.startsAt, before: at + 1 },
        wanted,
        today,
        CANDIDATE_PAGES - used,
        fallback,
        opener,
        skip,
        hidden,
        places
      )
      // A writer's finished article from before the hour gives way to an
      // unfinished one from the hour, in the same place.
      for (const [writer, candidate] of today) {
        const place = ranked.indexOf(before.get(writer)!)
        if (place < 0) ranked.push(candidate)
        else ranked[place] = candidate
      }
    }
    // Finished articles move to the back; they open only when nothing else can.
    const ordered = [
      ...ranked.filter(({ article }) => !skip.has(article._id)),
      ...ranked.filter(({ article }) => skip.has(article._id)),
    ]

    // The opening: among the articles the reader has not finished, the
    // first in this order that may open Today, else the newest of them.
    // A finished article opens only when no other is left: then the first
    // finished one that may open, else the newest. Today draws no tip
    // control either way: the article page reads the article's own state
    // when it opens. Every other article keeps its place in More to read.
    const newestOf = (pool: Candidate[]) =>
      pool.reduce<Candidate | null>(
        (best, c) =>
          !best || c.article.publishedAt! > best.article.publishedAt!
            ? c
            : best,
        null
      )
    const firstEligible = async (pool: Candidate[]) => {
      for (const c of pool) if (await eligible(c)) return c
      return null
    }
    const unfinished = ordered.filter(({ article }) => !skip.has(article._id))
    const finished = ordered.filter(({ article }) => skip.has(article._id))
    const chosen =
      (await firstEligible(unfinished)) ??
      newestOf(unfinished) ??
      (await firstEligible(finished)) ??
      newestOf(finished)
    if (chosen) ordered.unshift(...ordered.splice(ordered.indexOf(chosen), 1))

    let opening: (typeof openingValidator)['type'] | null = null
    const more: (typeof moreValidator)['type'][] = []
    // With any published article, Today opens on one: when no article
    // passes the rule, the newest one it cannot open (one paragraph) opens,
    // and its Read more goes to the article's top.
    const last = fallback.newest ? [{ ...fallback.newest, top: true }] : []
    for (const { article, opening: text, top, form } of [...ordered, ...last]) {
      if (top && opening) break
      if (opening && (more.length === MORE_LIMIT || skip.has(article._id)))
        break
      const writer = await writerOf(article.authorId)
      const username = writer?.username.trim()
      if (!writer || !username) continue
      const author = { name: writer.name?.trim() || username, username }
      const href = `/${encodeURIComponent(username)}/${encodeURIComponent(article.slug)}`
      const readMinutes =
        article.readTime ?? estimateArticleReadingMinutes(article.content)
      if (!opening) {
        opening = {
          articleId: article._id,
          title: article.title.trim(),
          href,
          author,
          publishedAt: article.publishedAt!,
          readMinutes,
          paragraphs: text.paragraphs,
          continues: text.continues,
          readMoreHref:
            text.continues && !top
              ? `${href}#${readAnchor(text.nextParagraph)}`
              : href,
          minutesLeft: text.continues
            ? minutesLeft(text.totalWords - text.shownWords)
            : 0,
          peek: text.peek,
          shorter: shorterOpeningsOf(form, text).map((cut) => ({
            words: cut.words,
            ellipsis: cut.ellipsis,
            // The article's top for the fallback opening, and when the
            // level shows the whole article.
            readMoreHref:
              top || cut.words >= text.totalWords
                ? href
                : `${href}#${readAnchor(cut.nextParagraph)}`,
            minutesLeft: minutesLeft(text.totalWords - cut.words),
            peek: cut.peek,
          })),
        }
      } else {
        more.push({
          articleId: article._id,
          title: article.title.trim(),
          href,
          first: firstSentence(text.paragraphs[0]!),
          author,
          readMinutes,
        })
      }
    }

    // From the small rows read above: no row more, but a credit for each one.
    const opened = places.filter(({ articleId }) => skip.has(articleId))
    const inLibrary = await Promise.all(
      opened.map(({ articleId }) => isLibraryText(ctx, articleId))
    )
    const notOffered: string[] = opened
      .filter((_, i) => !inLibrary[i])
      .map(({ articleId }) => articleId)
    return {
      window,
      opening,
      more,
      library: await libraryIsOpen(ctx),
      ...(notOffered.length > 0 ? { notOffered } : {}),
    }
  },
})

/**
 * The signed-in person's latest draft, for Today's "Your draft" row: one
 * indexed read of their own unpublished articles, newest change first.
 * Only the caller's drafts; null when signed out or when there are none.
 */
export const latestDraft = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ id: v.id('articles'), title: v.string(), words: v.number() })
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const draft = await ctx.db
      .query('articles')
      .withIndex('by_author_published_updated_at', (q) =>
        q.eq('authorId', userId).eq('published', false)
      )
      .order('desc')
      .first()
    if (!draft) return null
    return {
      id: draft._id,
      title: draft.title.trim(),
      words: countWords(draft.content),
    }
  },
})

/** `followedNew` reads the caller's newest this many follows. */
export const FOLLOWED_SCAN = 50

/** Of each followed writer, `followedNew` looks at this many of their newest
 * published articles for one the reader has not opened. */
export const FOLLOWED_RECENT = 3

/**
 * `followedNew` reads at most this many whole article documents. Writers
 * are ranked from their desk rows (`deskRows`, small rows), and only the
 * best candidates' articles are read, newest first. A query may read at
 * most 16 MiB and a document is at most 1 MiB, so the read is at most
 * 6 × 1 MiB of articles and 6 × 1 MiB of their writers' user rows, 12 MiB,
 * plus 50 follow rows and 150 desk rows. Those are small: a desk row's title
 * and first line are cut (`deskFieldsOf`) and its slug comes from the slug
 * helper, so 200 rows stay under 2 MiB.
 */
export const FOLLOWED_CANDIDATES = 6

/**
 * For Today's "Latest from …" row: from the signed-in reader's newest
 * FOLLOWED_SCAN follows, each writer's newest published article the reader
 * has not opened, among their FOLLOWED_RECENT newest (`exclude`: the
 * articles the reader opened or finished, as `opening` takes them). They are
 * ranked by publication time, newest first; `newest: false` says that the
 * writer has a newer one, which the reader opened. When nothing is
 * unopened, the writer followed last gives their newest article although it
 * was opened, with the time of the follow (`followedAt`): Today shows that
 * one only for a day after the follow, so following always shows something.
 * The answer is the first of at most FOLLOWED_CANDIDATES whose article
 * document is published, has a slug and is ready for listing. It comes from
 * the article document; the desk row only ranks, so a stale row can hide an
 * article but never shows a draft or a wrong title. Between two articles of
 * one writer with an equal publication time, the desk index decides which is
 * the newest. A test account's articles are passed over, but not the texts of
 * the Library. Null when signed out or when there is none. Only the caller's
 * own follows; the public `opening` read and Today's order do not change.
 */
export const followedNew = query({
  args: { exclude: v.optional(v.array(v.string())) },
  returns: v.union(
    v.null(),
    v.object({
      articleId: v.id('articles'),
      title: v.string(),
      href: v.string(),
      publishedAt: v.number(),
      /** False when the writer has a newer article, one the reader opened. */
      newest: v.boolean(),
      /** Only on an article the reader opened: when they followed. */
      followedAt: v.optional(v.number()),
      /** The writer's public name and username; the web shows the first word. */
      writer: authorValidator,
    })
  ),
  handler: async (ctx, args) => {
    const readerId = await getAuthUserId(ctx)
    if (!readerId) return null
    const skip = cleanExclude(args.exclude)
    const follows = await ctx.db
      .query('follows')
      .withIndex('by_reader_created', (q) => q.eq('readerId', readerId))
      .order('desc')
      .take(FOLLOWED_SCAN)
    if (follows.length === 0) return null
    const hidden = await loadTestAccountIds(ctx)
    type Candidate = {
      articleId: Id<'articles'>
      publishedAt: number
      newest: boolean
      followedAt?: number
    }
    const ranked: Candidate[] = []
    let opened: Candidate | null = null
    for (const follow of follows) {
      const rows = await ctx.db
        .query('deskRows')
        .withIndex('by_author_published_at', (q) =>
          q.eq('authorId', follow.writerId).eq('published', true)
        )
        .order('desc')
        .take(FOLLOWED_RECENT)
      for (const [index, row] of rows.entries()) {
        if (row.publishedAt === null) continue
        const { articleId, publishedAt } = row
        if (
          hidden.has(follow.writerId) &&
          !(await isLibraryText(ctx, articleId))
        )
          continue
        const candidate = { articleId, publishedAt, newest: index === 0 }
        if (!skip.has(articleId)) {
          ranked.push(candidate)
          break
        }
        opened ??= { ...candidate, followedAt: follow.createdAt }
      }
    }
    // Newest first; a stable sort keeps the newer follow first on a tie.
    ranked.sort((a, b) => b.publishedAt - a.publishedAt)
    const candidates = ranked.slice(0, FOLLOWED_CANDIDATES)
    if (candidates.length === 0 && opened) candidates.push(opened)
    for (const candidate of candidates) {
      const article = await ctx.db.get(candidate.articleId)
      if (!article || !article.published || article.publishedAt === undefined)
        continue
      if (!article.slug.trim() || !isArticleListingReady(article)) continue
      const writer = await ctx.db.get(article.authorId)
      const username = writer?.username.trim()
      if (!writer || !username) continue
      return {
        articleId: article._id,
        title: article.title.trim(),
        href: `/${encodeURIComponent(username)}/${encodeURIComponent(article.slug)}`,
        publishedAt: article.publishedAt,
        newest: candidate.newest,
        ...(candidate.followedAt === undefined
          ? {}
          : { followedAt: candidate.followedAt }),
        writer: { name: writer.name?.trim() || username, username },
      }
    }
    return null
  },
})
