import { useEffect, useRef, useState } from 'react'
import { AMOUNTS, payerWords, type Dollars } from './model'
import type { TipMoment } from './useTipMoment'

/** When a held key reaches $2 and $5. A tap is over long before. */
const STOPS_MS = [450, 1150] as const
const LEAVE_PX = 56

/**
 * A tap sends the amount on the key. Holding raises it to $2, then $5, and
 * letting go sends what the key says. Sliding off sends nothing.
 */
export function ThumbKey({
  tip,
  onHold,
}: {
  tip: TipMoment
  onHold: (state: 'off' | 'held' | 'away') => void
}) {
  const [down, setDown] = useState(false)
  const [raised, setRaised] = useState<Dollars | null>(null)
  const timers = useRef<number[]>([])
  const away = useRef(false)
  const handled = useRef(false)
  const value = useRef<Dollars | null>(null)
  const fixed = tip.payer === 'guest'
  const shown = raised ?? tip.amount
  const raise = (dollars: Dollars | null) => {
    value.current = dollars
    setRaised(dollars)
  }
  const clear = () => {
    for (const timer of timers.current) clearTimeout(timer)
    timers.current = []
    setDown(false)
  }
  useEffect(() => () => timers.current.forEach(clearTimeout), [])

  return (
    <button
      type="button"
      className="tm-key"
      data-down={down ? '' : undefined}
      data-stop={AMOUNTS.indexOf(shown)}
      aria-label={payerWords(tip.payer, shown).label}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        handled.current = false
        away.current = false
        event.currentTarget.setPointerCapture(event.pointerId)
        if (fixed) return
        setDown(true)
        const above = AMOUNTS.filter((dollars) => dollars > tip.amount)
        timers.current = above.map((dollars, index) =>
          window.setTimeout(() => {
            navigator.vibrate?.(10)
            handled.current = true
            raise(dollars)
            onHold('held')
          }, STOPS_MS[index])
        )
      }}
      onPointerMove={(event) => {
        if (!value.current) return
        const box = event.currentTarget.getBoundingClientRect()
        const far = Math.hypot(
          event.clientX - (box.left + box.width / 2),
          event.clientY - (box.top + box.height / 2)
        )
        const left = far > box.width / 2 + LEAVE_PX
        if (left === away.current) return
        away.current = left
        onHold(left ? 'away' : 'held')
      }}
      onPointerUp={() => {
        clear()
        const dollars = value.current
        raise(null)
        onHold('off')
        if (dollars && !away.current) tip.press(dollars)
      }}
      onPointerCancel={() => {
        clear()
        raise(null)
        onHold('off')
      }}
      onClick={() => {
        // A hold has already sent, or was let go.
        if (handled.current) {
          handled.current = false
          return
        }
        tip.press()
      }}
    >
      <svg viewBox="0 0 96 96" aria-hidden="true">
        <circle cx="48" cy="48" r="45" pathLength="100" />
      </svg>
      <span aria-hidden="true">${shown}</span>
    </button>
  )
}
