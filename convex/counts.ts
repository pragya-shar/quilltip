/**
 * Entry points to the tip counts (`convex/lib/counts/sync.ts`): the public
 * article figures, the daily snapshot that publishes them, and internal
 * syncs of one row or one receipt and the backfill, for operators. The money
 * layer calls `syncTipCounts` directly, inside its own mutations.
 *
 * Public reads read only the copy tables, which change once a day and hold
 * only public figures (`convex/lib/counts/public.ts`): a count with its
 * label, a line or an article only from two contributors, and no amount. A
 * tip never changes anything a public read returns at the moment it is made.
 * Two copies never name a figure below two contributors; above that, their
 * change can still show that someone tipped (`convex/lib/counts/public.ts`
 * lists what it shows).
 */
import { v, type Infer } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, query, type MutationCtx } from './_generated/server'
import {
  syncTipCounts,
  syncTipCountsForReceipt,
  type TipSource,
} from './lib/counts/sync'
import { writtenBy } from './lib/articleCredit'
import { getAuthUserId } from './lib/liveSession'
import {
  MIN_CONTRIBUTORS,
  publicArticleOf,
  publicLineOf,
  writerLineOf,
} from './lib/counts/public'
import { tipSourceValidator } from './schema/counts'
import {
  currentLineText,
  isPublic,
  readShareable,
  type Shareable,
} from './shares'

/**
 * Tip rows one backfill step syncs. A highlight tip counted for the first
 * time reads its article's text, so a step can read this many articles.
 */
export const BACKFILL_BATCH = 8

/** Running figures one snapshot step copies. */
export const SNAPSHOT_BATCH = 50

/** The UTC day of a time, `YYYY-MM-DD`. */
export function utcDayOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}

const resultValidator = v.object({
  changed: v.boolean(),
  live: v.boolean(),
  cents: v.number(),
})

/**
 * A published article's public tip figure as of the last daily copy: a
 * count with its `label` (`readers` or `tips`). No amount. Null when the last
 * copy holds no figure for it (fewer than two contributors), and for an
 * unpublished or missing article.
 */
