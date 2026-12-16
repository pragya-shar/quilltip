// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The watch starts at the first focus, from the screen's size then, and its
// code may load after the keyboard opened (system/components/ToastRegion.tsx).
// Sizes are an iPhone 18 Pro's, in points at scale 1: upright 402 wide,
// on its side 874 wide.

type View = EventTarget & { width: number; height: number; scale: number }
let view: View

function setView(width: number, height: number) {
  view.width = width
  view.height = height
}

/** The layout's width: the visible area's, unless the page is
 * pinch-zoomed. */
let layoutWidth: number | null = null

async function fresh() {
  vi.resetModules()
  return import('@/system/screenKeyboard')
}

beforeEach(() => {
  view = Object.assign(new EventTarget(), { width: 402, height: 714, scale: 1 })
  vi.stubGlobal('visualViewport', view)
  layoutWidth = null
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => layoutWidth ?? view.width,
  })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the screen watch, started at the first focus', () => {
  it('sees no keyboard while no field has had focus', async () => {
    const { keyboardUp } = await fresh()
    setView(402, 384)
    expect(keyboardUp()).toBe(false)
  })

  it('sees a keyboard that opened before its code loaded', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    setView(402, 484)
    watchScreen({ width: 402, height: 714 })
    expect(keyboardUp()).toBe(true)
  })

  it('sees a keyboard that opens after it started, and that it closed', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    watchScreen({ width: 402, height: 714 })
    // Its first reading may have had a keyboard up: not known.
    expect(keyboardUp()).toBe(null)
    setView(402, 384)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(true)
    setView(402, 714)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).not.toBe(true)
  })

  it('knows the keyboard is down once the screen was taller by one at this width', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    setView(402, 384)
    watchScreen({ width: 402, height: 384 })
    expect(keyboardUp()).toBe(null)
    // Taller by 160 pt: not yet a keyboard's height.
    setView(402, 544)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(null)
    setView(402, 714)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(false)
  })

  it('does not read a turn of the phone before its code loaded as a keyboard', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    setView(874, 402)
    watchScreen({ width: 402, height: 714 })
    expect(keyboardUp()).not.toBe(true)
  })

  it('starts again with the keyboard down when the phone turns with it up', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    watchScreen({ width: 402, height: 714 })
    setView(402, 384)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(true)
    setView(874, 110)
    view.dispatchEvent(new Event('resize'))
    // Not read as up, and not known to be down (system/toastRoom.ts).
    expect(keyboardUp()).toBe(null)
    // It closes and opens again on its side: seen.
    setView(874, 402)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(false)
    setView(874, 110)
    expect(keyboardUp()).toBe(true)
  })

  it('reads the width in points: zoom is not a turn', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    watchScreen({ width: 402, height: 714 })
    // 200 percent with the keyboard up: 201 by 242 CSS px is 402 by 484 pt.
    view.scale = 2
    setView(201, 242)
    expect(keyboardUp()).toBe(true)
  })

  it('keeps its reading through a pinch zoom and its spring back (measured samples)', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    watchScreen({ width: 402, height: 714 })
    setView(402, 384)
    expect(keyboardUp()).toBe(true)
    // Pinching with the keyboard up: 339.6 by 324.4 CSS px at the scale of
    // the frame before, 1.1429, is 388 by 371 pt.
    layoutWidth = 402
    view.scale = 1.1429
    setView(339.609375, 324.40625)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(true)
    // Zoomed out past the page, it springs back: wider than the layout.
    view.scale = 1
    setView(414.3125, 428.21875)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(true)
    // The pinch ends; the keyboard is still up.
    layoutWidth = null
    view.scale = 1
    setView(402, 384)
    view.dispatchEvent(new Event('resize'))
    expect(keyboardUp()).toBe(true)
  })

  it('tells those who wait for it when it starts, once', async () => {
    const { watchScreen, whenWatching } = await fresh()
    const started = vi.fn()
    const gone = vi.fn()
    whenWatching(started)
    whenWatching(gone)()
    watchScreen({ width: 402, height: 714 })
    watchScreen({ width: 402, height: 714 })
    expect(started).toHaveBeenCalledTimes(1)
    expect(gone).not.toHaveBeenCalled()
  })

  it('starts once: a later focus does not move the tallest', async () => {
    const { keyboardUp, watchScreen } = await fresh()
    watchScreen({ width: 402, height: 714 })
    setView(402, 484)
    watchScreen({ width: 402, height: 484 })
    expect(keyboardUp()).toBe(true)
  })

  it('sees no keyboard on a device with a fine pointer', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const { keyboardUp, watchScreen } = await fresh()
    setView(402, 384)
    watchScreen({ width: 402, height: 714 })
    expect(keyboardUp()).toBe(false)
  })
})
