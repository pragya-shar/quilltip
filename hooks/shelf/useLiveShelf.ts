'use client'

import { useConvexAuth, useMutation, usePaginatedQuery } from 'convex/react'
import { useMemo } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { ShelfSource } from '@/components/shelf/source'
import type { KeptView, ShelfTipsView } from '@/components/shelf/types'

function useAuth() {
  const { isLoading, isAuthenticated } = useConvexAuth()
  return isLoading ? 'loading' : isAuthenticated ? 'signed-in' : 'signed-out'
}

/**
 * The reader's tips. The money layer's activity is not part of this build
 * yet, so the Shelf says where tips are listed for now. When it lands, this
 * reads `useActivity('reader')` and maps each item to `ShelfTip`.
 */
function useTips(): ShelfTipsView {
  return { status: 'not-connected' }
}

/** A page of kept lines at a time (`shelf.keptLines`, at most 50 a page). */
const KEPT_PAGE = 20

/** Lines kept on the account, newest first, a page at a time. */
function useKept(signedIn: boolean): KeptView {
  const { results, status, loadMore } = usePaginatedQuery(
    api.shelf.keptLines,
    signedIn ? {} : 'skip',
    { initialNumItems: KEPT_PAGE }
  )
  return useMemo((): KeptView => {
    if (!signedIn)
      return {
        status: 'ready',
        items: [],
        canLoadMore: false,
        loadingMore: false,
        loadMore: () => {},
      }
    if (status === 'LoadingFirstPage') return { status: 'loading' }
    return {
      status: 'ready',
      items: results,
      canLoadMore: status === 'CanLoadMore',
      loadingMore: status === 'LoadingMore',
      loadMore: () => loadMore(KEPT_PAGE),
    }
  }, [results, status, loadMore, signedIn])
}

function useRemoveKept() {
  const remove = useMutation(api.highlights.deleteHighlight)
  const restore = useMutation(api.highlights.restoreHighlight)
  return useMemo(
    () => ({
      remove: async (id: string) => {
        await remove({ id: id as Id<'highlights'> })
      },
      restore: async (id: string) => {
        await restore({ id: id as Id<'highlights'> })
      },
    }),
    [remove, restore]
  )
}

/** The live Shelf: Convex auth and kept lines; the money layer later. */
export const liveShelf: ShelfSource = {
  useAuth,
  useTips,
  useKept,
  useRemoveKept,
}
