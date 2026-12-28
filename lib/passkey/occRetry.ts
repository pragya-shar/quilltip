import { ConvexError } from 'convex/values'

/**
 * True only when Convex aborted a mutation due to an optimistic concurrency
 * (write) conflict before committing — guaranteeing the lost try wrote
 * nothing. Never matches a coded `ConvexError` refusal or a transport error
 * whose commit state could be uncertain.
 */
export function isWriteConflict(error: unknown): boolean {
  if (error instanceof ConvexError) return false
  if (
    error &&
    typeof error === 'object' &&
    'data' in error &&
    typeof (error as { data?: { code?: unknown } }).data?.code === 'string'
  ) {
    return false
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  return /changed while this mutation was being run|write conflict|optimistic concurrency/i.test(
    message
  )
}

/** Upper bounds (ms) for the short random pause before each OCC retry. */
export const OCC_RETRY_SPANS_MS: readonly number[] = [
  80, 160, 320, 640, 1_000, 1_500,
]
const OCC_RETRY_MIN_MS = 25

/**
 * Runs a Convex mutation from an action or route handler, asking again a few
 * times with a short random pause only when Convex reports a write conflict
 * (meaning the lost attempt wrote nothing). Business refusals and all other
 * errors are rethrown immediately.
 */
export async function retryOnWriteConflict<T>(
  run: () => Promise<T>,
  opts?: {
    spansMs?: readonly number[]
    minPauseMs?: number
    random?: () => number
    sleep?: (ms: number) => Promise<void>
  }
): Promise<T> {
  const spans = opts?.spansMs ?? OCC_RETRY_SPANS_MS
  const minMs = opts?.minPauseMs ?? OCC_RETRY_MIN_MS
  const random = opts?.random ?? Math.random
  const sleep =
    opts?.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))

  let attempt = 0
  while (true) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= spans.length || !isWriteConflict(error)) throw error
      const span = spans[attempt]!
      const pauseMs = minMs + Math.floor(random() * span)
      attempt += 1
      await sleep(pauseMs)
    }
  }
}
