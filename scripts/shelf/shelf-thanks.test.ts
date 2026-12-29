// @vitest-environment happy-dom
// The Shelf's tips and their thanks, on the live source: the section waits
// for whether the shown tips were thanked, so no line arrives late, but
// never for longer than a second, and never again once it has shown.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { liveShelf } from '@/hooks/shelf/useLiveShelf'
import { fakePayments } from '@/lib/payments/fake'
import { paymentsStore } from '@/lib/payments/store'
import type { ShelfTipsView } from '@/components/shelf/types'

/** The server: an answer, nothing yet, or an Error the read throws. */
let answer: (ids: string[]) => unknown = () => undefined
const asked: string[][] = []
const watching = new Set<() => void>()
const client = {
  watchQuery: (ref: never, { receiptIds }: { receiptIds: string[] }) => {
    expect(getFunctionName(ref)).toBe('thanks:forReceipts')
    asked.push(receiptIds)
    return {
      onUpdate(listener: () => void) {
        watching.add(listener)
        return () => watching.delete(listener)
      },
      localQueryResult() {
        const now = answer(receiptIds)
        if (now instanceof Error) throw now
        return now
      },
    }
  },
}
const answered = () =>
  act(async () => watching.forEach((listener) => listener()))
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
  usePaginatedQuery: () => ({ results: [], status: 'LoadingFirstPage' }),
  useConvex: () => client,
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
  paymentsStore.set({
    auth: 'signed-in',
    session: 'reader1|s1',
    owner: 'reader1|s1',
  })
  // Payments code is loaded on demand; have it loaded first.
  await import('@/lib/payments/copy')
  await import('@/lib/payments/thanksWatch')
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
  await answered()
  expect(view.status).toBe('ready')
  if (view.status !== 'ready') return
  expect(view.items[0]!.thankedBy).toBe('Tomás')
  expect(view.items[1]!.thankedBy).toBeNull()
  // Leaving the page stops the read.
  await act(async () => root.render(null))
  expect(watching.size).toBe(0)
  // Back on it, what was known shows at once.
  answer = () => undefined
  await render()
  expect(view.status).toBe('ready')
  if (view.status === 'ready') expect(view.items[0]!.thankedBy).toBe('Tomás')
})

it('asks nothing about a tip that does not count', async () => {
  answer = () => undefined
  const [first, ...rest] = tips('sending').items
  paymentsStore.set({
    readerActivity: {
      ...tips('sending'),
      items: [{ ...first!, status: 'sending' }, ...rest],
    },
  })
  await render()
  expect(asked.at(-1)).toEqual(['sending-1', 'sending-2'])
})

it('shows no tip that was not sent: Balance alone tells of it', async () => {
  answer = () => undefined
  const taken = tips('taken')
  const notSent = {
    ...taken.items[0]!,
    id: 'not-sent:request-1',
    status: 'not-paid' as const,
    notSent: true as const,
  }
  paymentsStore.set({
    readerActivity: {
      ...taken,
      withNotSent: { ...taken, items: [notSent, ...taken.items] },
    },
  })
  await render()
  expect(asked.at(-1)).toEqual(['taken-0', 'taken-1', 'taken-2'])
  await act(async () => vi.advanceTimersByTime(1_000))
  expect(view.status).toBe('ready')
  if (view.status !== 'ready') return
  expect(view.items.map((item) => item.id)).toEqual([
    'taken-0',
    'taken-1',
    'taken-2',
  ])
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
  if (view.status === 'ready') expect(view.items[0]!.thankedBy).toBeNull()
})
