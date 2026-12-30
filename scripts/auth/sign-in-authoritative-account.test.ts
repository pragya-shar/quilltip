// @vitest-environment happy-dom
/**
 * Authoritative sign-in account attribution (zero localStorage reads):
 * 1. `GatedConvexClient.action('auth:signIn')` extracts `tokenAccount` from
 *    the server response's `tokens.token` and `enter()` returns it as
 *    `signedInAccount` even when another tab simultaneously overwrote
 *    `localStorage` with a different account.
 * 2. Overlapping sign-ins on the same client/gate drop any kept intent and
 *    return no `signedInAccount` in either completion order.
 * 3. `createCeremony` (`signIn` & `register`) carries `signedInAccount` from
 *    `deliver`'s `signIn` resolution straight into `PasskeyResult`, never
 *    reading `localStorage`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexReactClient } from 'convex/react'
import { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { enter } from '@/lib/auth/accountMove'
import {
  INTENT_KEY,
  clearIntent,
  saveIntent,
  tipIntent,
} from '@/lib/auth/intent'
import { createCeremony } from '@/lib/passkey/ceremony'

const webauthnMock = vi.hoisted(() => ({
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}))

vi.mock('@simplewebauthn/browser', () => ({
  WebAuthnError: class WebAuthnError extends Error {
    code = ''
  },
  browserSupportsWebAuthn: () => true,
  startAuthentication: (...args: unknown[]) =>
    webauthnMock.startAuthentication(...args),
  startRegistration: (...args: unknown[]) =>
    webauthnMock.startRegistration(...args),
}))

const TEST_URL = 'https://unit-test-123.convex.cloud'
const NS = TEST_URL.replace(/[^a-zA-Z0-9]/g, '')
const TOKEN_KEY = `__convexAuthJWT_${NS}`
const REFRESH_KEY = `__convexAuthRefreshToken_${NS}`

const jwt = (sub: string) =>
  `hdr.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`

const TIP = tipIntent({
  path: '/theo/leave-it-overnight',
  articleId: 'j57a8b9c0d1e2f3',
  passage: { text: 'Leave it overnight.', startOffset: 10, endOffset: 29 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Theo Marsh',
})!

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL = TEST_URL
  localStorage.clear()
  sessionStorage.clear()
  clearIntent()
  webauthnMock.startAuthentication.mockReset()
  webauthnMock.startRegistration.mockReset()
  ;(
    window as unknown as { PublicKeyCredential?: unknown }
  ).PublicKeyCredential = function PublicKeyCredential() {}
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: { create: vi.fn(), get: vi.fn() },
  })
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ status: 'success', value: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  )
})

afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  clearIntent()
  vi.restoreAllMocks()
})

describe('GatedConvexClient.action + enter() authoritative account', () => {
  it('returns the account from auth:signIn server tokens when stored intact, and rejects as SupersededSignIn (never claiming B) if another tab wrote B to localStorage', async () => {
    const client = new GatedConvexClient(TEST_URL)
    const spy = vi
      .spyOn(ConvexReactClient.prototype, 'action')
      .mockResolvedValue({
        tokens: { token: jwt('user-a|sess-1'), refreshToken: 'r1|sess-1' },
      } as never)

    // 1. Clean write: authoritative signedInAccount comes strictly from server tokens.
    const clean = await enter(
      client,
      async () => {
        const res = (await client.action(
          'auth:signIn' as never,
          {} as never
        )) as { tokens?: { token: string; refreshToken: string } } | undefined
        if (res?.tokens) {
          localStorage.setItem(TOKEN_KEY, res.tokens.token)
          localStorage.setItem(REFRESH_KEY, res.tokens.refreshToken)
        }
        return { signingIn: true }
      },
      'password',
      { flow: 'signIn' }
    )
    expect(spy).toHaveBeenCalledTimes(1)
    expect(clean).toEqual({ signingIn: true, signedInAccount: 'user-a' })

    // 2. Another tab overwrote storage with B instead of A's pair landing:
    //    enter() rejects with SupersededSignIn and never returns signedInAccount: 'user-b'.
    localStorage.clear()
    await expect(
      enter(
        client,
        async () => {
          await client.action('auth:signIn' as never, {} as never)
          localStorage.setItem(TOKEN_KEY, jwt('user-b|sess-9'))
          localStorage.setItem(REFRESH_KEY, 'r9|sess-9')
          return { signingIn: true }
        },
        'password',
        { flow: 'signIn' }
      )
    ).rejects.toMatchObject({
      name: 'SupersededSignIn',
      data: { reason: 'another-account', created: false },
    })
    await client.close()
  })

  it('omits signedInAccount when auth:signIn returns no token or a malformed token', async () => {
    const client = new GatedConvexClient(TEST_URL)
    vi.spyOn(ConvexReactClient.prototype, 'action')
      .mockResolvedValueOnce({ tokens: null } as never)
      .mockResolvedValueOnce({
        tokens: { token: 'not-a-jwt', refreshToken: 'r1|s1' },
      } as never)

    // Even if localStorage holds a valid token from elsewhere, enter() never reads it.
    const first = await enter(
      client,
      async () => {
        await client.action('auth:signIn' as never, {} as never)
        localStorage.setItem(TOKEN_KEY, jwt('user-b|sess-9'))
        return { signingIn: false }
      },
      'passkey',
      { flow: 'register' }
    )
    expect(first.signedInAccount).toBeUndefined()

    const second = await enter(
      client,
      async () => {
        await client.action('auth:signIn' as never, {} as never)
        return { signingIn: true }
      },
      'passkey',
      { flow: 'register' }
    )
    expect(second.signedInAccount).toBeUndefined()
    await client.close()
  })

  it('drops the kept press and omits signedInAccount for BOTH overlapping sign-ins in either completion order', async () => {
    for (const firstFinishesFirst of [true, false]) {
      localStorage.clear()
      sessionStorage.clear()
      expect(saveIntent(TIP)).toBe(true)

      const client = new GatedConvexClient(TEST_URL)
      const d1 = deferred<{ tokens: { token: string; refreshToken: string } }>()
      const d2 = deferred<{ tokens: { token: string; refreshToken: string } }>()
      vi.spyOn(ConvexReactClient.prototype, 'action')
        .mockReturnValueOnce(d1.promise as never)
        .mockReturnValueOnce(d2.promise as never)

      const storeTokens = async () => {
        const res = (await client.action(
          'auth:signIn' as never,
          {} as never
        )) as { tokens?: { token: string; refreshToken: string } } | undefined
        if (res?.tokens) {
          localStorage.setItem(TOKEN_KEY, res.tokens.token)
          localStorage.setItem(REFRESH_KEY, res.tokens.refreshToken)
        }
        return { signingIn: Boolean(res?.tokens) }
      }
      const p1 = enter(client, storeTokens, 'passkey', { flow: 'register' })
      const p2 = enter(client, storeTokens, 'passkey', { flow: 'register' })

      // Overlap immediately drops the kept intent.
      expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()

      if (firstFinishesFirst) {
        d1.resolve({
          tokens: { token: jwt('user-a|s1'), refreshToken: 'r1|s1' },
        })
        const r1 = await p1
        d2.resolve({
          tokens: { token: jwt('user-b|s2'), refreshToken: 'r2|s2' },
        })
        const r2 = await p2
        expect(r1.signedInAccount).toBeUndefined()
        expect(r2.signedInAccount).toBeUndefined()
      } else {
        d2.resolve({
          tokens: { token: jwt('user-b|s2'), refreshToken: 'r2|s2' },
        })
        const r2 = await p2
        d1.resolve({
          tokens: { token: jwt('user-a|s1'), refreshToken: 'r1|s1' },
        })
        await expect(p1).rejects.toMatchObject({ name: 'SupersededSignIn' })
        expect(r2.signedInAccount).toBeUndefined()
      }

      // After both settle, a subsequent clean single sign-in works again.
      localStorage.clear()
      vi.spyOn(ConvexReactClient.prototype, 'action').mockResolvedValueOnce({
        tokens: { token: jwt('user-c|s3'), refreshToken: 'r3|s3' },
      } as never)
      const r3 = await enter(client, storeTokens, 'passkey', {
        flow: 'register',
      })
      expect(r3.signedInAccount).toBe('user-c')
      await client.close()
    }
  })
})

describe('createCeremony carries signedInAccount from deliver()', () => {
  it('attaches signedInAccount on passkey signIn without reading localStorage', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('user-b|wrong-storage'))
    webauthnMock.startAuthentication.mockResolvedValue({
      id: 'cred-a',
      response: {},
    })
    const ceremony = createCeremony('signIn', {
      begin: async () => ({
        challengeId: 'ch-1',
        options: { challenge: 'abc' },
        expiresAt: Date.now() + 60_000,
      }),
      signIn: async () => ({ signingIn: true, signedInAccount: 'user-a' }),
    })
    await ceremony.prepare()
    const result = await ceremony.run()
    expect(result).toEqual({
      ok: true,
      credentialId: 'cred-a',
      signedInAccount: 'user-a',
    })
  })

  it('attaches signedInAccount alongside Stellar account on passkey register', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('user-b|wrong-storage'))
    webauthnMock.startRegistration.mockResolvedValue({
      id: 'cred-new',
      response: {},
    })
    const stellar = { contractId: 'C' + 'A'.repeat(55), network: 'testnet' }
    const ceremony = createCeremony('register', {
      begin: async () => ({
        challengeId: 'ch-2',
        options: { challenge: 'def' },
        expiresAt: Date.now() + 60_000,
        account: stellar,
      }),
      signIn: async () => ({ signingIn: true, signedInAccount: 'user-new' }),
    })
    await ceremony.prepare()
    const result = await ceremony.run()
    expect(result).toEqual({
      ok: true,
      credentialId: 'cred-new',
      account: stellar,
      signedInAccount: 'user-new',
    })
  })
})
