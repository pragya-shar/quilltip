// @vitest-environment happy-dom
// Follow on the receipt (components/read/sheets/FollowWriter.tsx): who is
// offered it, what each tap asks the server, that a tap goes back only when
// the server refuses it, and that its place and its words are one account's.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import { FollowWriter } from '@/components/read/sheets/FollowWriter'
import { LATE_MS, STILL_SAVING } from '@/lib/convex/useSharedWrite'
import { dismissToast, toastStore } from '@/system/toast'
import { paymentsStore } from '@/lib/payments/store'
import { getFunctionName } from 'convex/server'

const WRITER = 'w1' as Id<'users'>
type Answer =
  | { status: 'pending' }
  | { status: 'success'; data: unknown }
  | { status: 'error'; error: Error }

const server = vi.hoisted(() => ({
  state: null as unknown,
  set: null as unknown as (args: unknown) => Promise<unknown>,
  asked: [] as unknown[],
}))
const toasts = vi.hoisted(() => vi.fn())

vi.mock('convex/react', () => ({
  useMutation: () => (args: unknown) => {
    server.asked.push(args)
    return server.set(args)
  },
  useQuery_experimental: ({ query, args }: { query: never; args: unknown }) =>
    args === 'skip' || getFunctionName(query) !== 'follows:state'
      ? { status: 'pending' }
      : server.state,
}))
vi.mock('@/system/toast', async (original) => {
  const real = await original<typeof import('@/system/toast')>()
  return { ...real, showToast: toasts.mockImplementation(real.showToast) }
})

const ok = (data: unknown): Answer => ({ status: 'success', data })
const signIn = (user: string) =>
  paymentsStore.set({ auth: 'signed-in', session: `${user}|s1` })
const signOut = () => paymentsStore.set({ auth: 'signed-out', session: null })
let host: HTMLElement
let root: Root
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  for (const { id } of toastStore.get()) dismissToast(id)
  toasts.mockClear()
  signIn('u1')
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

const status = () => host.querySelector('[role="status"]')!.textContent
/** There for the layout, and for nothing else. */
const hidden = () => button()!.hasAttribute('data-hidden')

it.each([
  ['signed out', signOut],
  ['the reader is the writer', () => signIn(WRITER)],
])('is not offered, and takes no place: %s', (_, given) => {
  given()
  draw()
  expect(host.innerHTML).toBe('')
})

it.each([
  [
    'a failed read',
    () => (server.state = { status: 'error', error: new Error('x') }),
  ],
  ['a sign-out', signOut],
])('%s hides it and keeps its place and its status region', (_, then) => {
  draw()
  expect(hidden()).toBe(false)
  act(() => void then())
  draw()
  expect(hidden()).toBe(true)
  expect(button()!.textContent).toContain('Follow Tomás')
  expect(status()).toBe('')
})

it('keeps its place unseen until the answer is known', () => {
  server.state = { status: 'pending' }
  draw()
  expect(hidden()).toBe(true)
  server.state = ok({ following: true })
  draw()
  expect(hidden()).toBe(false)
  expect(label()).toBe('Following Tomás. Stop following')
})

it('follows at once, then stops, each asked of the server', async () => {
  let answer!: () => void
  server.set = () => new Promise<void>((resolve) => (answer = resolve))
  draw()
  await tap()
  // Before the server answers.
  expect(label()).toBe('Following Tomás. Stop following')
  expect(status()).toBe('You follow Tomás.')
  server.state = ok({ following: true })
  await act(async () => answer())
  expect(label()).toBe('Following Tomás. Stop following')
  await tap()
  expect(label()).toBe('Follow Tomás')
  expect(status()).toBe('You stopped following Tomás.')
  expect(server.asked).toEqual([
    { writerId: WRITER, on: true, forAccount: 'u1' },
    { writerId: WRITER, on: false, forAccount: 'u1' },
  ])
  expect(toasts).not.toHaveBeenCalled()
})

