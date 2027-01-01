import type { QueryCtx } from '../_generated/server'
import type { Id } from '../_generated/dataModel'
import type { AccountOf } from './enrich'
import { getPublishedArticle } from './publishedArticle'

/** Only build destinations that the public username/slug article route can read. */
export async function getTipArticleSummary(
  ctx: QueryCtx,
  articleId: Id<'articles'>,
  accountOf: AccountOf = (id) => ctx.db.get(id)
) {
  const article = await getPublishedArticle(ctx, articleId)
  if (!article) return null
  const author = await accountOf(article.authorId)
  if (!author?.username || !article.slug) return null
  return {
    title: article.title,
    slug: article.slug,
    authorUsername: author.username,
  }
}
