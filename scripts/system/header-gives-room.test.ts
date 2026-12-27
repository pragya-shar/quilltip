// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { watchHeader } from '@/shell/headerOnScroll'
import { takeHeaderRoom } from '@/shell/headerRoom'

// A chosen line that has no place between the pushed header and the tip bar
// asks for the header's room, and is told at once whether it has it.

const room = () =>
  document.documentElement.style.getPropertyValue('--qt-pushed-header-h')
let stop: () => void = () => {}
let shown: boolean[] = []
let header: HTMLElement

const watch = (y: number) => {
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  stop = watchHeader(header, {
    shown: (on) => shown.push(on),
    titled: () => {},
  })
}

beforeEach(() => {
  shown = []
  document.body.innerHTML =
    '<header class="qt-pushed__header"><a href="/">Back</a></header>'
  header = document.querySelector('header')!
  header.getBoundingClientRect = () => ({ height: 44 }) as DOMRect
})
afterEach(() => {
  stop()
  document.documentElement.removeAttribute('style')
})

describe('the room of the pushed header', () => {
  it('is the line’s at once: the header leaves and the page’s clear room shrinks', () => {
    watch(900)
    expect(room()).toBe('44px')
    expect(takeHeaderRoom()).toBe(true)
    expect(shown.at(-1)).toBe(false)
    expect(room()).toBe('0px')
    // Asked again before the page is drawn: still the line's.
    expect(takeHeaderRoom()).toBe(true)
  })

  it('stays the header’s at the top of the page, and while focus is in it', () => {
    watch(0)
    expect(takeHeaderRoom()).toBe(false)
    expect(shown.at(-1)).toBe(true)
    stop()
    watch(900)
    header
      .querySelector('a')!
      .dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(takeHeaderRoom()).toBe(false)
    expect(shown.at(-1)).toBe(true)
    expect(room()).toBe('44px')
  })

  it('is not given on a page with no header, or before the header watches', () => {
    expect(takeHeaderRoom()).toBe(false)
    header.remove()
    expect(takeHeaderRoom()).toBe(false)
  })
})
