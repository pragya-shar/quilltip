// @vitest-environment happy-dom
// "Confirm with passkey" on a page that is signed in: the page's client,
// its account check, the sign-in entry, the live services and the passkey
// flow are the real ones; the auth library's own `signIn`, the system prompt
// and the network are stand-ins.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

const lib = vi.hoisted(() => ({
  signIn: null as null | ((p: string, q?: unknown) => Promise<unknown>),
  gate: null as unknown,
  prompts: 0,
  /** What the library writes to storage when `signIn` resolves: a session
   * subject, `'unreadable'` for a corrupt token, or `null` for erased. */
  as: 'x|s2' as string | null,
}))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({
    signIn: (p: string, q?: unknown) => lib.signIn!(p, q),
  }),
  useAuthToken: () => null,
}))
vi.mock('convex/react', async (actual) => ({
  ...(await actual<typeof import('convex/react')>()),
  useConvex: () => lib.gate,
}))
vi.mock('@simplewebauthn/browser', async (actual) => ({
  ...(await actual<object>()),
  startAuthentication: async () => {
    lib.prompts += 1
    return { id: 'cred-1', response: {} }
  },
}))
vi.mock('@/lib/addMoney/keyReservation', () => ({
  browserReservationDeps: () => ({ locks: () => ({}), storage: () => null }),
  keysNotToReuse: () => new Set<string>(),
  openKeySetup: vi.fn(),
}))
vi.mock('@/lib/addMoney/deviceKey', () => ({
  deviceKeyStore: () => ({ list: async () => [], forget: async () => {} }),
  deviceKeyFor: vi.fn(),
}))
vi.mock('@/lib/stellar/v2/tab/config', () => ({
  tabConfig: () => ({
    tabContractId: 'CTAB',
    networkPassphrase: 'Test SDF Network ; September 2015',
  }),
}))
vi.mock('@/components/newcomer/keySupport', () => ({
  keySupport: async () => 'yes',
}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const ADDRESS = 'https://local.convex.cloud'
const NAME = ADDRESS.replace(/[^a-zA-Z0-9]/g, '')
const KEY = `__convexAuthJWT_${NAME}`
const REFRESH = `__convexAuthRefreshToken_${NAME}`
const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  constructor() {
    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
    }, 0)
  }
  send() {}
  close() {
    this.readyState = 3
  }
  addEventListener() {}
  removeEventListener() {}
}

let loads: string[]
let sent: string[]
const setItem = Storage.prototype.setItem
beforeEach(async () => {
  vi.resetModules()
  sessionStorage.clear()
  localStorage.clear()
  loads = []
  sent = []
  lib.prompts = 0
  lib.as = 'x|s2'
  window.history.replaceState(null, '', '/article/one')
  vi.spyOn(window.location, 'reload').mockImplementation(() => {
    loads.push('reload')
  })
  vi.spyOn(window.location, 'assign').mockImplementation((to) => {
    loads.push(`assign ${new URL(String(to), location.origin).pathname}`)
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'success',
            value: {
              challengeId: 'c1',
              options: { challenge: 'x' },
              expiresAt: Date.now() + 240_000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    )
  )
  const Pk = function PublicKeyCredential() {}
  vi.stubGlobal('PublicKeyCredential', Pk)
  ;(window as unknown as { PublicKeyCredential: unknown }).PublicKeyCredential =
    Pk
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: { get: async () => null, create: async () => null },
  })
  lib.signIn = async (provider) => {
    sent.push(provider)
    if (lib.as === null) {
      localStorage.removeItem(KEY)
      localStorage.removeItem(REFRESH)
      return { signingIn: false }
    }
    localStorage.setItem(
      KEY,
      lib.as === 'unreadable' ? 'not-a-token' : token(lib.as)
    )
    localStorage.setItem(REFRESH, 'r2')
    return { signingIn: true }
  }
}, 20_000)
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Storage.prototype.setItem = setItem
})

async function page(sub: string | null) {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const gate = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  }) as GatedConvexClient
  lib.gate = gate
  const swaps: GatedConvexClient[] = []
  gate.swap = (fresh) => swaps.push(fresh)
  const move = await import('@/lib/auth/accountMove')
  await import('@/shell/signOut/session')
  if (sub) {
    localStorage.setItem(KEY, token(sub))
    localStorage.setItem(REFRESH, 'r1')
    gate.setAuth(async () => localStorage.getItem(KEY))
    await vi.waitFor(() => expect(gate.handed).toBe(token(sub)), {
      timeout: 5_000,
    })
  }
  return { gate, swaps, move }
}

