'use client'

import {
  useConvex,
  useConvexAuth,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from 'convex/react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { ShelfSource } from '@/components/shelf/source'
import {
  SHELF_TIPS,
  type KeptView,
  type ShelfTipsView,
  type YouMark,
} from '@/components/shelf/types'
import { figuresShown, paymentsStore } from '@/lib/payments/store'
import type { ActivityItem, ActivityView } from '@/lib/payments/types'
import type { ThankersView } from '@/lib/payments/thanksWatch'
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

const NO_ITEMS: ActivityItem[] = []
/** The tips stop waiting for their thanks after this long. */
const THANKS_WAIT_MS = 1_000

/** The money layer's wording, loaded on demand: it is not first-load code. */
type Copy = (typeof import('@/lib/payments/copy'))['statusCopy']

/**
 * The reader's tips: the money layer's reader activity (`activity.mine`,
 * role reader: the caller's own tips from their own balance account,
 * newest first, at most 50 a page), as the engine publishes it to the
 * payments store and only while the store's figures may be shown. Read
 * from the store itself, so the Shelf's first load carries no payments code
 * beyond the store. The layer's wording for a tip not paid in full loads
 * beside the engine; the section waits for both, so no note arrives late,
 * and at most a second for whether the shown tips were thanked.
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
  const items =
    activity && activity !== 'unavailable' && activity.status === 'ready'
      ? activity.items
      : NO_ITEMS
  const client = useConvex()
  const [thankers, setThankers] = useState<ThankersView | null>(null)
  useEffect(() => {
    const shown = items
      .filter((item) => item.role === 'reader')
      .slice(0, SHELF_TIPS)
    if (shown.length === 0) return
    let stop: (() => void) | null = null
    let live = true
    import('@/lib/payments/thanksWatch').then(
      (m) => {
        if (live) stop = m.watchThankers(client, shown, setThankers)
      },
      // No code, no thanks: the tips show without them.
      () => {}
    )
    return () => {
      live = false
      stop?.()
    }
  }, [client, items])
  // Waited for once: a tip sent later never takes the list away again.
  const listed = items !== NO_ITEMS
  const settled = items.length === 0 || thankers?.settled === true
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!listed || waited) return
    const timer = setTimeout(
      () => setWaited(true),
      settled ? 0 : THANKS_WAIT_MS
    )
    return () => clearTimeout(timer)
  }, [listed, waited, settled])
  const thanksReady = waited || settled
  return useMemo((): ShelfTipsView => {
    if (!signedIn)
      return { status: 'ready', items: [], receiptProps: () => null }
    if (
      copyFailed ||
      activity === 'unavailable' ||
      activity?.status === 'unavailable'
    )
      return { status: 'unavailable' }
    if (!activity || activity.status === 'loading' || !copy || !thanksReady)
      return { status: 'loading' }
    const own = activity.items.filter((item) => item.role === 'reader')
    return {
      status: 'ready',
      items: shelfTipsOf(own, copy.statusCopy, thankers?.of),
      receiptProps: (id) => ({ item: own.find((item) => item.id === id) }),
    }
  }, [activity, signedIn, copy, copyFailed, thankers, thanksReady])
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
