'use client'

import { useLayoutEffect, type RefObject } from 'react'
import { useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { HistoryNotice } from '@/components/account/HistoryNotice'
import { useReadDeadline, useTipActivity } from '@/hooks/convex/useTipActivity'
import { TIP_HISTORY } from '@/lib/copy/tip-history'
import { WalletActivityView } from './WalletActivityView'

/**
 * One attempt at the tip history's reads (#830): the four tip reads and the
 * reader's tab. While any has not answered it shows "Loading your tips…";
 * after `TIP_HISTORY_READ_DEADLINE_MS` it says the history is taking longer
 * than usual, with "Try again". The reads stay subscribed under the notice,
 * so an answer that comes later replaces it with the list.
 */
export function TipHistoryReads({
  focusHeading,
  onRetry,
}: {
  focusHeading: RefObject<boolean>
  onRetry: () => void
}) {
  const activity = useTipActivity()
  // The tab page's query (`getMyTab`): null with no tab, so nothing waits.
  // On the wallet page this is its only subscriber, so "Try again" asks the
  // server again. Were another component subscribed (an open tip dialog
  // reads it too), Convex would keep that subscription and the retry could
  // not re-issue this read; only Convex's own reconnect would. The deadline
  // fires once per attempt and an attempt starts only from "Try again", so
  // such a read never brings the notice back on its own.
  const tab = useQuery(api.tabs.getMyTab, {})
  const waiting = activity.status === 'loading' || tab === undefined
  const late = useReadDeadline(waiting)
  useLayoutEffect(() => {
    if (late || !focusHeading.current) return
    focusHeading.current = false
    document.getElementById('tip-history-title')?.focus({ preventScroll: true })
  })
  if (late)
    return (
      <HistoryNotice
        message={TIP_HISTORY.slow}
        onRetry={onRetry}
        onGone={(hadFocus) => {
          focusHeading.current = hadFocus
        }}
      />
    )
  return <WalletActivityView activity={activity} tab={tab} />
}
