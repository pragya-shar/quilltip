import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * Tip counts per article and per passage (`convex/lib/counts/sync.ts`).
 * Spread into `convex/schema.ts`. Only `syncTipCounts` writes the running
 * figures; only the daily snapshot (`convex/counts.ts`) writes the public
 * copies, and public reads read only those.
 *
 * Every running figure is a total kept in the same mutation as the tip's
 * status change, never a scan. A reader figure (`distinctTippers`) counts
 * signed-in tippers only; tips without a known tipper are counted apart in
 * `unidentifiedTipCount`, so copy can say "N tips" whenever that is above 0.
 * No table keeps when a tip was made, and a public figure moves once a day,
 * so nothing public gives a tip a time finer than its day. What the change
 * between two daily copies still shows is listed in
 * `convex/lib/counts/public.ts`.
 */
const figures = {
  /** Counted tips. */
  tipCount: v.number(),
  /** Their amounts in integer US cents, at each tip's own quote. */
  tipCents: v.number(),
  /** Distinct signed-in tippers with at least one counted tip here. */
  distinctTippers: v.number(),
  /** Counted tips whose tipper is not a known signed-in user. */
  unidentifiedTipCount: v.number(),
  updatedAt: v.number(),
}

const labelValidator = v.union(v.literal('tips'), v.literal('readers'))

export const tipSourceValidator = v.union(
  v.literal('tips'),
  v.literal('highlightTips')
)

