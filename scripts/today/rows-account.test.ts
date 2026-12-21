// @vitest-environment happy-dom
// Today's rows belong to the account that is signed in (rowsSource.ts): they
// do not need payments, and one account's answer never shows for another.
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ResumeRows } from '@/components/today/ResumeRows'
import { useTodayRows } from '@/components/today/rowsSource'
import { rowsMemoryOf, ROWS_MEMORY_KEY } from '@/components/today/rowsMemory'
import { paymentsStore } from '@/lib/payments/store'

/** What the server answers now, for whom it is asked; undefined: not yet. */
let server: { title: string } | null | undefined = null
vi.mock('convex/react', () => ({
  // As the live client: an answer stays until its question is dropped, also
  // past a change of account, and a new question gets a new answer.
  useQuery_experimental: ({ query, args }: { query: never; args: unknown }) => {
    const held = useRef<unknown>(null)
    if (args === 'skip') {
      held.current = null
      return { status: 'pending' }
    }
    if (getFunctionName(query) !== 'today:followedNew')
      return { status: 'success', data: null }
    if (server === undefined) return { status: 'pending' }
    held.current ??= {
      status: 'success',
      data: server && {
        articleId: 'a1',
        title: server.title,
        href: '/x/y',
        publishedAt: 1,
        writer: { name: 'Wen Hsu', username: 'wen' },
      },
    }
    return held.current
  },
}))

let root: Root
const seen: ReturnType<typeof useTodayRows>[] = []
function Rows() {
  seen.push(useTodayRows())
  return null
}
const titles = () => seen.map((reading) => reading.latest?.title)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  seen.length = 0
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  act(() => paymentsStore.set({ auth: 'loading', session: null }))
  vi.unstubAllGlobals()
})

test('the source gives a followed writer’s article when payments have failed', () => {
  server = { title: 'What the river kept' }
  paymentsStore.set({ auth: 'signed-in', session: 'reader1|s1', owner: null })
  paymentsStore.fail()
  act(() => root.render(createElement(Rows)))
  expect(titles().at(-1)).toBe('What the river kept')
})

test('an answer for one account never shows for another', () => {
  server = { title: 'For reader 1' }
  paymentsStore.set({ auth: 'signed-in', session: 'reader1|s1' })
  act(() => root.render(createElement(Rows)))
  expect(titles().at(-1)).toBe('For reader 1')
  seen.length = 0
  server = { title: 'For reader 2' }
  act(() => paymentsStore.set({ session: 'reader2|s1' }))
  expect(titles().at(-1)).toBe('For reader 2')
  expect(titles()).not.toContain('For reader 1')
  act(() => paymentsStore.set({ auth: 'signed-out', session: null }))
  expect(seen.at(-1)!.latest).toBeNull()
})

test('a moment signed out keeps the space the next visit needs', () => {
  const html = document.documentElement
  html.setAttribute('data-session', 'held')
  localStorage.setItem(
    ROWS_MEMORY_KEY,
    JSON.stringify({ account: 'reader1', latest: 'a1' })
  )
  const here = { auth: 'signed-in', session: 'reader1|s1' } as const
  paymentsStore.set(here)
  // The read is out for the whole visit.
  server = undefined
  const visit = () => act(() => root.render(createElement(ResumeRows)))
  visit()
  act(() => paymentsStore.set({ auth: 'signed-out', session: null }))
  expect(rowsMemoryOf(localStorage, 'reader1').latest).toBe('a1')
  act(() => paymentsStore.set(here))
  act(() => root.render(null))
  html.removeAttribute('data-today-own')
  visit()
  expect(html.hasAttribute('data-today-own')).toBe(true)
  html.removeAttribute('data-session')
  html.removeAttribute('data-today-own')
  localStorage.clear()
})

test('a remembered row of another account, or of no one, is dropped', () => {
  for (const account of ['reader1', undefined]) {
    localStorage.setItem(
      ROWS_MEMORY_KEY,
      JSON.stringify({ account, draft: true, tips: true })
    )
    expect(rowsMemoryOf(localStorage, 'reader2')).toEqual({
      account: 'reader2',
      draft: false,
      followed: null,
      latest: null,
      tips: false,
      thanks: false,
    })
    expect(localStorage.getItem(ROWS_MEMORY_KEY)).toBeNull()
  }
})
