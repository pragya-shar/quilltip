'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'

/** The pause part's choice of screen, once loaded: an error screen drawn
 * again (a new try that failed again) shows the pause words at once. */
let pausedNotice:
  | (typeof import('@/components/error/PausedPageNotice'))['pausedNotice']
  | undefined

/**
 * A page that failed to render. The shell (navigation, toasts, payments)
 * stays; only the page area shows this, with a way to try again.
 *
 * A live read that the paused backend refused (#663) is not a broken page:
 * the pause part (components/error/PausedPageNotice), loaded only when this
 * screen shows, replaces these words with the outage words and tries again
 * on its own. Until it arrives, or if it cannot load, these words and Try
 * again stay.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const [Paused, setPaused] = useState(() => pausedNotice?.(error, true))
  useEffect(() => {
    import('@/components/error/PausedPageNotice').then(
      (part) => setPaused(() => (pausedNotice = part.pausedNotice)(error)),
      () => console.error('Page error:', error.digest ?? error)
    )
  }, [error])
  if (Paused) return <Paused reset={reset} />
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
