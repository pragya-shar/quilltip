import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { tipIntent } from '@/lib/auth/intent'
import { createFlow, type TipIntent } from '@/components/newcomer/flow'
import { words } from '@/components/newcomer/words'
import { PROMPT_SEEN_MS } from '@/lib/passkey/promptWait'

const { startRegistration } = vi.hoisted(() => ({
  startRegistration: vi.fn(),
}))

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  startRegistration,
  startAuthentication: vi.fn(),
  WebAuthnAbortService: { cancelCeremony: vi.fn() },
  WebAuthnError: class WebAuthnError extends Error {},
}))

vi.mock('@/components/newcomer/keySupport', () => ({
  keySupport: async () => 'yes',
}))

vi.mock('@/lib/passkey/support', () => ({
  passkeysSupported: () => true,
}))

vi.mock('@/lib/auth/storageProbe', () => ({
  canSaveSignInStorage: () => true,
}))

const ONE = tipIntent({
  path: '/writer/article',
  articleId: 'a1',
  writer: 'A Writer',
  amount: { cents: 100, display: '$1.00', short: '$1' },
  passage: { text: 'a line', startOffset: 0, endOffset: 6 },
}) as TipIntent

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

async function setupNewcomer() {
  vi.resetModules()
  let challengeSeq = 0
  const beginCalls: string[] = []
  const signInCalls: Array<{
    provider: string
    params: Record<string, string>
  }> = []
  let failNextSignIn = true

  vi.stubGlobal('window', {
    location: { origin: 'http://localhost:3000' },
    PublicKeyCredential: function PublicKeyCredential() {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('navigator', { onLine: true, userAgent: 'Mozilla/5.0' })
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    documentElement: {
      toggleAttribute: vi.fn(),
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
    },
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url === '/api/passkey/registration') {
        challengeSeq += 1
        const id = `ch-${challengeSeq}`
        beginCalls.push(id)
        return new Response(
          JSON.stringify({
            ok: true,
            begun: {
              challengeId: id,
              expiresAt: Date.now() + 5 * 60_000,
              options: { challenge: `nonce-${id}` },
              account: {
                contractId: 'CACCOUNT1',
                network: 'Test SDF Network ; September 2015',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`unexpected fetch: ${url}`)
    })
  )

  const signIn = vi.fn(
    async (provider: 'passkey', params: Record<string, string>) => {
      signInCalls.push({ provider, params })
      if (failNextSignIn) {
        failNextSignIn = false
        throw Object.assign(
          new Error('That did not go through. Nothing was created.'),
          {
            data: {
              code: 'PASSKEY_FAILED',
              message: 'That did not go through. Nothing was created.',
            },
          }
        )
      }
      return { signingIn: true }
    }
  )

  const convex = {
    url: 'https://example.invalid',
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name.includes('offer')) return { mode: 'grant', giftCents: 500 }
      if (name.includes('publicTipTerms')) return { perTipCents: 500 }
      if (name.includes('getCachedXlmPrice'))
        return { priceUsd: 0.12, source: 'test', fetchedAt: 0 }
      return null
    }),
    mutation: vi.fn(async () => ({})),
    action: vi.fn(async () => ({})),
    watchQuery: vi.fn(() => ({
      onUpdate: () => () => {},
      localQueryResult: () => null,
    })),
  }

  const { joinLiveServices, liveServices } =
    await import('@/components/newcomer/live/services')
  joinLiveServices({ convex: convex as never, signIn })
  const services = liveServices()
  // Stop after openAccount succeeds so the test isolates the passkey retry path.
  const opened = vi.fn()
  const wrappedServices = {
    ...services,
    support: () => 'yes' as const,
    openAccount: async (
      ...args: Parameters<typeof services.openAccount>
    ): ReturnType<typeof services.openAccount> => {
      const res = await services.openAccount(...args)
      opened(res)
      return res
    },
    deviceKey: () => new Promise<never>(() => {}),
  }
  const ui = {
    open: vi.fn(),
    close: vi.fn(),
    shown: () => null,
  }
  const lock = {
    take: () => true,
    release: vi.fn(),
    prime: () => {},
    drop: vi.fn(),
  }
  const flow = createFlow({
    services: wrappedServices,
    ui,
    lock,
    canSaveStorage: () => true,
  })
  return { flow, beginCalls, signInCalls, opened, ui }
}

describe('newcomer first-tip retry after PASSKEY_FAILED', () => {
  beforeEach(() => {
    startRegistration.mockReset()
    startRegistration.mockResolvedValue({
      id: 'cred-first-tip-1',
      rawId: 'cred-first-tip-1',
      type: 'public-key',
      response: { attestationObject: 'att1', clientDataJSON: 'cd1' },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sheet press after "That did not work. Nothing was sent." reuses the same passkey without a second credentials.create', async () => {
    const { flow, beginCalls, signInCalls, opened } = await setupNewcomer()
    expect(words.createFailed).toBe('That did not work. Nothing was sent.')

    flow.open(ONE)
    await flush()
    await flush()
    expect(flow.get()).toEqual({ name: 'start', note: null })
    expect(beginCalls).toEqual(['ch-1'])

    // Press #1: device creates passkey #1, server refuses with PASSKEY_FAILED.
    flow.create()
    await new Promise((r) => setTimeout(r, PROMPT_SEEN_MS + 40))
    expect(flow.get()).toEqual({ name: 'start', note: 'failed' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(signInCalls).toHaveLength(1)
    expect(beginCalls).toEqual(['ch-1'])

    // Press #2: reuses the exact same passkey attestation and challengeId.
    flow.create()
    await flush()
    await flush()
    expect(flow.get()).toEqual({ name: 'away' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(beginCalls).toEqual(['ch-1'])
    expect(signInCalls).toHaveLength(2)
    expect(signInCalls[1]!.params.challengeId).toBe(
      signInCalls[0]!.params.challengeId
    )
    expect(signInCalls[1]!.params.response).toBe(
      signInCalls[0]!.params.response
    )
    expect(opened).toHaveBeenCalledTimes(1)
    flow.stop()
  })

  it('bar press (pressNow) after failed note reuses the same passkey without a second credentials.create', async () => {
    const { flow, beginCalls, signInCalls } = await setupNewcomer()

    await flow.arm()
    expect(beginCalls).toEqual(['ch-1'])

    const firstEnd = vi.fn()
    expect(flow.pressNow(ONE, { done: firstEnd })).toBe(true)
    await new Promise((r) => setTimeout(r, PROMPT_SEEN_MS + 40))
    expect(firstEnd).toHaveBeenCalledWith('failed')
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(beginCalls).toEqual(['ch-1'])

    // Re-armed automatically on backToBar: next bar press reuses the same passkey.
    const secondEnd = vi.fn()
    expect(flow.pressNow(ONE, { done: secondEnd })).toBe(true)
    await flush()
    await flush()
    expect(secondEnd).toHaveBeenCalledWith('made')
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(beginCalls).toEqual(['ch-1'])
    expect(signInCalls).toHaveLength(2)
    expect(signInCalls[1]!.params.challengeId).toBe('ch-1')
    flow.stop()
  })
})
