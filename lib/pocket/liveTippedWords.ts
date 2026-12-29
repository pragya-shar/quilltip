'use client'

import { usePaginatedQuery } from 'convex/react'
import type { Id } from '@/convex/_generated/dataModel'
import { useVisibleAuth } from '@/lib/auth/privateView'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { pageState } from '@/lib/payments/views'
import type { TippedWordsView, WordsPlaceView } from './tippedWords'

/** Tips asked for at a time: when the list opens, and on each press. */
export const WORDS_PAGE = 25

/**
 * The writer's tips with the words they were given for, of one article or of
 * all. Read only while the list that shows them is open.
 */
export function useLiveTippedWords(articleId: string | null): TippedWordsView {
  const { isAuthenticated } = useVisibleAuth()
  const { results, status, loadMore } = usePaginatedQuery(
    api.activity.tippedWords,
    isAuthenticated
      ? { articleId: articleId as Id<'articles'> | null }
      : 'skip',
    { initialNumItems: WORDS_PAGE }
  )
  const { firstLoad, canLoadMore, loadingMore } = pageState(status)
  return {
    status: firstLoad ? 'loading' : 'ready',
    entries: results,
    canLoadMore,
    loadingMore: loadingMore === true,
    loadMore: () => loadMore(WORDS_PAGE),
  }
}

/** Where the words of one tip stand in the article now. */
export function useLiveWordsPlace(receiptId: string): WordsPlaceView {
  const { isAuthenticated } = useVisibleAuth()
  const read = useQueryState(
    api.activity.wordsNow,
    isAuthenticated ? { receiptId } : 'skip'
  )
  if (read.status === 'pending') return undefined
  return read.status === 'success' ? read.data : null
}
