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
 * here. A key's press that began on this button as it now is, and an
 * assistive click, pass at once (the shell's own test of a pointer click,
 * `isPointerClick`), and so does every pointer's press after `FRESH_MS`. The
 * sheet's longer holds stay as they are; the later end counts.
 *
 * The frame: the hold starts as the content is put in the page, and its
 * `FRESH_MS` run from the first frame after that. A busy page draws that
 * frame late, and hands over first the presses made on the old picture: until
 * the frame no press counts, a pointer's or a key's, however long it takes.
 * A hidden tab draws none and takes no press; its frame comes as it is
 * shown. Where the page has no frames, all counts from the content.
 *
 * The press: its time is the finger going down, not coming up, and wherever
 * on the page it went down. A finger that went down in the hold and came up
 * after it chose its place before the amount could be read. A finger that
 * went down on another button, which this one then took the place of, chose
 * that other button: React can keep the same element for both, and the
 * browser then clicks this one. The page's presses are noted from this
 * module's load, not from the button's own start, so a button that comes
 * while a finger is down knows that press. Each pointer has its own press: a
 * second finger on the page, or one the browser cancels, changes nothing for
 * the finger that makes the click. The cost: a long press that began in the
 * hold is lost, and so is one click with no pointer down of its own that
 * follows a press which made no click the page saw. A lost press is safe.
 *
 * The keys: Enter and Space count from the moment the key went down, too.
 * Space clicks as it comes up, and Enter clicks again while it is held: a
 * key that went down before the frame that draws what this button asks chose
 * what was on the screen then, and its click does nothing. A key that goes
 * down from that frame on passes at once. A click is a key's only
 * in the task of that key's own event, where the browser makes it. So a
 * click with no key and no pointer (a screen reader, switch control) passes
 * at once, also while a key is down or came up unseen (a Mac browser sends
 * no keyup for a key that comes up while Cmd is down).
 */
export function useFreshAction<T extends HTMLElement>(
  shown: string | null
): RefObject<T | null> {
  const ref = useRef<T>(null)
  const hold = useRef({ from: 0, until: 0 })

  // Before paint, so no press lands between the change and the hold.
  useLayoutEffect(() => {
    const guard: Guard = { button: () => ref.current, hold: () => hold.current }
    guards.add(guard)
    return () => {
      guards.delete(guard)
    }
  }, [])
  useLayoutEffect(() => {
    if (shown === null) return
    const put = performance.now()
    // A key counts from `from`, a pointer from `FRESH_MS` after it.
    const start = (from: number) => {
      hold.current = { from, until: from + FRESH_MS }
    }
    if (typeof requestAnimationFrame !== 'function') {
      start(put)
      return
    }
    // Until the frame that draws it no press counts, a key's or a pointer's:
    // a busy page hands over a press made on the old picture before it draws
    // the new one.
    start(Infinity)
    const frame = requestAnimationFrame(() => start(performance.now()))
    return () => {
      cancelAnimationFrame(frame)
      // A frame that will not come now: what the button asks next starts its
      // own hold, and a button with nothing to ask is not held for ever.
      if (hold.current.from === Infinity) start(put)
    }
  }, [shown])

  return ref
}

/** A guarded button now in the page, and its hold: from the frame that draws
 * what it now asks, until a pointer's press counts. */
type Guard = {
  button: () => HTMLElement | null
  hold: () => { from: number; until: number }
}
const guards = new Set<Guard>()

/** The pointers now down, or up with no click yet, by their ids: when each
 * went down, and whether it has come up. */
const pointers = new Map<number, { at: number; up: boolean }>()
/** The pointer that came up last, and the one that went down last. */
let lastUp: number | null = null
let lastDown: number | null = null
/** Enter and Space that are down: when each went down. A repeat keeps the
 * time. */
const keys = new Map<string, number>()
/** When the key went down whose event the browser handles in this task:
 * Enter clicks in the task of its keydown or of its keypress, Space in the
 * task of its keyup. `null` in every other task. */
let acting: number | null = null

function acts(began: number) {
  acting = began
  setTimeout(() => {
    acting = null
  }, 0)
}

const idOf = (event: Event) => {
  const id = (event as Partial<PointerEvent>).pointerId
  return typeof id === 'number' ? id : 0
}

/** When the pointer that made `click` went down: the one the click names,
 * or, where an engine's click names none, the one that came up last. `null`
 * when the page saw no such press. The click ends that press, and every
 * press whose pointer is up. */
function pointerBegan(click: MouseEvent): number | null {
  const id = (click as Partial<PointerEvent>).pointerId
  const made =
    typeof id === 'number' && pointers.has(id) ? id : (lastUp ?? lastDown)
  const began = made === null ? null : (pointers.get(made)?.at ?? null)
  if (made !== null) pointers.delete(made)
  for (const [other, press] of pointers) if (press.up) pointers.delete(other)
  lastUp = null
  if (lastDown !== null && !pointers.has(lastDown)) lastDown = null
  return began
}

function swallow(event: MouseEvent) {
  const { target } = event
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
  // A pointer's click ends its press, also one made elsewhere.
  const began = pointer ? pointerBegan(event) : acting
  if (!(target instanceof Node)) return
  // The cast keeps both types in the loop that assigns it.
  let hold = null as { from: number; until: number } | null
  for (const guard of guards)
    if (guard.button()?.contains(target)) {
      const { from, until } = guard.hold()
      hold = {
        from: Math.max(hold?.from ?? 0, from),
        until: Math.max(hold?.until ?? 0, until),
      }
    }
  if (hold === null) return
  if (pointer) {
    // With no pointer down of its own, the click's own time: the last
    // pointer up on the page was another press's.
    const at =
      began === null
        ? pressedAt({ timeStamp: event.timeStamp })
        : Math.min(began, clicked)
    if (at >= hold.until) return
  } else if (began === null || began >= hold.from) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

// From the module's load: see "The press" above.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (event) => {
      lastDown = idOf(event)
      pointers.set(lastDown, { at: pressedAt(event), up: false })
    },
    true
  )
  window.addEventListener(
    'pointerup',
    (event) => {
      lastUp = idOf(event)
      const press = pointers.get(lastUp)
      if (press) press.up = true
    },
    true
  )
  window.addEventListener(
    'pointercancel',
    (event) => {
      const id = idOf(event)
      pointers.delete(id)
      if (lastUp === id) lastUp = null
      if (lastDown === id) lastDown = null
    },
    true
  )
  window.addEventListener(
    'keydown',
    (event) => {
      const { key } = event
      if (key !== 'Enter' && key !== ' ') return
      // A repeat keeps the time its key went down. One whose start the page
      // did not see began before every button now on it.
      if (!event.repeat) keys.set(key, pressedAt(event))
      else if (!keys.has(key)) keys.set(key, 0)
      acts(keys.get(key)!)
    },
    true
  )
  // A button makes Enter's click from the keypress, and Chrome takes that as
  // an input of its own: it can come in a later task than the keydown.
  window.addEventListener(
    'keypress',
    (event) => {
      const began = event.key === 'Enter' ? keys.get('Enter') : undefined
      if (began !== undefined) acts(began)
    },
    true
  )
  window.addEventListener(
    'keyup',
    (event) => {
      const began = keys.get(event.key)
      if (began === undefined) return
      keys.delete(event.key)
      acts(began)
    },
    true
  )
  window.addEventListener('click', swallow, true)
}
