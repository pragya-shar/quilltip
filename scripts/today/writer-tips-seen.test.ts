// @vitest-environment happy-dom
/**
 * Balance shows the writer's tips through the real WriterWatch; the newest
 * one shown becomes the time Today's tips row compares with.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WriterWatch } from '../../components/payments/WriterWatch'
import {
  readRowsMemory,
  writeRowsMemory,
} from '../../components/today/rowsMemory'
import { tipsSeenAt } from '../../components/today/tipsSeen'
import { paymentsStore } from '../../lib/payments/store'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const list = vi.hoisted(() => ({
  current: { status: 'LoadingFirstPage', results: [] as object[] },
}))
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  usePaginatedQuery: () => list.current,
}))

const PAIR = 'writer1|session1'
const tip = (at: number) => ({
  id: `tip${at}`,
  requestId: `request${at}`,
  role: 'writer',
  state: 'on-chain',
  counterparty: null,
  article: { id: 'a1', title: 'A field of rye', slug: null, username: null },
  passage: null,
  at,
})

let root: Root
const show = (live: boolean, current: typeof list.current) => {
  list.current = current
  act(() => root.render(h(WriterWatch, { now: 1_000, live })))
}

beforeEach(() => {
  localStorage.clear()
  paymentsStore.set({ auth: 'signed-in', owner: PAIR, session: PAIR })
  writeRowsMemory(localStorage, { draft: true, latest: null, tips: true })
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))

test('a list that has loaded marks its newest tip as seen, for this account', () => {
  show(true, { status: 'Exhausted', results: [tip(900), tip(700)] })
  expect(tipsSeenAt(PAIR)).toBe(900)
  expect(tipsSeenAt('writer2|session2')).toBeNull()
  // The next visit to Today holds no space for the tips row; the draft stays.
  expect(readRowsMemory(localStorage)).toEqual({
    draft: true,
    latest: null,
    tips: false,
  })
})

test('a tip that arrives while Balance shows is seen too', () => {
  show(true, { status: 'Exhausted', results: [tip(700)] })
  show(true, { status: 'Exhausted', results: [tip(900), tip(700)] })
  expect(tipsSeenAt(PAIR)).toBe(900)
})

test('nothing is seen while the list loads, is empty or is not bound', () => {
  show(true, { status: 'LoadingFirstPage', results: [] })
  show(true, { status: 'Exhausted', results: [] })
  show(false, { status: 'Exhausted', results: [tip(900)] })
  expect(tipsSeenAt(PAIR)).toBeNull()
  expect(readRowsMemory(localStorage).tips).toBe(true)
})
