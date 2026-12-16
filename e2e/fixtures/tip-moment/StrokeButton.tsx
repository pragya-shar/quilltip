import { useRef, type RefObject } from 'react'
import { Icon } from '../../../system/components/Icon'
import { TipIcon } from '../../../system/icons'
import type { Ink } from './ink'
import { payerWords } from './model'
import type { TipMoment } from './useTipMoment'

/** A finger is a drag after this much travel, and a tap until then. */
const SLOP_PX = 10
/** Safari's back swipe starts at the screen's edge: a drag never does. */
const EDGE_PX = 32
/** The stroke is whole after this share of the button's width. */
const SPAN = 0.72
/** Past this share, or thrown past it, letting go sends. */
const COMMIT = 0.6

/**
 * One press sends. The same button can also be stroked: the nib follows the
 * finger and the ink on the sentence follows the nib. Letting go early lifts
 * the ink and sends nothing.
 */
export function StrokeButton({
  tip,
  ink,
}: {
  tip: TipMoment
  ink: RefObject<Ink | null>
}) {
  const button = useRef<HTMLButtonElement>(null)
  const drag = useRef<{
    x: number
    y: number
    on: boolean
    trail: { x: number; t: number }[]
  } | null>(null)
  const dragged = useRef(false)
  /** Lifts the ink of a press that ended with no click. */
  const letGo = useRef<ReturnType<typeof setTimeout>>(undefined)
  const words = payerWords(tip.payer, tip.amount)

  const span = () => (button.current?.offsetWidth ?? 300) * SPAN
  const nib = (px: number) =>
    button.current?.style.setProperty('--tm-nib', `${px}px`)
  const rest = () => {
    button.current?.removeAttribute('data-drag')
    nib(0)
  }

  return (
    <button
      ref={button}
      type="button"
      className="tm-go"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        dragged.current = false
        // The nib touches the page the moment the finger lands.
        ink.current?.to(0.025)
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          on: false,
          trail: [{ x: event.clientX, t: event.timeStamp }],
        }
      }}
      onPointerMove={(event) => {
        const at = drag.current
        if (!at) return
        const dx = event.clientX - at.x
        const dy = event.clientY - at.y
        if (!at.on) {
          if (Math.abs(dx) < SLOP_PX || Math.abs(dx) < Math.abs(dy)) return
          if (dx < 0 || at.x < EDGE_PX) return
          at.on = true
          dragged.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          event.currentTarget.setAttribute('data-drag', '')
        }
        at.trail.push({ x: event.clientX, t: event.timeStamp })
        if (at.trail.length > 5) at.trail.shift()
        const travel = Math.max(0, dx)
        ink.current?.set(Math.min(1, travel / span()))
        nib(Math.min(travel, span()))
      }}
      onPointerUp={(event) => {
        const at = drag.current
        drag.current = null
        if (!at) return
        if (!at.on) {
          letGo.current = setTimeout(() => ink.current?.to(0), 60)
          return
        }
        const first = at.trail[0]!
        const ms = Math.max(1, event.timeStamp - first.t)
        const speed = ((event.clientX - first.x) / ms) * 1000
        const travel = event.clientX - at.x
        rest()
        // Where the throw would come to rest, not where the finger left.
        if ((travel + speed * 0.1) / span() > COMMIT) {
          ink.current?.to(1, speed / span())
          tip.press()
        } else ink.current?.to(0, speed / span())
      }}
      onPointerCancel={() => {
        drag.current = null
        rest()
        ink.current?.to(0)
      }}
      onPointerLeave={() => {
        // Slid off without a drag: the press is let go.
        if (!drag.current || drag.current.on) return
        drag.current = null
        ink.current?.to(0)
      }}
      onClick={() => {
        clearTimeout(letGo.current)
        // The click that ends a drag is not a press.
        if (dragged.current) {
          dragged.current = false
          return
        }
        tip.press()
      }}
    >
      <span className="tm-go__nib" aria-hidden="true">
        <Icon icon={TipIcon} size={20} />
      </span>
      <span>{words.label}</span>
    </button>
  )
}
