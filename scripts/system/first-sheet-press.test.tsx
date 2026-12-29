// @vitest-environment happy-dom
/**
 * The first sheet of a page load knows the press that opened it. The sheets'
 * double-tap guards (`hooks/addMoney/useSettlingPresses`,
 * `hooks/write/useSettlingPresses`) hold the second tap of a double tap that
 * lands on what the first one opened. Their code can arrive with that first
 * sheet, after the press that opened it, so the time of the press is the
 * shell's to note, from the first page on (`system/pressGuard`).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type Guard = Pick<
  typeof import('@/hooks/addMoney/useSettlingPresses'),
  'useSettlingPresses' | 'SETTLE_MS'
>

/** The page's clock, as the guards read it. */
let clock = 0
let root: Root
let host: HTMLDivElement
let pressed = 0

/** A page load: the shell is there, the sheets' code is not. */
async function pageLoad() {
  vi.resetModules()
  await import('@/system/pressGuard')
}

/** A sheet body with one button, drawn at `at`. */
function draw(guard: Guard, at: number) {
  clock = at
  function Body() {
    const ref = guard.useSettlingPresses<HTMLDivElement>('review')
    return createElement(
      'div',
      { ref },
      createElement('button', { onClick: () => (pressed += 1) }, 'Turn off')
    )
  }
  return act(() => root.render(createElement(Body)))
}

const send = (target: EventTarget, type: string, at: number, detail = 0) => {
  const event = new MouseEvent(type, { bubbles: true, detail })
  Object.defineProperty(event, 'timeStamp', { value: at })
  target.dispatchEvent(event)
}

/** A finger's tap at `at` on the control that opens the sheet. */
function tapOpener(at: number) {
  clock = at
  send(document.body, 'pointerdown', at)
  send(document.body, 'pointerup', at)
}

/** A finger's tap on the sheet's button at `at`. */
function tapButton(at: number) {
  clock = at
  const button = host.querySelector('button')!
  send(button, 'pointerdown', at)
  send(button, 'pointerup', at)
  send(button, 'click', at, 1)
}

/** Enter on the sheet's button at `at`: a click with no pointer. */
function keyOnButton(at: number) {
  clock = at
  const button = host.querySelector('button')!
  button.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
  )
  send(button, 'click', at)
}

beforeEach(() => {
  pressed = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe.each([
  ['the money and passkey sheets', '@/hooks/addMoney/useSettlingPresses'],
  ['the write sheets', '@/hooks/write/useSettlingPresses'],
] as const)('%s, the first sheet of a page load', (_name, path) => {
  const sheetCode = (): Promise<Guard> => import(path)

  it('the second tap of a double tap, 150 ms after the sheet drew, does nothing; a tap after the hold is taken', async () => {
    await pageLoad()
    tapOpener(10_000)
    // The sheet's code arrives after the press that opened it.
    const guard = await sheetCode()
    await draw(guard, 10_100)
    tapButton(10_250)
    expect(pressed).toBe(0)
    tapButton(10_100 + guard.SETTLE_MS + 1)
    expect(pressed).toBe(1)
  })

  it('a key press on its button is taken at once', async () => {
    await pageLoad()
    tapOpener(20_000)
    const guard = await sheetCode()
    await draw(guard, 20_100)
    keyOnButton(20_150)
    expect(pressed).toBe(1)
  })

  it('opened with no press before it (a minute after the last one), it holds nothing', async () => {
    await pageLoad()
    tapOpener(30_000)
    const guard = await sheetCode()
    await draw(guard, 90_000)
    tapButton(90_050)
    expect(pressed).toBe(1)
  })

  it('a sheet opened later in the same page load holds the second tap too', async () => {
    await pageLoad()
    const guard = await sheetCode()
    await draw(guard, 40_000)
    await act(() => root.render(null))
    tapOpener(50_000)
    await draw(guard, 50_100)
    tapButton(50_250)
    expect(pressed).toBe(0)
  })
})

describe.each([
  ['the money and passkey sheets', '@/hooks/addMoney/useSettlingPresses'],
  ['the write sheets', '@/hooks/write/useSettlingPresses'],
] as const)(
  '%s, on a page that is busy after the finger went down',
  (_name, path) => {
    /**
     * The finger goes down at `at` and the page takes that at once. The page
     * is then busy for 1.3 s: the finger went up 120 ms after it went down
     * and tapped again at 270 ms, and the page takes all of that only now.
     * The first tap opens the sheet; the second lands on its button.
     */
    async function busyDoubleTap(at: number) {
      await pageLoad()
      const guard: Guard = await import(path)
      // The sheets' code is there already: a sheet was open before.
      await draw(guard, at - 60_000)
      await act(() => root.render(null))
      clock = at
      send(document.body, 'pointerdown', at)
      clock = at + 1300
      send(document.body, 'pointerup', at + 120)
      await draw(guard, at + 1310)
      const button = host.querySelector('button')!
      clock = at + 1320
      send(button, 'pointerdown', at + 270)
      send(button, 'pointerup', at + 290)
      send(button, 'click', at + 290, 1)
      return guard
    }

    it('the second tap, made while the page was busy, does nothing: the hold counts from when the page took the first', async () => {
      await busyDoubleTap(100_000)
      expect(pressed).toBe(0)
    })

    it('a deliberate press made after that hold is taken', async () => {
      const guard = await busyDoubleTap(200_000)
      tapButton(200_000 + 1310 + guard.SETTLE_MS + 1)
      expect(pressed).toBe(1)
    })
  }
)
