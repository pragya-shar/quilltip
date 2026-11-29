import { fetchQuery } from 'convex/nextjs'
import type { FunctionReturnType } from 'convex/server'
import { api } from '@/convex/_generated/api'
import { withinReadLimit } from '@/shell/public/boundedRead'

export type SearchResult = FunctionReturnType<
  typeof api.search.articles
>[number]

/** What the search page renders from. */
export type SearchData =
  | { status: 'empty' }
  | { status: 'ready'; q: string; results: SearchResult[] }
  | { status: 'unreachable'; q: string }

/**
 * The results for a normalized query, within the public read limit
 * (1.5 s). Not cached: each query is its own read, and a failed or late read
 * is the unavailable state.
 */
export async function readSearch(q: string): Promise<SearchData> {
  if (!q) return { status: 'empty' }
  try {
    const results = await withinReadLimit(
      fetchQuery(api.search.articles, { q })
    )
    return { status: 'ready', q, results }
  } catch (error) {
    console.error('Search read failed', error)
    return { status: 'unreachable', q }
  }
}
