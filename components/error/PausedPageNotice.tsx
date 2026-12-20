'use client'

import { useEffect } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import {
  UNAVAILABLE_DETAIL,
  UNAVAILABLE_RETRY,
  unavailableHeading,
} from '@/lib/outage/unavailableCopy'

import { isPausedDeploymentError } from '@/lib/convex/pausedDeployment'

/** How long the page rests before it asks again while the backend is
 * paused (#663). */
export const PAUSED_RETRY_MS = 5_000

/**
 * The app error screen's words for a live read the paused backend refused
 * (#663): the outage words the reading pages use (#609), and a new try on
 * its own every PAUSED_RETRY_MS until the backend answers, so the page comes
 * back with no reload. Loaded only when the error screen shows
 * (app/(app)/error.tsx), so no page's first load carries it.
 */
export function PausedPageNotice({ reset }: { reset: () => void }) {
  useEffect(() => {
    const timer = setTimeout(reset, PAUSED_RETRY_MS)
    return () => clearTimeout(timer)
  }, [reset])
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
}

/**
 * The app error screen's choice for `error`: this notice for the paused
 * backend's refusal, or nothing (the plain error screen stays, and the
 * error is logged unless `quiet`: the screen's first draw asks quietly and
 * its effect asks again, so an error is logged once).
 */
export function pausedNotice(
  error: Error & { digest?: string },
  quiet?: boolean
) {
  if (isPausedDeploymentError(error)) return PausedPageNotice
  if (!quiet) console.error('Page error:', error.digest ?? error)
  return undefined
}
