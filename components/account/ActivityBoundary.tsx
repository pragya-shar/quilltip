'use client'

import { type ReactNode } from 'react'
import { HistoryBoundary } from '@/components/account/HistoryBoundary'

/**
 * The wallet page's "Tip history" section. Its heading stays in every state
 * (loading, slow, failed, loaded), so a reader focused on it keeps focus and
 * the region keeps its name (#830). A new account (`resetKey`) starts the
 * history anew under the same heading.
 */
export function ActivityBoundary({
  children,
  resetKey,
}: {
  children: ReactNode
  resetKey: string
}) {
  return (
    <section
      className="account-tip-history"
      aria-labelledby="tip-history-title"
    >
      <h2 id="tip-history-title" tabIndex={-1}>
        Tip history
      </h2>
      <HistoryBoundary key={resetKey}>{children}</HistoryBoundary>
    </section>
  )
}
