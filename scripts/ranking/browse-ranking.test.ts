// The browse ranking rules (#818), without a database: which rows count,
// the window, the bound, the order and the ties.
import { describe, expect, it } from 'vitest'

import {
  applyBrowseOrder,
  rankWindowOrder,
  sortArticlesForBrowse,
  type BrowseRanking,
} from '../../convex/lib/articleBrowseSort'
import {
  RANKING_ROWS_PER_ARTICLE,
  RANKING_WINDOW,
  SHIPPED_RANKING_RULES,
  compareNewest,
  needsTipRanking,
  rankingWindow,
  type RankingRules,
  type RankingTally,
} from '../../convex/lib/browseRanking'
import {
  tallyArticleTips,
  type RankingTipRow,
} from '../../convex/lib/browseRankingTally'
import { COUNTED, KINDS, type Kind } from './tipKinds'

const T0 = Date.UTC(2026, 11, 1)
const BOTH: RankingRules = SHIPPED_RANKING_RULES
const NONE: RankingRules = {
  excludeTestAccounts: false,
  includePassageTips: false,
}

function row(kind: Kind, tipperId = 'reader'): RankingTipRow {
  return {
    tipperId,
    status: kind.status,
    ...(kind.contractVersion ? { contractVersion: kind.contractVersion } : {}),
    ...(kind.channel ? { channel: kind.channel } : {}),
    ...(kind.verified ? { verifiedAt: T0 } : {}),
    ...(kind.needsReview ? { needsReview: true } : {}),
    ...(kind.reviewResolution
      ? { reviewResolution: kind.reviewResolution }
      : {}),
    ...(kind.earningsApplied ? { earningsAppliedAt: T0 } : {}),
  }
}

const PAID = KINDS.find((k) => k.name === 'v2 confirmed')!
const UNPAID = KINDS.find((k) => k.name === 'v1 confirmed, never verified')!

function tally(
  articleRows: RankingTipRow[],
  passageRows: RankingTipRow[] = [],
  options: {
    authorId?: string
    testAccountIds?: ReadonlySet<string> | null
    rules?: RankingRules
  } = {}
) {
  return tallyArticleTips({
    authorId: options.authorId ?? 'writer',
    articleRows,
    passageRows,
    testAccountIds:
      options.testAccountIds === undefined ? new Set() : options.testAccountIds,
    rules: options.rules ?? BOTH,
  })
}

describe('which tips rank an article', () => {
  it('ships with both rules on, fixed in code', () => {
    expect(SHIPPED_RANKING_RULES).toEqual({
      excludeTestAccounts: true,
      includePassageTips: true,
    })
    expect(Object.isFrozen(SHIPPED_RANKING_RULES)).toBe(true)
    expect([RANKING_WINDOW, RANKING_ROWS_PER_ARTICLE]).toEqual([20, 50])
  })

  it('counts exactly the kinds the article page counts, in either table', () => {
    for (const kind of KINDS) {
      const expected = COUNTED.includes(kind.name) ? 1 : 0
      expect(tally([row(kind)]).count, `article ${kind.name}`).toBe(expected)
      expect(tally([], [row(kind)]).count, `passage ${kind.name}`).toBe(
        expected
      )
    }
  })

  it('counts passage tips only under rule P', () => {
    const passages = [row(PAID), row(PAID)]
    expect(tally([row(PAID)], passages).count).toBe(3)
    expect(tally([row(PAID)], passages, { rules: NONE }).count).toBe(1)
    expect(tally([row(PAID)], passages, { rules: NONE }).rowsRead).toBe(1)
  })

  it('leaves out a test writer and test tippers under rule T', () => {
    const flagged = new Set(['writer', 'qa-tipper'])
    // A test writer's article has no tip count at all.
    expect(
      tally([row(PAID), row(PAID)], [], { testAccountIds: flagged }).count
    ).toBe(0)
    // A test tipper's tip does not count; another tipper's does.
    expect(
      tally([row(PAID, 'qa-tipper'), row(PAID, 'reader')], [], {
        authorId: 'other-writer',
        testAccountIds: flagged,
      }).count
    ).toBe(1)
    // Rule T off: both count.
    expect(
      tally([row(PAID, 'qa-tipper'), row(PAID)], [], {
        testAccountIds: flagged,
        rules: { ...BOTH, excludeTestAccounts: false },
      }).count
    ).toBe(2)
  })

  it('counts a tip from a user who no longer exists', () => {
    // Not in the flagged set: a deleted account is not a test account.
    expect(tally([row(PAID, 'deleted-user')]).count).toBe(1)
  })

  it('drops rule T when the flagged set could not be read in full', () => {
    expect(
      tally([row(PAID, 'qa-tipper')], [], {
        authorId: 'qa-writer',
        testAccountIds: null,
      }).count
    ).toBe(1)
  })

  it('bounds the rows across both tables at 50', () => {
    const B = RANKING_ROWS_PER_ARTICLE
    const paid = (n: number) => Array.from({ length: n }, () => row(PAID))
    expect(B).toBe(50)
    expect(tally(paid(B))).toEqual({ count: B, complete: true, rowsRead: B })
    expect(tally(paid(B + 1))).toEqual({
      count: B,
      complete: false,
      rowsRead: B + 1,
    })
    // One shared bound: article rows then passage rows, 50 and 51 in all.
    expect(tally(paid(30), paid(20))).toEqual({
      count: B,
      complete: true,
      rowsRead: B,
    })
    expect(tally(paid(30), paid(21))).toEqual({
      count: B,
      complete: false,
      rowsRead: B + 1,
    })
    expect(tally([], paid(B + 1))).toEqual({
      count: B,
      complete: false,
      rowsRead: B + 1,
    })
    // Unpaid rows use up the bound but do not count.
    expect(tally([...paid(1), ...Array(B).fill(row(UNPAID))])).toEqual({
      count: 1,
      complete: false,
      rowsRead: B + 1,
    })
  })
})

