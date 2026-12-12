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
