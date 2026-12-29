/**
 * Passage share links: `/p/<code>`. A line the author removed or changed is
 * never shown again through a shared link: the link lands on the current
 * article and says that the line changed. A link whose article is
 * unpublished or deleted, or whose row is gone, cannot be told apart from a
 * code that never existed.
 *
 * - `create` snaps a passage to whole sentences on the server and answers the
 *   line's canonical code, the same for everybody, signed in or not. It is
 *   keyed with a server secret, so any number of people sharing one line make
 *   one row and nobody can compute which lines were shared. The row does not
 *   say who shared, and two links to one line never show that one person made
 *   both. A line that occurs more than once gets a link per version of the
 *   text (`contentVersion`): it is found by its place, and after an edit the
 *   same place can hold another copy. Signed out, a share is one sentence.
 *   Signed-out and signed-in sharing have separate budgets, spent on a new
 *   row only. A page open since before an edit sends the words and the
 *   version it shows, and whether the line occurs more than once in it: when
 *   another sentence, or perhaps another copy, stands at its offsets now, the
 *   answer is `LINE_CHANGED` and no link, never a link to the other one.
 * - Before 29 December 2026 a signed-in share got a personal code per sharer.
 *   Those rows (`kind: 'personal'`, with `createdBy`) stay and resolve as
 *   before; no new one is made.
 * - `resolve` is the query the `/p/[code]` page reads: link previews and
 *   crawlers fetch that page, so it reads a bounded number of documents and
 *   writes nothing. It answers `exact` or `moved` with the line's current
 *   text and place; `changed` with the article's address and no line when
 *   the line occurs more than once, or did when it was shared and the text
 *   has changed since, or is gone (removed or reworded, also once its row is
 *   cleared), for as long as the row exists; and the same
 *   `null` for an unknown code, a row the sweep deleted, and an unpublished
 *   or deleted article. It never returns the stored quote or the sharer.
 * - The stored quote exists only to find the sentence again. It is cleared
 *   (with the passage fields) once the line is gone or the article is not
 *   public: by `reconcileArticle`, which the article's publish, edit, unpublish
 *   and delete paths schedule, and by `sweep`, the safety net for a path that
 *   missed its call. Until then `resolve` still answers from the current
 *   text only, so a stored quote is never shown. The sweep
 *   deletes a cleared row `CLEARED_SHARE_RETENTION_MS` after it was cleared
 *   and keeps its code in `retiredShareCodes`, so neither the random codes
 *   nor another line's canonical code can ever reuse it.
 * - Every path that reads an article's text (`create`, `resolve`,
 *   `reconcileArticle`, `sweep`) first checks its size
 *   (`readShareable`): past `MAX_SHAREABLE_CHARACTERS`,
 *   `MAX_SHAREABLE_BREAKS` or `MAX_SHAREABLE_SENTENCES`, or with a run of
 *   more than `MAX_COMBINING_MARK_RUN` combining marks, the article is not
 *   searched. `create` refuses it, `resolve` answers null without clearing,
 *   and the clean-up paths leave its shares as they are.
 */
import { ConvexError, v } from 'convex/values'
import { getAuthUserId } from './lib/liveSession'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
} from './_generated/server'
import { creditBy } from '../lib/library/credit'
import { creditOf } from './lib/articleCredit'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import {
  canonicalText,
  findPassage,
  hasLongCombiningRun,
  identifyRange,
  passageIndexOf,
  passageMatchesAt,
  passageText,
  normalizePassageText,
  passageIdOf,
  rangeOfSentences,
  sentenceRange,
  sentenceRangeText,
  sentencesOf,
  type CanonicalText,
  type PassageIndex,
  type Sentence,
} from '../lib/passages/sentences'
import { readingForm } from './lib/readingForm'

/** Longest quote a share stores; a longer passage cannot be shared. */
export const MAX_SHARE_QUOTE = 500
/**
 * Longest words a page may send with a passage, in UTF-16 units: composing
 * (NFC) makes a text at most four times shorter. Longer ones are not read and
 * count as other words.
 */
export const MAX_SHOWN_TEXT = 4 * MAX_SHARE_QUOTE
/**
 * An article past any of these is not searched for shares: its text in
 * UTF-16 units, its hard breaks (and other inline non-text nodes), its
 * sentences. Each search then costs at most about these sizes.
 */
