import { useEffect, useState } from 'react'

// Outside the busy form so a screen reader can announce each change.
// These timers only change the words. They never end or repeat a request.
export function PasswordProgress({ initial }: { initial: string }) {
  const [line, setLine] = useState(initial)
  useEffect(() => {
    const slow = window.setTimeout(
      () =>
        setLine(
          'This is taking a little longer. You don’t need to press again.'
        ),
      4000
    )
    const waiting = window.setTimeout(
      () =>
        setLine(
          'Still waiting for Quilltip. You can keep this page open, or check your connection.'
        ),
      25000
    )
    return () => {
      window.clearTimeout(slow)
      window.clearTimeout(waiting)
    }
  }, [])
  return (
    <p
      className="qt-signin__status"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {line}
    </p>
  )
}
