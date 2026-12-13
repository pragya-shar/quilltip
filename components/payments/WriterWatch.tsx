'use client'

import { useEffect, useMemo } from 'react'
import { useConvexAuth, usePaginatedQuery } from 'convex/react'
import { noteTipsSeen } from '@/components/today/tipsSeen'
import { api } from '@/convex/_generated/api'
import { paymentsStore } from '@/lib/payments/store'
import {
  settlementDelayAfterMs,
  type SettlementTerms,
} from '@/lib/payments/settlement-delay'
import type { ActivityView } from '@/lib/payments/types'
import {
  activityItemOf,
  pageState,
  type ActivityEntry,
} from '@/lib/payments/views'

export const WRITER_PAGE = 20

/** The writer's list of tips, while a screen shows it; written only while
 * the engine's binding holds (`live`), and again when it holds again. */
export function WriterWatch({
  now,
  live,
  settlement,
}: {
  now: number
  live: boolean
  /** What the server states about settlement, for the delay rule. Without
   * it a tip is delayed past the rule's minimum. */
  settlement?: SettlementTerms | null
}) {
  const { isAuthenticated } = useConvexAuth()
  const writer = usePaginatedQuery(
    api.activity.mine,
    isAuthenticated ? { role: 'writer' } : 'skip',
    { initialNumItems: WRITER_PAGE }
  )
  // Paused settlement is never called late; else the one delay rule.
  const lagMs =
    settlement?.enabled === false
      ? Number.POSITIVE_INFINITY
      : settlementDelayAfterMs(settlement)
  const view = useMemo<ActivityView>(
    () => ({
      status: pageState(writer.status).firstLoad ? 'loading' : 'ready',
      items: (writer.results as ActivityEntry[]).map((e) =>
        activityItemOf(e, now, lagMs)
      ),
      canLoadMore: pageState(writer.status).canLoadMore,
      loadingMore: pageState(writer.status).loadingMore,
      loadMore: () => writer.loadMore(WRITER_PAGE),
    }),
    [writer, now, lagMs]
  )
  useEffect(() => {
    if (live) paymentsStore.set({ writerActivity: view })
  }, [view, live])
  // A screen shows these tips now: Today's row for them is over. The list
  // is newest first.
  const newestAt = view.status === 'ready' ? view.items[0]?.at : undefined
  useEffect(() => {
    if (live) noteTipsSeen(paymentsStore.get().owner, newestAt)
  }, [newestAt, live])
  return null
}
