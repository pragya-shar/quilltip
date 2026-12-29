// @vitest-environment happy-dom
// "Say thanks" on two buttons for one tip, the row's and its receipt's
// (components/pocket/ThankAction.tsx): one write, one state.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThankAction, TOLD_MS } from '@/components/pocket/ThankAction'
import { LATE_MS, STILL_SAVING } from '@/lib/convex/useSharedWrite'
import { dismissToast, toastStore } from '@/system/toast'
import { fakePayments } from '@/lib/payments/fake'
import { paymentsStore } from '@/lib/payments/store'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'

const toasts = vi.hoisted(() => vi.fn())
vi.mock('@/system/toast', async (original) => {
  const real = await original<typeof import('@/system/toast')>()
  return { ...real, showToast: toasts.mockImplementation(real.showToast) }
})
vi.mock('convex/react', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const item = fakePayments('ready').writerActivity.items.find(
  (tip) => tip.status === 'on-chain'
)!
const said: string[] = []
let answer!: (refusal?: unknown) => void
const source = {
  ...unwiredSource,
  useSayThanks: () => (id: string) => {
    said.push(id)
    return new Promise((resolve, reject) => {
      answer = (refusal) =>
        refusal ? reject(refusal) : resolve({ thankedAt: 1 })
    })
  },
}

let host: HTMLElement
let root: Root
let thanked = false
const draw = () =>
  act(() =>
    root.render(
      h(
        PocketSourceContext.Provider,
        { value: source },
        [false, true].map((block) =>
          h(
            'div',
            { key: String(block) },
            h(ThankAction, {
              item,
              block,
              thanks: { thanked, writerName: null },
            })
          )
        )
      )
    )
  )
const buttons = () => [...host.querySelectorAll('button')]
const words = () =>
  [...host.children].map((each) => each.firstElementChild!.textContent)
const status = () =>
  [...host.querySelectorAll('[aria-live]')].map((each) => each.textContent)
const tap = (index: number) => act(async () => buttons()[index]!.click())

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  for (const { id } of toastStore.get()) dismissToast(id)
  toasts.mockClear()
  said.length = 0
  thanked = false
  paymentsStore.set({ auth: 'signed-in', session: 'writer1|s1' })
  host = document.createElement('div')
  root = createRoot(host)
  draw()
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('one press shows on both, and neither can be pressed again', async () => {
  await tap(0)
  expect(words()).toEqual(['Thanked', 'Thanked'])
  await tap(0)
  await tap(1)
  expect(said).toEqual([item.id])
  expect(buttons().map((each) => each.getAttribute('aria-disabled'))).toEqual([
    'true',
    'true',
  ])
  thanked = true
  draw()
  await act(async () => answer())
  expect(words()).toEqual(['Thanked', 'Thanked'])
  // The pressed one stays a button, so focus is not lost; the other is done.
  expect(buttons()).toHaveLength(1)
  await tap(0)
  expect(said).toEqual([item.id])
})

it('the word is spoken once, and is then on the button only', async () => {
  await tap(1)
  expect(status()).toEqual(['', 'Thanked'])
  act(() => vi.advanceTimersByTime(TOLD_MS))
  expect(status()).toEqual(['', ''])
  expect(words()).toEqual(['Thanked', 'Thanked'])
  // Refused after that, and pressed again: it is told again.
  await act(async () => answer({ data: { code: 'THANKS_NOT_COUNTED' } }))
  await tap(1)
  expect(status()).toEqual(['', 'Thanked'])
})

it('a refusal gives both back and says why', async () => {
  await tap(1)
  await act(async () => answer({ data: { code: 'THANKS_NOT_COUNTED' } }))
  expect(words()).toEqual(['Say thanks', 'Say thanks'])
  expect(status()).toEqual(['', ''])
  expect(toasts).toHaveBeenCalledWith({
    tone: 'failure',
    title: 'This tip did not go through, so it cannot be thanked.',
  })
})

it('no answer undoes nothing: one toast says so for both, and the answer none', async () => {
  await tap(0)
  act(() => vi.advanceTimersByTime(LATE_MS))
  expect(words()).toEqual(['Thanked', 'Thanked'])
  expect(toasts.mock.calls).toEqual([[{ title: STILL_SAVING }]])
  thanked = true
  draw()
  await act(async () => answer())
  expect(words()).toEqual(['Thanked', 'Thanked'])
  expect(toasts).toHaveBeenCalledTimes(1)
})

it('after the answer, only what the server says counts', async () => {
  await tap(0)
  await act(async () => answer())
  expect(words()).toEqual(['Say thanks', 'Say thanks'])
})

it('a refusal that came while signed out leaves the thanks to be said again', async () => {
  await tap(0)
  act(() => paymentsStore.set({ auth: 'signed-out', session: null }))
  await act(async () => answer({ data: { code: 'NOT_SIGNED_IN' } }))
  act(() => paymentsStore.set({ auth: 'signed-in', session: 'writer1|s2' }))
  expect(words()).toEqual(['Say thanks', 'Say thanks'])
  expect(status()).toEqual(['', ''])
  expect(toasts).not.toHaveBeenCalled()
  await tap(0)
  expect(said).toEqual([item.id, item.id])
  await act(async () => answer())
})

it('offline, nothing is sent and the writer is told at once', async () => {
  vi.stubGlobal('navigator', { onLine: false })
  await tap(0)
  expect(said).toEqual([])
  expect(words()).toEqual(['Say thanks', 'Say thanks'])
  expect(toasts).toHaveBeenCalledWith({
    tone: 'failure',
    title: 'Your thanks did not go. Try again.',
  })
})

it('another account sees nothing of it', async () => {
  await tap(0)
  act(() => paymentsStore.set({ session: 'writer2|s1' }))
  expect(words()).toEqual(['Say thanks', 'Say thanks'])
  expect(status()).toEqual(['', ''])
  await act(async () => answer({ data: { code: 'NOT_SIGNED_IN' } }))
  expect(toasts).not.toHaveBeenCalled()
})
