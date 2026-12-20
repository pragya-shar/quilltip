'use client'

import { useCallback, useEffect, useRef } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import {
  UNAVAILABLE_DETAIL,
  UNAVAILABLE_RETRY,
  unavailableHeading,
} from '@/lib/outage/unavailableCopy'
import { isPausedDeploymentError } from '@/lib/convex/pausedDeployment'

/** The first rest before the page asks again while the backend is paused
 * (#663); each failed try doubles it, up to PAUSED_RETRY_MAX_MS. */
export const PAUSED_RETRY_MS = 5_000
export const PAUSED_RETRY_MAX_MS = 60_000

// Kept across the screens of one pause: a try that fails draws a new screen.
/** The rest before the next try. */
let rest = 0
/** When the last try started. */
let triedAt = -Infinity
/** Whether Try again had keyboard focus when the last try started. */
let focusedTry = false

/**
 * The app error screen's words for a live read the paused backend refused
 * (#663): the outage words the reading pages use (#609), and a new try on
 * its own until the backend answers, so the page comes back with no reload.
 * The rest is PAUSED_RETRY_MS, doubled after each try that fails again (a
 * screen that comes back soon after a try) up to PAUSED_RETRY_MAX_MS; a pause
 * that starts after a quiet spell starts again at PAUSED_RETRY_MS. Try again
 * asks at once, and keeps keyboard focus on the new screen if the try fails.
 * Loaded only when the error screen shows (app/(app)/error.tsx), so no
 * page's first load carries it.
 */
export function PausedPageNotice({ reset }: { reset: () => void }) {
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const tryAgain = useCallback(() => {
    triedAt = Date.now()
    focusedTry = document.activeElement === button.current
    reset()
  }, [reset])
  useEffect(() => {
    rest =
      Date.now() - triedAt < 2 * PAUSED_RETRY_MAX_MS
        ? Math.min(rest * 2, PAUSED_RETRY_MAX_MS)
        : PAUSED_RETRY_MS
    if (focusedTry) button.current?.focus()
    focusedTry = false
    const timer = setTimeout(tryAgain, rest)
    return () => clearTimeout(timer)
  }, [tryAgain])
  return (
    <div className="qt-page">
      <Notice
        tone="offline"
        live
        title={unavailableHeading({ noun: 'This page' })}
        action={
          <Button ref={button} variant="secondary" onClick={tryAgain}>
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
