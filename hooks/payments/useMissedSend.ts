'use client'

import { useSyncExternalStore } from 'react'
import { paymentsStore } from '@/lib/payments/store'

/** Whether the last press on Send for this waiting tip was not taken: nothing
 * of it was sent, and the tip still waits (`missedSends`, lib/payments/store).
 * The next press takes it back. */
export function useMissedSend(requestId: string | null): boolean {
  return useSyncExternalStore(
    paymentsStore.subscribe,
    () => requestId !== null && requestId in paymentsStore.get().missedSends,
    () => false
  )
}
