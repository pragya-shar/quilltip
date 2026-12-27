// @vitest-environment happy-dom
/**
 * Offline / stale-release guards for the lazily loaded passkey auth wiring:
 * - when `lib/passkey/authLoader` fails to load (offline or old page after a
 *   release), PasskeyChoice leaves busy with its "Passkeys did not load." line
 *   under the button, and a tap retries loading once the network returns;
 * - `forgetLostPasskey()` from `lib/passkey/lostPasskeyClear` and its re-export
 *   on `lib/passkey/lostPasskey` both clear `sessionLostStore()`.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  forgetLostPasskey as forgetFromClear,
  LOST_PASSKEY_KEY,
} from '@/lib/passkey/lostPasskeyClear'
import {
  forgetLostPasskey as forgetFromFull,
  sessionLostStore,
} from '@/lib/passkey/lostPasskey'

const state = vi.hoisted(() => ({
  convex: { url: 'http://127.0.0.1:3316' },
  failLoad: true,
  attempts: 0,
  loaderState: 'ready' as const,
}))

vi.mock('convex/react', () => ({
  useConvex: () => state.convex,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}))

vi.mock('@/hooks/auth/useSignIn', () => ({
  useSignIn: () => vi.fn(async () => ({})),
}))

vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))

vi.mock('@/lib/passkey/support', () => ({
  passkeysSupported: () => true,
}))

vi.mock('@/lib/passkey/authLoader', () => ({
  startAuthPasskeyLoader: () => {
    state.attempts += 1
    if (state.failLoad) throw new Error('ChunkLoadError: offline')
    return {
      loader: {
        start: () => {},
        run: () => null,
        refresh: () => {},
        cancel: () => false,
        state: () => state.loaderState,
        subscribe: () => () => {},
        dispose: () => {},
      },
      stop: () => {},
      failureOf: () => null,
    }
  },
}))

const { PasskeyChoice } = await import('@/components/signin/PasskeyChoice')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  state.failLoad = true
  state.attempts = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  host.remove()
  window.sessionStorage.clear()
})

describe('PasskeyChoice when authLoader fails to load', () => {
  it('shows the under-button failure line and retries loading on tap', async () => {
    await act(async () => {
      root.render(
        createElement(PasskeyChoice, {
          lead: true,
          onSignedIn: vi.fn(),
          onFailure: vi.fn(),
        })
      )
    })
    await vi.waitFor(() => {
      expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
        'Passkeys did not load. Tap to try again, or use your email.'
      )
    })
    const button = host.querySelector('button')!
    expect(button.getAttribute('aria-busy')).toBeNull()
    expect(state.attempts).toBe(1)

    // Network returns; tapping retries loading authLoader and clears the line.
    state.failLoad = false
    await act(async () => {
      button.click()
    })
    await vi.waitFor(() => {
      expect(state.attempts).toBe(2)
      expect(host.querySelector('#signin-passkey-note')).toBeNull()
      expect(button.getAttribute('aria-busy')).toBeNull()
    })
  })
})

describe('forgetLostPasskey split', () => {
  it('clears the stored lost passkey via both lostPasskeyClear and lostPasskey', () => {
    const store = sessionLostStore(window.sessionStorage)
    const kept = {
      credentialId: 'credAAAAAAAAAAAAAAAAAAAA',
      answerExpiresAt: Date.now() + 60_000,
      challengeId: null,
    }
    store.write(kept)
    expect(window.sessionStorage.getItem(LOST_PASSKEY_KEY)).not.toBeNull()
    forgetFromClear()
    expect(window.sessionStorage.getItem(LOST_PASSKEY_KEY)).toBeNull()
    expect(store.read()).toBeNull()

    store.write(kept)
    expect(window.sessionStorage.getItem(LOST_PASSKEY_KEY)).not.toBeNull()
    forgetFromFull()
    expect(window.sessionStorage.getItem(LOST_PASSKEY_KEY)).toBeNull()
    expect(store.read()).toBeNull()
  })
})
