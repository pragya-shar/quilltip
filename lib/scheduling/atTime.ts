/** The longest wait a timer keeps: past it, a browser fires at once. */
const LONGEST_MS = 2 ** 31 - 1

/**
 * Runs `run` once the clock `now` has reached `at` (ms), never before. A
 * timer can fire a moment early by that clock; it is then set again. The
 * returned function ends the wait. An `at` that never comes (Infinity) sets
 * no timer.
 */
export function atTime(
  at: number,
  now: () => number,
  run: () => void
): () => void {
  if (!Number.isFinite(at)) return () => {}
  let timer: ReturnType<typeof setTimeout>
  const wait = () => {
    timer = setTimeout(
      () => (now() < at ? wait() : run()),
      Math.min(Math.max(0, at - now()), LONGEST_MS)
    )
  }
  wait()
  return () => clearTimeout(timer)
}