export const MAX_SHAREABLE_CHARACTERS = 200_000
export const MAX_SHAREABLE_BREAKS = 10_000
export const MAX_SHAREABLE_SENTENCES = 10_000
export const SHARE_CODE_LENGTH = 8
/** 32 characters: a to z without l and o, and 2 to 9. */
export const SHARE_CODE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'

const SHARE_CODE_SHAPE = new RegExp(
  `^[${SHARE_CODE_ALPHABET}]{${SHARE_CODE_LENGTH}}$`
)

/**
 * A code as a link carries it, read as a share code: trimmed and
 * lowercased, and null unless it is exactly `SHARE_CODE_LENGTH` characters
 * of `SHARE_CODE_ALPHABET`. Checked before any database call, so no value
 * of the argument (an emoji cut in half, a very long string) reaches an
 * index lookup.
 */
export function shareCodeOf(value: string): string | null {
  if (value.length > 64) return null
  const code = value.trim().toLowerCase()
  return SHARE_CODE_SHAPE.test(code) ? code : null
}
/** Labels the canonical code's keyed hash input. */
export const CANONICAL_CODE_SCHEME = 'quilltip-share-v1'
/**
 * Convex deployment variable: the key of the canonical codes (at least 32
 * characters). Without it, no new line can be shared.
 */
export const SHARE_CODE_SECRET_ENV = 'SHARE_CODE_SECRET'
/** The documented placeholders (`.env.example`, now and before), never keys. */
export const SHARE_CODE_SECRET_PLACEHOLDERS: readonly string[] = [
  'replace-with-a-random-secret',
  'replace-with-at-least-32-random-characters',
]
/** Canonical codes tried for one line before a random code is used. */
export const CANONICAL_GENERATIONS = 16

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** Signed in: new codes per person per hour. */
export const SHARES_PER_USER_PER_HOUR = 30
/** Signed in: new codes per article per hour, and in all per hour. */
export const SIGNED_IN_SHARES_PER_ARTICLE_PER_HOUR = 200
export const SIGNED_IN_SHARES_PER_HOUR = 10_000
/** Signed out: new codes per article per day, and in all per day. */
export const SIGNED_OUT_SHARES_PER_ARTICLE_PER_DAY = 500
export const SIGNED_OUT_SHARES_PER_DAY = 50_000
/** Rows one reconcile or sweep step reads. */
export const RECONCILE_BATCH = 100
/**
 * Full pages one cron run walks (steps that stop early at the article budget
 * are not counted), and cron runs a day (`convex/crons.ts`, hourly).
 */
export const SWEEP_STEPS_PER_RUN = 25
export const SWEEP_RUNS_PER_DAY = 24
/**
 * Rows the sweep walks a day: 24 × 25 × 100 = 60,000, above the 50,000 new
 * signed-out rows a day allows, so a pass keeps up with signed-out sharing.
 */
export const SWEEP_ROWS_PER_DAY =
  SWEEP_RUNS_PER_DAY * SWEEP_STEPS_PER_RUN * RECONCILE_BATCH
/**
 * Distinct articles one sweep step reads; the step stops at the next one and
 * the following step resumes at that share.
 */
export const SWEEP_ARTICLES_PER_STEP = 8
/**
 * How long a cleared row is kept before the sweep deletes it: 30 days. Its
 * code then moves to `retiredShareCodes`, so it is never issued again.
 */
export const CLEARED_SHARE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** A selection in the article's canonical offsets (`canonicalText`). */
export const passageRefValidator = v.object({
  startOffset: v.number(),
  endOffset: v.number(),
})

const resolvedValidator = v.union(
  v.null(),
  v.object({
    status: v.union(
      v.literal('exact'),
      v.literal('moved'),
      v.literal('changed')
    ),
    article: v.object({
      id: v.id('articles'),
      slug: v.string(),
      title: v.string(),
      writerName: v.string(),
      /** A text of the Quilltip Library: `writerName` is its author. */
      library: v.optional(v.literal(true)),
      href: v.string(),
      /** The text version the line was found in: the page compares it
       * with the body it renders. Optional: an older deployment omits it. */
      contentVersion: v.optional(v.number()),
    }),
    passage: v.union(
      v.null(),
      v.object({
        passageId: v.string(),
        sentenceStart: v.number(),
        sentenceEnd: v.number(),
        startOffset: v.number(),
        endOffset: v.number(),
        /** Normalized, at most `MAX_SHARE_QUOTE` characters. */
        text: v.string(),
      })
    ),
  })
)

