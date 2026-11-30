'use client'

import { useState } from 'react'
import type { ChosenLine } from './LineEngine'

/**
 * The tip bar's target line: the chosen line, or, while a tip is in flight
 * for a line that is no longer chosen (redrawn as tipped, cleared), that
 * line, until the bar lets it go (`onHoldLine`). A line the reader chooses
 * is followed.
 */
export function useBarLine(passage: ChosenLine | null) {
  const [heldLine, setHeldLine] = useState<ChosenLine | null>(null)
  return { barLine: passage ?? heldLine, onHoldLine: setHeldLine }
}