export const article = query({
  args: { articleId: v.id('articles') },
  returns: v.union(
    v.null(),
    v.object({
      label: v.union(v.literal('tips'), v.literal('readers')),
      count: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const article = await ctx.db.get(args.articleId)
    if (!article || article.published !== true) return null
    const copy = await ctx.db
      .query('articleTipSnapshots')
      .withIndex('by_article', (q) => q.eq('articleId', args.articleId))
      .unique()
    if (!copy) return null
    return { label: copy.label, count: copy.count }
  },
})

export const syncRow = internalMutation({
  args: { source: tipSourceValidator, rowId: v.string() },
  returns: v.union(v.null(), resultValidator),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId(args.source, args.rowId)
    if (!id) return null
    return syncTipCounts(ctx, args.source as TipSource, id)
  },
})

export const syncReceipt = internalMutation({
  args: { receiptId: v.id('tabReceipts') },
  returns: v.union(v.null(), resultValidator),
  handler: async (ctx, args) => syncTipCountsForReceipt(ctx, args.receiptId),
})

/**
 * Counts every existing tip row: `tips`, then `highlightTips`, a page of
 * `BACKFILL_BATCH` rows per step, rescheduling itself until both are done.
 * Each row is synced exactly as its next status change would sync it, so
 * rows already counted are left as they are: a second run, or a run beside
 * live tips, changes nothing. A finished run does nothing until `restart`.
 */
export const backfill = internalMutation({
  args: { restart: v.optional(v.boolean()) },
  returns: v.object({
    source: tipSourceValidator,
    rows: v.number(),
    changed: v.number(),
    done: v.boolean(),
    /** The start of the run this call worked on, the same in each step. */
    startedAt: v.number(),
  }),
  handler: async (ctx, args) => {
    const now = Date.now()
    let state = await ctx.db
      .query('countsBackfills')
      .withIndex('by_key', (q) => q.eq('key', 'counts'))
      .unique()
    if (!state || args.restart) {
      const fresh = {
        key: 'counts' as const,
        source: 'tips' as const,
        cursor: null,
        rows: 0,
        changed: 0,
        startedAt: now,
        updatedAt: now,
      }
      if (state) await ctx.db.replace(state._id, fresh)
      else await ctx.db.insert('countsBackfills', fresh)
      state = (await ctx.db
        .query('countsBackfills')
        .withIndex('by_key', (q) => q.eq('key', 'counts'))
        .unique())!
    }
    if (state.finishedAt !== undefined) {
      return {
        source: state.source,
        rows: state.rows,
        changed: state.changed,
        done: true,
        startedAt: state.startedAt,
      }
    }
    const source = state.source as TipSource
    const read = (cursor: string | null) =>
      ctx.db.query(source).paginate({ numItems: BACKFILL_BATCH, cursor })
    // A position saved before a schema or index change may no longer be a
    // valid cursor: this table's pass starts again (safe: rows are idempotent).
    const page = await read(state.cursor).catch(() => read(null))
    let changed = 0
    for (const row of page.page) {
      const result = await syncTipCounts(ctx, source, row._id, now)
      if (result.changed) changed++
    }
    const next = !page.isDone
      ? { source, cursor: page.continueCursor }
      : source === 'tips'
        ? { source: 'highlightTips' as const, cursor: null }
        : null
    await ctx.db.patch(state._id, {
      ...(next ?? { cursor: null, finishedAt: now }),
      rows: state.rows + page.page.length,
      changed: state.changed + changed,
      updatedAt: now,
    })
    if (next) await ctx.scheduler.runAfter(0, internal.counts.backfill, {})
    return {
      source,
      rows: state.rows + page.page.length,
      changed: state.changed + changed,
      done: next === null,
      startedAt: state.startedAt,
    }
  },
})

/**
 * Copies one article's public figure; true if it changed. Below the floor
 * the copy holds no row, and a figure that falls below it is removed.
 */
async function snapshotArticle(
  ctx: MutationCtx,
  stats: Doc<'articleTipStats'>,
  day: string
): Promise<boolean> {
  const copy = await ctx.db
    .query('articleTipSnapshots')
    .withIndex('by_article', (q) => q.eq('articleId', stats.articleId))
    .unique()
  const pub = publicArticleOf(stats)
  if (!pub) {
    if (!copy) return false
    await ctx.db.delete(copy._id)
    return true
  }
  if (
    copy &&
    copy.label === pub.label &&
    copy.count === pub.count &&
    copy.dollars === undefined
  )
    return false
  // A row copied before amounts left the figure loses its `dollars` here.
  if (copy) await ctx.db.patch(copy._id, { ...pub, dollars: undefined, day })
  else
    await ctx.db.insert('articleTipSnapshots', {
      articleId: stats.articleId,
      ...pub,
      day,
    })
  return true
}

/**
 * Copies one line's figure for its writer (no floor) to the writer's own
 * copy, in the same daily run as the public one, so the writer's view moves
 * once a day too and never at the moment of a tip. A line with no counted
 * tip has no row there, and one that falls to none is removed.
 */
async function snapshotWriterLine(
  ctx: MutationCtx,
  stats: Doc<'passageStats'>,
  day: string
): Promise<void> {
  const copy = await ctx.db
    .query('writerLineSnapshots')
    .withIndex('by_article_passage', (q) =>
      q.eq('articleId', stats.articleId).eq('passageId', stats.passageId)
    )
    .unique()
  const own = writerLineOf(stats)
  if (own.count === 0) {
    // A line with no counted tip left has no row in the writer's copy.
    if (copy) await ctx.db.delete(copy._id)
    return
  }
  if (
    copy &&
    copy.label === own.label &&
    copy.count === own.count &&
    copy.quote === stats.quote &&
    copy.authorId === stats.authorId
  )
    return
  const fields = { ...own, authorId: stats.authorId, quote: stats.quote, day }
  if (copy) await ctx.db.patch(copy._id, fields)
  else
    await ctx.db.insert('writerLineSnapshots', {
      articleId: stats.articleId,
      passageId: stats.passageId,
      ...fields,
    })
}

/** Copies one line's public figure; true if it changed. */
async function snapshotPassage(
  ctx: MutationCtx,
  stats: Doc<'passageStats'>,
  day: string
): Promise<boolean> {
  await snapshotWriterLine(ctx, stats, day)
  const copy = await ctx.db
    .query('passageTipSnapshots')
    .withIndex('by_article_passage', (q) =>
      q.eq('articleId', stats.articleId).eq('passageId', stats.passageId)
    )
    .unique()
  const pub = publicLineOf(stats)
  if (
    copy
      ? copy.label === pub.label &&
        copy.count === pub.count &&
        copy.quote === stats.quote
      : pub.count === 0
  )
    return false
  if (copy) await ctx.db.patch(copy._id, { ...pub, quote: stats.quote, day })
  else
    await ctx.db.insert('passageTipSnapshots', {
      articleId: stats.articleId,
      passageId: stats.passageId,
      authorId: stats.authorId,
      ...pub,
      quote: stats.quote,
      day,
    })
  return true
}

/**
 * Copies one (sharer, line) reader count to the sharer's copy; true if it
 * changed. Below two readers the copy holds no row, and one that falls below
 * two is removed.
 */
async function snapshotShareLine(
  ctx: MutationCtx,
  stats: Doc<'shareLineStats'>,
  day: string
): Promise<boolean> {
  const copy = await ctx.db
    .query('shareLineSnapshots')
    .withIndex('by_sharer_line', (q) =>
      q
        .eq('sharerId', stats.sharerId)
        .eq('articleId', stats.articleId)
        .eq('passageId', stats.passageId)
    )
    .unique()
  if (stats.readers < MIN_CONTRIBUTORS) {
    if (!copy) return false
    await ctx.db.delete(copy._id)
    return true
  }
  if (copy && copy.readers === stats.readers) return false
  if (copy) await ctx.db.patch(copy._id, { readers: stats.readers, day })
  else
    await ctx.db.insert('shareLineSnapshots', {
      sharerId: stats.sharerId,
      articleId: stats.articleId,
      passageId: stats.passageId,
      readers: stats.readers,
      day,
    })
  return true
}

/** Shared lines one `mySharedLines` read returns at most. */
export const MAX_SHARED_LINES = 50

/**
 * Distinct articles one `mySharedLines` read opens. Each line's text is
 * found in its article's current content (up to `MAX_DOCUMENT_JSON_BYTES`,
 * 800 KiB), so this keeps one read under Convex's per-function read limit.
 * Rows of further articles are left out of the answer, most-read first.
 */
export const MAX_SHARED_LINE_ARTICLES = 12

const sharedLineValidator = v.object({
  articleId: v.id('articles'),
  passageId: v.string(),
  readers: v.number(),
  /** The caller's own link code for this line: the row opens `/p/<code>`. */
  code: v.string(),
  /** The line as the article has it now; null when changed or gone. */
  line: v.union(v.string(), v.null()),
  articleTitle: v.string(),
  writerName: v.string(),
  /** The article's own address. */
  href: v.string(),
})

/**
 * The caller's shared lines that brought tips back, as of the last daily
 * copy: per line, the distinct readers whose tips came through the
 * caller's link, only from `MIN_CONTRIBUTORS` readers; the most first, then
 * by passage id, which does not follow time. With each: the caller's own
 * code for the line, the line's current text (found as `shares.resolve`
 * finds it, null when changed or gone), and the article's title, writer and
 * address. A count only: no amounts, no times, nobody who tipped named.
 * What stays inferable: a sharer who sends a line to exactly two people and
 * sees 2 knows both tipped. Own rows only; signed out: none. A line whose
 * article is no longer public, or whose own link row is gone, is left out.
 *
 * Not in use, and kept for a later choice: it can only name lines with an old
 * personal link, and `shares.create` makes none since 29 December 2026.
 */
export const mySharedLines = query({
  args: {},
  returns: v.array(sharedLineValidator),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return []
    const rows = await ctx.db
      .query('shareLineSnapshots')
      .withIndex('by_sharer_readers', (q) =>
        q.eq('sharerId', userId).gte('readers', MIN_CONTRIBUTORS)
      )
      .order('desc')
      .take(MAX_SHARED_LINES)
    type Opened = {
      article: Doc<'articles'>
      text: Shareable | null
      writerName: string
      href: string
    } | null
    const opened = new Map<string, Opened>()
    const out: Array<Infer<typeof sharedLineValidator>> = []
    for (const row of rows) {
      const key = String(row.articleId)
      if (!opened.has(key)) {
        if (opened.size >= MAX_SHARED_LINE_ARTICLES) continue
        const article = await ctx.db.get(row.articleId)
        if (!isPublic(article)) {
          opened.set(key, null)
        } else {
          const author = await ctx.db.get(article.authorId)
          const username = author?.username ?? article.authorUsername
          opened.set(key, {
            article,
            text: readShareable(article.content),
            writerName: await writtenBy(
              ctx,
              article._id,
              author?.name ?? article.authorName ?? username
            ),
            href: `/${username}/${article.slug}`,
          })
        }
      }
      const found = opened.get(key)
      if (!found) continue
      const share = await ctx.db
        .query('shares')
        .withIndex('by_article_passage_sharer', (q) =>
          q
            .eq('articleId', row.articleId)
            .eq('passageId', row.passageId)
            .eq('createdBy', userId)
        )
        .first()
      if (!share) continue
      out.push({
        articleId: row.articleId,
        passageId: row.passageId,
        readers: row.readers,
        code: share.code,
        line: await currentLineText(share, found.article, found.text),
        articleTitle: found.article.title,
        writerName: found.writerName,
        href: found.href,
      })
    }
    return out
  },
})

