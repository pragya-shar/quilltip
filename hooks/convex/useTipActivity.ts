import { useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { useAuth } from '@/components/providers/AuthContext'
import {
  normalizeTipActivity,
  receivedReadsAtLimit,
  type TipActivityItem,
} from '@/lib/account/tipActivity'

/**
 * How long the tip history waits for its reads before it says so (#830).
 * Reads answer in well under 2 s. When the connection drops, Convex tries
 * again after about 1, 2, 4 and 8 s before its 16 s cap, so 15 s spans four
 * reconnects; waiting longer gives the reader nothing more.
 */
export const TIP_HISTORY_READ_DEADLINE_MS = 15_000

export function useTipActivity():
  | { status: 'loading' }
  | {
      status: 'ready'
      items: TipActivityItem[]
      receivedAtLimit: { articles: boolean; passages: boolean }
    } {
  const { user, isLoading, isAuthenticated } = useAuth()
  const args = !isLoading && isAuthenticated && user ? {} : 'skip'
  // Each read counts as answered only when every row is this account's: a
  // previous account's cached rows never render, not for one frame (#830).
  const sent = <T extends { tipperId: string }>(rows: T[] | undefined) =>
    rows?.every((tip) => tip.tipperId === user?._id) ? rows : undefined
  const received = <T extends { authorId: string }>(rows: T[] | undefined) =>
    rows?.every((tip) => tip.authorId === user?._id) ? rows : undefined
  const sentArticles = sent(useQuery(api.tips.getUserSentTips, args))
  const receivedArticles = received(
    useQuery(api.tips.getUserReceivedTips, args)
  )
  const sentPassages = sent(useQuery(api.highlightTips.getByTipper, args))
  const receivedPassages = received(
    useQuery(api.highlightTips.getByAuthor, args)
  )
  if (
    args === 'skip' ||
    sentArticles === undefined ||
    receivedArticles === undefined ||
    sentPassages === undefined ||
    receivedPassages === undefined
  )
    // No partial history: without one read, the count and the order of All
    // would be wrong, and a missing received tip would read as none.
    return { status: 'loading' }
  return {
    status: 'ready',
    items: normalizeTipActivity({
      sentArticles,
      receivedArticles,
      sentPassages,
      receivedPassages,
    }),
    receivedAtLimit: receivedReadsAtLimit({
      receivedArticles,
      receivedPassages,
    }),
  }
}

/**
 * True once `waiting` has held for `TIP_HISTORY_READ_DEADLINE_MS` without a
 * break. It starts again whenever `waiting` does, and once per mount: a new
 * attempt is a new mount, so it never fires again on its own.
 */
export function useReadDeadline(waiting: boolean): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setLate(true), TIP_HISTORY_READ_DEADLINE_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [waiting])
  return waiting && late
}
