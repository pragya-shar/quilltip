// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// A turn of the phone with the keyboard up and the field still focused
// starts the keyboard's watch again at the new width
// (system/screenKeyboard.ts); the toasts then read the gap at the foot of
// the screen (system/toastRoom.ts). Sizes are measured in the iOS Simulator
// (iPhone 18 Pro), in CSS px at scale 1: upright the layout is 402 by 714,
// 384 tall with the keyboard up; on its side it is 874 by 292, and with the
// keyboard up the visible area is -32 tall, 115 down.

type View = EventTarget & {
  width: number
  height: number
  scale: number
  offsetTop: number
}
let view: View
let layout = { width: 402, height: 714 }
let coarse = true
let root: Root | null = null

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  view = Object.assign(new EventTarget(), {
    width: 402,
    height: 714,
    scale: 1,
    offsetTop: 0,
  })
  layout = { width: 402, height: 714 }
  coarse = true
  vi.stubGlobal('visualViewport', view)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: coarse && query === '(pointer: coarse)',
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal('requestAnimationFrame', (run: () => void) =>
    setTimeout(run, 0)
  )
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => layout.width,
  })
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    get: () => layout.height,
  })
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The visible area resizes; nothing else reports it. */
function resize(width: number, height: number, offsetTop = 0) {
  Object.assign(view, { width, height, offsetTop })
  act(() => {
    view.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(20)
  })
}

/** A text field at `top`..`bottom` in client px, with focus. */
function field(top: number, bottom: number) {
  const input = document.createElement('textarea')
  input.getBoundingClientRect = () => ({ top, bottom }) as DOMRect
  document.body.append(input)
  input.focus()
}

/** The phone upright, a field with focus and the keyboard's watch
 * started, as the toast region does at the first focus. */
async function upright(top: number, bottom: number) {
  const keyboard = await import('@/system/screenKeyboard')
  field(top, bottom)
  keyboard.watchScreen({ width: 402, height: 714 })
}

/** The phone on its side, with the visible area `height` tall. */
function turn(height: number, offsetTop = 0) {
  layout = { width: 874, height: 292 }
  resize(874, height, offsetTop)
}

/** Raises a toast with an action (6 s) in a region 72 px tall, 12 px from
 * the foot and the top of the screen. */
async function raise() {
  const { showToast, toastStore } = await import('@/system/toast')
  const { Toast } = await import('@/system/components/Toast')
  const region = document.createElement('div')
  region.className = 'qt-toasts'
  region.style.bottom = '12px'
  region.style.top = '12px'
  Object.defineProperty(region, 'offsetHeight', { value: 72 })
  region.getBoundingClientRect = () =>
    ({ top: layout.height - 12 - 72 }) as DOMRect
  document.body.append(region)
  showToast({ title: 'Saved', action: { label: 'Undo', onAction() {} } })
  const [item] = toastStore.get()
  if (!item) throw new Error('no toast raised')
  root = createRoot(region)
  act(() => {
    root?.render(createElement(Toast, { item }))
    vi.advanceTimersByTime(20)
  })
  return {
    region,
    up: () => toastStore.get().length > 0,
    waiting: () => region.hasAttribute('data-waiting'),
  }
}

describe('a toast after a turn of the phone', () => {
  it('waits while the keyboard stays up through the turn, and shows after it closes', async () => {
    await upright(300, 340)
    resize(402, 384)
    // On its side with the keyboard up: a strip shorter than one toast.
    turn(-32, 115)
    const toast = await raise()
    expect(toast.waiting()).toBe(true)
    // Past its 6 s: it has not shown, so its time has not run.
    act(() => vi.advanceTimersByTime(7000))
    expect(toast.waiting()).toBe(true)
    expect(toast.up()).toBe(true)
    // The keyboard closes; only the visible area reports it.
    resize(874, 292)
    expect(toast.waiting()).toBe(false)
    act(() => vi.advanceTimersByTime(5900))
    expect(toast.up()).toBe(true)
    act(() => vi.advanceTimersByTime(200))
    expect(toast.up()).toBe(false)
  })

  it('does not wait after a turn with no keyboard', async () => {
    // A tall field covers both places on its side: neither fits, and no
    // keyboard will close to make room.
    await upright(60, 230)
    turn(292)
    const toast = await raise()
    expect(toast.waiting()).toBe(false)
    act(() => vi.advanceTimersByTime(6100))
    expect(toast.up()).toBe(false)
  })

  it('does not wait on a device with a fine pointer', async () => {
    coarse = false
    await upright(300, 340)
    resize(402, 384)
    turn(-32, 115)
    const toast = await raise()
    expect(toast.waiting()).toBe(false)
  })

  it('places again when only the visible area reports the keyboard closing', async () => {
    await upright(300, 340)
    const toast = await raise()
    // Upright, the keyboard up, a field near the foot: the foot is out of
    // view and the top covers the field.
    field(20, 60)
    resize(402, 384)
    expect(toast.waiting()).toBe(true)
    resize(402, 714)
    expect(toast.waiting()).toBe(false)
  })
})
