// @vitest-environment happy-dom
import { act, createElement, useImperativeHandle, type Ref } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const navigation = vi.hoisted(() => ({ pathname: '/tomas/a' }))
vi.mock('next/navigation', () => ({ usePathname: () => navigation.pathname }))

import { sheetStack } from '@/shell/sheetStack'
import { EARLY_PRESS_LIMIT_MS, useEarlyPress } from '@/hooks/read/useEarlyPress'

type Api = ReturnType<typeof useEarlyPress<string | null>>

function Probe({ api }: { api: Ref<Api> }) {
  const early = useEarlyPress<string | null>()
  useImperativeHandle(api, () => early, [early])
  return null
}

let root: Root
let current: { current: Api | null }
const early = () => current.current!

function mount() {
  current = { current: null }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(createElement(Probe, { api: current })))
}
const rerender = () =>
  act(() => root.render(createElement(Probe, { api: current })))

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  navigation.pathname = '/tomas/a'
  mount()
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe('a tip pressed before the money layer is ready', () => {
  it('is dropped after 3 s, and the bar then says nothing was sent', () => {
    act(() => void early().record(null, 100, 'u|s'))
    expect(early().pending).toBe(true)
    act(() => vi.advanceTimersByTime(EARLY_PRESS_LIMIT_MS - 1))
    expect(early().pending).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(early().pending).toBe(false)
    expect(early().missed).toBe(true)
    expect(early().take('u|s')).toBeNull()
  })

  it('is handed over once: a second take finds nothing', () => {
    act(() => void early().record('line', 100, 'u|s'))
    let first: ReturnType<Api['take']> = null
    act(() => {
      first = early().take('u|s')
    })
    expect(first).toMatchObject({ line: 'line', cents: 100 })
    expect(early().pending).toBe(false)
    expect(early().take('u|s')).toBeNull()
    // Nothing fires later for a press already handed over.
    act(() => vi.advanceTimersByTime(EARLY_PRESS_LIMIT_MS * 2))
    expect(early().missed).toBe(false)
  })

  it('is recorded once: a second press while one waits is not', () => {
    let second = true
    act(() => void early().record('first', 100, 'u|s'))
    act(() => {
      second = early().record('second', 500, 'u|s')
    })
    expect(second).toBe(false)
    expect(early().take('u|s')).toMatchObject({ line: 'first', cents: 100 })
  })

  it('is dropped on a path change, compared with the previous path', () => {
    navigation.pathname = '/tomas/b'
    rerender()
    act(() => void early().record(null, 100, 'u|s'))
    // Back to the first path: a change from the previous one.
    navigation.pathname = '/tomas/a'
    rerender()
    expect(early().pending).toBe(false)
    expect(early().missed).toBe(false)
    expect(early().take('u|s')).toBeNull()
  })

  it('is dropped when the page is hidden or left', () => {
    act(() => void early().record(null, 100, 'u|s'))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(early().pending).toBe(false)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })
    act(() => void early().record(null, 100, 'u|s'))
    act(() => void window.dispatchEvent(new Event('pagehide')))
    expect(early().pending).toBe(false)
  })

  it('is dropped when a sheet opens over the bar', () => {
    act(() => void early().record(null, 100, 'u|s'))
    act(() => sheetStack.open('pocket'))
    expect(early().pending).toBe(false)
    act(() => sheetStack.closeAll())
  })

  it('is handed over only in the session it was made in', () => {
    act(() => void early().record(null, 100, 'u|s1'))
    let taken: ReturnType<Api['take']> = null
    act(() => {
      taken = early().take('u|s2')
    })
    expect(taken).toBeNull()
    expect(early().pending).toBe(false)
    expect(early().missed).toBe(true)
  })

  it('records a miss for a press taken but not sent', () => {
    act(() => void early().record(null, 100, 'u|s'))
    act(() => {
      early().take('u|s')
      early().miss()
    })
    expect(early().missed).toBe(true)
    act(() => void early().record(null, 100, 'u|s'))
    expect(early().missed).toBe(false)
  })
})
