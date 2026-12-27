import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** What an article's credit says, without the article it belongs to. */
export const libraryCredit = v.object({
  /** A text in the public domain, by someone who is not on Quilltip. */
  kind: v.literal('library'),
  author: v.string(),
  /** The text's own title, which the article's title may shorten. */
  work: v.string(),
  book: v.string(),
  /** When it was first published. */
  year: v.number(),
  /** Quilltip left parts of the text out. */
  shortened: v.boolean(),
  sourceName: v.string(),
  sourceUrl: v.string(),
})
export const sampleCredit = v.object({
  /** A piece written to test Quilltip. It has no author to name. */
  kind: v.literal('sample'),
})

/**
 * Who wrote an article that Quilltip put up itself. The account the article
 * stands under takes its tips and never wrote it, so the two are always said
 * apart. One row per article at most; an article with no row was written by
 * its account. A table of its own, not a field of `articles`, so that an
 * earlier release can run over the same rows. Read only through
 * `convex/lib/articleCredit.ts`. Spread into `convex/schema.ts`.
 */
export const articleCreditTables = {
  articleCredits: defineTable(
    v.union(
      libraryCredit.extend({ articleId: v.id('articles') }),
      sampleCredit.extend({ articleId: v.id('articles') })
    )
  ).index('by_article', ['articleId']),
}
