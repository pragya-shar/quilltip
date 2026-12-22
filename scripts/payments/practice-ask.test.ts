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
}))
vi.mock('convex/react', () => ({ useConvex: () => backend.client }))

import {
  PRACTICE_ASK_LIMIT_MS,
  usePracticeAsk,
} from '@/hooks/payments/usePracticeAsk'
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
    expect(await ask!('one')).toEqual({ ok: true, ready: true })
    reply = () => Promise.resolve({ ready: false })
    expect(await ask!('two')).toEqual({ ok: true, ready: false })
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
    expect(await ask!('one')).toEqual({ ok: false, code: 'PRACTICE_BUSY' })
  })

  it('a failed or a slow call is no answer, and is not asked again', async () => {
    reply = () => Promise.reject(new Error('offline'))
    expect(await ask!('one')).toEqual({ ok: false, code: null })
    vi.useFakeTimers()
    reply = () => new Promise(() => {})
    const slow = ask!('one')
    await vi.advanceTimersByTimeAsync(PRACTICE_ASK_LIMIT_MS)
    expect(await slow).toEqual({ ok: false, code: null })
    expect(calls).toHaveLength(2)
  })
})

describe('whose ask it is', () => {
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

  it('none with no backend client', async () => {
    backend.client = null
    await act(async () => root.render(h(Probe)))
    expect(ask).toBeNull()
  })
})
