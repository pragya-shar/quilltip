'use client'

import {
  useConvexAuth,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from 'convex/react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { ShelfSource } from '@/components/shelf/source'
import type { KeptView, ShelfTipsView, YouMark } from '@/components/shelf/types'
import { figuresShown, paymentsStore } from '@/lib/payments/store'
import type { ActivityView } from '@/lib/payments/types'
import { shelfTipsOf } from './tips'

function useAuth() {
  const { isLoading, isAuthenticated } = useConvexAuth()
  return isLoading ? 'loading' : isAuthenticated ? 'signed-in' : 'signed-out'
}

/** The store's reader activity while it may be shown, else what to say. */
function readerActivityNow(): ActivityView | 'unavailable' | null {
  const s = paymentsStore.get()
  if (figuresShown(s) && s.readerActivity) return s.readerActivity
  return s.auth === 'signed-in' && s.engine === 'failed' ? 'unavailable' : null
}

/** The money layer's wording, loaded on demand: it is not first-load code. */
type Copy = (typeof import('@/lib/payments/copy'))['statusCopy']

/**
 * The reader's tips: the money layer's reader activity (`activity.mine`,
 * role reader: the caller's own tips from their own balance account,
 * newest first, at most 50 a page), as the engine publishes it to the
 * payments store and only while the store's figures may be shown. Read
 * from the store itself, so the Shelf's first load carries no payments code
 * beyond the store. The layer's wording for a tip not paid in full loads
 * beside the engine; the section waits for both, so no note arrives late.
 * The Shelf shows the newest three; the receipt opens with the layer's item.
 */
function useTips(signedIn: boolean): ShelfTipsView {
  const activity = useSyncExternalStore(
    paymentsStore.subscribe,
    readerActivityNow,
    () => null
  )
  const [copy, setCopy] = useState<{ statusCopy: Copy } | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  useEffect(() => {
    if (!signedIn || copy) return
    let live = true
    import('@/lib/payments/copy').then(
      (m) => live && setCopy({ statusCopy: m.statusCopy }),
      () => live && setCopyFailed(true)
    )
    return () => {
      live = false
    }
  }, [signedIn, copy])
  return useMemo((): ShelfTipsView => {
    if (!signedIn)
      return { status: 'ready', items: [], receiptProps: () => null }
    if (
      copyFailed ||
      activity === 'unavailable' ||
      activity?.status === 'unavailable'
    )
      return { status: 'unavailable' }
    if (!activity || activity.status === 'loading' || !copy)
      return { status: 'loading' }
    const items = activity.items.filter((item) => item.role === 'reader')
    return {
      status: 'ready',
      items: shelfTipsOf(items, copy.statusCopy),
      receiptProps: (id) => ({ item: items.find((item) => item.id === id) }),
    }
  }, [activity, signedIn, copy, copyFailed])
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
