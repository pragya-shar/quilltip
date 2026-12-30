'use client'

import { useLayoutEffect, useRef, type RefObject } from 'react'
import {
  SELF_CLOSE_HOLD_MS,
  isPointerClick,
  lastPointerAt,
  pressedAt,
} from '@/system/pressGuard'

/** How long pointer clicks on a sheet are held after it opens, or changes
 * its content, on the heels of a press. */
export const SETTLE_MS = 400

/** How recent a press must be for an opening or a change to hold presses. */
export const AFTER_PRESS_MS = 1000

/** The last click anywhere on the page: a pointer's, or the one that a key or
 * assistive technology makes. Not a key as it goes down: a Space clicks as it
 * comes up, which can be after a change. */
let lastClickAt = -Infinity
let watching = false
/** Starts noting clicks, on first use. The pointer's own presses are the
 * shell's to note, from the first page on (`lastPointerAt`): the press that
 * opens the first sheet of a page load is made before this code runs. */
function watchClicks() {
  if (watching || typeof window === 'undefined') return
  watching = true
  window.addEventListener(
    'click',
    () => (lastClickAt = performance.now()),
    true
  )
}

/**
 * A guard for a sheet whose content changes while it stays open. A double
 * tap is two presses: the first opens the wallet or the next step, and the
 * second lands on whatever took its place (a wallet row where Review was,
 * the Add button where a wallet row was). A lost press is safe; a doubled
 * one can ask a wallet to sign twice.
 *
 * So, for `SETTLE_MS` after the element mounts or `step` changes within
 * `AFTER_PRESS_MS` of a press, pointer clicks on the sheet around it (its
 * controls, its Close, its scrim) do nothing; a change with no press
 * before it (the account confirming, a minute later) holds nothing. A
 * keyboard or assistive click always passes (the shell's own test of a
 * pointer click, `isPointerClick`), and so does every click after
 * `SETTLE_MS`. A held key's repeats never press anything in the sheet.
 *
 * A sheet that opens in another one's place may ask for a longer hold as it
 * opens (`openingMs`). No later change ends a hold early.
 *
 * A step that waits for an answer and offers a way out meanwhile (`leaving`:
 * its Close) ends at a moment the reader does not choose. A press on its way
 * to that button lands on what took its place, which can be the button that
 * asks the wallet. So the end of such a step holds presses with no press
 * before it, for the time of a sheet that closes by itself.
 *
 * Content that keeps its place as such a wait ends (`still`: a review that
 * stood there, its button busy) leaves the way out where the finger expects
 * it. The end of the wait then holds only the buttons that ask a wallet
 * (`data-asks`): a reader who wants to leave can, at once.
 *
 * Content with a button that the server can change at any moment (`alone`)
 * holds them so as other content takes its place with no press before it, and
 * there a key's and an assistive click too: the same button can stand there
 * with another meaning.
 *
 * Presses after a sheet closes are the shell's: it holds every pointer
 * click for 400 ms after any modal closes, for any reason
 * (system/pressGuard.ts).
 */
export function useSettlingPresses<T extends HTMLElement>(
  step: string,
  openingMs: number = SETTLE_MS,
  leaving = false,
  alone = false,
  still = false
): RefObject<T | null> {
  const ref = useRef<T>(null)
  const until = useRef(0)
  /** The end of a hold on every click, a key's and an assistive one too. */
  const allUntil = useRef(0)
  /** The end of a hold on the buttons that ask a wallet, and on no other. */
  const asksUntil = useRef(0)
  /** How long the next change holds: the opening's own time, then the
   * usual one. */
  const hold = useRef(openingMs)
  /** The content drawn last offered a way out of a wait. */
  const offered = useRef(false)
  /** It had a button that could change by itself. */
  const changeable = useRef(false)
  /** Whether the content drawn last kept its place, and whether this does. */
  const kept = useRef({ last: false, now: false })
  watchClicks()

  // Before the effect that reads it.
  useLayoutEffect(() => {
    kept.current = { last: kept.current.now, now: still }
  }, [still, step])
  // Before paint, so no press lands between the change and the hold.
  useLayoutEffect(() => {
    const at = performance.now()
    if (at - lastPointerAt() <= AFTER_PRESS_MS)
      until.current = Math.max(until.current, at + hold.current)
    if (offered.current) {
      const { last, now } = kept.current
      const end = last && now ? asksUntil : until
      end.current = Math.max(end.current, at + SELF_CLOSE_HOLD_MS)
    }
    hold.current = SETTLE_MS
    // The last press of any kind: a pointer's, or a key's click.
    const lastPressAt = Math.max(lastPointerAt(), lastClickAt)
    if (changeable.current && at - lastPressAt > AFTER_PRESS_MS)
      allUntil.current = at + SELF_CLOSE_HOLD_MS
  }, [step])
  useLayoutEffect(() => {
    offered.current = leaving
    changeable.current = alone
  }, [leaving, alone, step])

  // At layout time too: a press can come in the sheet's first frame.
  useLayoutEffect(() => {
    // The sheet (a dialog, scrim included), else the element itself.
    const inside = (event: Event) => {
      const region = ref.current?.closest('dialog') ?? ref.current
      return event.target instanceof Node && !!region?.contains(event.target)
    }
    const swallow = (event: MouseEvent) => {
      // The press's own time: a busy page can handle it after the hold.
      const at = pressedAt(event)
      const all = at < allUntil.current
      const asks =
        at < asksUntil.current &&
        event.target instanceof Element &&
        event.target.closest('[data-asks]') !== null
      if ((!all && !asks && at >= until.current) || !inside(event)) return
      const pointer = isPointerClick(
        {
          target: event.target,
          detail: event.detail,
          pointerType: (event as Partial<PointerEvent>).pointerType,
        },
        at
      )
      if (!all && !pointer) return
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
