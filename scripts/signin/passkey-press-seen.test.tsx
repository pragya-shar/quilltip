// @vitest-environment happy-dom
/**
 * PasskeyChoice on /signin with the real usePasskeyAuth -> loader -> flow ->
 * ceremony chain: an instant browser refusal or unsupported check draws the
 * button as pressed for at least PROMPT_SEEN_MS before returning to idle or
 * restoring the notice, while an accepted passkey signs in at once.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROMPT_SEEN_MS } from '@/lib/passkey/promptWait'

const h = vi.hoisted(() => ({
  convex: { url: 'http://127.0.0.1:3316' },
  startAuthentication: vi.fn(),
  cancelCeremony: vi.fn(),
  browserSupports: true,
  signIn: vi.fn(async () => ({})),
  issued: 0,
}))

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: (o: unknown) => h.startAuthentication(o),
  startRegistration: vi.fn(),
  WebAuthnAbortService: { cancelCeremony: () => h.cancelCeremony() },
  WebAuthnError: class WebAuthnError extends Error {},
  browserSupportsWebAuthn: () => h.browserSupports,
}))

vi.mock('convex/react', () => ({
  useConvex: () => h.convex,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}))

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    mutation = vi.fn(async () => ({
      challengeId: `c${++h.issued}`,
      expiresAt: Date.now() + 5 * 60_000,
      options: { challenge: `ch${h.issued}` },
    }))
  },
}))

vi.mock('@/hooks/auth/useSignIn', () => ({
  useSignIn: () => h.signIn,
}))

vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))

const { PasskeyChoice } = await import('@/components/signin/PasskeyChoice')
// Warm the lazy flow module so dynamic import('@/lib/passkey/flow') resolves
// without real timers during fake-timer tests.
await import('@/lib/passkey/flow')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const onSignedIn = vi.fn()
const onFailure = vi.fn()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  h.issued = 0
  h.browserSupports = true
  h.startAuthentication.mockReset()
  h.startAuthentication.mockResolvedValue({ id: 'cred-1', rawId: 'cred-1' })
  h.cancelCeremony.mockClear()
  h.signIn.mockReset()
  h.signIn.mockResolvedValue({})
  onSignedIn.mockReset()
  onFailure.mockReset()
  Object.defineProperty(window, 'PublicKeyCredential', {
    configurable: true,
    writable: true,
    value: function PublicKeyCredential() {},
  })
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: { create: () => {}, get: () => {} },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mountReady() {
  await act(async () => {
    root.render(
      createElement(PasskeyChoice, {
        lead: true,
        onSignedIn,
        onFailure,
      })
    )
  })
  // Let the dynamic import('@/lib/passkey/flow') and initial beginSignIn settle.
  for (let i = 0; i < 40; i++) {
    const button = host.querySelector('button')
    if (button && button.getAttribute('aria-busy') === null) return button
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
    })
  }
  const button = host.querySelector('button')!
  expect(button).not.toBeNull()
  expect(button.getAttribute('aria-busy')).toBeNull()
  return button
}

describe('PasskeyChoice press-seen wait', () => {
  it('instant NotAllowedError keeps the button busy for PROMPT_SEEN_MS, then stays silent', async () => {
    const button = await mountReady()
    h.startAuthentication.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { name: 'NotAllowedError' })
    )

    await act(async () => {
      button.click()
    })
    expect(h.startAuthentication).toHaveBeenCalledTimes(1)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.getAttribute('data-loading')).toBe('true')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
    })
    expect(button.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(onSignedIn).not.toHaveBeenCalled()
    expect(onFailure).toHaveBeenLastCalledWith(null)
  })

  it('instant NotSupportedError holds busy for PROMPT_SEEN_MS, including on a repeat press', async () => {
    const button = await mountReady()
    const unsupported = () =>
      Object.assign(new Error('unsupported'), { name: 'NotSupportedError' })
    h.startAuthentication.mockRejectedValueOnce(unsupported())

    await act(async () => {
      button.click()
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(onFailure).toHaveBeenLastCalledWith(null)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(onFailure).toHaveBeenLastCalledWith(null)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(onFailure).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: 'PASSKEY_UNSUPPORTED' })
    )

    // Press again while the notice is already shown: cleared during the busy
    // window, then restored at PROMPT_SEEN_MS.
    h.startAuthentication.mockRejectedValueOnce(unsupported())
    await act(async () => {
      button.click()
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(onFailure).toHaveBeenLastCalledWith(null)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(onFailure).toHaveBeenLastCalledWith(null)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(onFailure).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: 'PASSKEY_UNSUPPORTED' })
    )
  })

  it('unsupported browser check at press time keeps the button busy for PROMPT_SEEN_MS', async () => {
    const button = await mountReady()
    h.browserSupports = false

    await act(async () => {
      button.click()
    })
    expect(h.startAuthentication).not.toHaveBeenCalled()
    expect(button.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(onFailure).toHaveBeenLastCalledWith(null)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(onFailure).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: 'PASSKEY_UNSUPPORTED' })
    )
  })

  it('accepted passkey signs in immediately without waiting PROMPT_SEEN_MS', async () => {
    const button = await mountReady()

    await act(async () => {
      button.click()
    })
    expect(onSignedIn).toHaveBeenCalledOnce()
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(null)
  })
})
