// @vitest-environment happy-dom
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useOpenAt } from '@/components/pocket/openAt'
import { TIPS_TO_YOU } from '@/shell/pocket/tipsToYou'
import { sheetStack } from '@/shell/sheetStack'

// The balance opens at a heading only while that is what the person asked
// for last: not once they have acted, and not after a long wait.

let root: Root
let host: HTMLElement
const scrolled = vi.fn()

function Balance({ settled, tips }: { settled: boolean; tips: boolean }) {
  const own = useRef<HTMLDivElement>(null)
  useOpenAt(settled, own)
  return createElement(
    'div',
    { className: 'scroller', style: { overflowY: 'auto' } },
    createElement(
      'div',
      { ref: own },
      tips
        ? createElement('h4', { id: TIPS_TO_YOU, tabIndex: -1 }, 'Tips to you')
        : null
    )
  )
}
const draw = (settled: boolean, tips = true) =>
  act(() => root.render(createElement(Balance, { settled, tips })))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const ask = () =>
  act(
    () => void sheetStack.open('pocket', { at: TIPS_TO_YOU, since: Date.now() })
  )
const atTips = () => document.activeElement?.id === TIPS_TO_YOU

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  HTMLElement.prototype.scrollIntoView = scrolled
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  sheetStack.closeAll()
  vi.advanceTimersByTime(1_000)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  scrolled.mockReset()
  host.remove()
  window.location.hash = ''
})

it('goes there once the figures above it have settled, and once only', () => {
  ask()
  draw(false)
  pass(1_000)
  expect(atTips()).toBe(false)
  draw(true)
  pass(50)
  expect(atTips()).toBe(true)
  expect(scrolled).toHaveBeenCalledTimes(1)
  draw(false)
  draw(true)
  pass(50)
  expect(scrolled).toHaveBeenCalledTimes(1)
})

it.each(['pointerdown', 'touchstart', 'touchmove', 'keydown', 'wheel'])(
  'stays where the person is after a %s',
  (act) => {
    ask()
    draw(false)
    window.dispatchEvent(new Event(act))
    draw(true)
    pass(50)
    expect(atTips()).toBe(false)
    expect(scrolled).not.toHaveBeenCalled()
  }
)

it('stays where it opened when the figures take longer than four seconds', () => {
  ask()
  draw(false)
  pass(4_100)
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
})

it('counts the four seconds from the press, also when Balance came late', () => {
  ask()
  pass(4_100)
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
  expect(scrolled).not.toHaveBeenCalled()
})

it('stays where the person scrolled it, and only its own scroll counts', () => {
  const scroll = (target: EventTarget) =>
    target.dispatchEvent(new Event('scroll'))
  const beside = document.body.appendChild(document.createElement('div'))
  ask()
  draw(false)
  scroll(beside)
  // The page behind it: what scrolls this balance is nearer.
  scroll(document)
  // The sheet's clipped box, which scrolls by itself as the sheet slides in.
  host.style.overflowY = 'hidden'
  scroll(host)
  draw(true)
  pass(50)
  expect(atTips()).toBe(true)
  beside.remove()
  ;(document.activeElement as HTMLElement).blur()
  scrolled.mockReset()
  draw(false)
  ask()
  scroll(host.querySelector('.scroller')!)
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
  expect(scrolled).not.toHaveBeenCalled()
})

/** What a browser tells the balance when something in it gets its height. */
let grow = () => {}
const measured = () =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(changed: () => void) {
        grow = () => act(changed)
      }
      observe() {}
      disconnect() {
        grow = () => {}
      }
    }
  )

it('stays at the heading while what comes late above it pushes it down', () => {
  measured()
  ask()
  draw(true)
  pass(50)
  expect(scrolled).toHaveBeenCalledTimes(1)
  // The browser tells of that scroll a frame later: it is not the person's.
  host.querySelector('.scroller')!.dispatchEvent(new Event('scroll'))
  pass(500)
  grow()
  expect(scrolled).toHaveBeenCalledTimes(2)
  expect(atTips()).toBe(true)
  // Four seconds after the press it moves no more.
  pass(4_000)
  grow()
  expect(scrolled).toHaveBeenCalledTimes(2)
})

it.each(['pointerdown', 'touchmove', 'keydown', 'wheel', 'scroll'])(
  'follows no more once the person did a %s',
  (act) => {
    measured()
    ask()
    draw(true)
    pass(500)
    host.querySelector('.scroller')!.dispatchEvent(new Event(act))
    grow()
    expect(scrolled).toHaveBeenCalledTimes(1)
  }
)

it('follows no more once something else has the focus', () => {
  measured()
  ask()
  draw(true)
  pass(500)
  ;(document.activeElement as HTMLElement).blur()
  grow()
  expect(scrolled).toHaveBeenCalledTimes(1)
})

it('never goes to a heading outside its own balance', () => {
  const other = document.body.appendChild(document.createElement('h4'))
  other.id = TIPS_TO_YOU
  other.tabIndex = -1
  window.location.hash = `#${TIPS_TO_YOU}`
  draw(true, false)
  pass(50)
  expect(document.activeElement).not.toBe(other)
  expect(scrolled).not.toHaveBeenCalled()
  other.remove()
})

it('opens as ever with no such list, and when nobody asked', () => {
  ask()
  draw(true, false)
  pass(50)
  expect(scrolled).not.toHaveBeenCalled()
  act(() => sheetStack.closeAll())
  pass(1_000)
  draw(true)
  pass(50)
  expect(scrolled).not.toHaveBeenCalled()
})

it('goes there when asked again while it is open', () => {
  act(() => void sheetStack.open('pocket'))
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
  window.dispatchEvent(new Event('pointerdown'))
  ask()
  pass(50)
  expect(atTips()).toBe(true)
  expect(sheetStack.get().filter((entry) => entry.open)).toHaveLength(1)
})

it('follows the # of its own page', () => {
  window.location.hash = `#${TIPS_TO_YOU}`
  draw(true)
  pass(50)
  expect(atTips()).toBe(true)
})
