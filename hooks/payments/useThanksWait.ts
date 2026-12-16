import { useEffect, useState } from 'react'

/** Tips wait for their thanks for this long, and no longer. */
export const THANKS_WAIT_MS = 1_000

/**
 * Whether a list of tips may show: once it is known who thanked the reader,
 * so no line arrives late, or after a second. Waited for once: a tip sent
 * later never takes the list away again. `listed`: the tips are here.
 */
export function useThanksWait(listed: boolean, settled: boolean): boolean {
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!listed || waited) return
    const timer = setTimeout(
      () => setWaited(true),
      settled ? 0 : THANKS_WAIT_MS
    )
    return () => clearTimeout(timer)
  }, [listed, waited, settled])
  return waited || settled
}
