import {
  compareNewest,
  needsTipRanking,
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
  sort: 'newest' | 'oldest' | 'title'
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
  copy.sort(comparePublishedAtDesc)
  return copy
}

/**
 * The ranked order of the counted window, by article ID: what the server
 * sends the client scan (`articles:getRankingOrder`) and what the listing
 * applies itself. No count or score is part of it.
 * - `order`: the window in the order of the view (Featured: the counted
 *   articles only; "most tipped": by count; trending: by score).
 * - `featured`: the window articles with a counted tip, by count.
 */
export type BrowseOrder = {
  order: readonly string[]
  featured: readonly string[]
  meta: RankingMeta
}

/** Rank the counted window (the articles with a tally). Server side. */
export function rankWindowOrder<T extends BrowseSortableArticle>(
  articles: readonly T[],
  view: BrowseView,
  ranking: BrowseRanking<T>
): BrowseOrder {
  const id = (a: T) => ranking.keyOf(a).id
  const newest = (a: T, b: T) =>
    compareNewest(ranking.keyOf(a), ranking.keyOf(b))
  const window = articles.filter((a) => ranking.tallyOf(a) !== undefined)
  const byCount = [...window].sort(
    (a, b) => tipsOf(ranking, b) - tipsOf(ranking, a) || newest(a, b)
  )
  const featured = byCount.filter((a) => tipsOf(ranking, a) > 0).map(id)
  const order =
    view === 'featured'
      ? featured
      : view === 'trending'
        ? [...window]
            .sort(
              (a, b) =>
                engagementScore(b, ranking) - engagementScore(a, ranking) ||
                newest(a, b)
            )
            .map(id)
        : byCount.map(id)
  return { order, featured, meta: { ...ranking.meta } }
}

/**
 * Apply a window's ranked order to the whole listing. The server listing
 * and the client scan both sort through here, so they cannot differ.
 * - Featured: the window's counted articles; none gives the newest-first
 *   fallback.
 * - "most tipped": the window in order, then every other article newest
 *   first.
 * - Trending: the window in order of its score (3 per counted tip plus the
 *   highlights), then every other article by its highlights, then newest.
 *   The highlight signal counts in full inside the window and among the
 *   older articles, but an article older than the window can no longer
 *   pass a window article on highlights alone (#818).
 */
export function applyBrowseOrder<T extends BrowseSortableArticle>(
  articles: T[],
  view: BrowseView,
  sort: BrowseSort,
  browseOrder: BrowseOrder,
  keyOf: (article: T) => RankingKey
): { articles: T[]; meta: BrowseSortMeta } {
  const meta: BrowseSortMeta = { ...browseOrder.meta }
  if (!needsTipRanking(view, sort)) {
    return {
      articles: sortByLatest(articles, sort as 'newest' | 'oldest' | 'title'),
      meta,
    }
  }
  const byId = new Map(articles.map((a) => [keyOf(a).id, a]))
  const pick = (ids: readonly string[]) =>
    ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
  const newest = (a: T, b: T) => compareNewest(keyOf(a), keyOf(b))

  if (view === 'featured') {
    const featured = pick(browseOrder.featured)
    if (featured.length === 0) {
      meta.featuredFallback = true
      return { articles: sortByLatest(articles, 'newest'), meta }
    }
    return { articles: featured, meta }
  }

  const ordered = pick(browseOrder.order)
  const placed = new Set(ordered.map((a) => keyOf(a).id))
  const rest = articles.filter((a) => !placed.has(keyOf(a).id))

  if (view === 'trending') {
    const windowScored =
      browseOrder.featured.length > 0 ||
      ordered.some((a) => (a.highlightCount ?? 0) > 0)
    if (!windowScored && rest.every((a) => (a.highlightCount ?? 0) === 0)) {
      meta.trendingFallback = true
      return { articles: sortByLatest(articles, 'newest'), meta }
    }
    rest.sort(
      (a, b) =>
        (b.highlightCount ?? 0) - (a.highlightCount ?? 0) || newest(a, b)
    )
    return { articles: [...ordered, ...rest], meta }
  }

  return { articles: [...ordered, ...rest.sort(newest)], meta }
}

export function sortArticlesForBrowse<T extends BrowseSortableArticle>(
  articles: T[],
  view: BrowseView,
  sort: BrowseSort,
  ranking: BrowseRanking<T>
): { articles: T[]; meta: BrowseSortMeta } {
  return applyBrowseOrder(
    articles,
    view,
    sort,
    rankWindowOrder(articles, view, ranking),
    ranking.keyOf
  )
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
  return pageOf(sorted, meta, offset, limit)
}

function pageOf<T>(
  sorted: T[],
  meta: BrowseSortMeta,
  offset: number,
  limit: number
) {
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
    browseOrder,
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
    /** The window's ranked order from the server (the client scan). */
    browseOrder?: BrowseOrder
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
  const offset = (page - 1) * limit
  if (browseOrder) {
    const { articles: sorted, meta } = applyBrowseOrder(
      ordered,
      view,
      sort,
      browseOrder,
      readingRoomRankKey
    )
    return pageOf(sorted, meta, offset, limit)
  }
  return paginateBrowseArticles(
    ordered,
    view,
    sort,
    offset,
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
