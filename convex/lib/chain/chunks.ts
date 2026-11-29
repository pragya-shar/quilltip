/** Paging helpers shared by the indexer and the backfill script. */

/**
 * Splits a page into chunks of about `size` events, never splitting one
 * transaction: a chunk ends only where the next event has another
 * `txHash`. A grant's `Deposited` and its gift event then reach the ledger
 * in one mutation, so no read sees the balance without its gift.
 *
 * A chunk can run past `size` by at most one transaction's events less one.
 * The network bounds those per transaction (its per-transaction event size
 * limit), and our largest, a settlement of `MAX_SETTLE_BATCH` (32) vouchers,
 * publishes well under 100. An event with no `txHash` is a boundary on both
 * sides, so it never joins the rest of a page into one chunk.
 */
export function chunksByTransaction<E extends { txHash?: string }>(
  events: E[],
  size: number
): E[][] {
  const chunks: E[][] = []
  let chunk: E[] = []
  for (const [i, event] of events.entries()) {
    chunk.push(event)
    const next = events[i + 1]
    const sameTransaction =
      next !== undefined &&
      Boolean(event.txHash) &&
      next.txHash === event.txHash
    if (chunk.length >= size && !sameTransaction) {
      chunks.push(chunk)
      chunk = []
    }
  }
  if (chunk.length > 0) chunks.push(chunk)
  return chunks
}
