'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import {
  browserOptsOut,
  onConsentChange,
  readConsent,
  writeConsent,
  type AnalyticsConsent,
} from '@/lib/analytics/consent'

/**
 * What this browser's choice is now, and the two buttons that change it.
 * With no script it says that analytics stays off until allowed.
 */
export function AnalyticsChoiceButtons() {
  const [consent, setConsent] = useState<AnalyticsConsent | null>(null)
  const [optedOut, setOptedOut] = useState(false)

  useEffect(() => {
    const read = () => {
      setConsent(readConsent())
      setOptedOut(browserOptsOut())
    }
    read()
    return onConsentChange(read)
  }, [])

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
