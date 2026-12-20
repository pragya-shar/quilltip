'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'

type PausedPart = typeof import('@/components/error/PausedPageNotice')

/** The pause part, once loaded: an error screen drawn again (a new try
 * that failed again) shows the pause words at once. */
let pausedPart: PausedPart | undefined

const pausedNotice = (part: PausedPart | undefined, error: Error) =>
  part?.isPausedDeploymentError(error) ? part.PausedPageNotice : null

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
  const [Paused, setPaused] = useState(() => pausedNotice(pausedPart, error))
  useEffect(() => {
    let current = true
    const settle = (part?: PausedPart) => {
      if (!current) return
      const notice = pausedNotice(part, error)
      setPaused(() => notice)
      if (!notice) console.error('Page error:', error.digest ?? error)
    }
    import('@/components/error/PausedPageNotice').then(
      (part) => {
        pausedPart = part
        settle(part)
      },
      () => settle()
    )
    return () => {
      current = false
    }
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
