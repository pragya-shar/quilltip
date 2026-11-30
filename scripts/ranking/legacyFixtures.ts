/**
 * Generated browse lists for the frozen pre-#818 sort (legacy-sort.test.ts).
 * A small deterministic generator, so every run sees the same lists.
 */
export type LegacyRow = {
  id: string
  title?: string
  publishedAt?: number
  tipCount?: number
  highlightCount?: number
}

export const VIEWS = ['latest', 'trending', 'featured'] as const
export const SORTS = ['newest', 'oldest', 'most_tipped', 'title'] as const

function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

export function generatedLists(count: number): LegacyRow[][] {
  const next = rng(818)
  const out: LegacyRow[][] = [[]]
  for (let n = 0; n < count; n++) {
    const size = 1 + Math.floor(next() * 12)
    const rows: LegacyRow[] = []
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
