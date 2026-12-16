// @vitest-environment happy-dom
// Whose account the page is (lib/auth/account.ts): told on a sign-in, a
// sign-out and another account, and known whatever the state of payments.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAccount } from '@/lib/auth/account'
import { signInSession } from '@/lib/auth/session'
import { ROWS_MEMORY_KEY } from '@/lib/auth/rowsMemoryKey'
import { paymentsStore } from '@/lib/payments/store'
import { SIGN_OUT_PACKAGES } from '@/shell/signOut'

let root: Root
const seen: unknown[] = []
function Probe() {
  seen.push(useAccount())
  return null
}
const now = () => seen.at(-1)
const set = (patch: Parameters<typeof paymentsStore.set>[0]) =>
  act(() => paymentsStore.set(patch))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  paymentsStore.set({ auth: 'loading', session: null })
  seen.length = 0
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))
})
afterEach(() => {
  act(() => root.unmount())
  act(() => paymentsStore.set({ auth: 'loading', session: null }))
  vi.unstubAllGlobals()
})

it('follows a sign-in, another session of the same account, and a sign-out', () => {
  expect(now()).toBeUndefined()
  set({ auth: 'signed-in', session: 'reader1|s1' })
  expect(now()).toBe('reader1')
  const renders = seen.length
  set({ session: 'reader1|s2' })
  expect(seen.length).toBe(renders)
  set({ auth: 'signed-out', session: null })
  expect(now()).toBeNull()
})

it('is no one for a moment between two accounts', () => {
  set({ auth: 'signed-in', session: 'reader1|s1' })
  seen.length = 0
  set({ session: 'reader2|s1' })
  expect(seen[0]).toBeUndefined()
  expect(now()).toBe('reader2')
  expect(seen).not.toContain('reader1')
})

it('stays known when the payments engine fails', () => {
  set({ auth: 'signed-in', session: 'reader1|s1' })
  act(() => paymentsStore.fail())
  expect(now()).toBe('reader1')
})

it('a completed sign-in and a sign-out each clear what Today remembered', async () => {
  localStorage.setItem(ROWS_MEMORY_KEY, '{"account":"reader1","tips":true}')
  signInSession.markSignedIn()
  signInSession.settle()
  expect(localStorage.getItem(ROWS_MEMORY_KEY)).toBeNull()
  localStorage.setItem(ROWS_MEMORY_KEY, '{"account":"reader1","tips":true}')
  for (const cleanup of SIGN_OUT_PACKAGES.today)
    await cleanup.run({ unfinished: [] })
  expect(localStorage.getItem(ROWS_MEMORY_KEY)).toBeNull()
})
