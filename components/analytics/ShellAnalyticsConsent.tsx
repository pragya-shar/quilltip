'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { useConvex, useConvexAuth } from 'convex/react'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { TextLink } from '@/system/components/TextLink'
import {
  onConsentChange,
  readConsent,
  writeConsent,
  type AnalyticsConsent as Consent,
} from '@/lib/analytics/consent'
import {
  areVitalsDisabledForPageLoad,
  disableVitalsForPageLoad,
  isNotFoundDocument,
  observeRouteForVitals,
} from '@/lib/analytics/pageState'
import { safeAnalyticsPath } from '@/lib/analytics/paths'
import {
  holdsNoSession,
  setAnalyticsVisitor,
  track,
} from '@/lib/analytics/track'
import { isReaderAccount, storedAccount } from '@/lib/analytics/visitor'
import './shellAnalytics.css'

// Page-speed reporting loads only after a visitor allows analytics.
const WebVitalsReporter = dynamic(
  () => import('./WebVitalsReporter').then((mod) => mod.WebVitalsReporter),
  { ssr: false }
)

/**
 * Quiet in-flow consent block for the main application shell, mounted in
 * `AppShell`'s `afterMain` slot only after hydration and only when product
 * analytics is enabled at build time and configured on the server. Never fixed
 * or floating, never steals focus on load, and never renders on `/privacy`,
 * `/search`, `/contact`, `/signin`, not-found pages, or private routes.
 */
