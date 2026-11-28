'use client'

import {
  useConvexAuth,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from 'convex/react'
import { useMemo } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { ShelfSource } from '@/components/shelf/source'
import type { KeptView, ShelfTipsView, YouMark } from '@/components/shelf/types'
import { useActivity } from '@/hooks/payments/useActivity'

function useAuth() {
  const { isLoading, isAuthenticated } = useConvexAuth()
  return isLoading ? 'loading' : isAuthenticated ? 'signed-in' : 'signed-out'
}

/**
 * The reader's tips: the money layer's reader activity (`activity.mine`,
 * role reader: the caller's own tips from their own balance account,
 * newest first, at most 50 a page), as the balance sheet reads it. The
 * Shelf shows the newest three; the receipt opens with the layer's item.
 */
function useTips(signedIn: boolean): ShelfTipsView {
  const activity = useActivity('reader')
  return useMemo((): ShelfTipsView => {
    if (!signedIn || activity.status === 'loading')
      return signedIn
        ? { status: 'loading' }
        : { status: 'ready', items: [], receiptProps: () => null }
    if (activity.status === 'unavailable') return { status: 'unavailable' }
    const items = activity.items.filter((item) => item.role === 'reader')
    return {
      status: 'ready',
      items,
      receiptProps: (id) => ({ item: items.find((item) => item.id === id) }),
    }
  }, [activity, signedIn])
}

/** The signed-in person's name and avatar (`shelf.you`), for the way to You. */
function useYou(signedIn: boolean): YouMark | null | undefined {
  return useQuery(api.shelf.you, signedIn ? {} : 'skip')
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

/** The live Shelf: Convex auth, the money layer's tips, kept lines. */
export const liveShelf: ShelfSource = {
  useAuth,
  useTips,
  useKept,
  useYou,
  useRemoveKept,
}
