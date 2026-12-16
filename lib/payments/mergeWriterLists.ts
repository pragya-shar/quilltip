/**
 * The writer's list from two standard paginated sources, newest first: the
 * balance tips (`activity.mine`) and the direct tips (`activity.mineDirect`).
 * Each source pages on its own with Convex's `usePaginatedQuery`, which keeps
 * every loaded page's range fixed while it runs again, so a new tip never
 * pushes a loaded row out of either source.
 *
 * The merge shows a row only when no row still to load from either source
 * can come before it (the "frontier"); `loadMore` loads the source that
 * holds the list back. Order: newer first; at the same time, the balance
 * tips first; within a source, the source's own order. That order is
 * total, and every `loadMore` moves a source on, so "load more" ends.
 */

export type PageStatus =
  | 'LoadingFirstPage'
  | 'CanLoadMore'
  | 'LoadingMore'
  | 'Exhausted'

export type ListSource<T> = { results: T[]; status: PageStatus }

export type MergedList<T> = {
  items: T[]
  status: PageStatus
  /** The sources to load more of, by index: those holding the list back. */
  loadMore: number[]
}

type Key = { at: number; source: number; position: number }

/** True when `a` comes before `b` in the merged list. */
function before(a: Key, b: Key): boolean {
  if (a.at !== b.at) return a.at > b.at
  if (a.source !== b.source) return a.source < b.source
  return a.position < b.position
}

/**
 * Merges `sources` (each newest first, by `at`). A source that is not
 * exhausted bounds the list at its last loaded row: anything it has not
 * loaded comes after that row.
 */
export function mergeWriterLists<T extends { at: number }>(
  sources: ListSource<T>[]
): MergedList<T> {
  if (sources.some((s) => s.status === 'LoadingFirstPage')) {
    return { items: [], status: 'LoadingFirstPage', loadMore: [] }
  }
  // The first key each open source could still add.
  const bounds: Array<{ source: number; key: Key | null }> = []
  sources.forEach((s, source) => {
    if (s.status === 'Exhausted') return
    const last = s.results.length - 1
    bounds.push({
      source,
      // Nothing loaded yet but more to come: nothing can be shown.
      key:
        last < 0
          ? null
          : { at: s.results[last]!.at, source, position: last + 0.5 },
    })
  })
  const keyed = sources.flatMap((s, source) =>
    s.results.map((item, position) => ({
      item,
      key: { at: item.at, source, position },
    }))
  )
  const shown = keyed
    .filter(({ key }) =>
      bounds.every((b) => b.key !== null && before(key, b.key))
    )
    .sort((a, b) => (before(a.key, b.key) ? -1 : 1))
    .map(({ item }) => item)
  // The source to load: the one whose bound comes first (holds back most).
  let holding: { source: number; key: Key | null } | null = null
  for (const b of bounds) {
    if (b.key === null) {
      holding = b
      break
    }
    if (holding === null || before(b.key, holding.key!)) holding = b
  }
  const loading = sources.some((s) => s.status === 'LoadingMore')
  return {
    items: shown,
    status:
      bounds.length === 0
        ? 'Exhausted'
        : loading
          ? 'LoadingMore'
          : 'CanLoadMore',
    loadMore:
      holding === null || sources[holding.source]!.status !== 'CanLoadMore'
        ? []
        : [holding.source],
  }
}
