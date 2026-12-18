'use client'

import { api } from '@/convex/_generated/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { useTipActivity } from '@/hooks/convex/useTipActivity'
import { WalletActivityView } from './WalletActivityView'

export function WalletActivity() {
  const activity = useTipActivity()
  // The tab page's query (`getMyTab`): null with no tab, so nothing waits.
  const tab = useSteadyQuery(api.tabs.getMyTab, {}, { lasting: 'throw' })
  return <WalletActivityView activity={activity} tab={tab} />
}
