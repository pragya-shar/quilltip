import { useEffect, useState } from 'react'

const MINUTE_MS = 60_000

/**
 * A number that goes up each minute while the page is seen, and once when it
 * is seen again. For an effect that looks again at something of this browser
 * for whoever looks at the page: a hidden page does none of that work.
 */
export function useSeenMinute(): number {
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    const next = () => setTurn((n) => n + 1)
    let timer: number | null = null
    const follow = () => {
      if (document.visibilityState === 'hidden') {
        if (timer !== null) window.clearInterval(timer)
        timer = null
      } else timer ??= window.setInterval(next, MINUTE_MS)
    }
    const onChange = () => {
      const seenAlready = timer !== null
      follow()
      if (!seenAlready && timer !== null) next()
    }
    follow()
    document.addEventListener('visibilitychange', onChange)
    return () => {
      document.removeEventListener('visibilitychange', onChange)
      if (timer !== null) window.clearInterval(timer)
    }
  }, [])
  return turn
}
