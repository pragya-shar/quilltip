'use client'

import { AnalyticsPrompt } from './AnalyticsPrompt'

/**
 * The analytics question on the older pages, rendered when the deployment has
 * a server key. A build with analytics off leaves the question's code out.
 */
export function AnalyticsConsent() {
  if (process.env.NEXT_PUBLIC_ANALYTICS_ENABLED !== 'true') return null
  return <AnalyticsPrompt />
}
