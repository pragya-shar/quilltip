import { animate } from 'motion'
import { useCallback, useEffect, useRef } from 'react'
import { Icon } from '../../../system/components/Icon'
import { FailIcon, TipIcon } from '../../../system/icons'
import { AmountChoices } from './AmountChoices'
import { Article } from './Article'
import { CardFace } from './CardFace'
import { STORY } from './content'
import { payerWords, TESTNET, writerGets } from './model'
import { ReceiptActions } from './ReceiptActions'
import { SaidAloud } from './SaidAloud'
import { Tucked } from './Tucked'
import type { TipMoment } from './useTipMoment'

/** Where the card hangs while the tip is on its way, above its place. */
const HELD_Y = -168
const COMMIT_Y = -96

type Pose = { x: number; y: number }

/** Direction 2. The card is the stage: in the air means on its way, and it
 * lands marked or it falls back. */
export function Card({ tip }: { tip: TipMoment }) {
  const card = useRef<HTMLDivElement>(null)
  const pose = useRef<Pose>({ x: 0, y: 0 })
  const running = useRef<{ stop(): void }[]>([])
  const drag = useRef<{
    x: number
    y: number
    from: Pose
    on: boolean
    trail: { x: number; y: number; t: number }[]
  } | null>(null)
  const { phase, busy } = tip
  const words = payerWords(tip.payer, tip.amount)

  const draw = () => {
    const { x, y } = pose.current
    const lift = Math.min(1, Math.max(0, -y / -HELD_Y))
    if (card.current)
      card.current.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${x * 0.05}deg) scale(${1 - lift * 0.05})`
  }
  const stop = () => {
    for (const one of running.current) one.stop()
    running.current = []
  }
  // X and Y spring apart, each from where it is and at its own speed.
  const spring = useCallback((to: Pose, speed: Pose, bounce: number) => {
    stop()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      pose.current = to
      return draw()
    }
    running.current = (['x', 'y'] as const).map((axis) =>
      animate(pose.current[axis], to[axis], {
        type: 'spring',
        bounce,
        visualDuration: 0.36,
        velocity: speed[axis],
        onUpdate: (value) => {
          pose.current[axis] = value
          draw()
        },
      })
    )
  }, [])
  const speed = useRef<Pose>({ x: 0, y: 0 })
  useEffect(() => {
    spring(
      { x: 0, y: busy ? HELD_Y : 0 },
      speed.current,
      phase === 'sent' || phase === 'failed' ? 0.22 : 0.1
    )
    speed.current = { x: 0, y: 0 }
  }, [busy, phase, spring])
  useEffect(() => stop, [])
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (phase === 'sent') title.current?.focus({ preventScroll: true })
  }, [phase])

  const release = (event: React.PointerEvent) => {
    const at = drag.current
    drag.current = null
    if (!at?.on) return
    const first = at.trail[0]!
    const s = Math.max(1, event.timeStamp - first.t) / 1000
    const thrown = {
      x: (event.clientX - first.x) / s,
      y: (event.clientY - first.y) / s,
    }
    if (pose.current.y + thrown.y * 0.1 < COMMIT_Y) {
      speed.current = thrown
      tip.press()
    } else spring({ x: 0, y: 0 }, thrown, 0.15)
  }

  if (phase === 'sent' && tip.tucked)
    return (
      <>
        <Article sent />
        <div className="tm-dock">
          <Tucked tip={tip} />
        </div>
      </>
    )
  return (
    <>
      <Article sent={phase === 'sent'} />
      <div
        ref={card}
        className="tm-card"
        data-phase={phase}
        onPointerDown={(event) => {
          if (phase !== 'idle' || event.button !== 0) return
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            from: { ...pose.current },
            on: false,
            trail: [{ x: event.clientX, y: event.clientY, t: event.timeStamp }],
          }
        }}
        onPointerMove={(event) => {
          const at = drag.current
          if (!at) return
          const dx = event.clientX - at.x
          const dy = event.clientY - at.y
          if (!at.on) {
            if (Math.hypot(dx, dy) < 10) return
            at.on = true
            stop()
            event.currentTarget.setPointerCapture(event.pointerId)
          }
          at.trail.push({
            x: event.clientX,
            y: event.clientY,
            t: event.timeStamp,
          })
          if (at.trail.length > 5) at.trail.shift()
          // Down is a wall: it gives a little, and less the further it goes.
          const down = (dy * 60 * 0.55) / (60 + 0.55 * Math.abs(dy))
          pose.current = {
            x: at.from.x + dx * 0.6,
            y: at.from.y + (dy > 0 ? down : dy),
          }
          draw()
        }}
        onPointerUp={release}
        onPointerCancel={release}
      >
        <span className="tm-card__grip" aria-hidden="true" />
        <CardFace sent={phase === 'sent'} />
        {busy ? (
          <p className="tm-card__air">
            <Icon icon={TipIcon} size={20} />
            <span>
              {phase === 'approving'
                ? 'Approve in wallet'
                : tip.still
                  ? 'Still sending. You can keep reading.'
                  : `Sending $${tip.amount}`}
            </span>
          </p>
        ) : phase === 'sent' ? (
          <div className="tm-card__foot">
            <h2 ref={title} tabIndex={-1}>
              Sent ${tip.amount}. {STORY.firstName} gets{' '}
              {writerGets(tip.amount)}.
            </h2>
            <p className="tm-facts">
              {words.from} {TESTNET}
            </p>
            <ReceiptActions payer={tip.payer} />
          </div>
        ) : (
          <div className="tm-card__foot">
            {tip.failure ? (
              <p className="tm-why">
                <Icon icon={FailIcon} size={20} />
                <span>{tip.failure.reason}</span>
              </p>
            ) : null}
            <div className="tm-dock__row">
              {tip.payer === 'guest' || tip.failure ? null : (
                <AmountChoices value={tip.amount} onChange={tip.setAmount} />
              )}
              <button
                type="button"
                className="tm-go"
                onClick={() => (tip.failure ? tip.next() : tip.press())}
              >
                {tip.failure ? null : (
                  <span className="tm-go__nib" aria-hidden="true">
                    <Icon icon={TipIcon} size={20} />
                  </span>
                )}
                <span>{tip.failure?.next ?? words.label}</span>
              </button>
            </div>
            {tip.failure ? null : (
              <p className="tm-facts">
                {words.note} {TESTNET}
              </p>
            )}
          </div>
        )}
      </div>
      <SaidAloud tip={tip} />
    </>
  )
}