/** The first-tip sheet's press: the account's own passkey, named. */
async function confirm() {
  const { default: LiveBridge } =
    await import('@/components/newcomer/live/LiveBridge')
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(h(LiveBridge)))
  const { liveServices } = await import('@/components/newcomer/live/services')
  const live = liveServices()
  live.readySignIn?.('cred-1')
  // The challenge is here before the press, so the prompt opens in it.
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  await settle()
  return live.signInWithPasskey!({ passkey: { lost: 'cred-1' } } as never).then(
    () => 'signed in',
    () => 'not signed in'
  )
}

const settle = () => new Promise((done) => setTimeout(done, 20))

describe('confirming with the passkey', () => {
  it('on a page with no account: signs in, and loads nothing', async () => {
    await page(null)
    expect({
      answer: await confirm(),
      prompts: lib.prompts,
      sent,
      loads,
    }).toEqual({
      answer: 'signed in',
      prompts: 1,
      sent: ['passkey'],
      loads: [],
    })
  })

  it('on a page signed in as the same account: the new session is taken in place', async () => {
    const { gate, swaps } = await page('x|s1')
    expect({
      answer: await confirm(),
      prompts: lib.prompts,
      sent,
      loads,
    }).toEqual({
      answer: 'signed in',
      prompts: 1,
      sent: ['passkey'],
      loads: [],
    })
    await vi.waitFor(() => expect(gate.handed).toBe(token('x|s2')))
    expect(gate.retired ?? false).toBe(false)
    expect(swaps).toEqual([])
  })

  it('answered as another account: nothing goes on, the page loads once, and its connection never takes that account', async () => {
    const { gate, swaps } = await page('x|s1')
    lib.as = 'y|s9'
    expect(await confirm()).toBe('not signed in')
    await settle()
    expect({
      loads,
      handed: gate.handed,
      retired: gate.retired,
      swaps: swaps.length,
    }).toEqual({
      loads: ['reload'],
      handed: token('x|s1'),
      retired: true,
      swaps: 1,
    })
    expect(swaps[0]!.retired).toBe(true)
  })

  it.each([
    ['unreadable token', 'unreadable'],
    ['erased token', null],
  ])(
    'answered with %s: nothing goes on, the page retires and loads once',
    async (_label, answer) => {
      const { gate, swaps } = await page('x|s1')
      lib.as = answer
      expect(await confirm()).toBe('not signed in')
      await settle()
      expect({
        loads,
        handed: gate.handed,
        retired: gate.retired,
        swaps: swaps.length,
      }).toEqual({
        loads: ['reload'],
        handed: token('x|s1'),
        retired: true,
        swaps: 1,
      })
    }
  )

  it('with another account stored by another tab, not heard yet: sends nothing, and that session stays', async () => {
    const { gate } = await page('x|s1')
    localStorage.setItem(KEY, token('y|s9'))
    expect(await confirm()).toBe('not signed in')
    await settle()
    expect({
      sent,
      stored: localStorage.getItem(KEY),
      handed: gate.handed,
      loads: loads.length,
    }).toEqual({
      sent: [],
      stored: token('y|s9'),
      handed: token('x|s1'),
      loads: 1,
    })
  })

  it('on a retired page: sends nothing', async () => {
    const { gate } = await page('x|s1')
    gate.retired = true
    expect(await confirm()).toBe('not signed in')
    await settle()
    expect({ sent, handed: gate.handed, loads: loads.length }).toEqual({
      sent: [],
      handed: token('x|s1'),
      loads: 1,
    })
  })

  it('on /signin while holding an account: sends nothing, and loads its target', async () => {
    const { gate } = await page('x|s1')
    window.history.replaceState(null, '', '/signin?returnTo=%2Farticle%2Fone')
    expect(await confirm()).toBe('not signed in')
    await settle()
    expect({ sent, handed: gate.handed, loads }).toEqual({
      sent: [],
      handed: token('x|s1'),
      loads: ['assign /article/one'],
    })
  })

  it('a second tab of the same account takes the new session in place on its storage event', async () => {
    const { gate, swaps } = await page('x|s1')
    localStorage.setItem(KEY, token('x|s2'))
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('x|s2'),
        storageArea: localStorage,
      })
    )
    await vi.waitFor(() => expect(gate.handed).toBe(token('x|s2')))
    expect({
      retired: gate.retired ?? false,
      swaps: swaps.length,
      loads,
    }).toEqual({
      retired: false,
      swaps: 0,
      loads: [],
    })
  })
})
