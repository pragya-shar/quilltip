import { useEffect, useState } from 'react'

/** How long a wait goes before it shows a spinner, in ms: a usual short
 * wait (100 to 300 ms) does not flash one. */
export const SPINNER_AFTER_MS = 300

/**
 * True once `pending` has lasted `afterMs`; false again when it ends. For a
 * control that is busy at once (presses ignored, label kept) and shows its
 * spinner only for a wait that is long enough to see.
 */
export function useLateFlag(
  pending: boolean,
  afterMs: number = SPINNER_AFTER_MS
): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!pending) {
      setLate(false)
      return
    }
    const timer = setTimeout(() => setLate(true), afterMs)
    return () => clearTimeout(timer)
  }, [pending, afterMs])
  return pending && late
}
