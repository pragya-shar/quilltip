'use client'

import { useEffect, useRef, type RefObject } from 'react'
import { focusDestination } from '@/system/inputModality'

/**
 * Focus follows a change of state inside a money sheet, so its first line
 * is read once. The first state after the sheet opens keeps the focus
 * where the sheet put it (its title); only later changes move it. While
 * the sheet is `waiting` (checking), focus stays where it is.
 */
export function useStepFocus(
  step: string,
  target: RefObject<HTMLElement | null>,
  waiting = 'checking'
): void {
  const shown = useRef(false)
  useEffect(() => {
    if (step === waiting) return
    if (!shown.current) {
      shown.current = true
      return
    }
    focusDestination(target.current)
  }, [step]) // eslint-disable-line react-hooks/exhaustive-deps
}
