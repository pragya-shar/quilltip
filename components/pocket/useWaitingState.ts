'use client'

import { useEffect, useSyncExternalStore } from 'react'
import { useMissedSend } from '@/hooks/payments/useMissedSend'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
} from '@/lib/pocket/types'
import {
  sendPresses,
  waitingState,
  type WaitingState,
} from '@/lib/pocket/waitingTip'

const none = () => false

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
): { state: WaitingState | null; missed: boolean } {
  const { requestId } = item
  const missed = useMissedSend(requestId)
  const pressed = useSyncExternalStore(
    sendPresses.subscribe,
    () => sendPresses.has(requestId),
    none
  )
  const waits = item.role === 'reader' && !!item.waiting && requestId !== null
  const taken = pressed && !waits
  useEffect(() => {
    if (taken && requestId !== null) sendPresses.taken(requestId)
  }, [taken, requestId])
  return {
    state:
      waits && balance
        ? waitingState({ balance, list, listed, pressed, missed })
        : null,
    missed,
  }
}
