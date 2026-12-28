'use client'

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { isPointerClick, pressedAt } from '@/system/pressGuard'

/** How long after a press a second tap is part of a double tap. */
export const SETTLE_MS = 400

/** How soon after a change a tap cannot be aimed at what changed: no one
 * sees a change and taps in less, so the finger was already on its way. */
export const REACT_MS = 100

/** How recent a press must be for an opening or a change to hold presses. */
export const AFTER_PRESS_MS = 1000

/**
 * Until when pointer clicks are held after an opening or a change at `at`,
 * with the last pointer press or release at `pressAt`; null when the change
 * was not on the heels of a press. Counted from the press, not the change:
 * a slow answer (a publish that takes a second) does not hold the tap the
 * writer then aims at what it brought.
 */
export function holdAfterChange(at: number, pressAt: number): number | null {
  if (at - pressAt > AFTER_PRESS_MS) return null
  return Math.max(pressAt + SETTLE_MS, at + REACT_MS)
}

/** The last pointer press or release anywhere on the page. */
let lastPointerAt = -Infinity
let watching = false
/** Starts noting presses; the editor calls it on load, so the press that
 * opens the first sheet is known. */
export function watchPointer() {
  if (watching || typeof window === 'undefined') return
  watching = true
  const note = () => {
    lastPointerAt = performance.now()
  }
  window.addEventListener('pointerdown', note, true)
  window.addEventListener('pointerup', note, true)
}

/**
 * Write's guard for a sheet whose content changes while it stays open. A
 * double tap is two presses: the first publishes or opens the wallet, and
 * the second lands on whatever took its place (Turn on tips where Publish
 * was, a wallet row where Turn on tips was). A lost press is safe; a
 * doubled one can publish twice or ask a wallet to sign.
 *
 * So, when the element mounts or `step` changes within `AFTER_PRESS_MS` of
 * a press, pointer clicks on the sheet around it (its controls, its Close,
 * its scrim) do nothing until `SETTLE_MS` after that press, and for at
 * least `REACT_MS` after the change (`holdAfterChange`). A change with no
 * press before it (the account confirming, a minute later) holds nothing.
 * A tap aimed at what a slow change brought works as soon as the writer can
 * make it. A keyboard or assistive click always passes (the shell's own
 * test of a pointer click, `isPointerClick`). A held key's repeats never
 * press anything in the sheet.
 *
 * Presses after a sheet closes are the shell's: it holds every pointer
 * click for 400 ms after any modal closes, for any reason
 * (system/pressGuard.ts).
 */
export function useSettlingPresses<T extends HTMLElement>(
  step: string
): RefObject<T | null> {
  const ref = useRef<T>(null)
  const until = useRef(0)
  watchPointer()

  // Before paint, so no press lands between the change and the hold.
  useLayoutEffect(() => {
    const end = holdAfterChange(performance.now(), lastPointerAt)
    if (end !== null) until.current = Math.max(until.current, end)
  }, [step])

  useEffect(() => {
    // The sheet (a dialog, scrim included), else the element itself.
    const inside = (event: Event) => {
      const region = ref.current?.closest('dialog') ?? ref.current
      return event.target instanceof Node && !!region?.contains(event.target)
    }
    const swallow = (event: MouseEvent) => {
      // The press's own time: a busy page can handle it after the hold.
      const at = pressedAt(event)
      if (at >= until.current || !inside(event)) return
      const pointer = isPointerClick(
        {
          target: event.target,
          detail: event.detail,
          pointerType: (event as Partial<PointerEvent>).pointerType,
        },
        at
      )
      if (!pointer) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    // A held Enter or Space repeats: the repeats never press a control
    // here (the wallet row focused when the picker opens under it).
    const held = (event: KeyboardEvent) => {
      if (!event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return
      if (!inside(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('click', swallow, true)
    window.addEventListener('keydown', held, true)
    return () => {
      window.removeEventListener('click', swallow, true)
      window.removeEventListener('keydown', held, true)
    }
  }, [])

  return ref
}
