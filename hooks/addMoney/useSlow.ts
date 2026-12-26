'use client'

import { useEffect, useState } from 'react'

/** After this long, a sheet that waits says so and offers Close. */
export const SLOW_MS = 20_000

/** Whether a wait has taken long, from its start. A new wait starts again. */
export function useSlow(waiting: boolean): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [waiting])
  return waiting && slow
}