export function ShellAnalyticsConsent() {
  const pathname = usePathname()
  const convex = useConvex()
  const { isLoading, isAuthenticated } = useConvexAuth()
  // The account last found to be a reader's. It counts only while it is also
  // the account signed in now.
  const [reader, setReader] = useState<string | null>(null)
  const [consent, setConsent] = useState<Consent | null | undefined>(undefined)
  const [justChose, setJustChose] = useState<Consent | 'blocked' | null>(null)
  // Remember a storage-blocked choice in memory for this visit only so the
  // reader is not asked again on every subsequent page change.
  const [storageBlockedForVisit, setStorageBlockedForVisit] = useState(false)
  const [notFound, setNotFound] = useState(false)
  // Mount WebVitalsReporter at most once per page load (only after consent is
  // granted on a public page) so detours to excluded routes or consent toggles
  // never unmount and remount it, which would re-register Next.js's web-vitals
  // observers and double-count later metrics.
  const [vitalsMounted, setVitalsMounted] = useState(false)
  const lastTrackedPathname = useRef<string | null>(null)
  const statusRef = useRef<HTMLParagraphElement | null>(null)

  useEffect(() => {
    const onChange = () => {
      const now = readConsent()
      setConsent(now)
      // The confirmation line goes when the choice changed elsewhere.
      setJustChose((line) =>
        (line === 'granted' || line === 'denied') && line !== now ? null : line
      )
    }
    onChange()
    const stop = onConsentChange(onChange)
    return () => {
      stop()
      setAnalyticsVisitor(null)
      // Mark page-load vitals disabled on unmount in case the visitor moves to
      // an excluded page outside this shell and later returns in the same load.
      disableVitalsForPageLoad()
    }
  }, [])

  // Each signed-in account is asked for once, and only after consent; until
  // the one signed in now has answered, nobody is counted.
  const account = isAuthenticated ? storedAccount(convex) : null
  const mayCount =
    !isLoading && (!isAuthenticated || (account !== null && account === reader))
  useEffect(() => {
    setAnalyticsVisitor(
      !mayCount
        ? null
        : account === null
          ? holdsNoSession
          : () => storedAccount(convex) === account
    )
  }, [mayCount, account, convex])
  useEffect(() => {
    if (account === null || consent !== 'granted') return
    let alive = true
    void isReaderAccount(convex, account).then((yes) => {
      if (alive && yes) setReader(account)
    })
    return () => {
      alive = false
    }
  }, [convex, account, consent])

  // Clear the one-time confirmation line, re-check not-found state, and record
  // the route against this page load's initial page kind regardless of consent
  // so leaving that kind (excluded, not-found, or another public kind) stops
  // page-speed reporting for the rest of this page load.
  useEffect(() => {
    setJustChose(null)
    const isNotFound = isNotFoundDocument()
    setNotFound(isNotFound)
    observeRouteForVitals(pathname, isNotFound)
  }, [pathname])

  // Move focus to the confirmation line immediately after a choice so focus is
  // never dropped when the buttons leave the DOM.
  useEffect(() => {
    if (justChose !== null) {
      statusRef.current?.focus()
    }
  }, [justChose])

  const safeRoutePath = safeAnalyticsPath(pathname)
  const isPublicPath = safeRoutePath !== null && !notFound
  // `/privacy` renders AnalyticsChoice in page flow; `/search` opens with an
  // empty search prompt above the fold, so omit the question there too.
  // Counting on `/search` after consent is granted elsewhere stays enabled.
  const canPromptHere =
    isPublicPath && safeRoutePath !== '/privacy' && safeRoutePath !== '/search'

  useEffect(() => {
    if (
      consent === 'granted' &&
      mayCount &&
      isPublicPath &&
      !isNotFoundDocument() &&
      !areVitalsDisabledForPageLoad()
    ) {
      setVitalsMounted(true)
    }
  }, [consent, isPublicPath, mayCount])

  useEffect(() => {
    if (!isPublicPath) {
      lastTrackedPathname.current = null
      return
    }
    if (isNotFoundDocument()) {
      disableVitalsForPageLoad()
      setNotFound(true)
      lastTrackedPathname.current = null
      return
    }
    if (
      consent !== 'granted' ||
      !mayCount ||
      lastTrackedPathname.current === pathname
    ) {
      return
    }
    if (safeAnalyticsPath(window.location.pathname) !== safeRoutePath) return
    lastTrackedPathname.current = pathname
    track('$pageview')
  }, [consent, isPublicPath, mayCount, pathname, safeRoutePath])

  const choose = (choice: Consent) => {
    const saved = writeConsent(choice)
    if (!saved) {
      setStorageBlockedForVisit(true)
      setJustChose('blocked')
      return
    }
    setJustChose(readConsent() ?? choice)
  }

  const vitals = vitalsMounted ? <WebVitalsReporter /> : null

  let ui: ReactNode = null
  if (justChose !== null && canPromptHere) {
    ui = (
      <section
        className="qt-analytics-consent"
        aria-label="Analytics preference"
      >
        <p
          ref={statusRef}
          tabIndex={-1}
          role="status"
          className="qt-analytics-consent__status"
        >
          {justChose === 'blocked' ? (
            'Your browser blocked saving this choice, so analytics stays off.'
          ) : (
            <>
              {justChose === 'granted'
                ? 'Analytics is on for this browser. Change this anytime in '
                : 'Analytics stays off for this browser. Change this anytime in '}
              <TextLink href="/privacy#analytics">Privacy</TextLink>.
            </>
          )}
        </p>
      </section>
    )
  } else if (consent === null && !storageBlockedForVisit && canPromptHere) {
    ui = (
      <section
        className="qt-analytics-consent"
        aria-label="Analytics preference"
      >
        <Heading
          level={2}
          variant="section"
          className="qt-analytics-consent__title"
        >
          Allow analytics?
        </Heading>
        <p className="qt-analytics-consent__body">
          With your permission, Quilltip counts visits by kind of public page
          (such as an article page, a writer page, or Today), records page-speed
          ratings and ranges for those pages, and counts when you send feedback
          (and which kind you chose) or join the waitlist. No article link or
          writer handle is sent. A random ID in this browser links visits; it is
          not your account.{' '}
          <TextLink href="/privacy#analytics">What we count</TextLink>
        </p>
        <div className="qt-analytics-consent__actions">
          <Button variant="secondary" onClick={() => choose('granted')}>
            Allow
          </Button>
          <Button variant="secondary" onClick={() => choose('denied')}>
            No thanks
          </Button>
        </div>
      </section>
    )
  }

  if (!vitals && !ui) return null
  return (
    <>
      {vitals}
      {ui}
    </>
  )
}
