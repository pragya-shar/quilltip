'use client'

import { useEffect, useState, type ComponentType } from 'react'

/** Loads the analytics consent block after hydration; fails silently. */
export function DeferredAnalyticsShell() {
  const [Consent, setConsent] = useState<ComponentType | null>(null)
  useEffect(() => {
    import('@/components/analytics/ShellAnalyticsConsent').then(
      (mod) => setConsent(() => mod.ShellAnalyticsConsent),
      () => {}
    )
  }, [])
  return Consent ? <Consent /> : null
}
