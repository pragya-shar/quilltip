import { describe, expect, it } from 'vitest'

import {
  sortArticlesForBrowse,
  type BrowseSort,
  type BrowseView,
} from '../../convex/lib/articleBrowseSort'
import { legacySortArticlesForBrowse } from './legacyBrowseSort'

/** A small deterministic generator, so every run sees the same lists. */
function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

type Row = {
  id: string
  title?: string
  publishedAt?: number
  tipCount?: number
  highlightCount?: number
}

function lists(count: number): Row[][] {
  const next = rng(818)
  const out: Row[][] = [[]]
  for (let n = 0; n < count; n++) {
    const size = 1 + Math.floor(next() * 12)
    const rows: Row[] = []
    for (let i = 0; i < size; i++) {
      const pick = (p: number) => next() < p
      rows.push({
        id: `a${n}-${i}`,
        ...(pick(0.9)
          ? {
              title: ['Zeta', 'alpha', 'Beta', 'beta', ''][
                Math.floor(next() * 5)
              ],
            }
          : {}),
        ...(pick(0.9) ? { publishedAt: Math.floor(next() * 6) * 1000 } : {}),
        ...(pick(0.8) ? { tipCount: Math.floor(next() * 4) } : {}),
        ...(pick(0.8) ? { highlightCount: Math.floor(next() * 5) } : {}),
      })
    }
    out.push(rows)
  }
  return out
}

const VIEWS: BrowseView[] = ['latest', 'trending', 'featured']
const SORTS: BrowseSort[] = ['newest', 'oldest', 'most_tipped', 'title']

describe('the frozen pre-#818 browse sort', () => {
  it('equals the function it copies on 500 generated lists', () => {
    let compared = 0
    for (const rows of lists(500)) {
      for (const view of VIEWS) {
        for (const sort of SORTS) {
          const current = sortArticlesForBrowse(rows, view, sort)
          const frozen = legacySortArticlesForBrowse(rows, view, sort)
          expect(frozen.articles.map((r) => r.id)).toEqual(
            current.articles.map((r) => r.id)
          )
          expect(frozen.meta).toEqual(current.meta)
          compared++
        }
      }
    }
    expect(compared).toBe(501 * 12)
  })
})
