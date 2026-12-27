// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { watchHeader } from '@/shell/headerOnScroll'

// Focus that leaves the pushed header for a press on the header itself
// keeps it shown (in Safari a tap on a link takes no focus, so focus leaves
// as the finger lands). A key clears that; a press elsewhere is as before.

let y = 0
let stop: () => void = () => {}
let shown: boolean[] = []
let header: HTMLElement
let link: HTMLElement
let button: HTMLElement
let outside: HTMLElement

beforeEach(() => {
  y = 0
  shown = []
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    get: () => 5000,
  })
  document.body.innerHTML = `
    <header data-t><a href="/back">Close</a><button>Publish</button></header>
    <p>Words</p>`
  header = document.querySelector('[data-t]')!
  link = header.querySelector('a')!
  button = header.querySelector('button')!
  outside = document.querySelector('p')!
  stop = watchHeader(header, {
    shown: (on) => shown.push(on),
    titled: () => {},
  })
})

afterEach(() => stop())

const scrollTo = (to: number) => {
  y = to
  window.dispatchEvent(new Event('scroll'))
}
const press = (target: Element) =>
  target.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, composed: true })
  )
const focusIn = () =>
  button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
const focusOut = () =>
  button.dispatchEvent(
    new FocusEvent('focusout', { bubbles: true, relatedTarget: null })
  )
const last = () => shown.at(-1)

/** Down the page, the header hidden; then focus comes back to Publish. */
function hiddenThenFocused() {
  press(outside)
  scrollTo(400)
  expect(last()).toBe(false)
  focusIn()
  expect(last()).toBe(true)
}

describe('focus leaving the pushed header', () => {
  it('for a press that began in the header: the header stays shown', () => {
    hiddenThenFocused()
    press(link)
    focusOut()
    expect(last()).toBe(true)
    // The next scroll decides again.
    scrollTo(800)
    expect(last()).toBe(false)
  })

  it('after a key, as before: the scroll decides', () => {
    hiddenThenFocused()
    press(link)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    focusOut()
    expect(last()).toBe(false)
  })

  it('for a press that began outside it, as before: the scroll decides', () => {
    hiddenThenFocused()
    press(outside)
    focusOut()
    expect(last()).toBe(false)
  })
})
