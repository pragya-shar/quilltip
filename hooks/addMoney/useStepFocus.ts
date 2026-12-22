'use client'

import { useEffect, useRef, type RefObject } from 'react'
import { focusDestination } from '@/system/inputModality'

/**
 * Focus follows a change of state inside a money sheet, so its first line
 * is read once. The first state after the sheet opens keeps the focus
 * where the sheet put it (its title); only later changes move it. While
 * the sheet is `waiting` (checking), focus stays where it is. The message
 * itself carries no tabIndex: `focusStep` gives it one for as long as it
 * holds the focus.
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
    focusStep(target.current)
  }, [step]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Moves focus to a step's message, which is focusable only while it holds
 * the focus. A message that stayed focusable would take the focus of a
 * press on a button inside it in Safari, which does not focus a pressed
 * button: the browser then scrolls the message into view, the button moves
 * from under the pointer before it is released, and the press is lost.
 */
function focusStep(el: HTMLElement | null) {
  if (!el) return
  // Still focused from the step before (a press in Safari leaves focus on
  // the message): the new step comes in as a move of focus too, so it is
  // read, and the sheet shows it from its first line (modalViewport.ts).
  if (document.activeElement === el) el.blur()
  el.setAttribute('tabindex', '-1')
  focusDestination(el)
  // Added once per element however many steps it is focused for.
  el.removeEventListener('blur', leave)
  if (document.activeElement === el) el.addEventListener('blur', leave)
  else el.removeAttribute('tabindex')
}

/**
 * The focus left the message. A blur of the whole window (another app, a
 * wallet's window) leaves it the active element, so it stays focusable
 * until the focus really moves within the page.
 */
function leave(event: FocusEvent) {
  const el = event.currentTarget as HTMLElement
  if (document.activeElement === el) return
  el.removeAttribute('tabindex')
  el.removeEventListener('blur', leave)
}
