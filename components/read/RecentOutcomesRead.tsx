'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import { useEffect } from 'react'
import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import { watchChoiceDeadlines, type RecentOutcome } from './pendingElsewhere'

/**
 * The reader's tips on this article and their outcomes, for the tip bar's
 * money layer: drawn alone inside its own `LiveBoundary` (LiveTip), so a
 * read that throws is reported and never takes the bar's code off the
 * page. It draws nothing. Signed out there is nothing to read. An answer
 * counts only for the account signed in now: after a change of account,
 * the earlier reader's answer is dropped until the new one's comes.
 */
export function RecentOutcomesRead({
  articleId,
  onOutcomes,
}: {
  articleId: Id<'articles'>
  onOutcomes: (outcomes: readonly RecentOutcome[] | undefined) => void
}) {
  const { isAuthenticated } = useVisibleAuth()
  const recent = useQuery(
    api.tabs.recentTipOutcomes,
    isAuthenticated ? { articleId } : 'skip'
  )
  // The same read the profile makes: one subscription.
  const me = useQuery(api.users.getCurrentUser, isAuthenticated ? {} : 'skip')
  const outcomes =
    recent && me && recent.userId === me._id ? recent.outcomes : undefined
  useEffect(
    () => watchChoiceDeadlines(outcomes, onOutcomes),
    [outcomes, onOutcomes]
  )
  return null
}
