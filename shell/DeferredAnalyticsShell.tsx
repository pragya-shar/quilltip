'use client'

import { useEffect, useState, type ComponentType } from 'react'

/** How the analytics consent block loads; a test may replace `load`. */
export const analyticsShellImport = {
  load: () => import('@/components/analytics/ShellAnalyticsConsent'),
}

/**
 * Loads the main-shell analytics consent block after hydration so no analytics
 * code or stylesheet enters a route's first load. Kept separate from the money
 * layer's loader and fails silently.
 */
export function DeferredAnalyticsShell() {
  const [Consent, setConsent] = useState<ComponentType | null>(null)

  useEffect(() => {
    let cancelled = false
    analyticsShellImport.load().then(
      (mod) => {
        if (!cancelled) setConsent(() => mod.ShellAnalyticsConsent)
      },
      () => undefined
    )
    return () => {
      cancelled = true
    }
  }, [])

  return Consent ? <Consent /> : null
}
