import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/convex/_generated/api'

/** What one search finds: up to three writers, then articles. */
export type SearchFound = FunctionReturnType<typeof api.search.find>
export type SearchWriter = SearchFound['writers'][number]
export type SearchArticle = SearchFound['articles'][number]

/** What the search page shows for one query. */
export type SearchData =
  | { status: 'empty' }
  | { status: 'ready'; q: string; found: SearchFound }
  | { status: 'unreachable'; q: string }
