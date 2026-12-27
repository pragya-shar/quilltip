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
const release = (type = 'pointerup') =>
  button.dispatchEvent(new PointerEvent(type, { bubbles: true }))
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
    release()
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

describe('a press on the pushed header', () => {
  /** Down the page, the header hidden, as the editor has it while the
   * writer's own text keeps it drawn. */
  const drawnThoughHidden = () => {
    press(outside)
    scrollTo(400)
    header.setAttribute('data-hidden', '')
    expect(last()).toBe(false)
  }
  it('on a header only the text’s focus keeps drawn: shown in the same step', () => {
    drawnThoughHidden()
    press(button)
    expect(header.hasAttribute('data-hidden')).toBe(false)
    expect(last()).toBe(true)
    release()
    expect(last()).toBe(true)
  })

  it('holds it through a scroll of the page’s own, until the press ends', () => {
    drawnThoughHidden()
    press(button)
    scrollTo(800)
    expect(last()).toBe(true)
    release()
    scrollTo(1200)
    expect(last()).toBe(false)
  })

  it('that turns into the reader’s own scroll lets it go', () => {
    drawnThoughHidden()
    press(button)
    // The browser takes the touch for its scroll.
    release('pointercancel')
    scrollTo(800)
    expect(last()).toBe(false)
  })

  it('with no end of its own (a menu took it) lets go at the reader’s scroll', () => {
    drawnThoughHidden()
    press(button)
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 300 }))
    scrollTo(800)
    expect(last()).toBe(false)
  })

  it('elsewhere on the page shows nothing', () => {
    drawnThoughHidden()
    press(outside)
    expect(header.hasAttribute('data-hidden')).toBe(true)
    expect(last()).toBe(false)
  })
})
