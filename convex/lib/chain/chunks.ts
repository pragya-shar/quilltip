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

/** The code `ingestPage` refuses a chunk with that is too large for Convex. */
export const CHUNK_TOO_LARGE = 'CHUNK_TOO_LARGE'

/**
 * True for the error Convex throws when one transaction reads or writes more
 * than its limits, or runs too long. The rows a chunk touches decide this,
 * not its number of events: one settled pair can mark many tips.
 */
export function isTransactionLimit(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /(function execution|by this mutation) \(limit|Function execution timed out/i.test(
    message
  )
}

/**
 * A chunk in two parts, for one that Convex refused (`isTransactionLimit`).
 * It is cut between two transactions, as near to the middle as it can be.
 * Only a chunk that is all one transaction is cut inside it, and there only
 * between two events that `apart` allows. Null when it has no such place.
 */
export function halveChunk<E extends { txHash?: string }>(
  events: E[],
  apart: (before: E, after: E) => boolean
): [E[], E[]] | null {
  const places = events.map((_, i) => i).slice(1)
  const between = places.filter((i) => {
    const hash = events[i - 1]!.txHash
    return !hash || hash !== events[i]!.txHash
  })
  const allowed =
    between.length > 0
      ? between
      : places.filter((i) => apart(events[i - 1]!, events[i]!))
  if (allowed.length === 0) return null
  const middle = events.length / 2
  const cut = allowed.reduce((best, i) =>
    Math.abs(i - middle) < Math.abs(best - middle) ? i : best
  )
  return [events.slice(0, cut), events.slice(cut)]
}
