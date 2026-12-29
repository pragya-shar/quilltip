// @vitest-environment happy-dom
/**
 * Write's double-tap guard (`hooks/write/useSettlingPresses`): the second
 * tap of a double tap never presses what the first one's result put in its
 * place, and a tap aimed at that result works as soon as the writer can
 * make it, even right after a slow answer.
 */
import { act, createElement, useLayoutEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AFTER_PRESS_MS,
  REACT_MS,
  SETTLE_MS,
  holdAfterChange,
  useSettlingPresses,
} from '@/hooks/write/useSettlingPresses'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe('holdAfterChange', () => {
  it('holds nothing after a change with no press before it', () => {
    expect(holdAfterChange(5_000, 5_000 - AFTER_PRESS_MS - 1)).toBeNull()
  })

  it('holds until a double tap is over, counted from the press', () => {
    expect(holdAfterChange(1_050, 1_000)).toBe(1_000 + SETTLE_MS)
  })

  it('after a slow change, holds only a tap that was already on its way', () => {
    expect(holdAfterChange(1_800, 1_000)).toBe(1_800 + REACT_MS)
  })
})

/** The page's clock, as the guard reads it. */
let clock = 0
let root: Root
let host: HTMLDivElement
let pressed = 0

function Sheet({ step }: { step: string }) {
  const ref = useSettlingPresses<HTMLDivElement>(step)
  return createElement(
    'div',
    { ref },
    createElement('button', { onClick: () => (pressed += 1) }, step)
  )
}

const show = (step: string) =>
  act(() => root.render(createElement(Sheet, { step })))

/** A finger's press at `at`: down and up on the button, no click. */
function press(at: number) {
  clock = at
  const button = host.querySelector('button')!
  button.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  button.dispatchEvent(new Event('pointerup', { bubbles: true }))
}

/** A pointer click on the button made at `at` (a click count: a pointer's).
 * A busy page handles it later, at `handled`. */
function tap(at: number, handled = at, timeStamp = at) {
  clock = handled
  for (const type of ['pointerup', 'click']) {
    const event = new MouseEvent(type, { bubbles: true, detail: 1 })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    host.querySelector('button')!.dispatchEvent(event)
  }
}

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  pressed = 0
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('useSettlingPresses', () => {
  it('judges a tap by the time it was made, not the time a busy page handles it', async () => {
    clock = 5_000
    await show('Publish')
    press(5_000)
    clock = 5_050
    await show('Turn on tips')
    const end = 5_000 + SETTLE_MS
    tap(5_200, end + 700)
    tap(end - 1, end + 1)
    expect(pressed).toBe(0)
    tap(end, end + 700)
    expect(pressed).toBe(1)
    // No time of its own, or one that is still to come: the clock decides.
    tap(5_200, end - 1, 0)
    tap(5_200, end - 1, end + 9_999)
    expect(pressed).toBe(1)
    tap(5_200, end, 0)
    expect(pressed).toBe(2)
  })

  it('a tap aimed at what a slow publish brought works at once', async () => {
    clock = 10_000
    await show('Publish')
    press(10_000)
    // The account answers 800 ms on.
    clock = 10_800
    await show('Turn on tips')
    tap(10_800 + REACT_MS + 50)
    expect(pressed).toBe(1)
  })

  it('a tap that was on its way before the change showed does nothing', async () => {
    clock = 20_000
    await show('Publish')
    press(20_000)
    clock = 20_800
    await show('Turn on tips')
    tap(20_800 + REACT_MS - 50)
    expect(pressed).toBe(0)
  })

  it("a double tap's second tap does nothing after a quick change; a later tap works", async () => {
    clock = 30_000
    await show('Publish')
    press(30_000)
    clock = 30_050
    await show('Turn on tips')
    tap(30_000 + SETTLE_MS - 50)
    expect(pressed).toBe(0)
    tap(30_000 + SETTLE_MS + 50)
    expect(pressed).toBe(1)
  })

  it('a change with no press before it holds nothing', async () => {
    clock = 40_000
    await show('Publish')
    press(40_000)
    clock = 40_000 + AFTER_PRESS_MS + 500
    await show('Turn on tips')
    tap(clock + 10)
    expect(pressed).toBe(1)
  })

  it('a keyboard click passes while pointer clicks are held', async () => {
    clock = 50_000
    await show('Publish')
    press(50_000)
    clock = 50_050
    await show('Turn on tips')
    clock = 50_100
    host
      .querySelector('button')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
    host
      .querySelector('button')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    expect(pressed).toBe(1)
  })
})

/** Taps the sheet's button from a layout effect of the sheet's parent: in
 * the commit that puts the sheet in the page, after the sheet's own layout
 * effects and before any effect that runs later. No press can be earlier. */
function TapAtOnce({ at, children }: { at: number; children?: ReactNode }) {
  useLayoutEffect(() => {
    tap(at)
  }, [at])
  return children
}

describe('the first frame of a sheet', () => {
  it('holds a tap made as the sheet is put in the page, before any later effect', async () => {
    // The press that opens the sheet, on the page.
    clock = 900_000
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new Event('pointerup', { bubbles: true }))
    clock = 900_020
    await act(() =>
      root.render(
        createElement(
          TapAtOnce,
          { at: 900_020 },
          createElement(Sheet, { step: 'Turn on tips' })
        )
      )
    )
    expect(pressed).toBe(0)
    tap(900_000 + SETTLE_MS - 1)
    expect(pressed).toBe(0)
    tap(900_000 + SETTLE_MS)
    expect(pressed).toBe(1)
  })
})
