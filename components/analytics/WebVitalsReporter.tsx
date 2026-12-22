'use client'

import { useReportWebVitals } from 'next/web-vitals'
import { readConsent } from '@/lib/analytics/consent'
import {
  areVitalsDisabledForPageLoad,
  isNotFoundDocument,
  observeRouteForVitals,
} from '@/lib/analytics/pageState'
import { safeAnalyticsPath } from '@/lib/analytics/paths'
import { track } from '@/lib/analytics/track'
import {
  webVitalProperties,
  type ReportedMetric,
} from '@/lib/analytics/webVitals'

type ReportedMetricWithId = ReportedMetric & { id?: string }

// Keeps only the first report for each metric id, so a later, larger CLS or
// INP update with the same id (for example after a hidden tab) is lost on
// purpose. Each useReportWebVitals registration creates fresh ids, so the
// single mount in ShellAnalyticsConsent prevents duplicate registrations; this
// set only deduplicates repeated emissions for one metric id.
const seenMetricIds = new Set<string>()

// Module-scope callback so Next.js's `useReportWebVitals` effect receives a
// stable function identity across parent re-renders and never re-registers
// observers on in-app page changes.
function reportWebVital(metric: ReportedMetricWithId) {
  if (readConsent() !== 'granted') return
  // Next.js 16.4.6 registers CLS/LCP/INP/FCP with `reportSoftNavs: true`, and
  // INP/CLS span the whole life of a page load. Drop every value once the
  // page load has left its initial public page kind, visited an excluded or
  // not-found route, unmounted the shell consent boundary, or denied consent;
  // this can also drop valid cross-kind soft-nav values on purpose.
  observeRouteForVitals(window.location.pathname, isNotFoundDocument())
  if (areVitalsDisabledForPageLoad()) return
  const safePath = safeAnalyticsPath(window.location.pathname)
  if (!safePath) return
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
