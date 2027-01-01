import { useLayoutEffect, useRef } from 'react'
import {
  PRESS_HOLD_MS,
  SELF_CLOSE_HOLD_MS,
  pressedAt,
} from '@/system/pressGuard'

/** What a click on a button counts for: a finger, or a key that presses. Any
 * other key says nothing about it, and can stay down for long: a screen
 * reader's own keys do while the reader moves through the sheet. */
const presses = (event: Event) =>
  !(event instanceof KeyboardEvent) ||
  event.key === 'Enter' ||
  event.key === ' '

/**
 * Content that comes back by itself takes no press for a second
 * (SELF_CLOSE_HOLD_MS): the reader did not choose the moment, and a button
 * that sends money can stand under a finger that was on its way. A press
 * counts from when the finger or the key went down, and a key's and an
 * assistive press count too. A key that was down before the content came back
 * is heard by its repeats; a finger that was down pressed what stood there
 * before, and makes no click here. What stands around the content (a sheet's
 * Close) takes presses at once, and so does a way out in it: a button marked
 * `data-leaves`, which only leaves the step or the sheet and never sends,
 * signs or asks a wallet. `footer`: the sheet's own place for the content's
 * actions, which come back with it.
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
      if (!presses(event)) return
      up = Infinity
      // A key that is held repeats: still the one press, also where it went
      // down before the content came back.
      if (!(event as Partial<KeyboardEvent>).repeat) down = pressedAt(event)
      else if (down === Infinity) down = -Infinity
    }
    const onUp = (event: Event) => {
      if (!presses(event)) return
      up = pressedAt(event)
      // It went down before the content came back, and was not heard since.
      if (down === Infinity) down = -Infinity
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
        !(target instanceof Element) ||
        !(content.contains(target) || beside.current?.contains(target)) ||
        target.closest('[data-leaves]')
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
