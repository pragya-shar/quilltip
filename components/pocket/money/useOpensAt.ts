import { useEffect, useState } from 'react'

/**
 * Whether the device clock has reached `at` (ms). It turns true once, at
 * that time, with no countdown in between. With no `at`, always true.
 */
export function useOpensAt(at: number | undefined): boolean {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (at === undefined) return
    const wait = at - Date.now()
    if (wait <= 0) return setNow(Date.now())
    const timer = setTimeout(() => setNow(Date.now()), wait)
    return () => clearTimeout(timer)
  }, [at])
  return at === undefined || now >= at
}
