'use client'

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { isPointerClick, pressedAt } from '@/system/pressGuard'

/** How long a button that came by itself takes no pointer's press: the time
 * of the sheets' own guards (their `SETTLE_MS`), kept here so that a page
 * with only this guard loads neither copy of them. */
export const FRESH_MS = 400

/**
 * A guard for one button that asks a wallet or sends money, and that comes
 * by itself: the review that takes the place of a wait. The sheet's own
 * guard (`useSettlingPresses`) holds a change only on the heels of a press,
 * so a review that comes three seconds after the sheet opened holds nothing,
 * and a press that lands on its button in the same moment opens the wallet.
 * Nobody can have read an amount that was not on the screen.
 *
 * So, for `FRESH_MS` from the frame that draws `shown`, a pointer's press on
 * the button does nothing, however long the wait before it was. `shown` names
 * what the button would do: the step and the amount it asks for, never a
 * figure that moves with a price. Another `shown` under the same button (the
 * server's amount changed while the review was read) holds again; the same
 * one drawn again holds nothing new; `null` (a button that is busy) starts no
 * hold. No later change ends a hold early.
 *
 * Only this button: the sheet's Cancel, its Close and its scrim are not held
 * here. A keyboard or assistive click always passes (the shell's own test of
 * a pointer click, `isPointerClick`), and so does every press after
 * `FRESH_MS`. The sheet's longer holds stay as they are; the later end
 * counts.
 *
 * The frame: the hold starts as the content is put in the page, and starts
 * again in the first frame after that, which a slow phone draws later. With
 * no frame (a hidden tab) the first start stands until one comes.
 *
 * The press: its time is the finger going down, not coming up, and wherever
 * on the page it went down. A finger that went down in the hold and came up
 * after it chose its place before the amount could be read. A finger that
 * went down on another button, which this one then took the place of, chose
 * that other button: React can keep the same element for both, and the
 * browser then clicks this one. The page's presses are noted from this
 * module's load, not from the button's own start, so a button that comes
 * while a finger is down knows that press. The cost: a long press that began
 * in the hold is lost, and so is one click with no pointer down of its own
 * that follows a press which made no click the page saw. A lost press is
 * safe.
 */
export function useFreshAction<T extends HTMLElement>(
  shown: string | null
): RefObject<T | null> {
  const ref = useRef<T>(null)
  const until = useRef(0)

  // Before paint, so no press lands between the change and the hold.
  useLayoutEffect(() => {
    const guard: Guard = {
      button: () => ref.current,
      until: () => until.current,
    }
    guards.add(guard)
    return () => {
      guards.delete(guard)
    }
  }, [])
  useLayoutEffect(() => {
    if (shown === null) return
    const start = () => (until.current = performance.now() + FRESH_MS)
    start()
    if (typeof requestAnimationFrame !== 'function') return
    const frame = requestAnimationFrame(start)
    return () => cancelAnimationFrame(frame)
  }, [shown])

  return ref
}

/** A guarded button now in the page, and the end of its hold. */
type Guard = { button: () => HTMLElement | null; until: () => number }
const guards = new Set<Guard>()
/** When the press now under way began, anywhere on the page. */
let beganAt: number | null = null

function swallow(event: MouseEvent) {
  // Any click ends the press, also one made elsewhere.
  const began = beganAt
  beganAt = null
  const { target } = event
  if (!(target instanceof Node)) return
  let end: number | null = null
  for (const guard of guards)
    if (guard.button()?.contains(target))
      end = Math.max(end ?? 0, guard.until())
  if (end === null) return
  // The press's own time: a busy page can handle it after the hold.
  const clicked = pressedAt(event)
  const pointer = isPointerClick(
    {
      target,
      detail: event.detail,
      pointerType: (event as Partial<PointerEvent>).pointerType,
    },
    clicked
  )
  if (!pointer) return
  // With no pointer down of its own, the click's own time: the last
  // pointer up on the page was another press's.
  const at =
    began === null
      ? pressedAt({ timeStamp: event.timeStamp })
      : Math.min(began, clicked)
  if (at >= end) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

// From the module's load: see "The press" above.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (event) => {
      beganAt = pressedAt(event)
    },
    true
  )
  window.addEventListener(
    'pointercancel',
    () => {
      beganAt = null
    },
    true
  )
  window.addEventListener('click', swallow, true)
}
