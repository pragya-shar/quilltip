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
  passkey: false as boolean | null,
}))

vi.mock('@/hooks/read/payments', () => ({
  formatMoney: (c: number) => `$${c / 100}`,
  tipTargetOf: () => ({ kind: 'article', articleId: 'a' }),
  useBalance: () => state.balance,
  useTip: () => ({ state: { phase: 'idle' }, unavailable: state.unavailable }),
}))
vi.mock('@/lib/payments/target', () => ({ targetKey: () => 'k' }))
// The account kind is read from the profile: no backend here.
vi.mock('@/hooks/profile/useProfile', () => ({
  useProfile: () => {
    if (state.passkey === null) return { status: 'loading' }
    const saved = { username: 'reader', name: 'Reader', bio: '', avatar: null }
    return {
      status: 'ready',
      saved,
      profile: saved,
      passkeyAccount: state.passkey,
    }
  },
}))
vi.mock('@/lib/stellar/v2/tab/session-key', () => ({
  supportsWebCryptoEd25519: () => state.engine(),
}))
vi.mock('@/lib/stellar/v2/tab/idb', () => ({ openTabDb: async () => ({}) }))

import { LiveTip, type LiveTipValue } from '@/components/read/LiveTip'
import { KIND_WAIT_MS } from '@/components/read/practicePress'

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
  state.passkey = false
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

it('its first report replaces the button that has focus: focus is on the new one', async () => {
  state.balance = { status: 'ready' }
  // happy-dom lays nothing out: every element counts as shown.
  const rects = vi
    .spyOn(HTMLElement.prototype, 'getClientRects')
    .mockReturnValue([{}] as unknown as DOMRectList)
  const slot = document.createElement('div')
  slot.setAttribute('data-focus-slot', '')
  const button = (words: string) => {
    const made = document.createElement('button')
    made.textContent = words
    slot.replaceChildren(made)
    return made
  }
  document.body.append(slot)
  button('first paint').focus()
  await act(async () => {
    root.render(
      createElement(LiveTip, {
        article: ARTICLE,
        passage: null,
        onLive: (live) => void (live && button('its own')),
      })
    )
  })
  expect(slot.textContent).toBe('its own')
  expect(document.activeElement).toBe(slot.querySelector('button'))
  document.body.replaceChildren()
  rects.mockRestore()
})

describe("the account's kind with no answer", () => {
  it('an empty busy line while the profile is only slow, then plainly not available; the kind once known takes over', async () => {
    vi.useFakeTimers()
    try {
      state.balance = {
        status: 'ready',
        deviceReady: false,
        deviceKind: 'none',
      }
      state.passkey = null
      await mount()
      const PRESS = { cents: 100, display: '$1.00' }
      const waiting = last().devicePress?.(PRESS)
      // A slow profile on a phone network: still the busy line at 10 s.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      const slow = last().devicePress?.(PRESS)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(KIND_WAIT_MS - 10_000)
      })
      const late = last().devicePress?.(PRESS)
      state.passkey = false
      await mount()
      expect({
        waiting,
        slow,
        late,
        known: last().devicePress?.(PRESS),
      }).toEqual({
        waiting: '',
        slow: '',
        late: 'Tipping is not available now',
        known: null,
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