it.each([
  [undefined, 'Not following \u2068Tomás\u2069. Try again.'],
  [
    'FOLLOW_LIMIT',
    'Not following \u2068Tomás\u2069. You already follow 200 writers, the most you can.',
  ],
  [
    'NOT_SIGNED_IN',
    'Not following \u2068Tomás\u2069. Sign in again, then try once more.',
  ],
  ['WRITER_NOT_FOUND', 'This writer is no longer on Quilltip.'],
])('a refused follow goes back and says why (%s)', async (code, title) => {
  server.set = async () => {
    throw Object.assign(new Error('refused'), code ? { data: { code } } : {})
  }
  draw()
  await tap()
  expect(label()).toBe('Follow Tomás')
  // It does not go on saying that the reader follows them.
  expect(status()).toBe('')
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
    title: 'You still follow \u2068Tomás\u2069. Try again.',
  })
})

it('a server that does not answer undoes nothing: one toast says so, once', async () => {
  let answer!: () => void
  server.set = () => new Promise<void>((resolve) => (answer = resolve))
  draw()
  await tap()
  act(() => vi.advanceTimersByTime(LATE_MS - 1))
  expect(toasts).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1))
  expect(toasts.mock.calls).toEqual([[{ title: STILL_SAVING }]])
  // The toast is announced; the hidden region adds nothing to it.
  expect(status()).toBe('You follow Tomás.')
  expect(label()).toBe('Following Tomás. Stop following')
  server.state = ok({ following: true })
  await act(async () => answer())
  act(() => vi.advanceTimersByTime(LATE_MS))
  expect(status()).toBe('You follow Tomás.')
  expect(label()).toBe('Following Tomás. Stop following')
  expect(toasts).toHaveBeenCalledTimes(1)
})

it('a late refusal says its own words after it', async () => {
  let refuse!: () => void
  server.set = () =>
    new Promise((_, reject) => (refuse = () => reject(new Error('x'))))
  draw()
  await tap()
  act(() => vi.advanceTimersByTime(LATE_MS))
  await act(async () => refuse())
  expect(label()).toBe('Follow Tomás')
  expect(status()).toBe('')
  expect(toasts.mock.calls.map(([toast]) => toast.title)).toEqual([
    STILL_SAVING,
    'Not following \u2068Tomás\u2069. Try again.',
  ])
})

it('two taps that wait say it once, and no one else is told', async () => {
  // These writes are never answered: no other test's account.
  signIn('u8')
  server.set = () => new Promise(() => {})
  draw()
  await tap()
  await tap()
  act(() => vi.advanceTimersByTime(LATE_MS))
  expect(toasts).toHaveBeenCalledTimes(1)
  await tap()
  act(() => signIn('u9'))
  act(() => vi.advanceTimersByTime(LATE_MS))
  expect(toasts).toHaveBeenCalledTimes(1)
})

it('offline, nothing is asked and the reader is told at once', async () => {
  vi.stubGlobal('navigator', { onLine: false })
  draw()
  await tap()
  vi.unstubAllGlobals()
  expect(server.asked).toEqual([])
  expect(label()).toBe('Follow Tomás')
  expect(toasts).toHaveBeenCalledWith({
    tone: 'failure',
    title: 'Not following \u2068Tomás\u2069. Try again.',
  })
})

it('another account gets nothing of the last one’s tap', async () => {
  let refuse!: () => void
  server.set = () =>
    new Promise((_, reject) => (refuse = () => reject(new Error('x'))))
  draw()
  await tap()
  act(() => signIn('u2'))
  expect(hidden()).toBe(false)
  expect(label()).toBe('Follow Tomás')
  expect(status()).toBe('')
  await act(async () => refuse())
  expect(toasts).not.toHaveBeenCalled()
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

it('isolates the writer’s name from the words around it', () => {
  draw()
  expect(button()!.innerHTML).toContain('Follow <bdi>Tomás</bdi>')
})
