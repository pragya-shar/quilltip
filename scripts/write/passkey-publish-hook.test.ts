// @vitest-environment happy-dom
/**
 * The Publish sheet's passkey hook for a signed-out writer, with the switch
 * query and the passkey ceremony stood in:
 *
 * - nothing loads and no challenge is asked for until the registration
 *   switch answers open;
 * - a press keeps the kept press first, then runs, and drops what it kept
 *   whenever no account was made; only a passkey that made the account
 *   lets the kept press follow.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PasskeyResult } from '@/lib/passkey/ceremony'
import { PASSKEY_PUBLISH_WORDS } from '@/lib/drafts/passkeyPublish'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type SwitchAnswer =
  | { status: 'pending' }
  | { status: 'success'; data: boolean | null }
  | { status: 'error'; error: Error }

const h = vi.hoisted(() => ({
  switchAnswer: { status: 'pending' } as SwitchAnswer,
  /** The args the switch query was asked with, per render. */
  asked: [] as unknown[],
  /** `usePasskeyAuth`'s `enabled`, per render. */
  enabled: [] as boolean[],
  state: 'ready' as string,
  run: (() => null) as () => Promise<PasskeyResult> | null,
}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: (_ref: unknown, args: unknown) => {
    h.asked.push(args)
    return args === 'skip' ? { status: 'pending' } : h.switchAnswer
  },
}))
vi.mock('@/hooks/auth/usePasskeyAuth', () => ({
  usePasskeyAuth: (_kind: string, options: { enabled: boolean }) => {
    h.enabled.push(options.enabled)
    return { run: () => h.run(), pending: false, state: h.state }
  },
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))
vi.mock('@/lib/auth/passkeyRegistration', () => ({
  rememberPasskeyRegistration: () => {},
}))

const { usePasskeyPublish } = await import('@/hooks/write/usePasskeyPublish')
type Hook = ReturnType<typeof usePasskeyPublish>

let root: Root | null = null
let last: Hook | null = null
const calls: string[] = []
const hooks = {
  keep: () => calls.push('keep'),
  made: () => calls.push('made'),
  drop: () => calls.push('drop'),
}

async function mount(signedOut = true) {
  function Page() {
    last = usePasskeyPublish(signedOut, hooks)
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(Page)))
}

async function press() {
  await act(async () => {
    last!.press({ name: 'Kim', handle: 'kim' })
  })
}

beforeEach(() => {
  h.switchAnswer = { status: 'pending' }
  h.asked = []
  h.enabled = []
  h.state = 'ready'
  h.run = () => null
  calls.length = 0
  last = null
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
})

describe('the registration switch gates every passkey load', () => {
  const closed: [string, SwitchAnswer][] = [
    ['pending', { status: 'pending' }],
    ['closed', { status: 'success', data: false }],
    ['missing', { status: 'success', data: null }],
    ['an error', { status: 'error', error: new Error('no function') }],
  ]
  for (const [label, answer] of closed) {
    it(`asks for no challenge while the switch is ${label}`, async () => {
      h.switchAnswer = answer
      await mount()
      expect(h.enabled.length).toBeGreaterThan(0)
      expect(h.enabled.every((e) => e === false)).toBe(true)
      expect(last!.offer).not.toBe(true)
    })
  }

  it('loads the passkey only once the switch answers open', async () => {
    h.switchAnswer = { status: 'success', data: true }
    await mount()
    expect(h.enabled.at(-1)).toBe(true)
    expect(last!.offer).toBe(true)
  })

  it('signed in, asks for neither the switch nor a challenge', async () => {
    h.switchAnswer = { status: 'success', data: true }
    await mount(false)
    expect(h.asked.every((a) => a === 'skip')).toBe(true)
    expect(h.enabled.every((e) => e === false)).toBe(true)
    expect(last!.offer).toBe(false)
  })
})

describe('a press keeps, runs, then drops unless an account was made', () => {
  beforeEach(() => {
    h.switchAnswer = { status: 'success', data: true }
  })

  it('drops the kept press when the passkey is not ready', async () => {
    h.run = () => null
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBeNull()
  })

  it('lets the kept press follow only after the account was made', async () => {
    let finish: (r: PasskeyResult) => void = () => {}
    h.run = () => new Promise<PasskeyResult>((r) => (finish = r))
    await mount()
    await press()
    // Running: kept, and neither made nor dropped yet.
    expect(calls).toEqual(['keep'])
    await act(async () => finish({ ok: true }))
    expect(calls).toEqual(['keep', 'made'])
    expect(last!.busy).toBe(true)
  })

  it('drops the kept press and says so when no account was made', async () => {
    h.run = () => Promise.resolve({ ok: false, failure: { kind: 'cancelled' } })
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.cancelled)
    expect(last!.lost).toBe(false)
  })

  it('after a lost answer, drops the press and marks it lost', async () => {
    h.run = () => Promise.resolve({ ok: false, failure: { kind: 'unknown' } })
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.lost)
    expect(last!.lost).toBe(true)
  })
})
