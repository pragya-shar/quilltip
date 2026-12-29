// @vitest-environment happy-dom
// Follow on the writer's page (components/writer/WriterFollow.tsx): who is
// offered it, what a press asks signed in and signed out, and what a follow
// leaves for Today.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import { WriterFollow } from '@/components/writer/WriterFollow'
import { readRowsMemory } from '@/components/today/rowsMemory'
import { paymentsStore } from '@/lib/payments/store'

const WRITER = 'w1' as Id<'users'>
const world = vi.hoisted(() => ({
  following: false,
  asked: [] as unknown[],
  refuse: false,
  signIn: [] as unknown[],
  resumed: null as unknown,
}))
vi.mock('convex/react', () => ({
  useMutation: () => async (args: unknown) => {
    world.asked.push(args)
    if (world.refuse) throw new Error('no')
  },
  useQuery_experimental: ({ args }: { args: unknown }) =>
    args === 'skip'
      ? { status: 'pending' }
      : { status: 'success', data: { following: world.following } },
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
vi.mock('@/shell/signIn', () => ({
  openSignIn: (intent: unknown) => world.signIn.push(intent) > 0,
  signInHref: () => '/signin',
}))
vi.mock('@/hooks/auth/useResumedIntent', () => ({
  useResumedIntent: () => world.resumed,
  useResumedIntentWithOrigin: () =>
    world.resumed
      ? { intent: world.resumed, created: false, account: 'u1' }
      : null,
}))

let host: HTMLElement
let root: Root
const signIn = (user: string) =>
  paymentsStore.set({ auth: 'signed-in', session: `${user}|s1` })
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  Object.assign(world, {
    following: false,
    asked: [],
    refuse: false,
    signIn: [],
    resumed: null,
  })
  signIn('u1')
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

const draw = () =>
  act(async () => {
    root.render(
      createElement(WriterFollow, { writerId: WRITER, name: 'Tomás Reyes' })
    )
  })
const button = () => host.querySelector('button')
const label = () => button()?.getAttribute('aria-label')
const tap = () => act(async () => button()!.click())

it('is not offered to the writer, nor before it is known who reads', async () => {
  signIn(WRITER)
  await draw()
  expect(host.innerHTML).toBe('')
  act(() => paymentsStore.set({ auth: 'loading', session: null }))
  expect(host.innerHTML).toBe('')
})

it('signed in, one tap follows and Today holds a row for it; the next stops', async () => {
  await draw()
  expect(label()).toBe('Follow Tomás Reyes')
  await tap()
  expect(world.asked).toEqual([
    { writerId: WRITER, on: true, forAccount: 'u1' },
  ])
  expect(readRowsMemory(localStorage)).toMatchObject({
    account: 'u1',
    followed: expect.any(Number),
  })
  world.following = true
  await draw()
  expect(label()).toBe('Following Tomás Reyes. Stop following')
  await tap()
  expect(world.asked.at(-1)).toEqual({
    writerId: WRITER,
    on: false,
    forAccount: 'u1',
  })
  expect(readRowsMemory(localStorage).followed).toBeNull()
})

it('a refused follow leaves nothing for Today', async () => {
  world.refuse = true
  await draw()
  await tap()
  expect(label()).toBe('Follow Tomás Reyes')
  expect(readRowsMemory(localStorage).followed).toBeNull()
})

it('signed out, a press asks for the sign-in with the follow it was for', async () => {
  act(() => paymentsStore.set({ auth: 'signed-out', session: null }))
  await draw()
  await tap()
  expect(world.asked).toEqual([])
  expect(world.signIn).toEqual([
    {
      kind: 'follow',
      path: window.location.pathname,
      writerId: WRITER,
      writer: 'Tomás Reyes',
    },
  ])
})

it('after that sign-in the writer is followed, once', async () => {
  world.resumed = { kind: 'follow', writerId: WRITER }
  await draw()
  await draw()
  expect(world.asked).toEqual([
    { writerId: WRITER, on: true, forAccount: 'u1' },
  ])
})

it('a sign-in for another writer’s follow does nothing here', async () => {
  world.resumed = { kind: 'follow', writerId: 'w2' }
  await draw()
  expect(world.asked).toEqual([])
})
