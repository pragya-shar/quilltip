/**
 * A loader that showed ready before the page was retired (lib/passkey/
 * loader.ts with the real ceremony): it shows `retired` once its renewal
 * is refused or the page is shown again, with no tap, and asks for no
 * challenge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const startRegistration = vi.fn()
vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: (o: unknown) => startRegistration(o),
  startAuthentication: vi.fn(),
  WebAuthnError: class WebAuthnError extends Error {},
  browserSupportsWebAuthn: () => true,
}))

const { createCeremony, RENEW_BEFORE_MS } =
  await import('../../lib/passkey/ceremony')
const { startPasskeyLoader } = await import('../../lib/passkey/loader')

let now = 1_000_000
const begin = vi.fn(async () => ({
  challengeId: 'c1',
  expiresAt: now + 5 * 60_000,
  options: { challenge: 'ch' } as never,
}))
const signIn = vi.fn(async () => ({}))

function fakeDoc() {
  const listeners = new Set<() => void>()
  return {
    visibilityState: 'visible',
    addEventListener: (_: 'visibilitychange', l: () => void) =>
      listeners.add(l),
    removeEventListener: (_: 'visibilitychange', l: () => void) =>
      listeners.delete(l),
    show() {
      for (const l of listeners) l()
    },
  }
}

beforeEach(() => {
  begin.mockClear()
  signIn.mockClear()
  startRegistration.mockReset()
  vi.stubGlobal('window', {
    location: { origin: 'http://localhost:4505' },
    PublicKeyCredential: function PublicKeyCredential() {},
  })
  vi.stubGlobal('navigator', { onLine: true, credentials: {} })
  vi.stubGlobal('document', { visibilityState: 'visible' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function loaderWith(retired: () => boolean) {
  const doc = fakeDoc()
  const started = startPasskeyLoader({
    supported: () => true,
    doc,
    loadFlow: async (onStale) =>
      createCeremony('register', {
        begin,
        signIn,
        now: () => now,
        onStale,
        retired,
      }),
  })!
  return { ...started, doc }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('a ready loader on a page that is then retired', () => {
  it('shows retired when its renewal is refused, with no tap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let retired = false
    const { loader, stop } = loaderWith(() => retired)
    await vi.advanceTimersByTimeAsync(0)
    expect(loader.state()).toBe('ready')
    expect(begin).toHaveBeenCalledTimes(1)
    retired = true
    // The held challenge is still usable by the clock; the renewal comes.
    now += 5 * 60_000 - RENEW_BEFORE_MS
    await vi.advanceTimersByTimeAsync(5 * 60_000 - RENEW_BEFORE_MS)
    expect(loader.state()).toBe('retired')
    expect(begin).toHaveBeenCalledTimes(1)
    expect(startRegistration).not.toHaveBeenCalled()
    stop()
  })

  it('shows retired when the page is shown again, with no tap', async () => {
    let retired = false
    const { loader, doc, stop } = loaderWith(() => retired)
    await tick()
    expect(loader.state()).toBe('ready')
    retired = true
    doc.show()
    await tick()
    expect(loader.state()).toBe('retired')
    expect(begin).toHaveBeenCalledTimes(1)
    expect(startRegistration).not.toHaveBeenCalled()
    stop()
  })

  it('a page that is not retired stays ready when shown again', async () => {
    const { loader, doc, stop } = loaderWith(() => false)
    await tick()
    doc.show()
    await tick()
    expect(loader.state()).toBe('ready')
    expect(begin).toHaveBeenCalledTimes(1)
    stop()
  })
})