/** The only state in which a share resolves to its article. */
export function isPublic(
  article: Doc<'articles'> | null
): article is Doc<'articles'> {
  return article !== null && article.published === true
}

function codeFromBytes(bytes: Uint8Array): string {
  let code = ''
  for (let i = 0; i < SHARE_CODE_LENGTH; i++)
    code += SHARE_CODE_ALPHABET[bytes[i]! % 32]
  return code
}

function randomCode(): string {
  const bytes = new Uint8Array(SHARE_CODE_LENGTH)
  crypto.getRandomValues(bytes)
  return codeFromBytes(bytes)
}

/** The canonical-code key, or null when the deployment has none. */
export function shareCodeSecret(): string | null {
  const secret = process.env[SHARE_CODE_SECRET_ENV]?.trim()
  if (!secret || secret.length < 32) return null
  return SHARE_CODE_SECRET_PLACEHOLDERS.includes(secret) ? null : secret
}

/** An article's text, ready to search. */
export type Shareable = {
  canonical: CanonicalText
  sentences: Sentence[]
  index: PassageIndex
}

/**
 * The article's sentences and search index, or null when the article is past
 * a size limit (checked before the sentences are split).
 */
export function readShareable(content: unknown): Shareable | null {
  const text = shareableOrWhy(content)
  return typeof text === 'string' ? null : text
}

/**
 * As `readShareable`, with the reason for a refusal: `reading-limits` when
 * the page cannot show the article at all, `share-limits` when it is past
 * the limits on what a line can be found in.
 */
export function shareableOrWhy(
  content: unknown
): Shareable | 'reading-limits' | 'share-limits' {
  // Counted on the reading form, the text the page cuts lines from.
  const form = readingForm(content)
  if (!form) return 'reading-limits'
  const canonical = canonicalText(form)
  if (canonical.text.length > MAX_SHAREABLE_CHARACTERS) return 'share-limits'
  // Before any NFC: normalising a long run of combining marks is quadratic.
  if (hasLongCombiningRun(canonical.text)) return 'share-limits'
  let breaks = 0
  for (const block of canonical.blocks) breaks += block.gaps.length
  if (breaks > MAX_SHAREABLE_BREAKS) return 'share-limits'
  const sentences = sentencesOf(canonical)
  if (sentences.length > MAX_SHAREABLE_SENTENCES) return 'share-limits'
  return { canonical, sentences, index: passageIndexOf(sentences) }
}

/**
 * Generation `n` of a line's canonical code: HMAC-SHA-256 keyed with the
 * deployment's secret over the scheme, article id, line and generation. The
 * line is its passage id, and with it the version of the text when the line
 * occurs more than once.
 */
export async function canonicalCode(
  secret: string,
  articleId: string,
  line: string,
  generation: number
): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret) as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(
      `${CANONICAL_CODE_SCHEME}\n${articleId}\n${line}\n${generation}`
    ) as BufferSource
  )
  return codeFromBytes(new Uint8Array(mac))
}

async function clearShare(
  ctx: MutationCtx,
  share: Doc<'shares'>,
  now: number
): Promise<boolean> {
  if (share.quote === null && share.passageId === null) return false
  await ctx.db.patch(share._id, {
    quote: null,
    passageId: null,
    sentenceStart: null,
    sentenceEnd: null,
    clearedAt: now,
    checkedAt: now,
  })
  return true
}

type Located =
  | { status: 'exact' | 'moved'; from: number; to: number }
  | { status: 'changed' }
  | { status: 'gone' }

/**
 * Whether a link names one of several copies of its line. Its passage id says
 * so, in a link of any age: the id of a line that occurs once is made of its
 * words alone, the id of a copy of its place too.
 */
async function isOneOfSeveral(
  share: Doc<'shares'>,
  quote: string
): Promise<boolean> {
  const alone = await passageIdOf(String(share.articleId), quote, {
    ambiguous: false,
    sentenceStart: 0,
    sentenceEnd: 0,
  })
  return share.passageId !== alone
}

/**
 * Where a share's quote is in the current text. `exact`: found exactly once
 * at its stored sentences (or, at the same content version, at its stored
 * sentences among several). `moved`: found exactly once elsewhere. `changed`:
 * the words exist but the line cannot be told apart: they are found more than
 * once, or they were when it was shared and the text has another version now,
 * so the one that is left may be the other copy. `gone`: not found word for
 * word (removed, edited, or only a near match).
 */
