/**
 * A press on Send for a tip kept unsent, as the payments store and the outbox
 * have it. Nothing of it is remembered here, so no words about a press can
 * outlast what is known of it.
 *
 * Only the page load that made the tip can send it, and only for such a press.
 * So once the press is decided and the outbox was not told to send the tip,
 * nothing of it was sent.
 */
import { idsOf, pageOutbox, waitsForReader } from '@/lib/payments/outbox'
import { onReserved, reservedTips } from '@/lib/payments/reservedTips'
import { paymentsStore } from '@/lib/payments/store'
import { idsNow, keptTip } from './keptTip'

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
  // A press names the tip by the id it had then.
  const ids = idsNow(requestId)
  if (
    waitingSends.some((send) => ids.includes(send.requestId)) ||
    reservedTips().some((tip) => idsOf(tip).some((id) => ids.includes(id)))
  )
    return 'undecided'
  return ids.some((id) => id in missedSends) ? 'missed' : null
}

/** For the next frame, and never for a decision in the listener itself: a
 * press that goes from one list to the next is in neither for a moment. */
export function onSendPress(listener: () => void): () => void {
  const stops = [
    paymentsStore.subscribe(listener),
    onReserved(listener),
    pageOutbox().subscribe(listener),
  ]
  return () => {
    for (const stop of stops) stop()
  }
}

/** Calls `taken` as this page writes the tip to be sent: only the page load
 * that made it takes `waiting` off its entry. Heard from the outbox itself,
 * because the tip can end again before a frame shows it on its way. */
export function onSendTaken(requestId: string, taken: () => void): () => void {
  return pageOutbox().subscribe(() => {
    const { session } = paymentsStore.get()
    const entry = keptTip(requestId)
    if (session && entry && !waitsForReader(entry, session)) taken()
  })
}
