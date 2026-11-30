import { describe, expect, it } from 'vitest'
import {
  BROWSE_CONTEXT,
  getBrowseContextMessage,
} from '../../components/articles/ArticlesBrowseDiscoveryHeader'
import {
  paginateBrowseArticles,
  paginateReadingRoomMatches,
  rankWindowOrder,
  readingRoomRanking,
  readingRoomRankKey,
  type BrowseSortMeta,
} from '../../convex/lib/articleBrowseSort'
import type { RankingMeta, RankingTally } from '../../convex/lib/browseRanking'
import type { ReadingRoomRank } from '../../convex/lib/readingRoomIndex'
import type { Id } from '../../convex/_generated/dataModel'

// The line above a tip-ordered listing (#939). A stop of the tip counts
// (`rankingWindowShort`) is not a zero: after one, no line says that no
// story has reader support, or that the order is by the most tips.

const row = (n: number): ReadingRoomRank => ({
  articleId: `article${n}` as Id<'articles'>,
  writerId: `writer${n}` as Id<'users'>,
  title: `Article ${n}`,
  publishedAt: 1_000 * n,
  createdAt: 1_000 * n,
})
const ROWS = [row(1), row(2), row(3)]
const tally = (count: number): RankingTally => ({
  count,
  complete: true,
  rowsRead: count,
})

/**
 * The three ways the Featured tab is listed, each from the same counts:
 * the server listing, the indexed reading-room branch (both count on the
 * server) and the client scan (the server ranks the window through
 * articles:getRankingOrder, the client places the rows).
 */
const PATHS: Record<
  string,
  (tallies: Map<string, RankingTally>, meta: RankingMeta) => BrowseSortMeta
> = {
  'server listing': (tallies, meta) =>
    paginateBrowseArticles(
      [...ROWS],
      'featured',
      'newest',
      0,
      10,
      readingRoomRanking(tallies, meta)
    ).browseMeta,
  'indexed reading room': (tallies, meta) =>
    paginateReadingRoomMatches(ROWS, {
      view: 'featured',
      tallies,
      rankingMeta: meta,
    }).browseMeta,
  'client scan': (tallies, meta) => {
    const counted = ROWS.filter((r) => tallies.has(r.articleId))
    const order = rankWindowOrder(counted, 'featured', {
      keyOf: readingRoomRankKey,
      tallyOf: (r) => tallies.get(r.articleId),
      meta,
    })
    return paginateReadingRoomMatches(ROWS, {
      view: 'featured',
      browseOrder: order,
    }).browseMeta
  },
}

const FEATURED_STATES: {
  state: string
  tallies: [number, number][]
  meta: RankingMeta
  line: string
}[] = [
  {
    state: 'counted articles',
    tallies: [
      [1, 2],
      [2, 0],
      [3, 1],
    ],
    meta: {},
    line: BROWSE_CONTEXT.featured,
  },
  {
    state: 'none counted (a true zero)',
    tallies: [
      [1, 0],
      [2, 0],
      [3, 0],
    ],
    meta: {},
    line: BROWSE_CONTEXT.featuredNone,
  },
  {
    state: 'counting stopped before any tipped article',
    tallies: [[3, 0]],
    meta: { rankingWindowShort: true },
    line: BROWSE_CONTEXT.featuredStopped,
  },
  {
    state: 'counting stopped after some counted articles',
    tallies: [[3, 2]],
    meta: { rankingWindowShort: true },
    line: BROWSE_CONTEXT.featuredPartial,
  },
]

describe('the Featured line from each listing path (#939)', () => {
  for (const { state, tallies, meta, line } of FEATURED_STATES) {
    for (const [path, list] of Object.entries(PATHS)) {
      it(`${state}: ${path}`, () => {
        const browseMeta = list(
          new Map(tallies.map(([n, count]) => [`article${n}`, tally(count)])),
          meta
        )
        expect(getBrowseContextMessage('featured', browseMeta)).toBe(line)
      })
    }
  }

  it('says nothing of "the most tips" or "no reader-supported stories" after a stop', () => {
    for (const browseMeta of [
      { rankingWindowShort: true, featuredFallback: true },
      { rankingWindowShort: true },
    ]) {
      const line = getBrowseContextMessage('featured', browseMeta)
      expect(line).not.toMatch(/most tips/)
      expect(line).not.toMatch(/No reader-supported stories/)
    }
  })

  it('has the agreed words', () => {
    expect(BROWSE_CONTEXT.featuredStopped).toBe(
      'Featured cannot be shown right now. Showing recently published articles.'
    )
    expect(BROWSE_CONTEXT.featuredPartial).toBe(
      'Reader-supported stories. Some tips could not be counted right now.'
    )
    expect(BROWSE_CONTEXT.orderIncomplete).toBe(
      'Some tips could not be counted right now, so this order may be incomplete.'
    )
  })
})

describe('"most tipped" and trending after a stop (#939)', () => {
  it('trending: its line without the flag, the shared line with it', () => {
    expect(getBrowseContextMessage('trending', {})).toBe(
      BROWSE_CONTEXT.trending
    )
    expect(
      getBrowseContextMessage('trending', { trendingFallback: true })
    ).toBe(BROWSE_CONTEXT.trendingNone)
    expect(
      getBrowseContextMessage('trending', { rankingWindowShort: true })
    ).toBe(BROWSE_CONTEXT.orderIncomplete)
    // A stop is not "no engagement signals".
    expect(
      getBrowseContextMessage('trending', {
        rankingWindowShort: true,
        trendingFallback: true,
      })
    ).toBe(BROWSE_CONTEXT.orderIncomplete)
  })

  it('"most tipped": no line without the flag, the shared line with it', () => {
    expect(getBrowseContextMessage('latest', {}, 'most_tipped')).toBeNull()
    expect(
      getBrowseContextMessage('latest', undefined, 'most_tipped')
    ).toBeNull()
    expect(
      getBrowseContextMessage(
        'latest',
        { rankingWindowShort: true },
        'most_tipped'
      )
    ).toBe(BROWSE_CONTEXT.orderIncomplete)
  })

  it('the other sorts have no line, with or without the flag', () => {
    for (const sort of ['newest', 'oldest', 'title'] as const) {
      expect(getBrowseContextMessage('latest', {}, sort)).toBeNull()
      expect(
        getBrowseContextMessage('latest', { rankingWindowShort: true }, sort)
      ).toBeNull()
    }
  })

  it('a stopped "most tipped" listing carries the flag to the line', () => {
    const { browseMeta } = paginateReadingRoomMatches(ROWS, {
      view: 'latest',
      sort: 'most_tipped',
      tallies: new Map([['article3', tally(1)]]),
      rankingMeta: { rankingWindowShort: true },
    })
    expect(getBrowseContextMessage('latest', browseMeta, 'most_tipped')).toBe(
      BROWSE_CONTEXT.orderIncomplete
    )
  })
})
