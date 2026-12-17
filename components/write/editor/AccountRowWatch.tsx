'use client'

import { useEffect } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import type { AccountRow } from '@/lib/drafts/session'
import { toAccountRow } from '@/hooks/write/accountPort'

/**
 * Follows the account's copy of the open draft and hands each version to
 * the saving model, which reconciles it with this device's copy and
 * notices a change made somewhere else. Renders nothing.
 */
export function AccountRowWatch({
  serverId,
  userId,
  onRow,
}: {
  serverId: string
  userId: string
  onRow: (row: AccountRow | null) => void
}) {
  const row = useSteadyQuery(api.articles.getArticleById, {
    id: serverId as Id<'articles'>,
  })
  useEffect(() => {
    if (row === undefined) return
    onRow(toAccountRow(row as Parameters<typeof toAccountRow>[0], userId))
  }, [row, userId, onRow])
  return null
}
