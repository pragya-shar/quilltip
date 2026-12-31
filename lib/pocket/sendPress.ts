/**
 * A press on Send for a tip kept unsent, as the payments store and the outbox
 * have it. Nothing of it is remembered here, so no words about a press can
 * outlast what is known of it.
 *
 * Only the page load that made the tip can send it, and only for such a press.
 * So once the press is decided and the outbox was not told to send the tip,
 * nothing of it was sent.
 */
import { pageOutbox, waitsForReader } from '@/lib/payments/outbox'
import { onReserved, reservedTips } from '@/lib/payments/reservedTips'
import { paymentsStore, readerOf } from '@/lib/payments/store'

/**
 * - `undecided`: it waits for the payments engine, or for this load's lock
 *   (lib/payments/publishTip.ts).
 * - `missed`: nothing of it was sent, and the tip still waits.
 * - null: no press, or one that was taken, or the tip has ended.
 */
export type SendPress = 'undecided' | 'missed' | null

export function sendPressOf(requestId: string | null): SendPress {
  if (requestId === null) return null
  const { waitingSends, missedSends } = paymentsStore.get()
  const same = (tip: { requestId: string }) => tip.requestId === requestId
  if (waitingSends.some(same) || reservedTips().some(same)) return 'undecided'
  return requestId in missedSends ? 'missed' : null
}

export function onSendPress(listener: () => void): () => void {
  const stops = [paymentsStore.subscribe(listener), onReserved(listener)]
  return () => {
    for (const stop of stops) stop()
  }
}

/** Calls `taken` as this page writes the tip to be sent: only the page load
 * that made it takes `waiting` off its entry. Heard from the outbox itself,
 * because the tip can end again before a frame shows it on its way. */
export function onSendTaken(requestId: string, taken: () => void): () => void {
  const outbox = pageOutbox()
  return outbox.subscribe(() => {
    const { session } = paymentsStore.get()
    const reader = readerOf(session)
    if (!session || !reader) return
    const entry = outbox.list(reader).find((tip) => tip.requestId === requestId)
    if (entry && !waitsForReader(entry, session)) taken()
  })
}
