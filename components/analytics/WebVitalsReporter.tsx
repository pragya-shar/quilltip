'use client'

import { useReportWebVitals } from 'next/web-vitals'
import {
  initialDocumentPathname,
  isNotFoundDocument,
} from '@/lib/analytics/pageState'
import { safeAnalyticsPath } from '@/lib/analytics/paths'
import { track } from '@/lib/analytics/track'
import { webVitalProperties } from '@/lib/analytics/webVitals'

/**
 * Sends page-speed measurements (LCP, CLS, INP, FCP, TTFB) from this visit as
 * `web_vital` events. Rendered only after the visitor has allowed analytics,
 * and loaded on demand, so it is not part of any page's first load. Buffered
 * measurements from an excluded page's initial load or a not-found page are
 * dropped rather than attributed to a later public page.
 */
export function WebVitalsReporter() {
  useReportWebVitals((metric) => {
    if (isNotFoundDocument()) return
    const safePath = safeAnalyticsPath(window.location.pathname)
    if (!safePath) return
    const initialPath = initialDocumentPathname()
    if (initialPath !== null) {
      const safeInitial = safeAnalyticsPath(initialPath)
      if (!safeInitial || safeInitial !== safePath) return
    }
    const properties = webVitalProperties(metric, safePath)
    if (properties) track('web_vital', properties)
  })
  return null
}