/**
 * The daily cron: starts today's copy unless one started today is still
 * running or today's is done. A run left unfinished on an earlier day (a
 * step that failed) is replaced by a fresh run, so the public figures never
 * freeze; copying is idempotent, so starting over loses nothing. The run
 * continues in `snapshotStep`.
 */
export const startSnapshot = internalMutation({
  args: {},
  returns: v.union(
    v.literal('started'),
    v.literal('running'),
    v.literal('done')
  ),
  handler: async (ctx) => {
    const now = Date.now()
    const day = utcDayOf(now)
    const run = await ctx.db
      .query('countsSnapshotRuns')
      .withIndex('by_key', (q) => q.eq('key', 'daily'))
      .unique()
    if (run && run.day === day)
      return run.finishedAt === undefined ? 'running' : 'done'
    const fresh = {
      key: 'daily' as const,
      day,
      phase: 'articles' as const,
      cursor: null,
      rows: 0,
      changed: 0,
      startedAt: now,
      updatedAt: now,
    }
    // A run that stopped on an earlier day is replaced, and said once, so a
    // run that stops every day is seen in the logs.
    if (run && run.finishedAt === undefined)
      console.warn(
        `counts: the daily copy of ${run.day} stopped in phase ${run.phase}; replaced by ${day}`
      )
    if (run) await ctx.db.replace(run._id, fresh)
    else await ctx.db.insert('countsSnapshotRuns', fresh)
    await ctx.scheduler.runAfter(0, internal.counts.snapshotStep, {})
    // Daily rent-ahead renewal, alerts and the net below the follow-ups: read
    // bounded indexed rows for living backup rent, an account closed by a
    // recovery or by drift, or a sent/queued change with no outcome. When none
    // exists, schedule nothing and make zero external calls.
    const anyBackupRent = await ctx.db
      .query('passkeyBackupRent')
      .withIndex('by_living_renew', (q) => q.eq('hasLivingBackup', true))
      .first()
    const closedFor = (state: 'closed_recovery' | 'closed_drift') =>
      ctx.db
        .query('passkeyAccountGuards')
        .withIndex('by_intake', (q) => q.eq('intakeState', state))
        .first()
    const opWithStatus = (status: 'submitted' | 'queued') =>
      ctx.db
        .query('passkeyBackupOps')
        .withIndex('by_status', (q) => q.eq('status', status))
        .first()
    const anyBackupWork =
      anyBackupRent ??
      (await closedFor('closed_recovery')) ??
      (await closedFor('closed_drift')) ??
      (await opWithStatus('submitted')) ??
      (await opWithStatus('queued'))
    if (anyBackupWork) {
      await ctx.scheduler.runAfter(
        0,
        internal.passkeyBackup.renewDueBackupRent,
        {}
      )
    }
    return 'started'
  },
})

