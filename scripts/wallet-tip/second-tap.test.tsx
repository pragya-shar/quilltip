// @vitest-environment happy-dom
/**
 * The second tap of the one that opened the wallet list from the tip bar
 * (`components/read/sheets/secondTap.ts`): for a second after that press, a
 * pointer's press that lies on the bar's button does nothing in the sheet. The
 * edge of that second, and every press it lets through. The list's own shorter
 * hold (`useFreshAction`) is not part of this.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNoSecondTap } from '@/components/read/sheets/secondTap'
import { SELF_CLOSE_HOLD_MS, resetPresses } from '@/system/pressGuard'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let clock = 0
let root: Root
let host: HTMLDivElement
let opened = 0

/** The sheet, over the bar's button. */
function Sheet() {
  const noSecondTap = useNoSecondTap('[data-bar]')
  return createElement(
    'div',
    { onClickCapture: noSecondTap },
    createElement('button', { type: 'button', onClick: () => opened++ })
  )
}

const row = () => host.querySelector('button')!

/** A finger on `target`, at `x`, at `at` on the page's clock. */
function press(target: Element, at: number, x = 50) {
  clock = at
  const finger = {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: 20,
    pointerId: 1,
    pointerType: 'touch',
  }
  act(() => {
    target.dispatchEvent(new PointerEvent('pointerdown', finger))
    target.dispatchEvent(new PointerEvent('pointerup', finger))
    target.dispatchEvent(new PointerEvent('click', { ...finger, detail: 1 }))
  })
}

beforeEach(() => {
  clock = 1_000
  opened = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  resetPresses()
  const bar = document.createElement('button')
  bar.setAttribute('data-bar', '')
  bar.getBoundingClientRect = () => new DOMRect(0, 0, 100, 44)
  host = document.createElement('div')
  document.body.append(bar, host)
  root = createRoot(host)
  // The press that opens the sheet, and the sheet 300 ms after it.
  press(bar, 5_000)
  clock = 5_300
  act(() => root.render(createElement(Sheet)))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

for (const after of [301, 500, 800, SELF_CLOSE_HOLD_MS - 1])
  it(`a tap where the bar's button is, ${after} ms after the first, does nothing`, () => {
    press(row(), 5_000 + after)
    expect(opened).toBe(0)
  })

it('from the end of the second on it counts, also where the sheet came late', () => {
  press(row(), 5_000 + SELF_CLOSE_HOLD_MS)
  expect(opened).toBe(1)
})

it('a tap that did nothing starts no second of its own', () => {
  press(row(), 5_900)
  press(row(), 6_000)
  expect(opened).toBe(1)
})

it('a tap beside the button counts at once', () => {
  press(row(), 5_301, 101)
  expect(opened).toBe(1)
})

it('a click with no pointer, of a key or an assistive tool, counts at once', () => {
  clock = 5_301
  act(() => row().click())
  expect(opened).toBe(1)
})