async function locate(
  share: Doc<'shares'>,
  article: Doc<'articles'>,
  text: Shareable
): Promise<Located> {
  const quote = share.quote
  if (quote === null) return { status: 'gone' }
  const found = findPassage(text.index, quote, 2)
  if (found.length === 0) return { status: 'gone' }
  const sameText = (article.contentVersion ?? null) === share.contentVersion
  if (found.length === 1) {
    if (!sameText && (await isOneOfSeveral(share, quote)))
      return { status: 'changed' }
    const [from, to] = found[0]!
    const stored = from === share.sentenceStart && to === share.sentenceEnd
    return { status: stored ? 'exact' : 'moved', from, to }
  }
  const { sentenceStart, sentenceEnd } = share
  if (
    sameText &&
    sentenceStart !== null &&
    sentenceEnd !== null &&
    passageMatchesAt(text.index, quote, sentenceStart, sentenceEnd)
  ) {
    return { status: 'exact', from: sentenceStart, to: sentenceEnd }
  }
  return { status: 'changed' }
}

/**
 * The current text of a share's line, as `resolve` shows it: for an `exact`
 * or `moved` line, its sentences in the article now (at most
 * `MAX_SHARE_QUOTE` characters); null when it is changed or gone, or when
 * the article is past the size limits (`text` null). A cleared row has no
 * line.
 */
export async function currentLineText(
  share: Doc<'shares'>,
  article: Doc<'articles'>,
  text: Shareable | null
): Promise<string | null> {
  if (share.quote === null || !text) return null
  const located = await locate(share, article, text)
  if (located.status !== 'exact' && located.status !== 'moved') return null
  return sentenceRangeText(text.sentences, located.from, located.to).slice(
    0,
    MAX_SHARE_QUOTE
  )
}

async function consumeLimits(
  ctx: MutationCtx,
  limits: Array<{ key: string; limit: number; windowMs: number }>,
  now: number
): Promise<void> {
  for (const { key, limit, windowMs } of limits) {
    const result = await consumeFixedWindow(ctx, key, limit, windowMs, now)
    if (!result.ok) {
      throw new ConvexError({
        code: 'RATE_LIMITED',
        retryAfterMs: result.retryAfterMs,
      })
    }
  }
}

/** A code is taken while a share row or a retired code holds it. */
async function codeTaken(ctx: MutationCtx, code: string): Promise<boolean> {
  const live = await ctx.db
    .query('shares')
    .withIndex('by_code', (q) => q.eq('code', code))
    .first()
  if (live) return true
  const retired = await ctx.db
    .query('retiredShareCodes')
    .withIndex('by_code', (q) => q.eq('code', code))
    .first()
  return retired !== null
}

async function freeRandomCode(ctx: MutationCtx): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode()
    if (!(await codeTaken(ctx, code))) return code
  }
  throw new ConvexError({ code: 'CODE_UNAVAILABLE' })
}

/**
 * Whether the words a page shows are the passage's words now. Two forms are
 * the same words: `quote`, as links store and answer it, with a space between
 * its sentences, and `current`, as the article has it, where a full-width
 * stop ends a sentence with no space after it.
 */
export function showsWords(
  shown: string,
  quote: string,
  current: string
): boolean {
  if (shown.length > MAX_SHOWN_TEXT) return false
  const words = normalizePassageText(shown)
  return words === quote || words === normalizePassageText(current)
}

/**
 * Creates a share for a passage of a published article, or finds the one that
 * exists, and returns its code.
 * Errors (`ConvexError` data `code`): `NOT_FOUND` (missing or unpublished,
 * alike), `ARTICLE_TOO_LONG` (with `maxSentences`), `INVALID_PASSAGE`,
 * `SINGLE_SENTENCE_ONLY` (signed out, more than one sentence),
 * `PASSAGE_TOO_LONG` (with `max`), `LINE_CHANGED` (the page sent its words or
 * its version, and another sentence, or none, or perhaps another copy of the
 * same one, stands at these offsets now),
 * `SHARING_NOT_CONFIGURED` (a new line, no secret), `RATE_LIMITED` (with
 * `retryAfterMs`). `ARTICLE_TOO_LONG` also carries `maxCharacters` and
 * `maxBreaks`. A quote is never shortened.
 */
