'use client'

import { useSyncExternalStore } from 'react'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
} from '@/lib/pocket/types'
import { onSendPress, sendPressOf } from '@/lib/pocket/sendPress'
import { waitingState, type WaitingState } from '@/lib/pocket/waitingTip'

const none = () => null

/**
 * What stands for a tip kept unsent (`waitingState`), for its row and its
 * receipt alike, so both say the same at every moment. Null for any other
 * tip.
 */
export function useWaitingState(
  item: ActivityItem,
  {
    balance,
    list = 'ready',
    listed = true,
  }: {
    /** Not given: nothing here says whether a tip can go out. */
    balance: BalanceView | undefined
    list?: ActivityView['status']
    listed?: boolean
  }
): WaitingState | null {
  const waits = item.role === 'reader' && !!item.waiting
  const requestId = waits ? item.requestId : null
  const press = useSyncExternalStore(
    onSendPress,
    () => sendPressOf(requestId),
    none
  )
  return requestId !== null && balance
    ? waitingState({ tip: item, balance, list, listed, press })
    : null
}
