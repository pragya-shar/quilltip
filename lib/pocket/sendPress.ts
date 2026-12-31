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
 *   (lib/payments/publishTip.ts). Or its tip is written to be sent, and the
 *   reader's list, which follows the outbox, does not say so yet.
 * - `missed`: nothing of it was sent, and the tip still waits.
 * - null: no press, or one that was taken, or the tip has ended.
 */
export type SendPress = 'undecided' | 'missed' | null

/** Only the page load that made the tip takes `waiting` off its entry, as it
 * writes the tip to be sent. */
const written = (requestId: string): boolean => {
  const { session } = paymentsStore.get()
  const entry = keptTip(requestId)
  return !!session && !!entry && !waitsForReader(entry, session)
}

export function sendPressOf(requestId: string | null): SendPress {
  if (requestId === null) return null
  const { waitingSends, missedSends } = paymentsStore.get()
  // A press names the tip by the id it had then.
  const ids = idsNow(requestId)
  if (
    waitingSends.some((send) => ids.includes(send.requestId)) ||
    reservedTips().some((tip) => idsOf(tip).some((id) => ids.includes(id))) ||
    written(requestId)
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

/** Calls `taken` as this page writes the tip to be sent. Heard from the outbox
 * itself, because the tip can end again before a frame shows it on its way. */
export function onSendTaken(requestId: string, taken: () => void): () => void {
  return pageOutbox().subscribe(() => {
    if (written(requestId)) taken()
  })
}
