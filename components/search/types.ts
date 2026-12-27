import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/convex/_generated/api'

type Found = FunctionReturnType<typeof api.search.find>
/** What one search finds: up to three writers, then articles, then texts of
 * the Quilltip Library: null while it is not open, and an older backend
 * leaves it out. */
export type SearchFound = Omit<Found, 'library'> &
  Partial<Pick<Found, 'library'>>
export type SearchLibraryText = NonNullable<Found['library']>[number]
export type SearchWriter = SearchFound['writers'][number]
export type SearchArticle = SearchFound['articles'][number]

/** What the search page shows for one query. */
export type SearchData =
  | { status: 'empty' }
  | { status: 'ready'; q: string; found: SearchFound }
  | { status: 'unreachable'; q: string }
