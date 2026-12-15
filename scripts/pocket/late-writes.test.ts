// @vitest-environment happy-dom
// "Still saving" (lib/convex/useSharedWrite.ts), with the real toast store:
// one toast for every write that waits, and only while one of them does.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSharedWrite } from '@/lib/convex/useSharedWrite'
import { paymentsStore } from '@/lib/payments/store'
import { dismissToast, showToast, toastStore } from '@/system/toast'

const SAVING = 'Still saving. Quilltip keeps trying.'
const titles = () => toastStore.get().map(({ title }) => title)
const signIn = (user: string | null, session = 's1') =>
  act(() =>
    paymentsStore.set(
      user
        ? { auth: 'signed-in', session: `${user}|${session}` }
        : { auth: 'signed-out', session: null }
    )
  )

let root: Root
let write: Record<string, (on: boolean) => Promise<unknown>>
const out: ((error?: Error) => void)[] = []
/** A control for `target`, that says a refusal as the real ones do. */
function Control({ account, target }: { account: string; target: string }) {
  const shared = useSharedWrite(account, target)
  write[target] = async (on) => {
    const refused = await shared.write(
      on,
      () =>
        new Promise<void>((resolve, reject) =>
          out.push((error) => (error ? reject(error) : resolve()))
        )
    )
    if (refused) showToast({ title: `Not saved: ${target}`, tone: 'failure' })
  }
  return null
}
const draw = (account: string) =>
  act(() =>
    root.render(
      ['one', 'two'].map((target) =>
        h(Control, { key: target, account, target })
      )
    )
  )
const tap = (target: string, on = true) =>
  act(async () => void write[target]!(on))
/** The server's answer to the nth write sent. */
const answer = (nth: number, error?: Error) => act(async () => out[nth]!(error))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  for (const { id } of toastStore.get()) dismissToast(id)
  write = {}
  out.length = 0
  signIn('p1')
  root = createRoot(document.createElement('div'))
  draw('p1')
})
afterEach(async () => {
  for (const nth of out.keys()) await answer(nth)
  act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('says it at 8,000 ms, not before', async () => {
  await tap('one')
  pass(7_999)
  expect(titles()).toEqual([])
  pass(1)
  expect(titles()).toEqual([SAVING])
})

it('two writes late at once have one toast, until both are answered', async () => {
  await tap('one')
  pass(100)
  await tap('two')
  pass(7_900)
  const first = toastStore.get()
  expect(titles()).toEqual([SAVING])
  // The second changes nothing in the store, so nothing is said again.
  pass(100)
  expect(toastStore.get()).toBe(first)
  await answer(0)
  expect(toastStore.get()).toBe(first)
  await answer(1)
  expect(titles()).toEqual([])
})

it('an answer at 8,100 ms takes it away', async () => {
  await tap('one')
  pass(8_100)
  expect(titles()).toEqual([SAVING])
  await answer(0)
  expect(titles()).toEqual([])
})

it('a refusal says its own words, and not both', async () => {
  await tap('one')
  pass(8_000)
  await answer(0, new Error('refused'))
  expect(titles()).toEqual(['Not saved: one'])
})

it('a write replaced by a later tap is late until its own answer', async () => {
  await tap('one')
  pass(8_000)
  await tap('one', false)
  expect(titles()).toEqual([SAVING])
  await answer(0)
  expect(titles()).toEqual([])
})

it.each([
  ['a sign-out', () => signIn(null)],
  ['another account', () => signIn('p2')],
  [
    'a session not settled',
    () => act(() => paymentsStore.set({ auth: 'loading' })),
  ],
])('%s takes it away, and it does not come back', async (_, then) => {
  await tap('one')
  pass(8_000)
  // The same account in a new session is not another account.
  signIn('p1', 's2')
  expect(titles()).toEqual([SAVING])
  then()
  expect(titles()).toEqual([])
  signIn('p1')
  expect(titles()).toEqual([])
})

it('a late write of one account does not hold the toast of another', async () => {
  await tap('one')
  pass(8_000)
  signIn('p2')
  draw('p2')
  await tap('two')
  pass(8_000)
  expect(titles()).toEqual([SAVING])
  await answer(1)
  expect(titles()).toEqual([])
})

it('a write late after the toast has left says it again', async () => {
  await tap('one')
  pass(8_000)
  dismissToast(toastStore.get()[0]!.id)
  await tap('two')
  pass(8_000)
  expect(titles()).toEqual([SAVING])
})
