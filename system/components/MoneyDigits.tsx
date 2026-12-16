'use client'

import { useRef, type ReactNode } from 'react'

/**
 * A figure's drawn digits. When the amount changes after it first drew (a
 * refused tip's dollar back in the balance), the new digits fade in over
 * 160 ms in place: never a count-up, which would read as money gained.
 * The first draw never animates.
 */
export function MoneyDigits({
  shown,
  children,
}: {
  /** The text drawn, which keys the fade. */
  shown: string
  children: ReactNode
}) {
  const first = useRef(shown)
  const changed = shown !== first.current
  return (
    <span
      key={shown}
      aria-hidden="true"
      className="qt-money__digits"
      data-changed={changed || undefined}
    >
      {children}
    </span>
  )
}
