'use client'

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { holdPresses } from '@/system/pressGuard'

/** How long pointer presses are held: inside a sheet after it opens or
 * changes on a result, and on the page under it after it closes. */
export const SETTLE_MS = 400

/** How recent a press must be for what follows to hold presses: the sheet
 * opening or changing (a press anywhere), or closing (a press inside it,
 * whoever closed it). */
export const AFTER_PRESS_MS = 1000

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
 * Write's guard against a doubled press in its sheets. A double tap is
 * two presses: the first publishes, opens the wallet or closes the sheet,
 * and the second lands on whatever took its place (Turn on tips where
 * Publish was, a wallet row where Turn on tips was, the editor under a
 * closed sheet). A lost press is safe; a doubled one can publish twice or
 * ask a wallet to sign.
 *
 * So, for `SETTLE_MS`: pointer presses on the sheet around the element
 * (its controls, its Close, its scrim) do nothing after the element mounts
 * or `step` changes within `AFTER_PRESS_MS` of a press; and when that sheet
 * starts to close within `AFTER_PRESS_MS` of a press inside it, whoever
 * closed it, pointer presses anywhere are held. A change with no press
 * before it (the account confirming, a minute later) holds nothing. A key
 * press (`detail === 0`) always passes, and so does every press after
 * `SETTLE_MS`; a held key's repeats never press anything in the sheet.
 */
export function useSettlingPresses<T extends HTMLElement>(
  step: string
): RefObject<T | null> {
  const ref = useRef<T>(null)
  const until = useRef(0)
  const pressedAt = useRef(-Infinity)
  watchPointer()

  // Before paint, so no press lands between the change and the hold.
  useLayoutEffect(() => {
    if (performance.now() - lastPointerAt <= AFTER_PRESS_MS)
      until.current = performance.now() + SETTLE_MS
  }, [step])

  useEffect(() => {
    // The sheet (a dialog, scrim included), else the element itself.
    const inside = (event: Event) => {
      const region = ref.current?.closest('dialog') ?? ref.current
      return event.target instanceof Node && !!region?.contains(event.target)
    }
    const pressed = (event: PointerEvent) => {
      if (inside(event)) pressedAt.current = performance.now()
    }
    const swallow = (event: MouseEvent) => {
      if (event.detail === 0 || performance.now() >= until.current) return
      if (!inside(event)) return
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
    window.addEventListener('pointerdown', pressed, true)
    window.addEventListener('click', swallow, true)
    window.addEventListener('keydown', held, true)
    // The sheet starts to close (the system modal marks its dialog).
    const dialog = ref.current?.closest('dialog')
    const closing = new MutationObserver(() => {
      if (dialog?.dataset.closing === undefined) return
      if (performance.now() - pressedAt.current <= AFTER_PRESS_MS)
        holdPresses(SETTLE_MS)
    })
    if (dialog)
      closing.observe(dialog, {
        attributes: true,
        attributeFilter: ['data-closing'],
      })
    return () => {
      window.removeEventListener('pointerdown', pressed, true)
      window.removeEventListener('click', swallow, true)
      window.removeEventListener('keydown', held, true)
      closing.disconnect()
    }
  }, [])

  return ref
}
