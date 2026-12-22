// @vitest-environment happy-dom
/**
 * The live ask for practice money again (hooks/payments/usePracticeAsk.ts):
 * it always sends the offer that was pressed, reports the server's code or
 * no answer, and is another function for another sign-in.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const backend = vi.hoisted(() => ({
  client: null as null | { action: (...args: unknown[]) => Promise<unknown> },
  signIn: () => Promise.resolve({ signingIn: true }),
}))
vi.mock('convex/react', () => ({ useConvex: () => backend.client }))
vi.mock('@/hooks/auth/useSignIn', () => ({
  useSignIn: () => {
    // As the app's own: its provider is there only with a client.
    if (!backend.client) throw new Error('no auth provider')
    return backend.signIn
  },
}))

import {
  PRACTICE_ASK_LIMIT_MS,
  usePracticeAsk,
} from '@/hooks/payments/usePracticeAsk'
import { holdFigures } from '@/lib/payments/sameReader'
import { paymentsStore } from '@/lib/payments/store'
import type { RefillAsk } from '@/lib/pocket/practiceRefill'

let root: Root
let ask: RefillAsk | null
const calls: { name: string; args: unknown }[] = []
let reply: () => Promise<unknown>

function Probe() {
  ask = usePracticeAsk()
  return null
}

beforeEach(async () => {
  calls.length = 0
  reply = () => Promise.resolve({ ready: true })
  backend.client = {
    action: (fn, args) => {
      calls.push({ name: getFunctionName(fn as never), args })
      return reply()
    },
  }
  paymentsStore.set({ owner: 'reader-a|session-1' })
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(h(Probe)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  paymentsStore.set({ owner: null })
  vi.useRealTimers()
})

describe('the ask', () => {
  it('sends the offer it is given, and nothing else', async () => {
    expect(await ask!({ refillFor: 'one' })).toEqual({ ok: true, ready: true })
    reply = () => Promise.resolve({ ready: false })
    expect(await ask!({ refillFor: 'two' })).toEqual({ ok: true, ready: false })
    expect(calls).toEqual([
      { name: 'practice:grantDaily', args: { refillFor: 'one' } },
      { name: 'practice:grantDaily', args: { refillFor: 'two' } },
    ])
  })

  it("gives the server's code alone, never its sentence", async () => {
    reply = () =>
      Promise.reject(
        new ConvexError({
          code: 'PRACTICE_BUSY',
          message: 'Come back tomorrow.',
        })
      )
    expect(await ask!({ refillFor: 'one' })).toEqual({
      ok: false,
      code: 'PRACTICE_BUSY',
    })
  })

  it('a failed or a slow call is no answer, and is not asked again', async () => {
    reply = () => Promise.reject(new Error('offline'))
    expect(await ask!({ refillFor: 'one' })).toEqual({ ok: false, code: null })
    vi.useFakeTimers()
    reply = () => new Promise(() => {})
    const slow = ask!({ refillFor: 'one' })
    await vi.advanceTimersByTimeAsync(PRACTICE_ASK_LIMIT_MS)
    expect(await slow).toEqual({ ok: false, code: null })
    expect(calls).toHaveLength(2)
  })
})

describe('an offer that comes with a new key', () => {
  const offer = { refillFor: 'one', newKey: { signedInUntil: null } }
  it('asks for nothing in a build without the passkey path', async () => {
    expect(await ask!(offer)).toEqual({ ok: false, asked: false })
    ask!.warm!(offer)()
    expect(calls).toEqual([])
  })
})

describe('whose ask it is', () => {
  it('the same function through a new session of the same reader', async () => {
    paymentsStore.setAuth('signed-in')
    paymentsStore.setSession('reader-a|session-1')
    await act(async () =>
      paymentsStore.set({
        owner: 'reader-a|session-1',
        balance: { status: 'open' } as never,
      })
    )
    const first = ask
    const end = holdFigures('reader-a')
    await act(async () => paymentsStore.setSession('reader-a|session-2'))
    expect(paymentsStore.get().owner).toBeNull()
    expect(ask).toBe(first)
    await act(async () =>
      paymentsStore.set({
        owner: 'reader-a|session-2',
        balance: { status: 'open' } as never,
      })
    )
    await act(async () => end())
    expect(ask).toBe(first)
    await act(async () => paymentsStore.setSession('reader-b|session-3'))
    expect(ask).toBeNull()
    await act(async () => paymentsStore.setAuth('signed-out'))
  })

  it('the same function for one sign-in, another for another, none for no one', async () => {
    const first = ask
    await act(async () => root.render(h(Probe)))
    expect(ask).toBe(first)
    await act(async () => paymentsStore.set({ owner: 'reader-b|session-2' }))
    expect(ask).toBeTypeOf('function')
    expect(ask).not.toBe(first)
    await act(async () => paymentsStore.set({ owner: null }))
    expect(ask).toBeNull()
  })

  it('none on a page with no backend client, and no sign-in is looked for', async () => {
    await act(async () => root.unmount())
    backend.client = null
    root = createRoot(document.createElement('div'))
    await act(async () => root.render(h(Probe)))
    expect(ask).toBeNull()
  })
})
