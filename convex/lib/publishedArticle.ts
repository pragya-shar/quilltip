import type { QueryCtx } from '../_generated/server'
import type { Doc, Id } from '../_generated/dataModel'

/**
 * The article as it is now, only while it is published. Reads that name the
 * article a tip, highlight or collectible points to go through this, so an
 * article that is not published gives no current title, slug, excerpt, cover
 * or handle to anyone, whoever asks and whoever owns the row (#969, #972).
 * A row keeps what was stored with it when it was made.
 */
export async function getPublishedArticle(
  ctx: Pick<QueryCtx, 'db'>,
  articleId: Id<'articles'>
): Promise<Doc<'articles'> | null> {
  const article = await ctx.db.get(articleId)
  return article?.published ? article : null
}
