/**
 * The writer's list merged from two paginated sources (balance tips, then
 * direct tips): no row shown before a row still to load, none dropped or
 * shown twice, and "load more" always ends.
 */
import { describe, expect, it } from 'vitest'
import {
  mergeWriterLists,
  type ListSource,
  type PageStatus,
} from '../../lib/payments/mergeWriterLists'

type Row = { id: string; at: number }

/** A paginated source over `all` (newest first), `loaded` rows in. */
function source(all: Row[], loaded: number): ListSource<Row> {
  const n = Math.min(loaded, all.length)
  const status: PageStatus = n >= all.length ? 'Exhausted' : 'CanLoadMore'
  return { results: all.slice(0, n), status }
}

const ids = (rows: Row[]) => rows.map((r) => r.id)

describe('mergeWriterLists', () => {
  it('lists every row by time when both sources are done', () => {
    const merged = mergeWriterLists([
      source(
        [
          { id: 'r3', at: 30 },
          { id: 'r1', at: 10 },
        ],
        5
      ),
      source([{ id: 'd2', at: 20 }], 5),
    ])
    expect(ids(merged.items)).toEqual(['r3', 'd2', 'r1'])
    expect(merged.status).toBe('Exhausted')
    expect(merged.loadMore).toEqual([])
  })

  it('shows nothing past a source that has more to load, and loads that one', () => {
    const balance = [
      { id: 'r9', at: 90 },
      { id: 'r8', at: 80 },
      { id: 'r2', at: 20 },
    ]
    const direct = [
      { id: 'd7', at: 70 },
      { id: 'd5', at: 50 },
    ]
    const merged = mergeWriterLists([source(balance, 2), source(direct, 2)])
    // The direct tips are all in; d7 waits for the balance tips past r8.
    expect(ids(merged.items)).toEqual(['r9', 'r8'])
    expect(merged.status).toBe('CanLoadMore')
    expect(merged.loadMore).toEqual([0])
  })

  it('orders a shared time balance first, and holds the other source at the bound', () => {
    const merged = mergeWriterLists([
      source(
        [
          { id: 'r1', at: 50 },
          { id: 'r2', at: 50 },
        ],
        1
      ),
      source([{ id: 'd1', at: 50 }], 1),
    ])
    // r2 (not loaded) comes before d1: d1 waits.
    expect(ids(merged.items)).toEqual(['r1'])
    expect(merged.loadMore).toEqual([0])
  })

  it('waits for the first page of both', () => {
    const merged = mergeWriterLists<Row>([
      { results: [{ id: 'r', at: 1 }], status: 'Exhausted' },
      { results: [], status: 'LoadingFirstPage' },
    ])
    expect(merged).toEqual({
      items: [],
      status: 'LoadingFirstPage',
      loadMore: [],
    })
  })

  it('loads an open source with no rows yet before showing anything', () => {
    const merged = mergeWriterLists<Row>([
      { results: [{ id: 'r', at: 1 }], status: 'Exhausted' },
      { results: [], status: 'CanLoadMore' },
    ])
    expect(merged.items).toEqual([])
    expect(merged.loadMore).toEqual([1])
  })

  it('pages to the end with ties, each row once, the shown list only growing', () => {
    // Deterministic pseudo-random times with many ties across both sources.
    let seed = 7
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31)
    const make = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${prefix}${i}`,
        at: next() % 12,
      })).sort((a, b) => b.at - a.at)
    for (const [a, b, page] of [
      [45, 30, 20],
      [3, 61, 20],
      [25, 25, 1],
      [0, 7, 3],
    ] as const) {
      const balance = make('r', a)
      const direct = make('d', b)
      const loaded = [Math.min(page, a), Math.min(page, b)]
      let shown: string[] = []
      let rounds = 0
      for (;;) {
        const merged = mergeWriterLists([
          source(balance, loaded[0]!),
          source(direct, loaded[1]!),
        ])
        const now = ids(merged.items)
        // Nothing shown before is dropped or moved.
        expect(now.slice(0, shown.length)).toEqual(shown)
        shown = now
        if (merged.status === 'Exhausted') break
        expect(merged.loadMore.length).toBe(1)
        loaded[merged.loadMore[0]!]! += page
        rounds++
        expect(rounds).toBeLessThan(200)
      }
      expect(shown).toHaveLength(a + b)
      expect(new Set(shown).size).toBe(a + b)
      // Newest first, balance first at the same time.
      const all = [...balance, ...direct]
      const at = new Map(all.map((r) => [r.id, r.at]))
      for (let i = 1; i < shown.length; i++)
        expect(at.get(shown[i - 1]!)!).toBeGreaterThanOrEqual(
          at.get(shown[i]!)!
        )
    }
  })

  it('a new row in a loaded range shows at its place, and none drops', () => {
    const balance = Array.from({ length: 25 }, (_, i) => ({
      id: `r${i}`,
      at: 100 - i,
    }))
    const first = mergeWriterLists([source(balance, 40), source([], 0)])
    expect(first.items).toHaveLength(25)
    // A tip arrives: each loaded page keeps its range, so the newest page
    // holds one more row.
    const after = mergeWriterLists([
      source([{ id: 'new', at: 200 }, ...balance], 41),
      source([], 0),
    ])
    expect(ids(after.items)).toEqual(['new', ...ids(balance)])
  })
})