/**
 * One page of the running snapshot: copies up to `SNAPSHOT_BATCH` running
 * figures that differ from their public copies, then schedules the next
 * page. Every public copy of a run carries the run's day. Safe to repeat: a
 * copied figure is equal on the next pass and is not written again.
 */
export const snapshotStep = internalMutation({
  args: {},
  returns: v.object({
    phase: v.union(
      v.literal('articles'),
      v.literal('passages'),
      v.literal('shares')
    ),
    rows: v.number(),
    changed: v.number(),
    done: v.boolean(),
  }),
  handler: async (ctx) => {
    const now = Date.now()
    const run = await ctx.db
      .query('countsSnapshotRuns')
      .withIndex('by_key', (q) => q.eq('key', 'daily'))
      .unique()
    if (!run || run.finishedAt !== undefined) {
      return {
        phase: run?.phase ?? 'articles',
        rows: run?.rows ?? 0,
        changed: run?.changed ?? 0,
        done: true,
      }
    }
    const opts = (cursor: string | null) => ({
      numItems: SNAPSHOT_BATCH,
      cursor,
    })
    let changed = 0
    let isDone: boolean
    let continueCursor: string
    let read: number
    if (run.phase === 'articles') {
      const page = await ctx.db
        .query('articleTipStats')
        .paginate(opts(run.cursor))
        .catch(() => ctx.db.query('articleTipStats').paginate(opts(null)))
      for (const stats of page.page)
        if (await snapshotArticle(ctx, stats, run.day)) changed++
      ;({ isDone, continueCursor } = page)
      read = page.page.length
    } else if (run.phase === 'passages') {
      const page = await ctx.db
        .query('passageStats')
        .paginate(opts(run.cursor))
        .catch(() => ctx.db.query('passageStats').paginate(opts(null)))
      for (const stats of page.page)
        if (await snapshotPassage(ctx, stats, run.day)) changed++
      ;({ isDone, continueCursor } = page)
      read = page.page.length
    } else {
      const page = await ctx.db
        .query('shareLineStats')
        .paginate(opts(run.cursor))
        .catch(() => ctx.db.query('shareLineStats').paginate(opts(null)))
      for (const stats of page.page)
        if (await snapshotShareLine(ctx, stats, run.day)) changed++
      ;({ isDone, continueCursor } = page)
      read = page.page.length
    }
    const next = !isDone
      ? { phase: run.phase, cursor: continueCursor }
      : run.phase === 'articles'
        ? { phase: 'passages' as const, cursor: null }
        : run.phase === 'passages'
          ? { phase: 'shares' as const, cursor: null }
          : null
    await ctx.db.patch(run._id, {
      ...(next ?? { cursor: null, finishedAt: now }),
      rows: run.rows + read,
      changed: run.changed + changed,
      updatedAt: now,
    })
    if (next) await ctx.scheduler.runAfter(0, internal.counts.snapshotStep, {})
    return {
      phase: run.phase,
      rows: run.rows + read,
      changed: run.changed + changed,
      done: next === null,
    }
  },
})
