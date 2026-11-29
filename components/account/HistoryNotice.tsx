'use client'

import { useLayoutEffect, useRef } from 'react'
import { TIP_HISTORY } from '@/lib/copy/tip-history'

/**
 * The tip history's notice with "Try again" (#830), for a read that failed
 * and for one that has not answered in time. It is an alert: announced once,
 * when it appears. `onGone` says, as it leaves, whether focus was inside it,
 * so what replaces it can take focus instead of leaving it on the page.
 */
export function HistoryNotice({
  message,
  onRetry,
  onGone,
}: {
  message: string
  onRetry: () => void
  onGone?: (hadFocus: boolean) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const gone = useRef(onGone)
  useLayoutEffect(() => {
    gone.current = onGone
  })
  useLayoutEffect(() => {
    const notice = ref.current
    // Runs before the notice leaves the document, while focus is still in it.
    return () => gone.current?.(!!notice?.contains(document.activeElement))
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
