import { useEffect, useState } from 'react'
import { atTime } from '@/lib/scheduling/atTime'

/**
 * Whether the device clock has reached `at` (ms). It turns true once, at
 * that time, with no countdown in between. With no `at`, always true.
 */
export function useOpensAt(at: number | undefined): boolean {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (at === undefined) return
    const read = () => setNow(Date.now())
    if (at <= Date.now()) return read()
    return atTime(at, () => Date.now(), read)
  }, [at])
  return at === undefined || now >= at
}
