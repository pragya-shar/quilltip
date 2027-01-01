/**
 * Presses that wait for the lock of this page load (./publishTip.ts), in the
 * order they were made. Each is a tip on its way already: no press that is
 * kept for later may become one more beside it (./pressAfterResult.ts).
 *
 * In this page's memory alone, and never in the outbox: whoever reads a tip
 * there prepares it, asks the server about it or takes it over.
 */
import type { OutboxEntry } from './outbox'

const reserved = new Set<OutboxEntry>()
const listeners = new Set<() => void>()
const changed = () => {
  for (const listener of listeners) listener()
}

/** Reserves it. What is returned ends that, and is true the first time only. */
export function reserveTip(entry: OutboxEntry): () => boolean {
  reserved.add(entry)
  changed()
  return () => {
    const ended = reserved.delete(entry)
    if (ended) changed()
    return ended
  }
}

export const reservedTips = (): OutboxEntry[] => [...reserved]

/** After each change, before what the press came to is written or said. */
export function onReserved(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
