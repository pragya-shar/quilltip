'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import {
  CONSENT_EVENT,
  browserOptsOut,
  readConsent,
  writeConsent,
  type AnalyticsConsent,
} from '@/lib/analytics/consent'

/**
 * The visitor's analytics choice on the privacy page, with the same words
 * as before. With no script it says that analytics stays off until allowed.
 */
export function AnalyticsChoice({ enabled }: { enabled: boolean }) {
  const [consent, setConsent] = useState<AnalyticsConsent | null>(null)
  const [optedOut, setOptedOut] = useState(false)

  useEffect(() => {
    setConsent(readConsent())
    setOptedOut(browserOptsOut())
    const onChange = () => setConsent(readConsent())
    window.addEventListener(CONSENT_EVENT, onChange)
    return () => window.removeEventListener(CONSENT_EVENT, onChange)
  }, [])

  if (!enabled) {
    return <p>Product analytics is turned off on this site.</p>
  }
  if (optedOut) {
    return (
      <p>
        Your browser asks sites not to track you, so product analytics stays
        off.
      </p>
    )
  }
  return (
    <div className="qt-resource__analytics">
      <p role="status">
        {consent === 'granted'
          ? 'Product analytics is on for this browser.'
          : consent === 'denied'
            ? 'Product analytics is off for this browser.'
            : 'You haven’t chosen yet. Product analytics is off until you allow it.'}
      </p>
      <p className="qt-resource__actions">
        <Button
          variant="secondary"
          aria-pressed={consent === 'granted'}
          onClick={() => writeConsent('granted')}
        >
          Allow analytics
        </Button>
        <Button
          variant="secondary"
          aria-pressed={consent === 'denied'}
          onClick={() => writeConsent('denied')}
        >
          Turn analytics off
        </Button>
      </p>
    </div>
  )
}