export const countsTables = {
  /**
   * What one tip row adds to the figures now: the idempotency record. A sync
   * compares the row's current state with this entry and applies only the
   * difference, so a retry, a replayed event or a repeated status change
   * writes nothing. The article, passage and reader are fixed when the row is
   * first counted, so a later edit of the article never moves a tip.
   */
  tipCountEntries: defineTable({
    source: tipSourceValidator,
    rowId: v.string(),
    articleId: v.id('articles'),
    passageId: v.union(v.string(), v.null()),
    /**
     * `u:<userId>` for a signed-in tipper; `w:<SHA-256 of the address>` for
     * a wallet tip paid with no account; null when not known.
     */
    readerKey: v.union(v.string(), v.null()),
    /**
     * The sharer whose personal link the tip came from, and the line that
     * link shared, fixed when the row is first counted; unset when the tip
     * came from no checked link.
     */
    sharerId: v.optional(v.id('users')),
    sharedPassageId: v.optional(v.string()),
    /** True while the row adds `cents` and one tip to the figures. */
    live: v.boolean(),
    cents: v.number(),
    /** The state the figures were last changed from. */
    syncedState: v.string(),
    updatedAt: v.number(),
  })
    .index('by_source_row', ['source', 'rowId'])
    .index('by_article', ['articleId']),

  articleTipStats: defineTable({
    articleId: v.id('articles'),
    ...figures,
  }).index('by_article', ['articleId']),

  passageStats: defineTable({
    articleId: v.id('articles'),
    passageId: v.string(),
    /** The writer the tips paid (the tip rows' `authorId`), for a writer's lines. */
    authorId: v.id('users'),
    ...figures,
    /**
     * The passage's normalized text when first counted. Server only: used to
     * find the passage in the current article text, never returned; a list
     * shows only the current text, and nothing when the passage is gone.
     */
    quote: v.union(v.string(), v.null()),
  }).index('by_article_passage', ['articleId', 'passageId']),

  /**
   * Per (sharer, shared line): the distinct known readers whose counted tips
   * came from that sharer's personal link to that line. Readers only: no
   * amounts, no tips, and no tipper is ever returned. No new personal link is
   * made since 29 December 2026 (`convex/shares.ts`); this table and the two
   * below are kept for a later choice.
   */
  shareLineStats: defineTable({
    sharerId: v.id('users'),
    articleId: v.id('articles'),
    passageId: v.string(),
    readers: v.number(),
    updatedAt: v.number(),
  }).index('by_sharer_line', ['sharerId', 'articleId', 'passageId']),

  /**
   * One row per (sharer, line, reader): how many of that reader's counted
   * tips came through the link. `shareLineStats.readers` moves when it goes
   * from 0 to 1 or back. Rows at 0 stay.
   */
  shareReaderMemberships: defineTable({
    sharerId: v.id('users'),
    articleId: v.id('articles'),
    passageId: v.string(),
    readerKey: v.string(),
    liveTips: v.number(),
  }).index('by_key', ['sharerId', 'articleId', 'passageId', 'readerKey']),

  /**
   * The sharer's copy of `shareLineStats`, as of the last daily copy: a row
   * only from two readers, removed when the line falls below two.
   */
  shareLineSnapshots: defineTable({
    sharerId: v.id('users'),
    articleId: v.id('articles'),
    passageId: v.string(),
    readers: v.number(),
    day: v.string(),
  })
    .index('by_sharer_line', ['sharerId', 'articleId', 'passageId'])
    .index('by_sharer_readers', ['sharerId', 'readers', 'passageId']),

  /**
   * An article's public figure as of the last daily copy
   * (`convex/lib/counts/public.ts`): a count with its label, only from two
   * contributors; no row below that. No amount. `dollars` is left from the
   * earlier design on rows copied before 1 December 2026; the next copy of
   * the row clears it, and no read returns it.
   */
  articleTipSnapshots: defineTable({
    articleId: v.id('articles'),
    label: labelValidator,
    count: v.number(),
    dollars: v.optional(v.number()),
    day: v.string(),
  }).index('by_article', ['articleId']),

  /**
   * A line's public figure as of the last daily copy: a count with its
   * label, 0 below two contributors. Ordered for public lists by count,
   * then by passage id, which does not follow time.
   */
  passageTipSnapshots: defineTable({
    articleId: v.id('articles'),
    passageId: v.string(),
    authorId: v.id('users'),
    label: labelValidator,
    count: v.number(),
    day: v.string(),
    /** Copied from `passageStats.quote`; server only, never returned. */
    quote: v.union(v.string(), v.null()),
  })
    .index('by_article_passage', ['articleId', 'passageId'])
    .index('by_article_count', ['articleId', 'count', 'passageId'])
    .index('by_author_count', ['authorId', 'count', 'passageId'])
    .index('by_count', ['count', 'passageId']),

  /**
   * A line's figure for its writer alone, as of the last daily copy: the
   * count with its label and no floor (`writerLineOf`). Only the writer's
   * own reads (`convex/writerLines.ts`) read it; no public read does. Like
   * every copy it keeps a day and no time. It holds no row for a line at 0.
   */
  writerLineSnapshots: defineTable({
    articleId: v.id('articles'),
    passageId: v.string(),
    authorId: v.id('users'),
    label: labelValidator,
    count: v.number(),
    day: v.string(),
    /** Copied from `passageStats.quote`; server only, never returned. */
    quote: v.union(v.string(), v.null()),
  })
    .index('by_article_passage', ['articleId', 'passageId'])
    .index('by_article_count', ['articleId', 'count', 'passageId'])
    .index('by_author_count', ['authorId', 'count', 'passageId']),

  /**
   * The daily snapshot's position (one row, key `daily`): `articleTipStats`
   * first, then `passageStats`. A run copies each running figure that
   * differs from its public copy; a run already finished today does nothing.
   */
  countsSnapshotRuns: defineTable({
    key: v.literal('daily'),
    day: v.string(),
    phase: v.union(
      v.literal('articles'),
      v.literal('passages'),
      v.literal('shares')
    ),
    cursor: v.union(v.string(), v.null()),
    /** Rows read, and public copies written, in this run. */
    rows: v.number(),
    changed: v.number(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_key', ['key']),

  /**
   * One row per (scope, reader): how many of that reader's tips are counted
   * in the scope. `distinctTippers` moves when `liveTips` goes from 0 to 1 or
   * back. Rows at 0 stay, so nothing is deleted under concurrency.
   */
  tipperMemberships: defineTable({
    scope: v.union(v.literal('article'), v.literal('passage')),
    articleId: v.id('articles'),
    passageId: v.union(v.string(), v.null()),
    readerKey: v.string(),
    liveTips: v.number(),
  }).index('by_scope_key', ['scope', 'articleId', 'passageId', 'readerKey']),

  /**
   * The backfill's position (one row, key `counts`): `tips` first, then
   * `highlightTips`. Each row is synced exactly as a status change would sync
   * it, so a second run, or a run beside live tips, changes nothing.
   */
  countsBackfills: defineTable({
    key: v.literal('counts'),
    source: tipSourceValidator,
    cursor: v.union(v.string(), v.null()),
    /** Rows synced, and rows whose figures changed, in this run. */
    rows: v.number(),
    changed: v.number(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_key', ['key']),
}
