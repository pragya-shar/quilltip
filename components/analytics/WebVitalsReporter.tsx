'use client'

import { useReportWebVitals } from 'next/web-vitals'
import {
  initialDocumentPathname,
  isNotFoundDocument,
} from '@/lib/analytics/pageState'
import { safeAnalyticsPath } from '@/lib/analytics/paths'
import { track } from '@/lib/analytics/track'
import {
  webVitalProperties,
  type ReportedMetric,
} from '@/lib/analytics/webVitals'

// Module-scope callback so Next.js's `useReportWebVitals` effect receives a
// stable function identity across parent re-renders and never re-registers or
// re-emits buffered values on in-app page changes.
function reportWebVital(metric: ReportedMetric) {
  if (isNotFoundDocument()) return
  const safePath = safeAnalyticsPath(window.location.pathname)
  if (!safePath) return
  const initialPath = initialDocumentPathname()
  if (initialPath !== null) {
    const safeInitial = safeAnalyticsPath(initialPath)
    // Intentionally drop metrics when the initial document load was an
    // excluded route OR a different page kind than the current route:
    // `web-vitals` reports initial-load metrics only and does not reset on
    // client-side navigation, so cross-kind values cannot be reliably
    // attributed (privacy and attribution accuracy take priority over count).
    if (!safeInitial || safeInitial !== safePath) return
  }
  const properties = webVitalProperties(metric, safePath)
  if (properties) track('web_vital', properties)
}

/**
 * Sends page-speed measurements (LCP, CLS, INP, FCP, TTFB) from this visit as
 * `web_vital` events. Rendered only after the visitor has allowed analytics,
 * and loaded on demand, so it is not part of any page's first load.
 */
export function WebVitalsReporter() {
  useReportWebVitals(reportWebVital)
  return null
}
