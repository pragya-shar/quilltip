'use client'

import { useEffect, useRef, useState } from 'react'
import { watchPresses } from '@/components/newcomer/watchPresses'
import { paymentsActions } from '@/lib/payments/storeActions'
import type { RequestClocks } from '@/lib/payments/types'
import { idNow } from '@/lib/pocket/keptTip'
import { onSendTaken } from '@/lib/pocket/sendPress'
import type { ActivityView, BalanceView } from '@/lib/pocket/types'
import type { WaitingState } from '@/lib/pocket/waitingTip'
import type { ItemNow } from './itemNow'
import { useWaitingState } from './useWaitingState'

/**
 * A tip kept unsent, in its open receipt: what stands for it now
 * (`useWaitingState`), and its one press on Send. The press asks for this tip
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
  /** It has waited in this receipt, also once it has its end. */
  waited: boolean
  /** The presses on Send in this receipt. */
  presses: number
  send: () => void
} {
  const { requestId } = item
  const [presses, setPresses] = useState(0)
  const state = useWaitingState(item, { balance, list, listed })
  const [waited, setWaited] = useState(false)
  if (state && !waited) setWaited(true)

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
  const [done, setDone] = useState(false)
  const stopWatching = useRef<(() => void) | null>(null)
  useEffect(() => () => stopWatching.current?.(), [])
  useEffect(() => {
    if (done) taken()
  }, [done]) // eslint-disable-line react-hooks/exhaustive-deps

  return {
    state,
    waited,
    presses,
    send: () => {
      if (requestId === null) return
      stopWatching.current ??= onSendTaken(requestId, () => setDone(true))
      const id = idNow(requestId)
      paymentsActions.sendWaiting(id, down.current ?? undefined)
      down.current = null
      setPresses((n) => n + 1)
    },
  }
}
