import {
  compareNewest,
  type RankingKey,
  type RankingMeta,
  type RankingTally,
} from './browseRanking'
import type { ReadingRoomRank } from './readingRoomIndex'

export type BrowseView = 'latest' | 'trending' | 'featured'
export type BrowseSort = 'newest' | 'oldest' | 'most_tipped' | 'title'

export type BrowseSortableArticle = {
  title?: string
  publishedAt?: number
  highlightCount?: number
}

export type BrowseSortMeta = RankingMeta & {
  featuredFallback?: boolean
  trendingFallback?: boolean
}

/**
 * The tip counts of one listing (lib/browseRanking.ts). `tallyOf` returns
 * undefined for an article outside the counted window; the stored
 * `tipCount` is never read.
 */
export type BrowseRanking<T> = {
  keyOf: (article: T) => RankingKey
  tallyOf: (article: T) => RankingTally | undefined
  meta: RankingMeta
}

/** No counts: every article is outside the window (no tip ranks). */
export function unrankedBrowse<T>(keyOf: (article: T) => RankingKey) {
  return { keyOf, tallyOf: () => undefined, meta: {} } as BrowseRanking<T>
}

function tipsOf<T>(ranking: BrowseRanking<T>, article: T): number {
  return ranking.tallyOf(article)?.count ?? 0
}

/** The trending score: 3 per counted tip in the window, plus highlights. */
export function engagementScore<T extends BrowseSortableArticle>(
  article: T,
  ranking: BrowseRanking<T>
): number {
  return tipsOf(ranking, article) * 3 + (article.highlightCount ?? 0)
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
  sort: BrowseSort,
  ranking: BrowseRanking<T>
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
    // The window by count, then every other article newest first.
    const newest = (a: T, b: T) =>
      compareNewest(ranking.keyOf(a), ranking.keyOf(b))
    const counted = copy.filter((a) => ranking.tallyOf(a) !== undefined)
    const rest = copy.filter((a) => ranking.tallyOf(a) === undefined)
    counted.sort(
      (a, b) => tipsOf(ranking, b) - tipsOf(ranking, a) || newest(a, b)
    )
    return [...counted, ...rest.sort(newest)]
  }
  copy.sort(comparePublishedAtDesc)
  return copy
}

export function sortArticlesForBrowse<T extends BrowseSortableArticle>(
  articles: T[],
  view: BrowseView,
  sort: BrowseSort,
  ranking: BrowseRanking<T>
): { articles: T[]; meta: BrowseSortMeta } {
  const meta: BrowseSortMeta = { ...ranking.meta }
  const newest = (a: T, b: T) =>
    compareNewest(ranking.keyOf(a), ranking.keyOf(b))

  if (view === 'latest') {
    return { articles: sortByLatest(articles, sort, ranking), meta }
  }

  if (view === 'featured') {
    // Only a counted article with a counted tip is Featured.
    const tipped = articles.filter((a) => tipsOf(ranking, a) > 0)
    if (tipped.length === 0) {
      meta.featuredFallback = true
      return { articles: sortByLatest(articles, 'newest', ranking), meta }
    }
    const sorted = [...tipped].sort(
      (a, b) => tipsOf(ranking, b) - tipsOf(ranking, a) || newest(a, b)
    )
    return { articles: sorted, meta }
  }

  const scored = [...articles].sort(
    (a, b) =>
      engagementScore(b, ranking) - engagementScore(a, ranking) || newest(a, b)
  )

  if (scored.every((a) => engagementScore(a, ranking) === 0)) {
    meta.trendingFallback = true
    return { articles: sortByLatest(articles, 'newest', ranking), meta }
  }

  return { articles: scored, meta }
}

export function normalizeBrowsePage({
  page,
  limit,
}: {
  page?: number
  limit?: number
}) {
  return {
    page: Math.max(page || 1, 1),
    limit: Math.min(Math.max(limit || 10, 1), 50),
  }
}

export function paginateBrowseArticles<T extends BrowseSortableArticle>(
  articles: T[],
  view: BrowseView,
  sort: BrowseSort,
  offset: number,
  limit: number,
  ranking: BrowseRanking<T>
) {
  const { articles: sorted, meta } = sortArticlesForBrowse(
    articles,
    view,
    sort,
    ranking
  )
  const total = sorted.length
  const slice = sorted.slice(offset, offset + limit)
  return {
    slice,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    browseMeta: meta,
  }
}

export function paginateReadingRoomMatches(
  rows: ReadingRoomRank[],
  {
    page = 1,
    limit = 10,
    view = 'latest',
    sort = 'newest',
    author,
    bookmarkIds,
    tallies,
    rankingMeta = {},
  }: {
    page?: number
    limit?: number
    view?: BrowseView
    sort?: BrowseSort
    author?: string
    bookmarkIds?: string[]
    /** Counts of the window (lib/browseRanking.ts), by article ID. */
    tallies?: ReadonlyMap<string, RankingTally>
    rankingMeta?: RankingMeta
  }
) {
  // Stable ties inherit the same order as the original browse source.
  const savedOrder = new Map(
    bookmarkIds?.map((id, index) => [id, index] as const).reverse()
  )
  const ordered = [...rows].sort((a, b) => {
    if (bookmarkIds)
      return (
        (savedOrder.get(a.articleId) ?? 0) - (savedOrder.get(b.articleId) ?? 0)
      )

    const aTag = a.tagOrder
    const bTag = b.tagOrder
    if (aTag && bTag) {
      return (
        bTag.date - aTag.date ||
        bTag.created - aTag.created ||
        bTag.id.localeCompare(aTag.id)
      )
    }
    return (
      (author ? 0 : (b.publishedAt ?? 0) - (a.publishedAt ?? 0)) ||
      b.createdAt - a.createdAt ||
      b.articleId.localeCompare(a.articleId)
    )
  })
  return paginateBrowseArticles(
    ordered,
    view,
    sort,
    (page - 1) * limit,
    limit,
    readingRoomRanking(tallies, rankingMeta)
  )
}

/** The ranking of reading-room rows from the window's counts. */
export function readingRoomRanking(
  tallies: ReadonlyMap<string, RankingTally> | undefined,
  meta: RankingMeta = {}
): BrowseRanking<ReadingRoomRank> {
  return {
    keyOf: readingRoomRankKey,
    tallyOf: (row) => tallies?.get(row.articleId),
    meta,
  }
}

export function readingRoomRankKey(row: ReadingRoomRank): RankingKey {
  return {
    id: row.articleId,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
  }
}

export function rankReadingRoomWriters(rows: ReadingRoomRank[], limit: number) {
  // The former writer picker broke equal counts by latest published article.
  const newestFirst = [...rows].sort(
    (a, b) =>
      (b.publishedAt ?? -Infinity) - (a.publishedAt ?? -Infinity) ||
      b.createdAt - a.createdAt ||
      b.articleId.localeCompare(a.articleId)
  )
  const counts = new Map<
    NonNullable<ReadingRoomRank['writerId']>,
    { articleId: ReadingRoomRank['articleId']; count: number }
  >()
  for (const { writerId, articleId } of newestFirst) {
    if (!writerId) continue
    const writer = counts.get(writerId)
    if (writer) writer.count++
    else counts.set(writerId, { articleId, count: 1 })
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map(({ articleId }) => articleId)
}