export const create = mutation({
  args: {
    articleId: v.id('articles'),
    passage: passageRefValidator,
    /** The passage's whole sentences as the page shows them. Without it (an
     * older page) the words are not checked. */
    text: v.optional(v.string()),
    /** The version of the text the offsets were read in, 0 for an article
     * with none. It decides only for a line that occurs more than once, now
     * or on the page, whose words are the same at both places. Without it, it
     * is not checked. */
    contentVersion: v.optional(v.number()),
    /** The line occurs more than once in the text the page shows. Only the
     * page can know it once an edit has left one copy. */
    repeated: v.optional(v.boolean()),
  },
  returns: v.object({ code: v.string() }),
  handler: async (ctx, args) => {
    const article = await ctx.db.get(args.articleId)
    if (!isPublic(article)) {
      throw new ConvexError({ code: 'NOT_FOUND' })
    }
    const text = shareableOrWhy(article.content)
    if (text === 'reading-limits') {
      // The page cannot show the article at all.
      throw new ConvexError({
        code: 'ARTICLE_TOO_LONG',
        reason: 'reading-limits',
        message:
          'This article is too large to show, so a line in it cannot be shared.',
      })
    }
    if (text === 'share-limits') {
      throw new ConvexError({
        code: 'ARTICLE_TOO_LONG',
        reason: 'share-limits',
        maxSentences: MAX_SHAREABLE_SENTENCES,
        maxCharacters: MAX_SHAREABLE_CHARACTERS,
        maxBreaks: MAX_SHAREABLE_BREAKS,
      })
    }
    const { canonical, sentences, index } = text
    const range = sentenceRange(
      sentences,
      args.passage.startOffset,
      args.passage.endOffset
    )
    const shown = args.text
    if (!range) {
      throw new ConvexError({
        code: shown === undefined ? 'INVALID_PASSAGE' : 'LINE_CHANGED',
      })
    }
    const quote = sentenceRangeText(
      sentences,
      range.sentenceStart,
      range.sentenceEnd
    )
    const tooLong = quote.length > MAX_SHARE_QUOTE
    // Before the limits on a passage: with other words here, they would be
    // said of a passage the page does not show. A long passage whose words are
    // not read is only too long.
    if (
      shown !== undefined &&
      !(tooLong && shown.length > MAX_SHOWN_TEXT) &&
      !showsWords(
        shown,
        quote,
        passageText(canonical, range.startOffset, range.endOffset)
      )
    ) {
      throw new ConvexError({ code: 'LINE_CHANGED' })
    }
    const userId = await getAuthUserId(ctx)
    if (!userId && range.sentenceEnd !== range.sentenceStart) {
      throw new ConvexError({ code: 'SINGLE_SENTENCE_ONLY' })
    }
    if (tooLong) {
      throw new ConvexError({ code: 'PASSAGE_TOO_LONG', max: MAX_SHARE_QUOTE })
    }
    const { passageId, ambiguous } = await identifyRange(
      String(article._id),
      canonical,
      sentences,
      range,
      index
    )
    // The words are the same at both places: only the version tells whether
    // this is the copy the page shows. Before an existing link is looked up,
    // which would be the other copy's.
    if (
      (ambiguous || args.repeated === true) &&
      args.contentVersion !== undefined &&
      args.contentVersion !== (article.contentVersion ?? 0)
    ) {
      throw new ConvexError({ code: 'LINE_CHANGED' })
    }
    const now = Date.now()
    const row = {
      articleId: article._id,
      passageId,
      sentenceStart: range.sentenceStart,
      sentenceEnd: range.sentenceEnd,
      quote,
      contentVersion: article.contentVersion ?? null,
      createdAt: now,
      checkedAt: now,
    }

    // One canonical row per line, for everybody; an existing one costs no
    // write and no limit. Personal rows from before are passed over, so a
    // person who holds an old personal link gets the common one from now on.
    // A line that occurs more than once has a row per version of the text: its
    // id names a place, and after an edit that place can hold another copy. An
    // older row is never moved, so its link cannot open the wrong one.
    const existing = await ctx.db
      .query('shares')
      .withIndex('by_article_passage_sharer', (q) =>
        q
          .eq('articleId', article._id)
          .eq('passageId', passageId)
          .eq('createdBy', undefined)
      )
      .order('desc')
      .filter((q) =>
        q.and(
          q.eq(q.field('kind'), 'canonical'),
          !ambiguous || q.eq(q.field('contentVersion'), row.contentVersion)
        )
      )
      .first()
    if (existing) return { code: existing.code }
    const secret = shareCodeSecret()
    if (!secret) throw new ConvexError({ code: 'SHARING_NOT_CONFIGURED' })
    await consumeLimits(
      ctx,
      userId
        ? [
            {
              key: `shares:user:${userId}`,
              limit: SHARES_PER_USER_PER_HOUR,
              windowMs: HOUR_MS,
            },
            {
              key: `shares:signed-in:article:${article._id}`,
              limit: SIGNED_IN_SHARES_PER_ARTICLE_PER_HOUR,
              windowMs: HOUR_MS,
            },
            {
              key: 'shares:signed-in:all',
              limit: SIGNED_IN_SHARES_PER_HOUR,
              windowMs: HOUR_MS,
            },
          ]
        : [
            {
              key: `shares:signed-out:article:${article._id}`,
              limit: SIGNED_OUT_SHARES_PER_ARTICLE_PER_DAY,
              windowMs: DAY_MS,
            },
            {
              key: 'shares:signed-out:all',
              limit: SIGNED_OUT_SHARES_PER_DAY,
              windowMs: DAY_MS,
            },
          ],
      now
    )
    const line = ambiguous ? `${passageId}@${row.contentVersion}` : passageId
    let code: string | null = null
    for (let n = 0; n < CANONICAL_GENERATIONS && code === null; n++) {
      const candidate = await canonicalCode(
        secret,
        String(article._id),
        line,
        n
      )
      // A generation held by a cleared row, or by another line, is skipped.
      if (!(await codeTaken(ctx, candidate))) code = candidate
    }
    code ??= await freeRandomCode(ctx)
    await ctx.db.insert('shares', { ...row, code, kind: 'canonical' })
    return { code }
  },
})

