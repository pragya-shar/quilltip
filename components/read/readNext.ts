import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { nextLibraryText } from '@/lib/library/nextText'
import type { LibraryText } from '@/lib/library/texts'
import { cachedFor } from '@/lib/seo/keptAnswers'
import { getLibraryTexts } from '@/lib/seo/publicContent'
import { publicQuery } from '@/lib/seo/publicQuery'
import { READ_LIMIT_MS, withinReadLimit } from '@/shell/public/boundedRead'
import type { PublishedArticle, ReadNextItem } from './readModel'

/** Read next is below the article: it never holds the page for long. */
export const READ_NEXT_LIMIT_MS = 400

/**
 * Read next's time, out of the page's one limit: at most its own short
 * limit, and never past what the article read left (none: no read).
 */
export function readNextBudget(elapsedMs: number): number {
  return Math.max(0, Math.min(READ_NEXT_LIMIT_MS, READ_LIMIT_MS - elapsedMs))
}

/**
 * The list serves every visitor of an article for a minute. An article hidden
 * in that minute may still be named; its link then says it is not there.
 */
const readList = cachedFor(
  (limitMs, articleId: Id<'articles'>) =>
    publicQuery(limitMs, api.articles.getReadNextArticles, { articleId }),
  'read-next-v1',
  60
)

/**
 * Read next, on the server, so the links are in the first response. It has
 * a short limit of its own; a late or failed read leaves the list
 * out, and the article is never held for it.
 */
export async function readNextFor(
  articleId: string,
  limitMs: number = READ_NEXT_LIMIT_MS
): Promise<ReadNextItem[]> {
  if (limitMs <= 0) return []
  try {
    const items = await withinReadLimit(
      readList(limitMs, articleId as Id<'articles'>),
      limitMs
    )
    return items.map((item) => ({
      id: item.id,
      title: item.title,
      href: `/${item.username}/${item.slug}`,
      opening: item.opening,
    }))
  } catch {
    return []
  }
}

/**
 * Under a text of the Quilltip Library, the next one of its list that can be
 * opened. Any other article asks nothing. A late or failed answer names no
 * text, as `readNextFor` does.
 */
export async function libraryNextFor(
  article: Pick<PublishedArticle, 'credit' | 'slug' | 'author'>,
  limitMs: number = READ_NEXT_LIMIT_MS
): Promise<LibraryText | null> {
  if (article.credit?.kind !== 'library' || limitMs <= 0) return null
  try {
    const open = await withinReadLimit(getLibraryTexts(), limitMs)
    return open
      ? nextLibraryText(article.author.username, article.slug, open)
      : null
  } catch {
    return null
  }
}
