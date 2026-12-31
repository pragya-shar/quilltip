/**
 * A tip that this browser keeps, by any request id it has had. Until it is
 * accepted it can still get a new one: the answer to an earlier prepare of it
 * can come late, also while the tip waits for its reader. What was opened
 * under the old id then has to go on with the same tip.
 */
import { idsOf, pageOutbox, type OutboxEntry } from '@/lib/payments/outbox'
import { paymentsStore, readerOf } from '@/lib/payments/store'

export function keptTip(requestId: string): OutboxEntry | undefined {
  const reader = readerOf(paymentsStore.get().session)
  if (!reader) return undefined
  return pageOutbox()
    .list(reader)
    .find((entry) => idsOf(entry).includes(requestId))
}

/** Every id the tip has had. */
export function idsNow(requestId: string): string[] {
  const tip = keptTip(requestId)
  return tip ? idsOf(tip) : [requestId]
}

/** The id it has now. */
export const idNow = (requestId: string): string =>
  keptTip(requestId)?.requestId ?? requestId
