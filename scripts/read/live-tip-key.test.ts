// @vitest-environment happy-dom
// The bar's live code always answers the key check: a check that throws,
// a device reading not in yet, and the layer's own "no Web Locks" cause.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  balance: {} as Record<string, unknown>,
  unavailable: null as string | null,
  engine: async (): Promise<boolean> => true,
}))

vi.mock('@/hooks/read/payments', () => ({
  formatMoney: (c: number) => `$${c / 100}`,
  tipTargetOf: () => ({ kind: 'article', articleId: 'a' }),
  useBalance: () => state.balance,
  useTip: () => ({ state: { phase: 'idle' }, unavailable: state.unavailable }),
}))
vi.mock('@/lib/payments/target', () => ({ targetKey: () => 'k' }))
// The account kind is read from the profile: no backend here.
vi.mock('@/hooks/profile/usePasskeyAccount', () => ({
  usePasskeyAccount: () => false,
}))
vi.mock('@/lib/stellar/v2/tab/session-key', () => ({
  supportsWebCryptoEd25519: () => state.engine(),
}))
vi.mock('@/lib/stellar/v2/tab/idb', () => ({ openTabDb: async () => ({}) }))

import { LiveTip, type LiveTipValue } from '@/components/read/LiveTip'

const ARTICLE = {
  id: 'a',
  title: 't',
  href: '/tomas/a',
  writer: { name: 'Tomás Reyes', firstName: 'Tomás' },
} as never

let root: Root
let seen: LiveTipValue[]
let rejections: unknown[]
const onRejection = (e: unknown) => void rejections.push(e)

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  seen = []
  rejections = []
  process.on('unhandledRejection', onRejection)
  state.unavailable = 'device'
  state.engine = async () => true
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  process.off('unhandledRejection', onRejection)
})

async function mount() {
  await act(async () => {
    root.render(
      createElement(LiveTip, {
        article: ARTICLE,
        passage: null,
        onLive: (v) => void (v && seen.push(v)),
      })
    )
  })
}
// The two tries are 300 ms apart.
const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 800))
  })
const last = () => seen.at(-1)!

describe("the bar's key check always answers", () => {
  it('an engine that throws on every try: "unknown" (the set-up), never left checking', async () => {
    state.balance = { status: 'ready', deviceReady: false, deviceKind: 'none' }
    state.engine = async () => {
      throw new Error('CRYPTO_UNAVAILABLE: did not finish')
    }
    await mount()
    expect(last().keyHold).toBe('checking')
    await settle()
    expect(last().keyHold).toBe('unknown')
    expect(last().keyCause).toBeNull()
    expect(rejections).toEqual([])
  })

  it('before the device reading comes, a set-up offer reads as checking', async () => {
    state.balance = { status: 'ready', device: 'loading', deviceReady: false }
    await mount()
    expect(last().keyHold).toBe('checking')
    // Not a set-up offer: nothing to wait for.
    state.unavailable = null
    await mount()
    expect(last().keyHold).toBe('unknown')
  })

  it('the layer\'s no Web Locks cause: "no", with that cause, and no check', async () => {
    const engine = vi.fn(async () => true)
    state.engine = engine
    state.balance = {
      status: 'ready',
      device: 'unavailable',
      deviceReady: false,
      deviceKind: 'storage-unavailable',
      deviceCause: 'no-lock',
    }
    await mount()
    // From the first report: never "checking", so never Set up.
    expect(seen.map((v) => v.keyHold)).not.toContain('checking')
    expect(seen[0]!.keyHold).toBe('no')
    await settle()
    expect(last().keyHold).toBe('no')
    expect(last().keyCause).toBe('no-lock')
    expect(engine).not.toHaveBeenCalled()
  })
})
