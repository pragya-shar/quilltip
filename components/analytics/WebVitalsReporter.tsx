'use client'

import { useReportWebVitals } from 'next/web-vitals'
import { readConsent } from '@/lib/analytics/consent'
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

type ReportedMetricWithId = ReportedMetric & { id?: string }

const seenMetricIds = new Set<string>()

// Module-scope callback so Next.js's `useReportWebVitals` effect receives a
// stable function identity across parent re-renders and never re-registers
// observers on in-app page changes.
function reportWebVital(metric: ReportedMetricWithId) {
  if (readConsent() !== 'granted') return
  if (isNotFoundDocument()) return
  const safePath = safeAnalyticsPath(window.location.pathname)
  if (!safePath) return
  const initialPath = initialDocumentPathname()
  if (initialPath !== null) {
    const safeInitial = safeAnalyticsPath(initialPath)
    // Next.js 16.4.6 registers CLS/LCP/INP/FCP with `reportSoftNavs: true`, so
    // browsers with soft-navigation support can report in-app page changes too.
    // Because a metric does not carry which route produced it, we still drop
    // values when the initial document load was excluded or a different page
    // kind than the current route; this can also drop valid cross-kind values,
    // prioritizing exclusion and attribution accuracy over volume.
    if (!safeInitial || safeInitial !== safePath) return
  }
  if (typeof metric.id === 'string' && metric.id) {
    if (seenMetricIds.has(metric.id)) return
    seenMetricIds.add(metric.id)
  }
  const properties = webVitalProperties(metric, safePath)
  if (properties) track('web_vital', properties)
}

/**
 * Sends page-speed measurements (LCP, CLS, INP, FCP, TTFB) from this visit as
 * `web_vital` events. Mounted at most once per page load after the visitor has
 * allowed analytics on a public page, and loaded on demand so it is never part
 * of any page's first load.
 */
export function WebVitalsReporter() {
  useReportWebVitals(reportWebVital)
  return null
}
