/**
 * A sheet asks Stellar testnet what became of the money before it says
 * anything of it, after a request that did not go through as far as the
 * page saw. Until there is an answer the sheet says that it is checking.
 */

/**
 * `read`'s answer, or `fallback` once `ms` pass or when it fails: a read
 * that hangs (an RPC call with no time bound of its own) never holds the
 * step that waits on it.
 */
export function within<T>(
  read: Promise<T>,
  ms: number,
  fallback: T
): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    read.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}

/** How long one read may take, and the pause before the next one when it
 * gave no answer. */
export const WAITS_READ_MS = 12_000
export const WAITS_AGAIN_MS = 3_000

/** How long that read may hold back the review of a request the reader did
 * not approve: past it, the review says only that the request was not
 * sent. */
export const CANCELLED_READ_MS = 4_000

/** The reader declined or cancelled: of this request only. */
export const REQUEST_CANCELLED =
  'This request was cancelled, so it was not sent.'

/**
 * Asks `read` until it answers, then hands its answer on, once. `once`: a
 * single read, for a request that was never sent, and its answer may be
 * null. Returns the way to end the asking.
 */
export function askNetwork<T>(
  read: () => Promise<T | null>,
  once: boolean,
  answered: (now: T | null) => void
): () => void {
  let over = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const ask = async () => {
    const now = await within(
      read(),
      once ? CANCELLED_READ_MS : WAITS_READ_MS,
      null
    )
    if (over) return
    if (now === null && !once) timer = setTimeout(ask, WAITS_AGAIN_MS)
    else answered(now)
  }
  void ask()
  return () => {
    over = true
    clearTimeout(timer)
  }
}
