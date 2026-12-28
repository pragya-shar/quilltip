import type { MetadataRoute } from 'next'
import type { FunctionReturnType } from 'convex/server'
import { api } from '@/convex/_generated/api'
import { goodAnswerFor } from '@/lib/seo/keptAnswers'
import { getLibraryTexts } from '@/lib/seo/publicContent'
import { publicQuery } from '@/lib/seo/publicQuery'
import { buildSitemap, type SitemapArticle } from '@/lib/seo/sitemapEntries'

// Built per request, from a list of articles that may be an hour old.
export const dynamic = 'force-dynamic'

type SitemapPage = FunctionReturnType<typeof api.articles.listSitemapEntries>

/** The one page size the backend takes. */
const PAGE_SIZE = 100
// Well under the 50,000-URL limit for a single sitemap file.
const MAX_PAGES = 200
/** How long one page may take. A crawler waits longer than a reader. */
const PAGE_LIMIT_MS = 10_000

/**
 * All published articles, read at most once an hour: the backend loads each of
 * them in full to list it. So a new article is in the sitemap within the hour,
 * and one taken down leaves it within the hour. A read that failed, or found
 * nothing, is not kept.
 */
const readArticles = goodAnswerFor(
  async (limitMs) => {
    const articles: SitemapArticle[] = []
    let cursor: string | null = null
    for (let i = 0; i < MAX_PAGES; i++) {
      const result: SitemapPage = await publicQuery(
        limitMs,
        api.articles.listSitemapEntries,
        { paginationOpts: { numItems: PAGE_SIZE, cursor } }
      )
      articles.push(...result.page)
      if (result.isDone) break
      cursor = result.continueCursor
    }
    return articles
  },
  (articles) => articles.length > 0,
  'sitemap-articles-v1',
  60 * 60
)

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // A read that failed is not a yes.
  const libraryOpen = Boolean(await getLibraryTexts())
  try {
    return buildSitemap(await readArticles(PAGE_LIMIT_MS), libraryOpen)
  } catch (error) {
    // Backend unreachable: still serve the static public pages.
    console.error('Sitemap data fetch failed', error)
    return buildSitemap(null, libraryOpen)
  }
}
