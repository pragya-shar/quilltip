'use client'

import { useLayoutEffect, useRef } from 'react'
import { TIP_HISTORY } from '@/lib/copy/tip-history'

/**
 * The tip history's notice with "Try again" (#830), for a read that failed
 * and for one that has not answered in time, under the "Tip history" heading.
 * It is an alert: announced once, when it appears. When it leaves with focus
 * inside it (Try again, or an answer that came late), the heading, which
 * stays, takes focus without scrolling.
 */
export function HistoryNotice({
  message,
  onRetry,
}: {
  message: string
  onRetry: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const notice = ref.current
    // Runs before the notice leaves the document, while focus is still in it.
    return () => {
      if (notice?.contains(document.activeElement))
        document
          .getElementById('tip-history-title')
          ?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div ref={ref} className="account-notice" role="alert">
      <p>{message}</p>
      <button className="account-text-link" onClick={onRetry}>
        {TIP_HISTORY.retry}
      </button>
    </div>
  )
}
