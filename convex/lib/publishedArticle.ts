import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'

/** Historical rows can name the current article only while it is public. */
export async function getPublishedArticle(
  ctx: Pick<QueryCtx, 'db'>,
  articleId: Id<'articles'>
) {
  const article = await ctx.db.get(articleId)
  return article?.published === true ? article : null
}

/** Optional receipt links must fit after the historical data has been read. */
export function receiptArticlePublication(ctx: QueryCtx) {
  const cache = new Map<Id<'articles'>, boolean>()
  return async (id: Id<'articles'>): Promise<boolean> => {
    const cached = cache.get(id)
    if (cached !== undefined) return cached
    const { bytesRead, documentsRead, databaseQueries } =
      await ctx.meta.getTransactionMetrics()
    // A legacy article can occupy 1 MiB. Leave some room for query overhead.
    if (
      bytesRead.remaining <= 2 * 1024 * 1024 ||
      documentsRead.remaining <= 1 ||
      databaseQueries.remaining <= 1
    )
      return false
    const published = (await getPublishedArticle(ctx, id)) !== null
    cache.set(id, published)
    return published
  }
}
