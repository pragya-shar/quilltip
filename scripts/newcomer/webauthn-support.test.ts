import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasWebAuthn, passkeysSupported } from '@/lib/passkey/support'
import { detectSupport } from '@/components/newcomer/services'

/**
 * A passkey is offered only where the whole ceremony can run. The passkey
 * library (`@simplewebauthn/browser`, `browserSupportsWebAuthn`) refuses
 * before any prompt unless `PublicKeyCredential` is a function. WebKit on
 * Linux exposes it as an object (Playwright's WebKit build 2370 on Ubuntu),
 * so there the answer is no passkeys until the ceremony runs without that
 * check.
 */

const create = async () => null
const browser = (PublicKeyCredential: unknown, credentials: unknown) => ({
  PublicKeyCredential,
  navigator: { userAgent: 'Mozilla/5.0 AppleWebKit/605.1.15', credentials },
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WebAuthn support', () => {
  it('a function, as most engines have it: yes', () => {
    const scope = browser(function PublicKeyCredential() {}, { create })
    expect(hasWebAuthn(scope)).toBe(true)
    expect(detectSupport(scope)).toBe('yes')
  })

  it("an object, as WebKit on Linux has it: no, by the passkey library's rule", () => {
    const scope = browser({}, { create })
    expect(hasWebAuthn(scope)).toBe(false)
    expect(detectSupport(scope)).toBe('no')
  })

  it('no PublicKeyCredential, or no way to create one: no', () => {
    for (const scope of [
      browser(undefined, { create }),
      browser(null, { create }),
      browser(function PublicKeyCredential() {}, undefined),
      browser(function PublicKeyCredential() {}, {}),
    ]) {
      expect(hasWebAuthn(scope)).toBe(false)
      expect(detectSupport(scope)).toBe('no')
    }
  })

  it("an app's own browser is said as such before anything else", () => {
    expect(
      detectSupport({
        PublicKeyCredential: function PublicKeyCredential() {},
        navigator: {
          userAgent: 'Mozilla/5.0 Instagram 300.0',
          credentials: { create },
        },
      })
    ).toBe('in-app')
  })

  it('the sign-in page reads the same rule from the page', () => {
    vi.stubGlobal('navigator', { credentials: { create } })
    vi.stubGlobal('window', { PublicKeyCredential: {} })
    expect(passkeysSupported()).toBe(false)
    vi.stubGlobal('window', {
      PublicKeyCredential: function PublicKeyCredential() {},
    })
    expect(passkeysSupported()).toBe(true)
    vi.stubGlobal('navigator', { credentials: {} })
    expect(passkeysSupported()).toBe(false)
  })
})
