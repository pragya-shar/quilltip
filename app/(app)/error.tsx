'use client'

import { useEffect } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { isPausedDeploymentError } from '@/lib/convex/pausedDeployment'
import {
  UNAVAILABLE_DETAIL,
  UNAVAILABLE_RETRY,
  unavailableHeading,
} from '@/lib/outage/unavailableCopy'

/** How long the page rests before it asks again while the backend is
 * paused (#663). */
const PAUSED_RETRY_MS = 5_000

/**
 * A page that failed to render. The shell (navigation, toasts, payments)
 * stays; only the page area shows this, with a way to try again.
 *
 * A live read that the paused backend refused (#663) is not a broken page:
 * it shows the outage words the reading pages use (#609) and tries again
 * on its own until the backend answers, so the page comes back with no
 * reload.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const paused = isPausedDeploymentError(error)
  useEffect(() => {
    if (paused) {
      const timer = setTimeout(reset, PAUSED_RETRY_MS)
      return () => clearTimeout(timer)
    }
    console.error('Page error:', error.digest ?? error)
  }, [error, paused, reset])
  if (paused)
    return (
      <div className="qt-page">
        <Notice
          tone="offline"
          live
          title={unavailableHeading({ noun: 'This page' })}
          action={
            <Button variant="secondary" onClick={reset}>
              {UNAVAILABLE_RETRY}
            </Button>
          }
        >
          {UNAVAILABLE_DETAIL}
        </Notice>
      </div>
    )
  return (
    <div className="qt-page">
      <Notice
        tone="failure"
        live
        title="This page did not load"
        action={
          <Button variant="secondary" onClick={reset}>
            Try again
          </Button>
        }
      >
        Your balance and anything you sent are unaffected.
      </Notice>
    </div>
  )
}
