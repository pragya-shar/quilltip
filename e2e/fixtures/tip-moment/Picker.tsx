import { useLayoutEffect, useRef, useState } from 'react'

/** The harness's own picker: its look is fixed and is not part of any
 * direction. */
export function Picker({
  names,
  current,
  onPick,
  onReplay,
}: {
  names: readonly string[]
  current: number
  onPick: (index: number) => void
  onReplay: () => void
}) {
  const nav = useRef<HTMLElement>(null)
  const [ready, setReady] = useState(false)
  const [spot, setSpot] = useState({ left: 0, width: 0 })
  useLayoutEffect(() => {
    const item = nav.current?.querySelector<HTMLElement>('[data-active]')
    if (item) setSpot({ left: item.offsetLeft, width: item.offsetWidth })
    const frame = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(frame)
  }, [current])
  return (
    <nav
      ref={nav}
      className="proto-picker"
      aria-label="Prototype variants"
      data-position="top"
      data-ready={ready ? '' : undefined}
    >
      <span
        className="proto-picker-highlight"
        aria-hidden="true"
        style={{
          width: spot.width,
          transform: `translateX(${spot.left}px)`,
        }}
      />
      {names.map((name, index) => (
        <button
          key={name}
          type="button"
          className="proto-picker-item"
          data-active={index === current ? '' : undefined}
          aria-current={index === current || undefined}
          onClick={() => onPick(index)}
        >
          {name}
        </button>
      ))}
      <span className="proto-picker-divider" aria-hidden="true" />
      <button
        type="button"
        className="proto-picker-item proto-picker-replay"
        aria-label="Replay animation (R)"
        onClick={onReplay}
      >
        ↻
      </button>
    </nav>
  )
}
