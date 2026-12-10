'use client'

import Form from 'next/form'
import type { Ref } from 'react'
import { Icon } from '@/system/components/Icon'
import { IconButton } from '@/system/components/IconButton'
import { CloseIcon, SearchIcon } from '@/system/icons'
import {
  ON_SCREEN_KEYBOARD,
  follow,
  screenSize,
  type ScreenWatch,
} from '@/system/screenKeyboard'
import { QUERY_MAX } from './query'

/**
 * The search field. Results follow the text as it is typed; Enter (or the
 * keyboard's search key) settles the query and puts the keyboard away.
 * With no script it is a plain GET form to /search, sent by Enter. The
 * query goes into the field as its value and nowhere else.
 */
export function SearchForm({
  text,
  onText,
  onSubmit,
  onClear,
  inputRef,
}: {
  text: string
  onText: (text: string) => void
  onSubmit: () => void
  onClear: () => void
  inputRef: Ref<HTMLInputElement>
}) {
  return (
    <Form
      action="/search"
      role="search"
      className="qt-search__form"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <label className="qt-search__field">
        <Icon icon={SearchIcon} size={20} />
        <span className="qt-visually-hidden">Search writers and articles</span>
        <input
          ref={inputRef}
          type="search"
          name="q"
          value={text}
          onChange={(event) => onText(event.target.value)}
          maxLength={QUERY_MAX}
          placeholder="Writers and articles"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          onFocus={(event) => showAfterKeyboard(event.currentTarget)}
        />
      </label>
      {text ? (
        <IconButton
          icon={CloseIcon}
          label="Clear search"
          type="button"
          onClick={onClear}
        />
      ) : null}
    </Form>
  )
}

/** How far the page may move under a resting finger before it counts as a scroll. */
const SLOP = 8
/** A control the reader can tap to leave Search or open a result. */
const LEAVES = 'a[href], button, [role="button"], [role="link"], summary'

/**
 * After the keyboard closes, iOS leaves the page where it scrolled to show
 * the field. On a short screen (a phone on its side) that is above the
 * back row, out of view; the field comes back into view, under the row.
 * Only after an on-screen keyboard opened while the field had focus
 * (system/screenKeyboard.ts): with none (a desktop, a hardware keyboard) the browser
 * moved nothing, and the page stays where the reader left it.
 * With the keyboard up the visible strip can be a few pixels tall, so the
 * field's position cannot say whether the reader still sees it; the reader
 * can. The field does not come back when, between focusing it and the
 * keyboard closing, the reader's hand scrolled the page (a touch or a wheel
 * that moved it more than a few pixels: a tap or a drag on the field that
 * leaves the page where it was does not count), or when the field lost
 * focus to a link or a button outside the form (a result, Back): opening a
 * result or leaving does not scroll first. Starts when the field takes
 * focus.
 */
function showAfterKeyboard(input: HTMLInputElement) {
  const form = input.form
  const viewport = window.visualViewport
  if (!form || !viewport) return
  let cancelled = false
  // The screen since the focus, and whether a keyboard came up in it, on
  // a device that types on one. Turning the phone is not a keyboard.
  const touch = window.matchMedia(ON_SCREEN_KEYBOARD).matches
  let watch: ScreenWatch = follow(null, screenSize(viewport))
  let opened = false
  const resized = () => {
    watch = follow(watch, screenSize(viewport))
    if (touch && watch.up) opened = true
  }
  // Where the page stood when the touch began, while it lasts.
  let touchFrom: number | null = null
  // Where it stood when a run of wheel events began, until 300 ms after.
  let wheelFrom = 0
  let wheelEnds = 0
  const byHand = (from: number) => Math.abs(window.scrollY - from) > SLOP
  const scroll = () => {
    if (
      (touchFrom !== null && byHand(touchFrom)) ||
      (performance.now() < wheelEnds && byHand(wheelFrom))
    )
      cancelled = true
  }
  const touchStart = () => {
    touchFrom = window.scrollY
  }
  const touchEnd = () => {
    scroll()
    touchFrom = null
  }
  const wheel = () => {
    if (performance.now() >= wheelEnds) wheelFrom = window.scrollY
    wheelEnds = performance.now() + 300
  }
  const leaves = (target: EventTarget | null) =>
    target instanceof Element &&
    !form.contains(target) &&
    target.closest(LEAVES) !== null
  const press = (event: Event) => {
    if (leaves(event.target)) cancelled = true
  }
  const away = () => {
    cancelled = true
  }
  const listeners = [
    [window, 'touchstart', touchStart],
    [window, 'touchmove', scroll],
    [window, 'touchend', touchEnd],
    [window, 'touchcancel', touchEnd],
    [window, 'wheel', wheel],
    [window, 'scroll', scroll],
    [viewport, 'scroll', scroll],
    [viewport, 'resize', resized],
    [window, 'pointerdown', press],
    [window, 'click', press],
    [window, 'popstate', away],
    [window, 'pagehide', away],
  ] as const
  for (const [target, type, listener] of listeners)
    target.addEventListener(type, listener, { passive: true, capture: true })
  const stop = () => {
    for (const [target, type, listener] of listeners)
      target.removeEventListener(type, listener, { capture: true })
  }
  input.addEventListener(
    'blur',
    (event) => {
      resized()
      if (leaves(event.relatedTarget)) cancelled = true
      if (cancelled || !opened) return stop()
      const check = () => {
        viewport.removeEventListener('resize', check)
        clearTimeout(late)
        requestAnimationFrame(() => {
          stop()
          if (
            cancelled ||
            !form.isConnected ||
            form.contains(document.activeElement)
          )
            return
          const clear = parseFloat(
            getComputedStyle(document.documentElement).scrollPaddingTop
          )
          if (form.getBoundingClientRect().top < (clear || 0))
            form.scrollIntoView({ block: 'start' })
        })
      }
      viewport.addEventListener('resize', check)
      const late = setTimeout(check, 600)
    },
    { once: true }
  )
}
