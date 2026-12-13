// @vitest-environment happy-dom
import { act, createElement } from 'react'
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
  useOpenAt(settled)
  return tips
    ? createElement('h4', { id: TIPS_TO_YOU, tabIndex: -1 }, 'Tips to you')
    : null
}
const draw = (settled: boolean, tips = true) =>
  act(() => root.render(createElement(Balance, { settled, tips })))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const ask = () => act(() => void sheetStack.open('pocket', { at: TIPS_TO_YOU }))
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

it.each(['pointerdown', 'keydown', 'wheel'])(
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