type Article = {
  id: string
  title?: string
  publishedAt: number
  createdAt: number
  highlightCount?: number
}

function article(id: string, publishedAt: number, more: Partial<Article> = {}) {
  return { id, publishedAt, createdAt: publishedAt, ...more }
}

function ranking(
  counts: Record<string, number | RankingTally>,
  meta = {}
): BrowseRanking<Article> {
  return {
    keyOf: (a) => a,
    tallyOf: (a) => {
      const c = counts[a.id]
      if (c === undefined) return undefined
      return typeof c === 'number'
        ? { count: c, complete: true, rowsRead: c }
        : c
    },
    meta,
  }
}

const ids = (list: { id: string }[]) => list.map((a) => a.id)

describe('the window and the order', () => {
  it('needs the counts for the three tip orders only', () => {
    expect(needsTipRanking('featured', 'newest')).toBe(true)
    expect(needsTipRanking('trending', 'title')).toBe(true)
    expect(needsTipRanking('latest', 'most_tipped')).toBe(true)
    for (const sort of ['newest', 'oldest', 'title']) {
      expect(needsTipRanking('latest', sort)).toBe(false)
    }
  })

  it('takes the newest 20, ties by createdAt then id', () => {
    const many = Array.from({ length: 25 }, (_, i) => article(`a${i}`, i))
    expect(ids(rankingWindow(many, (a) => a))).toEqual(
      Array.from({ length: 20 }, (_, i) => `a${24 - i}`)
    )
    const tied = [
      article('b', 5, { createdAt: 1 }),
      article('c', 5, { createdAt: 2 }),
      article('a', 5, { createdAt: 2 }),
    ]
    expect(ids([...tied].sort(compareNewest))).toEqual(['c', 'a', 'b'])
  })

  it('Featured: counted articles in the window by count, ties newest', () => {
    const list = [
      article('old-heavy', 1),
      article('one', 2),
      article('two-a', 3),
      article('two-b', 4),
      article('none', 5),
    ]
    // old-heavy is outside the window (no tally): never Featured.
    const r = sortArticlesForBrowse(
      list,
      'featured',
      'newest',
      ranking({ one: 1, 'two-a': 2, 'two-b': 2, none: 0 })
    )
    expect(ids(r.articles)).toEqual(['two-b', 'two-a', 'one'])
    expect(r.meta.featuredFallback).toBeUndefined()
  })

  it('Featured falls back to the newest when nothing counts', () => {
    const list = [article('a', 1), article('b', 2)]
    const r = sortArticlesForBrowse(
      list,
      'featured',
      'newest',
      ranking({ a: 0 })
    )
    expect(ids(r.articles)).toEqual(['b', 'a'])
    expect(r.meta.featuredFallback).toBe(true)
  })

  it('most tipped: the window by count, then the rest newest first', () => {
    const list = [
      article('out-old', 1),
      article('out-new', 2),
      article('in-0', 3),
      article('in-2', 4),
      article('in-1', 5),
    ]
    const r = sortArticlesForBrowse(
      list,
      'latest',
      'most_tipped',
      ranking({ 'in-0': 0, 'in-2': 2, 'in-1': 1 })
    )
    expect(ids(r.articles)).toEqual([
      'in-2',
      'in-1',
      'in-0',
      'out-new',
      'out-old',
    ])
  })

  it('most tipped: every article with no counted tip follows, newest first (#923)', () => {
    // The docs' table of figures says so; zero counts inside the window and
    // articles outside it form one newest-first run.
    const list = Array.from({ length: RANKING_WINDOW + 5 }, (_, i) =>
      article(`a${i}`, i + 1)
    )
    // As the server does: every window article (a5 to a24) has a tally.
    const counts: Record<string, number> = Object.fromEntries(
      list.slice(-RANKING_WINDOW).map((a) => [a.id, 0])
    )
    Object.assign(counts, { a12: 2, a10: 1 })
    const r = sortArticlesForBrowse(
      list,
      'latest',
      'most_tipped',
      ranking(counts)
    )
    const order = ids(r.articles)
    expect(order.slice(0, 2)).toEqual(['a12', 'a10'])
    const rest = order.slice(2)
    expect(rest).toEqual(
      list
        .filter((a) => !['a12', 'a10'].includes(a.id))
        .sort((a, b) => b.publishedAt! - a.publishedAt!)
        .map((a) => a.id)
    )
  })

  it('trending: the window by score, then the rest by highlights, then newest', () => {
    const list = [
      article('out-5-old', 0, { highlightCount: 5 }),
      article('out-5-new', 1, { highlightCount: 5 }),
      article('out-2', 2, { highlightCount: 2 }),
      article('tips', 3, { highlightCount: 0 }),
      article('both', 4, { highlightCount: 1 }),
      article('quiet', 5),
    ]
    // Window scores: tips 6, both 3 + 1 = 4, quiet 0. Outside the window
    // the highlights order the rest; more highlights than a window article
    // with no tips do not move an outside article into the window's place.
    const r = sortArticlesForBrowse(
      list,
      'trending',
      'newest',
      ranking({ tips: 2, both: 1, quiet: 0 })
    )
    expect(ids(r.articles)).toEqual([
      'tips',
      'both',
      'quiet',
      'out-5-new',
      'out-5-old',
      'out-2',
    ])
    expect(r.meta.trendingFallback).toBeUndefined()
  })

  it('trending falls back to the newest only when nothing scores anywhere', () => {
    const quiet = [article('a', 1), article('b', 2)]
    const none = sortArticlesForBrowse(
      quiet,
      'trending',
      'newest',
      ranking({ a: 0 })
    )
    expect(none.meta.trendingFallback).toBe(true)
    expect(ids(none.articles)).toEqual(['b', 'a'])
    // Highlights outside the window are enough to rank.
    const outside = [article('a', 1, { highlightCount: 1 }), article('b', 2)]
    const ranked = sortArticlesForBrowse(
      outside,
      'trending',
      'newest',
      ranking({ b: 0 })
    )
    expect(ranked.meta.trendingFallback).toBeUndefined()
    expect(ids(ranked.articles)).toEqual(['b', 'a'])
  })

  it('the client applies the server order with the same function', () => {
    const list = [
      article('w1', 5, { highlightCount: 1 }),
      article('w2', 4),
      article('o1', 1, { highlightCount: 9 }),
    ]
    const r = ranking({ w1: 0, w2: 2 })
    for (const [view, sort] of [
      ['featured', 'newest'],
      ['latest', 'most_tipped'],
      ['trending', 'newest'],
    ] as const) {
      const server = sortArticlesForBrowse(list, view, sort, r)
      const order = rankWindowOrder(list, view, r)
      const client = applyBrowseOrder(list, view, sort, order, (a) => a)
      expect(ids(client.articles), view).toEqual(ids(server.articles))
      expect(client.meta, view).toEqual(server.meta)
      // The order carries IDs only.
      expect(Object.keys(order).sort()).toEqual(['featured', 'meta', 'order'])
      expect(
        [...order.order, ...order.featured].every((x) => typeof x === 'string')
      ).toBe(true)
    }
  })

  it('a count at the bound sorts as its value and ties by date', () => {
    const atBound = { count: 50, complete: false, rowsRead: 51 }
    const list = [article('a', 1), article('b', 2), article('c', 3)]
    const r = sortArticlesForBrowse(
      list,
      'featured',
      'newest',
      ranking({ a: atBound, b: atBound, c: 49 })
    )
    expect(ids(r.articles)).toEqual(['b', 'a', 'c'])
  })

  it('passes the ranking meta to the listing', () => {
    const meta = {
      rankingWindowShort: true,
      rankingIncomplete: true,
      testAccountsIncomplete: true,
    }
    const r = sortArticlesForBrowse(
      [article('a', 1)],
      'featured',
      'newest',
      ranking({ a: 1 }, meta)
    )
    expect(r.meta).toEqual(meta)
  })

  it('never reads a stored tip count', () => {
    const list = [
      { ...article('stored', 1), tipCount: 99 },
      article('counted', 2),
    ]
    const r = sortArticlesForBrowse(
      list,
      'featured',
      'newest',
      ranking({ stored: 0, counted: 1 })
    )
    expect(ids(r.articles)).toEqual(['counted'])
  })
})
