'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { FingerprintIcon } from '@/system/icons'
import { words } from '../words'

/**
 * The sign-in with the saved passkey found no account yet, while a late
 * answer may still make it: the same sign-in once its time has come. No
 * countdown; the change is said once, politely.
 */
export function AccountWait({
  retryAt,
  tip,
  onRetry,
  onClose,
}: {
  retryAt: number
  tip: string
  onRetry: () => void
  onClose: () => void
}) {
  const [ready, setReady] = useState(() => Date.now() >= retryAt)
  useEffect(() => {
    if (ready) return
    const id = setTimeout(() => setReady(true), retryAt - Date.now())
    return () => clearTimeout(id)
  }, [ready, retryAt])
  return (
    <div className="qt-newcomer" data-view="account-wait">
      <h3 className="qt-newcomer__title" tabIndex={-1} data-autofocus>
        {words.accountFailedTitle}
      </h3>
      <p className="qt-newcomer__notice">
        {words.notYetLead}
        <span role="status" aria-live="polite">
          {ready ? words.notYetNow : words.notYetWait}
        </span>
      </p>
      <div className="qt-newcomer__actions">
        <Button
          variant="primary"
          size="l"
          block
          icon={FingerprintIcon}
          unavailable={ready ? undefined : words.notYetWait.trim()}
          onClick={onRetry}
        >
          {words.signInAndTip(tip)}
        </Button>
        <Button variant="quiet" size="l" block onClick={onClose}>
          {words.keepReading}
        </Button>
      </div>
    </div>
  )
}
