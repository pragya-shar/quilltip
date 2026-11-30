/**
 * A frozen copy of the browse ranking before #818: it ranks by the stored
 * `tipCount` of each article. The comparison script (compare-818.ts) uses it
 * to print the old order next to the new one. Never imported by the app.
 * legacy-sort.test.ts proves it equal to the function it copies.
 */
type BrowseView = 'latest' | 'trending' | 'featured'
type BrowseSort = 'newest' | 'oldest' | 'most_tipped' | 'title'

type BrowseSortableArticle = {
  title?: string
  publishedAt?: number
  tipCount?: number
  highlightCount?: number
}

type BrowseSortMeta = {
  featuredFallback?: boolean
  trendingFallback?: boolean
}

function engagementScore(article: BrowseSortableArticle): number {
  return (article.tipCount ?? 0) * 3 + (article.highlightCount ?? 0)
}

function comparePublishedAtDesc(
  a: BrowseSortableArticle,
  b: BrowseSortableArticle
): number {
  return (b.publishedAt ?? 0) - (a.publishedAt ?? 0)
}

function comparePublishedAtAsc(
  a: BrowseSortableArticle,
  b: BrowseSortableArticle
): number {
  return (a.publishedAt ?? 0) - (b.publishedAt ?? 0)
}

function sortByLatest<T extends BrowseSortableArticle>(
  articles: T[],
  sort: BrowseSort
): T[] {
  const copy = [...articles]
  if (sort === 'title') {
    copy.sort(
      (a, b) =>
        (a.title ?? '').localeCompare(b.title ?? '', 'en', {
          sensitivity: 'base',
        }) || comparePublishedAtDesc(a, b)
    )
    return copy
  }
  if (sort === 'oldest') {
    copy.sort(comparePublishedAtAsc)
    return copy
  }
  if (sort === 'most_tipped') {
    copy.sort((a, b) => {
      const tipDiff = (b.tipCount ?? 0) - (a.tipCount ?? 0)
      if (tipDiff !== 0) return tipDiff
      return comparePublishedAtDesc(a, b)
    })
    return copy
  }
  copy.sort(comparePublishedAtDesc)
  return copy
}

export function legacySortArticlesForBrowse<T extends BrowseSortableArticle>(
  articles: T[],
  view: BrowseView,
  sort: BrowseSort
): { articles: T[]; meta: BrowseSortMeta } {
  const meta: BrowseSortMeta = {}

  if (view === 'latest') {
    return { articles: sortByLatest(articles, sort), meta }
  }

  if (view === 'featured') {
    const tipped = articles.filter((a) => (a.tipCount ?? 0) > 0)
    if (tipped.length === 0) {
      meta.featuredFallback = true
      return { articles: sortByLatest(articles, 'newest'), meta }
    }
    const sorted = [...tipped].sort((a, b) => {
      const tipDiff = (b.tipCount ?? 0) - (a.tipCount ?? 0)
      if (tipDiff !== 0) return tipDiff
      return comparePublishedAtDesc(a, b)
    })
    return { articles: sorted, meta }
  }

  const scored = [...articles].sort((a, b) => {
    const scoreDiff = engagementScore(b) - engagementScore(a)
    if (scoreDiff !== 0) return scoreDiff
    return comparePublishedAtDesc(a, b)
  })

  if (scored.every((a) => engagementScore(a) === 0)) {
    meta.trendingFallback = true
    return { articles: sortByLatest(articles, 'newest'), meta }
  }

  return { articles: scored, meta }
}
