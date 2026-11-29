// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lazyPart, preloadWhenIdle } from '@/system/lazyPart'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// A part kept out of the first load: drawn only once its code is here,
// loaded once however often it is asked for, and a failed load is tried
// again while the part is drawn, then on the next ask.
type Props = { word: string }
const Word: ComponentType<Props> = ({ word }) => createElement('b', null, word)

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})

/** A load the test settles by hand. */
function controlled() {
  const calls: { resolve: () => void; reject: () => void }[] = []
  const load = vi.fn(
    () =>
      new Promise<ComponentType<Props>>((resolve, reject) =>
        calls.push({
          resolve: () => resolve(Word),
          reject: () => reject(new Error('offline')),
        })
      )
  )
  return { load, calls }
}
const flush = () =>
  act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

describe('a lazy part', () => {
  it('draws nothing until its code is here, then the component', async () => {
    const { load, calls } = controlled()
    const part = lazyPart(load)
    act(() => root.render(createElement(part.Part, { word: 'tray' })))
    expect(host.textContent).toBe('')
    expect(part.status()).toBe('loading')
    calls[0]!.resolve()
    await flush()
    expect(host.textContent).toBe('tray')
    expect(part.status()).toBe('ready')
  })

  it('loads once for many preloads and many mounts', async () => {
    const { load, calls } = controlled()
    const part = lazyPart(load)
    part.preload()
    part.preload()
    act(() =>
      root.render(
        createElement('div', null, [
          createElement(part.Part, { key: 1, word: 'a' }),
          createElement(part.Part, { key: 2, word: 'b' }),
        ])
      )
    )
    expect(load).toHaveBeenCalledTimes(1)
    calls[0]!.resolve()
    await flush()
    part.preload()
    expect(load).toHaveBeenCalledTimes(1)
    expect(host.textContent).toBe('ab')
  })

  it('tries a failed load again while drawn, and the part recovers', async () => {
    const { load, calls } = controlled()
    const part = lazyPart(load, [500, 2000])
    act(() => root.render(createElement(part.Part, { word: 'toast' })))
    calls[0]!.reject()
    await flush()
    expect(part.status()).toBe('loading')
    act(() => vi.advanceTimersByTime(500))
    expect(load).toHaveBeenCalledTimes(2)
    calls[1]!.resolve()
    await flush()
    expect(host.textContent).toBe('toast')
  })

  it('after its last retry it is failed, and the next ask loads afresh', async () => {
    const { load, calls } = controlled()
    const part = lazyPart(load, [500])
    act(() => root.render(createElement(part.Part, { word: 'sheet' })))
    calls[0]!.reject()
    await flush()
    act(() => vi.advanceTimersByTime(500))
    calls[1]!.reject()
    await flush()
    expect(part.status()).toBe('failed')
    expect(host.textContent).toBe('')
    part.preload()
    expect(load).toHaveBeenCalledTimes(3)
    calls[2]!.resolve()
    await flush()
    expect(host.textContent).toBe('sheet')
  })

  it('a failure with no part drawn waits for the next ask', async () => {
    const { load, calls } = controlled()
    const part = lazyPart(load, [500])
    part.preload()
    calls[0]!.reject()
    await flush()
    expect(part.status()).toBe('failed')
    act(() => vi.advanceTimersByTime(5000))
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('cancels its idle preload when asked to', () => {
    const { load } = controlled()
    const part = lazyPart(load)
    const cancel = preloadWhenIdle(part)
    cancel()
    window.dispatchEvent(new Event('load'))
    act(() => vi.advanceTimersByTime(5000))
    expect(load).not.toHaveBeenCalled()
  })
})
