/**
 * One rule before every wallet step, in every sheet: a prepared request is
 * offered for signing only while it is recent and well inside its time
 * bound. Otherwise it is prepared again and the new review is shown, so the
 * wallet never signs an envelope the network would refuse for its age, and
 * the figures signed are those of the review the reader last saw.
 */

/** A review older than this is prepared again before the wallet is asked. */
export const STALE_MS = 120_000

/** A request this close to its time bound is prepared again. */
export const MAX_TIME_MARGIN_MS = 30_000

/** The last moment (ms) at which a prepared request is still recent. */
export function recentUntil(
  prepared: { maxTime: number },
  preparedAt: number
): number {
  return Math.min(
    preparedAt + STALE_MS,
    prepared.maxTime * 1000 - MAX_TIME_MARGIN_MS
  )
}

export function needsNewRequest(
  prepared: { maxTime: number },
  preparedAt: number,
  now: number
): boolean {
  return now > recentUntil(prepared, preparedAt)
}
