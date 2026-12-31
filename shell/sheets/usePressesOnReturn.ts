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
 * assistive press count too. What stands beside the content (a sheet's
 * Close) takes presses at once.
 */
export function usePressesOnReturn(content: HTMLElement, away: boolean) {
  const wasAway = useRef(false)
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
      // A key that is held repeats: still the one press.
      if ((event as Partial<KeyboardEvent>).repeat) return
      down = pressedAt(event)
      up = Infinity
    }
    const onUp = (event: Event) => {
      up = pressedAt(event)
    }
    const onClick = (event: MouseEvent) => {
      // A click can follow the finger up a little later. One with no press
      // before it (an assistive one) counts by itself.
      const early = down < until && performance.now() - up < PRESS_HOLD_MS
      if (!early && pressedAt(event) >= until) return
      if (!(event.target instanceof Node) || !content.contains(event.target))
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
