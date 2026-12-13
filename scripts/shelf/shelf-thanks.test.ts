// @vitest-environment happy-dom
// The Shelf's tips and their thanks, on the live source: the section waits
// for whether the shown tips were thanked, so no line arrives late, but
// never for longer than a second, and never again once it has shown.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { liveShelf } from '@/hooks/shelf/useLiveShelf'
import { fakePayments } from '@/lib/payments/fake'
import { paymentsStore } from '@/lib/payments/store'
import type { ShelfTipsView } from '@/components/shelf/types'

let answer: (ids: string[]) => unknown = () => undefined
const asked: string[][] = []
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
  usePaginatedQuery: () => ({ results: [], status: 'LoadingFirstPage' }),
  useQueries: (questions: Record<string, { args: { receiptIds: string[] } }>) =>
    Object.fromEntries(
      Object.entries(questions).map(([key, { args }]) => {
        asked.push(args.receiptIds)
        return [key, answer(args.receiptIds)]
      })
    ),
}))

let root: Root
let view: ShelfTipsView
function Probe() {
  view = liveShelf.useTips(true)
  return null
}
const render = () => act(async () => root.render(createElement(Probe)))
const tips = (prefix: string) => {
  const activity = fakePayments('ready').readerActivity
  return {
    ...activity,
    items: activity.items.map((item, i) => ({ ...item, id: `${prefix}-${i}` })),
  }
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  asked.length = 0
  // The money layer's wording is loaded on demand; have it loaded first.
  await import('@/lib/payments/copy')
  vi.useFakeTimers()
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

it('waits for the answer, then says who thanked the reader', async () => {
  answer = () => undefined
  paymentsStore.set({ readerActivity: tips('wait') })
  await render()
  expect(view.status).toBe('loading')
  // Only the tips the Shelf shows are asked about.
  expect(asked.at(-1)).toEqual(['wait-0', 'wait-1', 'wait-2'])
  answer = (ids) =>
    ids.map((receiptId, i) => ({
      receiptId,
      role: 'reader',
      thanked: i === 0,
      writerName: i === 0 ? 'Tomás Reyes' : null,
    }))
  await render()
  expect(view.status).toBe('ready')
  if (view.status !== 'ready') return
  expect(view.items[0]!.thanks).toEqual({
    thanked: true,
    writerName: 'Tomás Reyes',
  })
  expect(view.items[1]!.thanks?.thanked).toBe(false)
})

it('a slow answer holds the tips for a second, and a new tip holds nothing', async () => {
  answer = () => undefined
  paymentsStore.set({ readerActivity: tips('slow') })
  await render()
  expect(view.status).toBe('loading')
  await act(async () => vi.advanceTimersByTime(999))
  expect(view.status).toBe('loading')
  await act(async () => vi.advanceTimersByTime(1))
  expect(view.status).toBe('ready')
  await act(async () => paymentsStore.set({ readerActivity: tips('newer') }))
  expect(view.status).toBe('ready')
})

it('a failed read shows the tips at once, with no thanks', async () => {
  answer = () => new Error('[CONVEX] Server Error')
  paymentsStore.set({ readerActivity: tips('failed') })
  await render()
  expect(view.status).toBe('ready')
  if (view.status === 'ready') expect(view.items[0]!.thanks).toBeNull()
})