/**
 * Resolves a share code for the `/p/[code]` page. A query: it reads the
 * code's row, its article and the article's writer, and writes and
 * schedules nothing, so a page load or a link preview changes no state. It
 * returns nothing that the public page does not show:
 * - `exact` or `moved`: the line's current text and place;
 * - `changed`: the article's address and no line, when the line occurs more
 *   than once, or did before an edit, or is gone, including a cleared row
 *   inside its retention (no text is searched for a cleared row);
 * - `null` with no read for a malformed code (`shareCodeOf`);
 * - the same `null`, at the same reads, for an unknown code, a row the sweep
 *   deleted, and an unpublished or deleted article.
 * The text it returns is always the current article's, never the stored
 * quote, also before the article's clean-up has run. A live row whose
 * article is past the size limits answers null.
 */
export const resolve = query({
  args: { code: v.string() },
  returns: resolvedValidator,
  handler: async (ctx, args) => {
    const code = shareCodeOf(args.code)
    if (code === null) return null
    const share = await ctx.db
      .query('shares')
      .withIndex('by_code', (q) => q.eq('code', code))
      .first()
    const article = share
      ? await ctx.db.get(share.articleId)
      : // The same read an existing code makes, with nothing to find.
        await ctx.db
          .query('articles')
          .withIndex('by_slug', (q) => q.eq('slug', ''))
          .first()
          .then(() => null)
    if (!share || !isPublic(article)) return null

    // A cleared row's line is gone; its article is not searched.
    const text = share.quote === null ? null : readShareable(article.content)
    if (share.quote !== null && !text) return null
    // Gone (also before `reconcileArticle` or `sweep` cleared the row): the
    // article, with no line.
    const located = text ? await locate(share, article, text) : null
    const author = await ctx.db.get(article.authorId)
    const username = author?.username ?? article.authorUsername
    const credit = await creditOf(ctx, article._id)
    const summary = {
      id: article._id,
      slug: article.slug,
      title: article.title,
      writerName: credit
        ? creditBy(credit)
        : (author?.name ?? article.authorName ?? username),
      ...(credit?.kind === 'library' ? { library: true as const } : {}),
      href: `/${username}/${article.slug}`,
      contentVersion: article.contentVersion ?? 0,
    }
    if (
      !text ||
      !located ||
      located.status === 'gone' ||
      located.status === 'changed'
    ) {
      return { status: 'changed' as const, article: summary, passage: null }
    }
    const { canonical, sentences, index } = text
    const range = rangeOfSentences(sentences, located.from, located.to)!
    const identity = await identifyRange(
      String(article._id),
      canonical,
      sentences,
      range,
      index
    )
    return {
      status: located.status,
      article: summary,
      passage: {
        passageId: identity.passageId,
        sentenceStart: range.sentenceStart,
        sentenceEnd: range.sentenceEnd,
        startOffset: range.startOffset,
        endOffset: range.endOffset,
        text: sentenceRangeText(
          sentences,
          range.sentenceStart,
          range.sentenceEnd
        ).slice(0, MAX_SHARE_QUOTE),
      },
    }
  },
})

