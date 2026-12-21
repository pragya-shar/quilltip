'use client'

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  CONSENT_EVENT,
  readConsent,
  writeConsent,
  type AnalyticsConsent as Consent,
} from '@/lib/analytics/consent'
import { safeAnalyticsPath } from '@/lib/analytics/paths'
import { activateAnalytics, track } from '@/lib/analytics/track'
import './analytics.css'

// Page-speed reporting loads only after a visitor allows analytics.
const WebVitalsReporter = dynamic(
  () => import('./WebVitalsReporter').then((mod) => mod.WebVitalsReporter),
  { ssr: false }
)

/**
 * Asks once whether optional product analytics may run, then records page
 * views only after a visitor allows it. Rendered only when analytics is
 * enabled for the deployment.
 */
export function AnalyticsConsent() {
  const pathname = usePathname()
  const [consent, setConsent] = useState<Consent | null | undefined>(undefined)
  const lastPath = useRef<string | null>(null)

  useEffect(() => {
    activateAnalytics()
    setConsent(readConsent())
    const onChange = () => setConsent(readConsent())
    window.addEventListener(CONSENT_EVENT, onChange)
    return () => window.removeEventListener(CONSENT_EVENT, onChange)
  }, [])

  const safeRoutePath = safeAnalyticsPath(pathname)
  const isPublicPath = safeRoutePath !== null

  useEffect(() => {
    if (!isPublicPath) {
      lastPath.current = null
      return
    }
    if (consent !== 'granted' || lastPath.current === safeRoutePath) return
    if (safeAnalyticsPath(window.location.pathname) !== safeRoutePath) return
    lastPath.current = safeRoutePath
    track('$pageview')
  }, [consent, isPublicPath, safeRoutePath])

  if (consent === 'granted') return isPublicPath ? <WebVitalsReporter /> : null
  if (consent !== null || !isPublicPath) return null

  return (
    <section
      className="analytics-consent"
      aria-labelledby="analytics-consent-title"
    >
      <h2 id="analytics-consent-title">Help us improve Quilltip?</h2>
      <p>
        With your OK, we count page views and a few actions to see what works.
        No ads, no selling data, and nothing you write is included.{' '}
        <Link href="/privacy#analytics">How it works</Link>
      </p>
      <div className="analytics-consent-actions">
        <button type="button" onClick={() => writeConsent('granted')}>
          Allow
        </button>
        <button type="button" onClick={() => writeConsent('denied')}>
          No thanks
        </button>
      </div>
    </section>
  )
}
