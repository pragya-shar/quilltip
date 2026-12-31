'use client'

import { useLayoutEffect, useRef } from 'react'
import { Button } from '@/system/components/Button'
import type { IconGlyph } from '@/system/components/Icon'
import { Skeleton } from '@/system/components/Skeleton'
import {
  SELF_CLOSE_HOLD_MS,
  isPointerClick,
  pressedAt,
} from '@/system/pressGuard'

/**
 * The start's primary. As the gift's button (`gift`) its press sends money
 * with no prompt between, so a press the reader did not aim at it does
 * nothing, for SELF_CLOSE_HOLD_MS from the moment it came by itself:
 *
 * 1. It took the placeholder's place (`notReady` before): pointer clicks.
 *    The keyboard cannot be on it then. One that is there in the sheet's
 *    first drawing has the opening's own holds, and none of this kind.
 * 2. It became the gift's button where another stood ("Try again", the
 *    passkey's), or its words changed (another offer): every click, the
 *    keyboard's too, since the focus is on it. A press that began on what
 *    stood there before is never its press, however late it ends. A held
 *    key never presses it a second time.
 * 3. It is new in a sheet that the reader has seen (`sheetDrawn`): another
 *    view's button stood in its place ("Keep reading", when another tab let
 *    the first tip go), or the tip opened the sheet by itself. Every click,
 *    as in 2. By time alone: the browser gives a new button no click for a
 *    pointer that went down on another one, and the sheet moves the focus
 *    to its title when the view changes.
 *
 * A click counts from its press (`pressedAt`), also where a busy page
 * handles it late. A held click is not kept: the next press sends, once.
 * The hold is this button's alone: Close and every other control work at
 * once. A button that sends nothing has none: "Try again" asks for the
 * offer, and the passkey start opens the system's prompt.
 */
export function StartPress({
  gift,
  notReady,
  sheetDrawn,
  icon,
  loading,
  unavailable,
  describedBy,
  onPress,
  children,
}: {
  /** The gift's button: its press sends the gift and the tip. */
  gift: boolean
  /** Nothing to press yet: a placeholder of the button's size. */
  notReady: boolean
  /** Whether the reader has seen the sheet before this drawing: set from the
   * frame that first paints the opening, and from the start in a sheet that
   * the tip opened by itself. */
  sheetDrawn?: { readonly current: boolean }
  icon?: IconGlyph
  loading: boolean
  unavailable?: string
  describedBy?: string
  onPress: () => void
  /** The button's words. */
  children: string
}) {
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  /** When it last took the placeholder's place, and when it last became
   * the gift's button, or another one, under the reader. */
  const cameAt = useRef(-Infinity)
  const becameAt = useRef(-Infinity)
  /** Whether it is the gift's button as it is drawn now. */
  const sends = useRef(false)
  /** What stood here before this drawing; null before the first. */
  const before = useRef<{
    gift: boolean
    notReady: boolean
    words: string
  } | null>(null)
  useLayoutEffect(() => {
    const was = before.current
    before.current = { gift, notReady, words: children }
    sends.current = gift && !notReady
    if (!gift || notReady) return
    if (!was) {
      // In the sheet's first drawing it has the opening's holds.
      if (sheetDrawn?.current) becameAt.current = performance.now()
    } else if (was.notReady) cameAt.current = performance.now()
    else if (!was.gift || was.words !== children)
      becameAt.current = performance.now()
  }, [gift, notReady, children, sheetDrawn])
  useLayoutEffect(() => {
    const pressed = button.current
    if (!pressed) return
    /** When the press under way began: a pointer's, and a key's. */
    let pointerDown: number | null = null
    let keyDown: number | null = null
    const down = (event: PointerEvent) => {
      // A second finger is no beginning of the first one's click.
      if (event.isPrimary !== false) pointerDown = pressedAt(event)
    }
    // A press the browser took back is no beginning of a later click.
    const tookBack = () => (pointerDown = null)
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      if (!event.repeat) keyDown = pressedAt(event)
      // A held key repeats its keydown; Enter on a button clicks each time.
      else if (sends.current) event.preventDefault()
    }
    // After the click that Space makes as it comes up.
    const keyUp = () => {
      const ended = keyDown
      setTimeout(() => {
        if (keyDown === ended) keyDown = null
      })
    }
    const left = () => (keyDown = null)
    const hold = (event: MouseEvent) => {
      const at = pressedAt(event)
      const pointer = isPointerClick(
        {
          target: event.target,
          detail: event.detail,
          pointerType: (event as Partial<PointerEvent>).pointerType,
        },
        at
      )
      const began = (pointer ? pointerDown : keyDown) ?? at
      // One pointer press is one click.
      pointerDown = null
      if (!sends.current) return
      if (
        began < becameAt.current ||
        at < becameAt.current + SELF_CLOSE_HOLD_MS ||
        (pointer && at < cameAt.current + SELF_CLOSE_HOLD_MS)
      )
        event.stopPropagation()
    }
    pressed.addEventListener('pointerdown', down)
    pressed.addEventListener('pointercancel', tookBack)
    pressed.addEventListener('keydown', key)
    pressed.addEventListener('keyup', keyUp)
    pressed.addEventListener('blur', left)
    pressed.addEventListener('click', hold)
    return () => {
      pressed.removeEventListener('pointerdown', down)
      pressed.removeEventListener('pointercancel', tookBack)
      pressed.removeEventListener('keydown', key)
      pressed.removeEventListener('keyup', keyUp)
      pressed.removeEventListener('blur', left)
      pressed.removeEventListener('click', hold)
    }
  }, [notReady])
  if (notReady) return <Skeleton shape="block" height="var(--qt-control-h-l)" />
  return (
    <Button
      variant="primary"
      size="l"
      block
      icon={icon}
      loading={loading}
      aria-describedby={describedBy}
      unavailable={unavailable}
      onClick={onPress}
      ref={button}
    >
      {children}
    </Button>
  )
}
