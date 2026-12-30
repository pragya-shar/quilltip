'use client'

import { useRef } from 'react'
import { Held } from './Held'

/**
 * The sentence above the button that asks the wallet (`says`), and, while
 * the request is built and that button is busy, what the sheet waits for
 * (`waits`). Both take the room of the longer one seen, so the button and
 * the sheet's edge stay where they are as the request is ready. It is one
 * live region from the wait on: a screen reader hears once that the wallet
 * can be asked, and the focus stays where it is.
 */
export function AskingLine({
  says,
  waits,
  heard = false,
  quiet = false,
}: {
  says: string
  /** Null once the request is ready. */
  waits: string | null
  /** The sheet has just said what it waits for. */
  heard?: boolean
  /** Another line of this step is the one to be read out. */
  quiet?: boolean
}) {
  const words = waits ?? says
  const longest = useRef(says)
  if (words.length > longest.current.length) longest.current = words
  return (
    <Held
      className="qt-add__body qt-add__asking"
      room={longest.current}
      role={quiet ? undefined : 'status'}
    >
      <span aria-hidden={(heard && waits !== null) || undefined}>{words}</span>
    </Held>
  )
}
