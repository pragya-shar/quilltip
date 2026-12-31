'use client'

import { useEffect, useRef, useState } from 'react'
import { watchPresses } from '@/components/newcomer/watchPresses'
import { useMissedSend } from '@/hooks/payments/useMissedSend'
import { paymentsActions } from '@/lib/payments/storeActions'
import type { RequestClocks } from '@/lib/payments/types'
import type { ActivityView, BalanceView } from '@/lib/pocket/types'
import {
  sendPresses,
  waitingState,
  wentOut,
  type WaitingState,
} from '@/lib/pocket/waitingTip'
import type { ItemNow } from './itemNow'

/**
 * A tip kept unsent, in its open receipt: what stands for it now
 * (`waitingState`), and its one press on Send. The press asks for this tip
 * alone, with the time the finger or the key went down. `taken` is called
 * once that press was taken, and not before: a press that nobody took leaves
 * the receipt open, with what stands for the tip then.
 */
export function useWaitingTip({
  now: { item, listed },
  list,
  balance,
  taken,
}: {
  now: ItemNow
  list: ActivityView['status']
  balance: BalanceView
  taken: () => void
}): {
  /** Null for a tip that does not wait. */
  state: WaitingState | null
  /** The presses on Send in this receipt. */
  presses: number
  send: () => void
} {
  const { requestId } = item
  const missed = useMissedSend(requestId)
  const [presses, setPresses] = useState(0)
  const waits = item.role === 'reader' && !!item.waiting && requestId !== null
  const state = waits
    ? waitingState({
        balance,
        list,
        listed,
        pressed: sendPresses.has(requestId) && !missed,
        missed,
      })
    : null

  // How the press began whose click comes next; null where nobody saw it.
  const down = useRef<RequestClocks | null>(null)
  useEffect(
    () =>
      watchPresses((from) => {
        down.current = from && { wall: from.at, steady: from.steady }
      }),
    []
  )

  // Only for a press of this receipt: one opened on a tip that is on its way
  // stays open.
  const done = presses > 0 && !missed && wentOut(item)
  useEffect(() => {
    if (done) taken()
  }, [done]) // eslint-disable-line react-hooks/exhaustive-deps

  return {
    state,
    presses,
    send: () => {
      if (requestId === null) return
      sendPresses.note(requestId)
      paymentsActions.sendWaiting(requestId, down.current ?? undefined)
      down.current = null
      setPresses((n) => n + 1)
    },
  }
}
