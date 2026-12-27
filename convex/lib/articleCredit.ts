import type { Infer } from 'convex/values'
import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import type { libraryCredit, sampleCredit } from '../schema/articleCredits'

export type ArticleCredit =
  | Infer<typeof libraryCredit>
  | Infer<typeof sampleCredit>

/**
 * Who wrote this article, when that is not the account it stands under; null
 * for every article its own account wrote. The account is still who is paid:
 * never put `author` where a screen names the one who receives a tip.
 */
export async function creditOf(
  ctx: Pick<QueryCtx, 'db'>,
  articleId: Id<'articles'>
): Promise<ArticleCredit | null> {
  const row = await ctx.db
    .query('articleCredits')
    .withIndex('by_article', (q) => q.eq('articleId', articleId))
    .first()
  if (!row) return null
  if (row.kind === 'sample') return { kind: 'sample' }
  const { author, work, book, year, shortened, sourceName, sourceUrl } = row
  return {
    kind: 'library',
    author,
    work,
    book,
    year,
    shortened,
    sourceName,
    sourceUrl,
  }
}
