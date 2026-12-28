import {
  usePublicQuery,
  useVisibleQuery as useQuery,
} from '@/lib/convex/useQueryState'
import { usePaginatedQuery, useQueries } from 'convex/react'
import type { FunctionArgs, FunctionReference } from 'convex/server'
import { useEffect, useMemo } from 'react'
import { rankReadingRoomWriters } from '@/convex/lib/articleBrowseSort'
import {
  READING_ROOM_HYDRATION_SIZE,
  READING_ROOM_SCAN_SIZE,
} from '@/lib/articles/readingRoomSearchBatch'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/types/convex'

function useReadingRoomSearchSupport(enabled: boolean) {
  // An empty bookmark request works with both deployed API versions and reads
  // no articles. Wait for it before selecting the search protocol.
  const capability = usePublicQuery(
    api.articles.listArticles,
    enabled ? { bookmarkIds: [] } : 'skip'
  )
  return capability && 'supportsSearchScan' in capability
}

type ScanFilters = Omit<
  FunctionArgs<typeof api.articles.scanReadingRoomSearch>,
  'paginationOpts'
>

function useCompleteReadingRoomScan(filters: ScanFilters | 'skip') {
  const { results, status, loadMore } = usePaginatedQuery(
    api.articles.scanReadingRoomSearch,
    filters,
    { initialNumItems: READING_ROOM_SCAN_SIZE }
  )
  useEffect(() => {
    if (status === 'CanLoadMore') loadMore(READING_ROOM_SCAN_SIZE)
  }, [status, loadMore])
  return status === 'Exhausted' ? results : undefined
}

const readingRoomWriterOptionsQuery = api.articles.loadReadingRoomWriterOptions

function useReadingRoomBatches<Row>(
  query: FunctionReference<'query', 'public', { ids: Id<'articles'>[] }, Row[]>,
  ids: Id<'articles'>[] | undefined
) {
  const queries = useMemo(() => {
    const batches: Record<
      string,
      { query: typeof query; args: { ids: Id<'articles'>[] } }
    > = {}
    if (!ids) return batches
    for (let i = 0; i < ids.length; i += READING_ROOM_HYDRATION_SIZE) {
      batches[i] = {
        query,
        args: { ids: ids.slice(i, i + READING_ROOM_HYDRATION_SIZE) },
      }
    }
    return batches
  }, [ids, query])
  const hydrated = useQueries(queries)
  if (!ids) return undefined

  const rows: Row[] = []
  for (const key of Object.keys(queries)) {
    const batch = hydrated[key]
    if (batch instanceof Error) throw batch
    if (batch === undefined) return undefined
    rows.push(...batch)
  }
  return rows
}

export function useReadingRoomWriterOptions(enabled: boolean) {
  const supportsScan = useReadingRoomSearchSupport(enabled)
  const legacy = useBrowseAuthors(
    enabled && supportsScan === false ? 20 : 'skip'
  )
  const rows = useCompleteReadingRoomScan(enabled && supportsScan ? {} : 'skip')
  const ids = useMemo(() => rows && rankReadingRoomWriters(rows, 20), [rows])
  const writers = useReadingRoomBatches(readingRoomWriterOptionsQuery, ids)
  return supportsScan ? writers : legacy
}

export function useBrowseTags(limit = 12) {
  return usePublicQuery(api.articles.listBrowseTags, { limit })
}

export function useBrowseAuthors(limit: number | 'skip' = 20) {
  return usePublicQuery(
    api.articles.listBrowseAuthors,
    limit === 'skip' ? 'skip' : { limit }
  )
}

export function useArticleBySlug(
  username: string | null | undefined,
  slug: string | null | undefined
) {
  return useQuery(
    api.articles.getArticleBySlug,
    username && slug ? { username, slug } : 'skip'
  )
}

export function useArticleById(articleId: Id<'articles'> | undefined) {
  return useQuery(
    api.articles.getArticleById,
    articleId ? { id: articleId } : 'skip'
  )
}

export function useUserDrafts() {
  return useQuery(api.articles.getUserDrafts)
}

export type CreatorRecentWorkArgs = {
  limit?: number
}

export function useCreatorRecentWork(args: CreatorRecentWorkArgs = {}) {
  return useQuery(api.articles.getCreatorRecentWork, args)
}

export function useCreatorWorkspaceSummary() {
  return useQuery(api.articles.getCreatorWorkspaceSummary)
}

export function useReadNextArticles(articleId: Id<'articles'> | undefined) {
  return usePublicQuery(
    api.articles.getReadNextArticles,
    articleId ? { articleId } : 'skip'
  )
}
