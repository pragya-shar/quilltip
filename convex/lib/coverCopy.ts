import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

/**
 * The smaller copy of a published article's cover, for phones
 * (`coverCopies`). The cover and its address stay as they are: a phone takes
 * the copy where there is one (`coverSmall`), and every wider screen, share
 * preview and card takes the cover.
 */
function coverCopiesOf(ctx: QueryCtx, articleId: Id<'articles'>) {
  return ctx.db
    .query('coverCopies')
    .withIndex('by_article', (q) => q.eq('articleId', articleId))
}

/**
 * The address of the smaller copy, or null. Null for an article that is not
 * published, and when the copy was made from another cover than the article
 * has now: whatever changed the cover, an old copy never shows again.
 */
export async function smallCover(
  ctx: QueryCtx,
  article: Pick<Doc<'articles'>, '_id' | 'coverImage' | 'published'>
): Promise<string | null> {
  if (!article.published || !article.coverImage) return null
  const copy = await coverCopiesOf(ctx, article._id).first()
  if (!copy || copy.cover !== article.coverImage) return null
  return ctx.storage.getUrl(copy.storageId)
}

/**
 * Removes an article's copy and its file, for a cover that is changed or
 * removed and for an article that is deleted. The cover's own file is not
 * touched.
 */
export async function dropCoverCopy(
  ctx: MutationCtx,
  articleId: Id<'articles'>
) {
  for (const copy of await coverCopiesOf(ctx, articleId).collect()) {
    await ctx.db.delete(copy._id)
    // A file that is already gone must not stop the writer's own change.
    if (await ctx.db.system.get(copy.storageId))
      await ctx.storage.delete(copy.storageId)
  }
}