/**
 * Clears every share of an article whose line is gone (all of them when the
 * article is unpublished or deleted), and marks the others checked. Bounded
 * batches; schedules itself until the article's rows are done. A public
 * article past the size limits is not searched: its shares are only marked
 * checked.
 */
export const reconcileArticle = internalMutation({
  args: {
    articleId: v.id('articles'),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({ cleared: v.number(), done: v.boolean() }),
  handler: async (ctx, args) => {
    const article = await ctx.db.get(args.articleId)
    const live = isPublic(article) ? article : null
    const text = live ? readShareable(live.content) : null
    const page = await ctx.db
      .query('shares')
      .withIndex('by_article_passage_sharer', (q) =>
        q.eq('articleId', args.articleId)
      )
      .paginate({ numItems: RECONCILE_BATCH, cursor: args.cursor ?? null })
    const now = Date.now()
    let cleared = 0
    for (const share of page.page) {
      if (share.quote === null && share.passageId === null) continue
      if (
        live &&
        (!text || (await locate(share, live, text)).status !== 'gone')
      ) {
        if (share.checkedAt < now)
          await ctx.db.patch(share._id, { checkedAt: now })
        continue
      }
      if (await clearShare(ctx, share, now)) cleared++
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.shares.reconcileArticle, {
        articleId: args.articleId,
        cursor: page.continueCursor,
      })
    }
    return { cleared, done: page.isDone }
  },
})

/**
 * Safety net for a path that changed an article without calling
 * `scheduleShareReconcile`, and the clean-up of old cleared rows. Walks every
 * share in creation order, a page of `RECONCILE_BATCH` rows per step and
 * `SWEEP_STEPS_PER_RUN` steps per cron run. It re-checks a share only when
 * its article is no longer public or changed after the share's `checkedAt`,
 * and deletes a row cleared more than `CLEARED_SHARE_RETENTION_MS` ago.
 *
 * Bounded per step: at most `SWEEP_ARTICLES_PER_STEP` distinct articles are
 * read; at the next one the step ends and the next step resumes at that share
 * (`resumeAfter`). An article past the size limits is skipped, and one whose
 * check throws is recorded (`failures`, `lastFailedArticleId`): either way its
 * shares are marked checked and the walk goes on, so no article can hold up
 * the shares after it.
 *
 * Writes: a clear, a delete, a `checkedAt`, and its own position on every
 * step that read a share (none when there are no shares).
 */
