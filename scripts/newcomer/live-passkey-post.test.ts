import { afterEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { api } from '@/convex/_generated/api'

/**
 * The live services with the real passkey flow (lib/passkey/flow.ts): a
 * sign-in bound to one passkey asks Convex for its challenge over plain
 * HTTP, at the page's own Convex deployment (`convex.url`), with no session
 * header.
 */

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

const DEPLOYMENT = 'https://quiet-fox-123.convex.cloud'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the live passkey calls', () => {
  it("a bound sign-in's challenge is posted to the page's Convex deployment, with no session", async () => {
    const items = new Map<string, string>()
    vi.stubGlobal('window', {
      location: { origin: 'https://quilltip.example' },
      sessionStorage: {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => void items.set(k, v),
        removeItem: (k: string) => void items.delete(k),
      },
    })
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'success',
            value: {
              challengeId: 'c1',
              options: { challenge: 'x' },
              expiresAt: Date.now() + 60_000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    )
    vi.stubGlobal('fetch', fetchImpl)
    const m = await import('@/components/newcomer/live/services')
    m.joinLiveServices({
      convex: { url: DEPLOYMENT } as never,
      signIn: vi.fn(),
    })
    // A passkey whose answer was lost: the sign-in bound to it is made
    // ready at once (its challenge asked for), then its tap.
    await m
      .liveServices()
      .signInWithPasskey?.({ passkey: { lost: 'cred-1' } })
      .catch(() => {})
    await new Promise((r) => setTimeout(r, 0))
    const posts = fetchImpl.mock.calls as unknown as [string, RequestInit][]
    expect(posts.length).toBeGreaterThan(0)
    const [url, init] = posts[0]!
    expect(url).toBe(`${DEPLOYMENT}/api/mutation`)
    expect(JSON.parse(init.body as string)).toMatchObject({
      path: getFunctionName(api.passkeys.beginSignIn),
      args: [{ origin: 'https://quilltip.example', credentialId: 'cred-1' }],
    })
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
  })

  it('a sign-in with no passkey named asks for its challenge with no passkey, and opens no prompt before it is here', async () => {
    const items = new Map<string, string>()
    // A browser that makes passkeys: the prompt is held back only by the
    // challenge not being here yet.
    const PublicKeyCredential = function PublicKeyCredential() {}
    const credentials = { get: vi.fn(), create: vi.fn() }
    vi.stubGlobal('PublicKeyCredential', PublicKeyCredential)
    vi.stubGlobal('navigator', { credentials })
    vi.stubGlobal('window', {
      PublicKeyCredential,
      location: { origin: 'https://quilltip.example' },
      sessionStorage: {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => void items.set(k, v),
        removeItem: (k: string) => void items.delete(k),
      },
    })
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'success',
            value: {
              challengeId: 'c2',
              options: { challenge: 'y' },
              expiresAt: Date.now() + 60_000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    )
    vi.stubGlobal('fetch', fetchImpl)
    vi.resetModules()
    const m = await import('@/components/newcomer/live/services')
    m.joinLiveServices({
      convex: { url: DEPLOYMENT } as never,
      signIn: vi.fn(),
    })
    const first = await m
      .liveServices()
      .signInAnyPasskey?.()
      .then(
        () => 'signed in',
        (error: { kind?: string }) => error.kind
      )
    await new Promise((r) => setTimeout(r, 0))
    const posts = fetchImpl.mock.calls as unknown as [string, RequestInit][]
    expect({
      first,
      prompts: credentials.get.mock.calls.length,
      url: posts[0]?.[0],
      body: JSON.parse((posts[0]?.[1].body as string) ?? 'null'),
    }).toEqual({
      first: 'not-ready',
      prompts: 0,
      url: `${DEPLOYMENT}/api/mutation`,
      body: expect.objectContaining({
        path: getFunctionName(api.passkeys.beginSignIn),
        args: [{ origin: 'https://quilltip.example' }],
      }),
    })
  })
})
