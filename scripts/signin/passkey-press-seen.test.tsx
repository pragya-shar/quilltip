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
import { AUTH_MESSAGES } from '@/lib/auth/authErrors'
import { INSTANT_REFUSAL_MS } from '@/lib/passkey/promptSeen'
import { PROMPT_SEEN_MS } from '@/lib/passkey/promptWait'

const UNUSED_LINE =
  'No passkey was used, so you are not signed in. Tap to try again, or use your email.'

const h = vi.hoisted(() => ({
  convex: { url: 'http://127.0.0.1:3316' },
  startAuthentication: vi.fn(),
  cancelCeremony: vi.fn(),
  browserSupports: true,
  signIn: vi.fn(async () => ({})),
  issued: 0,
  beginImpl: null as null | (() => Promise<unknown>),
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

vi.mock('@/components/newcomer/live/passkeyHttp', () => ({
  passkeyMutation: vi.fn(async () => {
    if (h.beginImpl) return h.beginImpl()
    return {
      challengeId: `c${++h.issued}`,
      expiresAt: Date.now() + 5 * 60_000,
      options: { challenge: `ch${h.issued}` },
    }
  }),
}))

vi.mock('@/hooks/auth/useSignIn', () => ({
  useSignIn: () => h.signIn,
}))

vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))

const { PasskeyChoice } = await import('@/components/signin/PasskeyChoice')
// Warm the lazy loader and flow modules so dynamic imports resolve without
// real timers during fake-timer tests.
await import('@/lib/passkey/authLoader')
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
  h.beginImpl = null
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
  vi.restoreAllMocks()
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
  it('instant NotAllowedError keeps the button busy for PROMPT_SEEN_MS, shows the line under the button with no focus move, and clears it on the next press', async () => {
    const button = await mountReady()
    button.focus()
    expect(document.activeElement).toBe(button)
    h.startAuthentication.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { name: 'NotAllowedError' })
    )

    await act(async () => {
      button.click()
    })
    expect(h.startAuthentication).toHaveBeenCalledTimes(1)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.getAttribute('data-loading')).toBe('true')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(onSignedIn).not.toHaveBeenCalled()
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(null)
    expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
      UNUSED_LINE
    )
    expect(button.getAttribute('aria-describedby')).toBe('signin-passkey-note')
    // Focus stays on the button; never jumps to a notice above the form.
    expect(document.activeElement).toBe(button)

    // Next press clears the line right away during the busy window.
    h.startAuthentication.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { name: 'NotAllowedError' })
    )
    await act(async () => {
      button.click()
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    })
    expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
      UNUSED_LINE
    )
  })

  it('a real prompt closed at or after INSTANT_REFUSAL_MS says nothing under the button', async () => {
    const button = await mountReady()
    let fail!: (error: Error) => void
    h.startAuthentication.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject))
    )

    await act(async () => {
      button.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INSTANT_REFUSAL_MS)
    })
    fail(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(host.querySelector('#signin-passkey-note')).toBeNull()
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

  it('a press that reloads a stale challenge clears the old under-button line immediately', async () => {
    // The page's clock, moved on below. The page reads `Date.now` once, when
    // it mounts, so the clock is replaced before that.
    const realNow = Date.now.bind(Date)
    let asleepMs = 0
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + asleepMs)
    const button = await mountReady()
    h.startAuthentication.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { name: 'NotAllowedError' })
    )

    await act(async () => {
      button.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    })
    // Wait for the post-run refresh to settle into ready with a new challenge.
    for (let i = 0; i < 10 && button.getAttribute('aria-busy') !== null; i++) {
      await act(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve))
      })
    }
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
      UNUSED_LINE
    )

    // The device sleeps for the challenge's whole life and no renewal timer
    // runs: the next press cannot start WebAuthn and instead reloads the
    // challenge (run() === null).
    asleepMs = 5 * 60_000

    // Hold the reload triggered by the next press so we inspect both during
    // loading and once the fresh challenge lands.
    let finishReload!: (value: unknown) => void
    h.beginImpl = () =>
      new Promise((resolve) => {
        finishReload = resolve
      })
    await act(async () => {
      button.click()
    })
    // run() returned null and moved the loader into 'loading'; the old line
    // must be gone right away, not left behind while reloading.
    expect(h.startAuthentication).toHaveBeenCalledTimes(1)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    await act(async () => {
      finishReload({
        challengeId: `c${++h.issued}`,
        expiresAt: Date.now() + 5 * 60_000,
        options: { challenge: `ch${h.issued}` },
      })
      await new Promise<void>((resolve) => setImmediate(resolve))
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(host.querySelector('#signin-passkey-note')).toBeNull()
  })

  it('a retry tap after challenge renewal fails clears the old under-button line', async () => {
    const button = await mountReady()
    h.startAuthentication.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { name: 'NotAllowedError' })
    )
    // Post-refusal renewal fails, moving the loader to 'failed'.
    h.beginImpl = async () => {
      throw new Error('network down')
    }

    await act(async () => {
      button.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    })
    for (let i = 0; i < 10 && button.getAttribute('aria-busy') !== null; i++) {
      await act(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve))
      })
    }
    expect(host.querySelector('#signin-passkey-note')?.textContent).toContain(
      'Passkeys did not load.'
    )

    // Tap to retry loading: run() returns null and restarts loading. Once ready,
    // the stale unused line from before the failure must not resurface.
    let finishReload!: (value: unknown) => void
    h.beginImpl = () =>
      new Promise((resolve) => {
        finishReload = resolve
      })
    await act(async () => {
      button.click()
    })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    await act(async () => {
      finishReload({
        challengeId: `c${++h.issued}`,
        expiresAt: Date.now() + 5 * 60_000,
        options: { challenge: `ch${h.issued}` },
      })
      await new Promise<void>((resolve) => setImmediate(resolve))
    })
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(host.querySelector('#signin-passkey-note')).toBeNull()
  })

  it('when the network goes away right after the press, the failure words still show synchronously with no extra fetch', async () => {
    const button = await mountReady()
    const fetchSpy = vi.fn(() => Promise.reject(new TypeError('offline')))
    vi.stubGlobal('fetch', fetchSpy)
    const onlineDesc = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    })
    try {
      // Device answers, then the sign-in send fails because the network dropped
      // right after the press: failure copy is already in memory from authLoader.
      h.signIn.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await act(async () => {
        button.click()
      })
      expect(onFailure).toHaveBeenLastCalledWith({
        field: null,
        code: 'PASSKEY_OFFLINE',
        message: AUTH_MESSAGES.network,
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      // Instant refusal with the network gone right after the press also shows
      // its notice right when PROMPT_SEEN_MS ends (never after the button rests).
      for (
        let i = 0;
        i < 10 && button.getAttribute('aria-busy') !== null;
        i++
      ) {
        await act(async () => {
          await new Promise<void>((resolve) => setImmediate(resolve))
        })
      }
      h.startAuthentication.mockRejectedValueOnce(
        Object.assign(new Error('unsupported'), { name: 'NotSupportedError' })
      )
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
        expect.objectContaining({
          code: 'PASSKEY_UNSUPPORTED',
          message: expect.stringContaining('cannot use passkeys'),
        })
      )
      expect(fetchSpy).not.toHaveBeenCalled()

      // Instant NotAllowedError with the network gone right after the press
      // keeps the 500 ms press and shows the under-button line as busy ends.
      h.startAuthentication.mockRejectedValueOnce(
        Object.assign(new Error('refused'), { name: 'NotAllowedError' })
      )
      await act(async () => {
        button.click()
      })
      expect(button.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('#signin-passkey-note')).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
      })
      expect(button.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('#signin-passkey-note')).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(button.getAttribute('aria-busy')).toBeNull()
      expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
        UNUSED_LINE
      )
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      if (onlineDesc) Object.defineProperty(navigator, 'onLine', onlineDesc)
      else Reflect.deleteProperty(navigator, 'onLine')
    }
  })
})
