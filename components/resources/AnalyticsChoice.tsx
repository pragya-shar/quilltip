'use client'

import { AnalyticsChoiceButtons } from './AnalyticsChoiceButtons'

/**
 * The visitor's analytics choice on the privacy page. A build with analytics
 * off holds only the first sentence: the choice and its code are left out.
 */
export function AnalyticsChoice({ enabled }: { enabled: boolean }) {
  if (process.env.NEXT_PUBLIC_ANALYTICS_ENABLED !== 'true' || !enabled) {
    return <p>Product analytics is turned off on this site.</p>
  }
  return <AnalyticsChoiceButtons />
}
