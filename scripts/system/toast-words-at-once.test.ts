// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// A toast's words never wait for its code (system/components/ToastRegion):
// plain in the live region after 300 ms, or at once when the code failed,
// then drawn in full outside the live region when the code lands, so the
// words are announced once. The toast's own code is held here by a gate.
let gate: { open: () => void; fail: () => void }
/** The toast's code, held by a gate the test opens or fails; registered
 * afresh for each test, after the module reset. */
function mockToastCode() {
  vi.doMock('@/system/components/Toast', async () => {
    await new Promise<void>((open, fail) => {
      gate = { open, fail: () => fail(new Error('offline')) }
    })
    return {
      Toast: ({ item }: { item: { title: string } }) =>
        createElement('div', { className: 'drawn' }, item.title),
    }
  })
}

let root: Root
let host: HTMLDivElement
let mod: {
  ToastRegion: () => unknown
  PLAIN_AFTER_MS: number
}
let toast: typeof import('@/system/toast')

beforeEach(async () => {
  vi.resetModules()
  mockToastCode()
  vi.useFakeTimers()
  toast = await import('@/system/toast')
  mod = (await import('@/system/components/ToastRegion')) as never
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(createElement(mod.ToastRegion as never)))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})

const live = () =>
  [...document.querySelectorAll('[aria-live]')]
    .map((n) => n.textContent)
    .join('|')
const settled = () =>
  document.querySelector('[data-settled]')?.textContent ?? ''
const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })

describe("a toast's words", () => {
  it('show as plain text in the live region 300 ms after it is raised', async () => {
    act(() => {
      toast.showToast({ tone: 'done', title: 'Sent $1' })
    })
    act(() => vi.advanceTimersByTime(mod.PLAIN_AFTER_MS - 1))
    expect(live()).not.toContain('Sent $1')
    act(() => vi.advanceTimersByTime(1))
    expect(live()).toContain('Sent $1')
    expect(document.querySelector('[data-plain]')?.textContent).toBe('Sent $1')
  })

  it('are drawn in full once the code lands, outside the live region: announced once', async () => {
    act(() => {
      toast.showToast({ tone: 'done', title: 'Sent $1' })
    })
    act(() => vi.advanceTimersByTime(mod.PLAIN_AFTER_MS))
    expect(live()).toContain('Sent $1')
    gate.open()
    await flush()
    // The words leave the live region; the drawn toast is not live.
    expect(live()).not.toContain('Sent $1')
    expect(settled()).toBe('Sent $1')
    expect(
      document.querySelector('[data-settled]')?.hasAttribute('aria-live')
    ).toBe(false)
  })

  it('a toast raised once the code is here is drawn in its live region, as before', async () => {
    // The page idles after load: the code is asked for, and arrives.
    act(() => vi.advanceTimersByTime(2000))
    await flush()
    gate.open()
    await flush()
    act(() => {
      toast.showToast({
        tone: 'failure',
        title: 'That tip did not go through.',
      })
    })
    await flush()
    expect(document.querySelector('[role="alert"] .drawn')?.textContent).toBe(
      'That tip did not go through.'
    )
    expect(settled()).toBe('')
  })

  it('a toast already mounted when its code fails shows its words, and leaves after the usual time', async () => {
    act(() => {
      toast.showToast({
        tone: 'failure',
        title: 'That tip did not go through.',
      })
    })
    // The code fails before 300 ms have passed: the words show at once, in
    // the urgent region.
    await flush()
    gate.fail()
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'That tip did not go through.'
    )
    // Gone after the usual time.
    act(() => vi.advanceTimersByTime(toast.toastDuration({ title: 'x' })))
    expect(live()).not.toContain('That tip did not go through.')
  })
})
