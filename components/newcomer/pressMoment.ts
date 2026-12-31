import { OUTBOX_KEY } from '@/lib/payments/storedTips'
import { paymentsStore } from '@/lib/payments/store'

/** One end of a press as it was then: when, by the wall clock and the page's
 * own, the text of this browser's tips with no answer yet ('' for none, null
 * when the browser refuses the read), and the session. */
export type PressMoment = {
  at: number
  steady: number
  stood: string | null
  pair: string | null
}

export function pressMoment(
  at = Date.now(),
  steady = performance.now()
): PressMoment {
  let stood: string | null = null
  try {
    stood = globalThis.localStorage?.getItem(OUTBOX_KEY) ?? ''
  } catch {
    // Refused: nobody knows what stood there.
  }
  paymentsStore.readSession()
  return { at, steady, stood, pair: paymentsStore.get().session }
}
