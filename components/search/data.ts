import { fetchQuery } from 'convex/nextjs'
import { api } from '@/convex/_generated/api'
import { withinReadLimit } from '@/shell/public/boundedRead'
import type { SearchData } from './types'

/**
 * The results for a normalized query, within the public read limit
 * (1.5 s). Not cached: each query is its own read, and a failed or late read
 * is the unavailable state.
 */
export async function readSearch(q: string): Promise<SearchData> {
  if (!q) return { status: 'empty' }
  try {
    const found = await withinReadLimit(fetchQuery(api.search.find, { q }))
    return { status: 'ready', q, found }
  } catch (error) {
    console.error('Search read failed', error)
    return { status: 'unreachable', q }
  }
}
