'use client'

import { useEffect } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { paymentsStore } from '@/lib/payments/store'
import { ownTipsViewOf } from '@/lib/payments/views'

/**
 * The signed-in reader's own tips on one article (`activity.mineOnArticle`,
 * caller-only and bounded), written to the store for `useOwnTips`. Mounted
 * by the engine for each article with a tip control on the page. Written
 * only while the engine's binding holds (`live`), and again when it holds
 * again.
 */
export function OwnTipsWatch({
  articleId,
  enabled,
  live,
}: {
  articleId: Id<'articles'>
  enabled: boolean
  live: boolean
}) {
  const read = useSteadyQuery(
    api.activity.mineOnArticle,
    enabled ? { articleId } : 'skip',
    { lasting: 'throw' }
  )
  useEffect(() => {
    if (read === undefined || !live) return
    const view = ownTipsViewOf(read)
    paymentsStore.set({
      ownTips: { ...paymentsStore.get().ownTips, [articleId]: view },
    })
  }, [read, articleId, live])
  return null
}
