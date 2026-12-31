import { useLayoutEffect, useRef } from 'react'
import {
  PRESS_HOLD_MS,
  SELF_CLOSE_HOLD_MS,
  pressedAt,
} from '@/system/pressGuard'

/**
 * Content that comes back by itself takes no press for a second
 * (SELF_CLOSE_HOLD_MS): the reader did not choose the moment, and a button
 * that sends money can stand under a finger that was on its way. A press
 * counts from when the finger or the key went down, and a key's and an
 * assistive press count too. A key that was down before the content came back
 * is heard by its repeats; a finger that was down pressed what stood there
 * before, and makes no click here. What stands around the content (a sheet's
 * Close) takes presses at once. `footer`: the sheet's own place for the
 * content's actions, which come back with it.
 */
export function usePressesOnReturn(
  content: HTMLElement,
  away: boolean,
  footer: HTMLElement | null = null
) {
  const wasAway = useRef(false)
  const beside = useRef(footer)
  useLayoutEffect(() => {
    beside.current = footer
  })
  useLayoutEffect(() => {
    if (away) {
      wasAway.current = true
      return
    }
    if (!wasAway.current) return
    wasAway.current = false
    const until = performance.now() + SELF_CLOSE_HOLD_MS
    let down = Infinity
    let up = Infinity
    const onDown = (event: Event) => {
      up = Infinity
      // A key that is held repeats: still the one press, also where it went
      // down before the content came back.
      if (!(event as Partial<KeyboardEvent>).repeat) down = pressedAt(event)
      else if (down === Infinity) down = -Infinity
    }
    const onUp = (event: Event) => {
      up = pressedAt(event)
    }
    // Nobody hears a key or a finger come up outside the window. One that is
    // still down when it comes back repeats.
    const onLeave = (event: Event) => {
      // A field that loses the focus tells it too: not the window.
      if (event.target instanceof Node) return
      if (up === Infinity) up = pressedAt(event)
    }
    const onClick = (event: MouseEvent) => {
      // A click can follow the finger up a little later. One with no press
      // before it (an assistive one) counts by itself.
      const early = down < until && performance.now() - up < PRESS_HOLD_MS
      if (!early && pressedAt(event) >= until) return
      const { target } = event
      if (
        !(target instanceof Node) ||
        !(content.contains(target) || beside.current?.contains(target))
      )
        return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const heard = [
      ['pointerdown', onDown],
      ['keydown', onDown],
      ['pointerup', onUp],
      ['pointercancel', onUp],
      ['keyup', onUp],
      ['blur', onLeave],
      ['click', onClick],
    ] as [string, EventListener][]
    for (const [type, listener] of heard)
      window.addEventListener(type, listener, true)
    return () => {
      for (const [type, listener] of heard)
        window.removeEventListener(type, listener, true)
    }
  }, [content, away])
}
