// @vitest-environment happy-dom
// "Say thanks" on two buttons for one tip, the row's and its receipt's
// (components/pocket/ThankAction.tsx): one write, one state.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThankAction } from '@/components/pocket/ThankAction'
import { LATE_MS, NOT_SAVED_YET } from '@/lib/convex/useSharedWrite'
import { fakePayments } from '@/lib/payments/fake'
import { paymentsStore } from '@/lib/payments/store'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'

const toasts = vi.hoisted(() => vi.fn())
vi.mock('@/system/toast', () => ({ showToast: toasts }))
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

it('no answer undoes nothing and is said, until the answer', async () => {
  await tap(0)
  act(() => vi.advanceTimersByTime(LATE_MS))
  expect(words()).toEqual(['Thanked', 'Thanked'])
  expect(status()).toEqual([NOT_SAVED_YET, NOT_SAVED_YET])
  expect(toasts).not.toHaveBeenCalled()
  thanked = true
  draw()
  await act(async () => answer())
  expect(status().join('')).toBe('')
  expect(words()[0]).toBe('Thanked')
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
  await act(async () => answer({ data: { code: 'NOT_SIGNED_IN' } }))
  expect(toasts).not.toHaveBeenCalled()
})
