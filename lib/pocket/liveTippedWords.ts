'use client'

import { useContext, useLayoutEffect, useRef } from 'react'
import { usePaginatedQuery } from 'convex/react'
import type { Id } from '@/convex/_generated/dataModel'
import { VisiblePair, useVisibleAuth } from '@/lib/auth/privateView'
import { api } from '@/lib/convex/api'
import { useQueryState } from '@/lib/convex/useQueryState'
import { pageState } from '@/lib/payments/views'
import type { TippedWordsView, WordsPlaceView } from './tippedWords'

/** Tips asked for at a time: when the list opens, and on each press. */
export const WORDS_PAGE = 25
/** The server gives no more at a time (`activity.tippedWords`). */
const WORDS_MOST = 50

/**
 * The writer's tips with the words they were given for, of one article or of
 * all. Read only while the list that shows them is open.
 *
 * When the page asks again whether the sign-in still stands, this read starts
 * anew. Its first page then has as many tips as were listed, up to
 * WORDS_MOST: older ones come back on a press. That number is of one account
 * and one article.
 */
export function useLiveTippedWords(articleId: string | null): TippedWordsView {
  const { isAuthenticated } = useVisibleAuth()
  const account = useContext(VisiblePair)?.split('|')[0]
  const of = `${account}|${articleId}`
  const listed = useRef({ of, tips: WORDS_PAGE })
  const { results, status, loadMore } = usePaginatedQuery(
    api.activity.tippedWords,
    isAuthenticated
      ? { articleId: articleId as Id<'articles'> | null }
      : 'skip',
    {
      initialNumItems:
        listed.current.of === of ? listed.current.tips : WORDS_PAGE,
    }
  )
  const { firstLoad, canLoadMore, loadingMore } = pageState(status)
  // Where every tip is listed, whole pages: the server then sees the end.
  const older = canLoadMore || loadingMore
  const now = older
    ? results.length
    : Math.ceil(results.length / WORDS_PAGE) * WORDS_PAGE
  useLayoutEffect(() => {
    if (!firstLoad)
      listed.current = {
        of,
        tips: Math.min(WORDS_MOST, Math.max(WORDS_PAGE, now)),
      }
    else if (listed.current.of !== of) listed.current = { of, tips: WORDS_PAGE }
  })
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
