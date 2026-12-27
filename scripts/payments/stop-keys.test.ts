// @vitest-environment happy-dom
/**
 * The live stop of a balance's keys (hooks/payments/useStopKeys.ts): one
 * call for each key, always with the reader the keys were read for, and an
 * answer that never says more than the server did.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const backend = vi.hoisted(() => ({
  client: null as null | { mutation: (...args: unknown[]) => Promise<unknown> },
}))
vi.mock('convex/react', () => ({ useConvex: () => backend.client }))

import { STOP_LIMIT_MS, useStopKeys } from '@/hooks/payments/useStopKeys'
import { PrivateView } from '@/lib/auth/privateView'
import { paymentsStore } from '@/lib/payments/store'
import type { StopKeys } from '@/lib/pocket/stopOthers'

let root: Root
let stop: StopKeys | null
const calls: { name: string; args: unknown }[] = []
/** The server's answer by key id; a key not named is stopped. */
let replies: Record<number, () => Promise<unknown>>

function Probe() {
  stop = useStopKeys()
  return null
}

const KEYS = { readerAddress: 'CREADER', keyIds: [3, 5] }
const PAGE_CODE = ['app', 'components', 'hooks', 'lib', 'shell', 'system']
const refused = () =>
  Promise.reject(new ConvexError({ code: 'TAB_KEY_UNKNOWN', message: '' }))
const offline = () => Promise.reject(new Error('offline'))

beforeEach(async () => {
  calls.length = 0
  replies = {}
  backend.client = {
    mutation: (fn, args) => {
      calls.push({ name: getFunctionName(fn as never), args })
      const { keyId } = args as { keyId: number }
      return (replies[keyId] ?? (() => Promise.resolve({ keyId })))()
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

describe('the stop', () => {
  it('asks once for each key, with the reader they were read for, and says it is another device', async () => {
    expect(await stop!(KEYS)).toEqual({ stopped: [3, 5], why: null })
    expect(calls).toEqual(
      [3, 5].map((keyId) => ({
        name: 'tabs:prepareRevokeKey',
        args: { keyId, readerAddress: 'CREADER', otherDevice: true },
      }))
    )
  })

  it('says which keys are stopped, and what is true of the others', async () => {
    replies = { 5: refused }
    expect(await stop!(KEYS)).toEqual({ stopped: [3], why: 'refused' })
    replies = { 3: offline }
    expect(await stop!(KEYS)).toEqual({ stopped: [5], why: 'no-answer' })
    // Both: "may still be on" is true of each, "refused" is not.
    replies = { 3: offline, 5: refused }
    expect(await stop!(KEYS)).toEqual({ stopped: [], why: 'no-answer' })
  })

  it('a slow key is no answer after the limit, and is not asked again', async () => {
    vi.useFakeTimers()
    replies = { 3: () => new Promise(() => {}) }
    const asked = stop!(KEYS)
    await vi.advanceTimersByTimeAsync(STOP_LIMIT_MS)
    expect(await asked).toEqual({ stopped: [5], why: 'no-answer' })
    expect(calls).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an answered stop leaves no timer behind', async () => {
    vi.useFakeTimers()
    replies = { 3: refused }
    await stop!(KEYS)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the stops the page sends by itself', () => {
  it('never say it is another device, so they end no passkey sign-in', () => {
    // Its own keys, at a sign-out, after a renewal or after a failed read:
    // each can be sent right after the reader signed in with the passkey.
    const callers = execFileSync(
      'git',
      ['grep', '-l', '-F', 'prepareRevokeKey', '--', ...PAGE_CODE],
      { encoding: 'utf8' }
    )
      .trim()
      .split('\n')
    expect(callers.length).toBeGreaterThan(2)
    expect(
      callers.filter((file) => /otherDevice/.test(readFileSync(file, 'utf8')))
    ).toEqual(['hooks/payments/useStopKeys.ts'])
  })
})

describe('whose stop it is', () => {
  it('the same function for one sign-in, another for another, none for no one', async () => {
    const first = stop
    await act(async () => root.render(h(Probe)))
    expect(stop).toBe(first)
    await act(async () => paymentsStore.set({ owner: 'reader-b|session-2' }))
    expect(stop).toBeTypeOf('function')
    expect(stop).not.toBe(first)
    await act(async () => paymentsStore.set({ owner: null }))
    expect(stop).toBeNull()
  })

  it('none with no backend client', async () => {
    backend.client = null
    await act(async () => root.render(h(Probe)))
    expect(stop).toBeNull()
  })

  it('none while private views are hidden', async () => {
    await act(async () =>
      root.render(h(PrivateView.Provider, { value: 'checking' }, h(Probe)))
    )
    expect(stop).toBeNull()
  })
})
