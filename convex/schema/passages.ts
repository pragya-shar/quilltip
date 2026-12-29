import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * Passage share links (`/p/<code>`, `convex/shares.ts`). Spread into
 * `convex/schema.ts`.
 */
export const passagesTables = {
  shares: defineTable({
    /** 8 characters from `SHARE_CODE_ALPHABET`. */
    code: v.string(),
    /**
     * `canonical`: one row per line for everybody, its code keyed from the
     * article and the passage with a server secret (`canonicalCode`). A line
     * that occurs more than once has one row per version of the text.
     * `personal`: made by a signed-in person before 29 December 2026; a
     * random code per sharer. None is made any more; the links still work.
     */
    kind: v.union(v.literal('canonical'), v.literal('personal')),
    articleId: v.id('articles'),
    /**
     * The passage's id at share time (`lib/passages/sentences.ts`). Null once
     * the quote is cleared: a cleared row keeps only its code and article.
     */
    passageId: v.union(v.string(), v.null()),
    /** Sentence indexes in the canonical text at share time (inclusive). */
    sentenceStart: v.union(v.number(), v.null()),
    sentenceEnd: v.union(v.number(), v.null()),
    /**
     * The passage's normalized text at share time, at most 500 characters.
     * Server only: used to find the sentence again, never returned to a
     * client, and set to null once it no longer matches the published text.
     */
    quote: v.union(v.string(), v.null()),
    /** The article's `contentVersion` at share time. */
    contentVersion: v.union(v.number(), v.null()),
    /** The sharer of an old personal code. Never returned by `resolve`. */
    createdBy: v.optional(v.id('users')),
    createdAt: v.number(),
    /** When the quote was last confirmed against the article (`sweep`). */
    checkedAt: v.number(),
    /**
     * When the quote and passage fields were cleared. The sweep deletes the
     * row `CLEARED_SHARE_RETENTION_MS` later.
     */
    clearedAt: v.optional(v.number()),
  })
    .index('by_code', ['code'])
    .index('by_article_passage_sharer', [
      'articleId',
      'passageId',
      'createdBy',
    ]),

  /**
   * Codes of deleted share rows. A code here is never issued again, so a
   * link to a deleted share can only ever answer like an unknown code. One
   * small row per deleted share.
   */
  retiredShareCodes: defineTable({
    code: v.string(),
    retiredAt: v.number(),
  }).index('by_code', ['code']),

  /** The sweep's position over `shares` (one row, key `shares`). */
  shareSweeps: defineTable({
    key: v.literal('shares'),
    /** The page the walk is on (null: the start of a pass). */
    cursor: v.union(v.string(), v.null()),
    /** Inside that page, the last share handled when a step stopped early. */
    resumeAfter: v.optional(v.id('shares')),
    lastRunAt: v.number(),
    lastPassAt: v.optional(v.number()),
    /** Shares whose check threw, in all; and the latest such article. */
    failures: v.optional(v.number()),
    lastFailedArticleId: v.optional(v.id('articles')),
    lastFailureAt: v.optional(v.number()),
  }).index('by_key', ['key']),
}
