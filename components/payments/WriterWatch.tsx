'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import { useEffect, useMemo } from 'react'
import { usePaginatedQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { paymentsStore } from '@/lib/payments/store'
import {
  settlementDelayAfterMs,
  type SettlementTerms,
} from '@/lib/payments/settlement-delay'
import type { ActivityView } from '@/lib/payments/types'
import { mergeWriterLists } from '@/lib/payments/mergeWriterLists'
import { WALLET_TIP_ON } from '@/lib/walletTip/flag'
import {
  activityItemOf,
  pageState,
  type ActivityEntry,
} from '@/lib/payments/views'

export const WRITER_PAGE = 20

/** The writer's list of tips, while a screen shows it; written only while
 * the engine's binding holds (`live`), and again when it holds again. A
 * build with Tip from wallet on also lists the direct tips
 * (`activity.mineDirect`), merged by time with the balance tips
 * (lib/payments/mergeWriterLists.ts); with it off the list is the balance
 * tips alone, as before. */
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
  const { isAuthenticated } = useVisibleAuth()
  const writer = usePaginatedQuery(
    api.activity.mine,
    isAuthenticated ? { role: 'writer' } : 'skip',
    { initialNumItems: WRITER_PAGE }
  )
  const direct = usePaginatedQuery(
    api.activity.mineDirect,
    WALLET_TIP_ON && isAuthenticated ? {} : 'skip',
    { initialNumItems: WRITER_PAGE }
  )
  // Paused settlement is never called late; else the one delay rule.
  const lagMs =
    settlement?.enabled === false
      ? Number.POSITIVE_INFINITY
      : settlementDelayAfterMs(settlement)
  const view = useMemo<ActivityView>(() => {
    if (!WALLET_TIP_ON)
      return {
        status: pageState(writer.status).firstLoad ? 'loading' : 'ready',
        items: (writer.results as ActivityEntry[]).map((e) =>
          activityItemOf(e, now, lagMs)
        ),
        canLoadMore: pageState(writer.status).canLoadMore,
        loadingMore: pageState(writer.status).loadingMore,
        loadMore: () => writer.loadMore(WRITER_PAGE),
      }
    const sources = [writer, direct]
    const merged = mergeWriterLists(
      sources.map((s) => ({
        results: s.results as ActivityEntry[],
        status: s.status,
      }))
    )
    return {
      status: pageState(merged.status).firstLoad ? 'loading' : 'ready',
      items: merged.items.map((e) => activityItemOf(e, now, lagMs)),
      canLoadMore: pageState(merged.status).canLoadMore,
      loadingMore: pageState(merged.status).loadingMore,
      loadMore: () => {
        for (const index of merged.loadMore)
          sources[index]!.loadMore(WRITER_PAGE)
      },
    }
  }, [writer, direct, now, lagMs])
  useEffect(() => {
    if (live) paymentsStore.set({ writerActivity: view })
  }, [view, live])
  return null
}
