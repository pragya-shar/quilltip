// @vitest-environment happy-dom
// Follow on the receipt (components/read/sheets/FollowWriter.tsx): who is
// offered it, what each tap asks the server, and that a tap the server
// refuses or never answers goes back and says so.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import { FollowWriter } from '@/components/read/sheets/FollowWriter'
import { FOLLOW_ANSWER_MS } from '@/components/read/sheets/followWords'
import { getFunctionName } from 'convex/server'

const WRITER = 'w1' as Id<'users'>
type Answer =
  | { status: 'pending' }
  | { status: 'success'; data: unknown }
  | { status: 'error'; error: Error }

const server = vi.hoisted(() => ({
  auth: { isLoading: false, isAuthenticated: true },
  me: null as unknown,
  state: null as unknown,
  set: null as unknown as (args: unknown) => Promise<unknown>,
  asked: [] as unknown[],
}))
const toasts = vi.hoisted(() => vi.fn())

vi.mock('convex/react', () => ({
  useConvexAuth: () => server.auth,
  useMutation: () => (args: unknown) => {
    server.asked.push(args)
    return server.set(args)
  },
  useQuery_experimental: ({ query, args }: { query: never; args: unknown }) =>
    args === 'skip'
      ? { status: 'pending' }
      : getFunctionName(query) === 'follows:state'
        ? server.state
        : server.me,
}))
vi.mock('@/system/toast', () => ({ showToast: toasts }))

const ok = (data: unknown): Answer => ({ status: 'success', data })
let host: HTMLElement
let root: Root
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  toasts.mockClear()
  server.auth = { isLoading: false, isAuthenticated: true }
  server.me = ok({ _id: 'u1' })
  server.state = ok({ following: false })
  server.set = async () => ({ following: true })
  server.asked = []
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

const draw = () =>
  act(() =>
    root.render(
      createElement(FollowWriter, { writerId: WRITER, writer: 'Tomás' })
    )
  )
const button = () => host.querySelector('button')
const label = () => button()?.getAttribute('aria-label')
const tap = () => act(async () => button()!.click())

it.each([
  ['signed out', () => (server.auth.isAuthenticated = false)],
  ['the reader is the writer', () => (server.me = ok({ _id: WRITER }))],
  ['no account answered', () => (server.me = ok(null))],
  [
    'the follow read failed',
    () => (server.state = { status: 'error', error: new Error('x') }),
  ],
  [
    'the account read failed',
    () => (server.me = { status: 'error', error: new Error('x') }),
  ],
])('is not offered: %s', (_, given) => {
  given()
  draw()
  expect(button()).toBeNull()
})

it('keeps its place unseen until the answer is known', () => {
  server.state = { status: 'pending' }
  draw()
  expect(button()!.hasAttribute('data-waiting')).toBe(true)
  server.state = ok({ following: true })
  draw()
  expect(button()!.hasAttribute('data-waiting')).toBe(false)
  expect(label()).toBe('Following Tomás. Stop following')
})

it('follows at once, then stops, each asked of the server', async () => {
  let answer!: () => void
  server.set = () => new Promise<void>((resolve) => (answer = resolve))
  draw()
  await tap()
  // Before the server answers.
  expect(label()).toBe('Following Tomás. Stop following')
  server.state = ok({ following: true })
  await act(async () => answer())
  expect(label()).toBe('Following Tomás. Stop following')
  await tap()
  expect(label()).toBe('Follow Tomás')
  expect(server.asked).toEqual([
    { writerId: WRITER, on: true },
    { writerId: WRITER, on: false },
  ])
  expect(toasts).not.toHaveBeenCalled()
})

it.each([
  [undefined, 'Not following Tomás. Try again.'],
  [
    'FOLLOW_LIMIT',
    'Not following Tomás. You already follow 200 writers, the most you can.',
  ],
  ['NOT_SIGNED_IN', 'Not following Tomás. Sign in again, then try once more.'],
  ['WRITER_NOT_FOUND', 'This writer is no longer on Quilltip.'],
])('a refused follow goes back and says why (%s)', async (code, title) => {
  server.set = async () => {
    throw Object.assign(new Error('refused'), code ? { data: { code } } : {})
  }
  draw()
  await tap()
  expect(label()).toBe('Follow Tomás')
  expect(toasts).toHaveBeenCalledWith({ tone: 'failure', title })
})

it('a stop that fails reads Following again', async () => {
  server.state = ok({ following: true })
  server.set = async () => {
    throw new Error('x')
  }
  draw()
  await tap()
  expect(label()).toBe('Following Tomás. Stop following')
  expect(toasts).toHaveBeenCalledWith({
    tone: 'failure',
    title: 'You still follow Tomás. Try again.',
  })
})

it('a server that never answers: back after the limit, said once', async () => {
  server.set = () => new Promise(() => {})
  draw()
  await tap()
  expect(label()).toBe('Following Tomás. Stop following')
  act(() => vi.advanceTimersByTime(FOLLOW_ANSWER_MS))
  expect(label()).toBe('Follow Tomás')
  expect(toasts).toHaveBeenCalledTimes(1)
})

it('only the last tap counts: an earlier refusal neither undoes it nor speaks', async () => {
  let refuse!: () => void
  server.set = () =>
    new Promise((_, reject) => (refuse = () => reject(new Error('x'))))
  draw()
  await tap()
  const first = refuse
  await tap()
  await act(async () => first())
  expect(label()).toBe('Follow Tomás')
  expect(toasts).not.toHaveBeenCalled()
})