export const sweep = internalMutation({
  args: { steps: v.optional(v.number()) },
  returns: v.object({
    seen: v.number(),
    rechecked: v.number(),
    cleared: v.number(),
    purged: v.number(),
    skipped: v.number(),
    failed: v.number(),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query('shareSweeps')
      .withIndex('by_key', (q) => q.eq('key', 'shares'))
      .unique()
    const read = (cursor: string | null) =>
      ctx.db.query('shares').paginate({ numItems: RECONCILE_BATCH, cursor })
    // A position saved before a schema or index change may no longer be a
    // valid cursor: start the pass again instead of failing every run.
    let pageCursor = state?.cursor ?? null
    let resumeAfter = state?.resumeAfter ?? null
    const page = await read(pageCursor).catch(() => {
      pageCursor = null
      resumeAfter = null
      return read(null)
    })
    const now = Date.now()
    /** `text`: unread, the searchable text, or why the article is skipped. */
    type Entry = {
      article: Doc<'articles'> | null
      text?: Shareable | 'too-large' | 'failed'
    }
    const articles = new Map<Id<'articles'>, Entry>()
    let seen = 0
    let rechecked = 0
    let cleared = 0
    let purged = 0
    let skipped = 0
    let failed = 0
    let lastFailedArticleId: Id<'articles'> | null = null
    let stopped = false
    let lastHandled: Id<'shares'> | null = null
    // Resume inside the page after the share the last step ended on; if that
    // row is gone, the page is walked again from its start (only re-checks).
    let skipping =
      resumeAfter !== null && page.page.some((r) => r._id === resumeAfter)

    for (const share of page.page) {
      if (skipping) {
        if (share._id === resumeAfter) skipping = false
        continue
      }
      if (share.quote === null && share.passageId === null) {
        const clearedAt = share.clearedAt ?? share.checkedAt
        seen++
        if (clearedAt + CLEARED_SHARE_RETENTION_MS < now) {
          // The code stays unusable: a link to it must never reach another line.
          await ctx.db.insert('retiredShareCodes', {
            code: share.code,
            retiredAt: now,
          })
          await ctx.db.delete(share._id)
          purged++
          // A deleted row cannot be where the next step resumes.
          continue
        }
        lastHandled = share._id
        continue
      }
      let entry = articles.get(share.articleId)
      if (!entry) {
        if (articles.size === SWEEP_ARTICLES_PER_STEP) {
          stopped = true
          break
        }
        entry = { article: await ctx.db.get(share.articleId) }
        articles.set(share.articleId, entry)
      }
      seen++
      lastHandled = share._id
      const article = entry.article
      if (isPublic(article)) {
        if (article.updatedAt <= share.checkedAt) continue
        if (entry.text === undefined) {
          try {
            entry.text = readShareable(article.content) ?? 'too-large'
          } catch (error) {
            console.error('share sweep: article check failed', {
              articleId: share.articleId,
              error: String(error),
            })
            entry.text = 'failed'
          }
        }
        if (entry.text === 'too-large') {
          skipped++
          await ctx.db.patch(share._id, { checkedAt: now })
          continue
        }
        let status: Located['status'] | 'failed' = 'failed'
        if (entry.text !== 'failed') {
          try {
            status = (await locate(share, article, entry.text)).status
          } catch (error) {
            console.error('share sweep: share check failed', {
              shareId: share._id,
              error: String(error),
            })
          }
        }
        if (status === 'failed') {
          failed++
          lastFailedArticleId = share.articleId
          await ctx.db.patch(share._id, { checkedAt: now })
          continue
        }
        rechecked++
        if (status !== 'gone') {
          await ctx.db.patch(share._id, { checkedAt: now })
          continue
        }
      } else {
        rechecked++
      }
      if (await clearShare(ctx, share, now)) cleared++
    }

    const finished = !stopped && page.isDone
    const position = stopped
      ? { cursor: pageCursor, resumeAfter: lastHandled }
      : { cursor: page.isDone ? null : page.continueCursor, resumeAfter: null }
    const failures = (state?.failures ?? 0) + failed
    const record = {
      cursor: position.cursor,
      resumeAfter: position.resumeAfter ?? undefined,
      lastRunAt: now,
      ...(finished ? { lastPassAt: now } : {}),
      ...(failed > 0 ? { failures, lastFailureAt: now } : {}),
      ...(lastFailedArticleId ? { lastFailedArticleId } : {}),
    }
    if (state) {
      if (page.page.length > 0 || state.cursor !== position.cursor)
        await ctx.db.patch(state._id, record)
    } else if (page.page.length > 0) {
      await ctx.db.insert('shareSweeps', { key: 'shares', ...record })
    }
    // A step that stopped at the article budget does not use up a step of
    // the run: the run walks `SWEEP_STEPS_PER_RUN` full pages.
    const steps = args.steps ?? SWEEP_STEPS_PER_RUN
    if (!finished && (stopped || steps > 1)) {
      await ctx.scheduler.runAfter(0, internal.shares.sweep, {
        steps: stopped ? steps : steps - 1,
      })
    }
    return { seen, rechecked, cleared, purged, skipped, failed, done: finished }
  },
})

/**
 * Called by the article mutations that change what is published (publish,
 * edit, unpublish, delete). Schedules `reconcileArticle` when the article has
 * any share row; costs one indexed read otherwise.
 */
export async function scheduleShareReconcile(
  ctx: MutationCtx,
  articleId: Id<'articles'>
): Promise<void> {
  const any = await ctx.db
    .query('shares')
    .withIndex('by_article_passage_sharer', (q) => q.eq('articleId', articleId))
    .first()
  if (!any) return
  await ctx.scheduler.runAfter(0, internal.shares.reconcileArticle, {
    articleId,
  })
}
