// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// The keyboard's watch starts at the first focus, from the screen's size
// then, and its code loads only then (system/components/ToastRegion.tsx).
// A toast placed before it loaded is placed again when it starts
// (system/toastRoom.ts). Sizes are an iPhone 18 Pro's on its side, in
// points: 874 wide, 402 tall, a 38 pt strip with the keyboard up.

type View = EventTarget & {
  width: number
  height: number
  scale: number
  offsetTop: number
}
let view: View
let root: Root | null = null

beforeEach(() => {
  vi.resetModules()
  view = Object.assign(new EventTarget(), {
    width: 874,
    height: 402,
    scale: 1,
    offsetTop: 0,
  })
  vi.stubGlobal('visualViewport', view)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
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
  // The toast's own code is not under test here.
  vi.doMock('@/system/components/Toast', () => ({ Toast: () => null }))
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.doUnmock('@/system/screenKeyboard')
})

async function mountRegion() {
  const { ToastRegion } = await import('@/system/components/ToastRegion')
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root?.render(createElement(ToastRegion)))
}

function field() {
  const input = document.createElement('input')
  input.type = 'text'
  input.getBoundingClientRect = () => ({ top: 0, bottom: 30 }) as DOMRect
  document.body.append(input)
  return input
}

/** A toast region 72 px tall at the foot of the 402 px screen, 12 px up. */
function toastRegion() {
  const region = document.createElement('div')
  region.style.bottom = '12px'
  region.style.top = '12px'
  Object.defineProperty(region, 'offsetHeight', { value: 72 })
  region.getBoundingClientRect = () => ({ top: 318 }) as DOMRect
  Object.defineProperty(document.documentElement, 'clientWidth', {
    value: 874,
    configurable: true,
  })
  Object.defineProperty(document.documentElement, 'clientHeight', {
    value: 402,
    configurable: true,
  })
  document.body.append(region)
  return region
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
  })

describe('the keyboard watch from the first focus to a toast', () => {
  it('makes a toast placed before the watch loaded wait once it starts', async () => {
    await mountRegion()
    const { watchToastRoom, toastRoom } = await import('@/system/toastRoom')
    const input = field()
    const region = toastRegion()
    input.focus()
    // The keyboard opens while the watch's code loads; the toast is placed
    // before it is here, and shows at the foot.
    view.height = 38
    const stop = watchToastRoom(region)
    expect(region.hasAttribute('data-waiting')).toBe(false)
    await settle()
    expect(region.hasAttribute('data-waiting')).toBe(true)
    expect(toastRoom.waiting()).toBe(true)
    stop()
  })

  it('shows the toast at the foot when the keyboard is not up', async () => {
    await mountRegion()
    const { watchToastRoom } = await import('@/system/toastRoom')
    const input = field()
    const region = toastRegion()
    input.focus()
    await settle()
    // The screen lost 102 pt, less than a keyboard: neither place fits the
    // field and the toast, and no room will come by waiting.
    view.height = 300
    const stop = watchToastRoom(region)
    await settle()
    expect(region.hasAttribute('data-waiting')).toBe(false)
    stop()
  })
})

describe('starting the watch', () => {
  let watchScreen: ReturnType<typeof vi.fn>
  let attempts: number

  function mockWatch(failFirst = false) {
    attempts = 0
    watchScreen = vi.fn()
    vi.doMock('@/system/screenKeyboard', () => {
      attempts += 1
      if (failFirst && attempts === 1) throw new Error('offline')
      return { watchScreen }
    })
  }

  it('starts at the first focus, from the screen size in points then', async () => {
    mockWatch()
    view.scale = 2
    view.width = 437
    view.height = 201
    await mountRegion()
    field().focus()
    view.height = 19
    await settle()
    expect(watchScreen).toHaveBeenCalledWith({ width: 874, height: 402 })
    field().focus()
    await settle()
    expect(watchScreen).toHaveBeenCalledTimes(1)
  })

  it('does not start before any focus', async () => {
    mockWatch()
    await mountRegion()
    await settle()
    expect(watchScreen).not.toHaveBeenCalled()
  })

  it('starts at once when a field has focus before the region mounts', async () => {
    mockWatch()
    field().focus()
    await mountRegion()
    await settle()
    expect(watchScreen).toHaveBeenCalledWith({ width: 874, height: 402 })
  })

  it('tries again at the next focus when its code failed to load', async () => {
    mockWatch(true)
    await mountRegion()
    field().focus()
    await settle()
    expect(watchScreen).not.toHaveBeenCalled()
    field().focus()
    await settle()
    expect(watchScreen).toHaveBeenCalledTimes(1)
  })

  it('does nothing when its code loads after the region left', async () => {
    mockWatch()
    await mountRegion()
    field().focus()
    act(() => root?.unmount())
    root = null
    await settle()
    expect(watchScreen).not.toHaveBeenCalled()
  })

  it('does not try again after the region left while its code failed to load', async () => {
    mockWatch(true)
    await mountRegion()
    field().focus()
    act(() => root?.unmount())
    root = null
    await settle()
    field().focus()
    await settle()
    expect(attempts).toBe(1)
  })
})

describe('a browser with no visual viewport', () => {
  it('takes focus with no error, and keeps the toasts at the foot', async () => {
    vi.stubGlobal('visualViewport', undefined)
    const errors: unknown[] = []
    const onError = (event: ErrorEvent) => errors.push(event.error)
    window.addEventListener('error', onError)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Focus before the region mounts, and after.
      field().focus()
      await mountRegion()
      field().focus()
      await settle()
      const { watchToastRoom, toastRoom } = await import('@/system/toastRoom')
      const stop = watchToastRoom(toastRegion())
      await settle()
      expect(toastRoom.waiting()).toBe(false)
      stop()
      expect(errors).toEqual([])
      expect(logged).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('error', onError)
      logged.mockRestore()
    }
  })
})
