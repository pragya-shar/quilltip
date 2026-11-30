import { describe, expect, it } from 'vitest'
import { hasWebAuthn } from '@/lib/passkey/support'
import { detectSupport } from '@/components/newcomer/services'

/**
 * Whether a browser can make a passkey, read from what it has. WebKit on
 * Linux exposes `PublicKeyCredential` as an object, not a function, and
 * makes passkeys there all the same (Playwright's WebKit build 2370 on
 * Ubuntu: `typeof PublicKeyCredential` is "object", and
 * `navigator.credentials.create` returns a public-key credential).
 */

const create = async () => null
const browser = (PublicKeyCredential: unknown, credentials: unknown) => ({
  PublicKeyCredential,
  navigator: { userAgent: 'Mozilla/5.0 AppleWebKit/605.1.15', credentials },
})

describe('WebAuthn support', () => {
  it('a function, as most engines have it: yes', () => {
    const scope = browser(function PublicKeyCredential() {}, { create })
    expect(hasWebAuthn(scope)).toBe(true)
    expect(detectSupport(scope)).toBe('yes')
  })

  it('an object, as WebKit on Linux has it: yes', () => {
    const scope = browser({}, { create })
    expect(hasWebAuthn(scope)).toBe(true)
    expect(detectSupport(scope)).toBe('yes')
  })

  it('no PublicKeyCredential, or no way to create one: no', () => {
    for (const scope of [
      browser(undefined, { create }),
      browser(null, { create }),
      browser({}, undefined),
      browser({}, {}),
    ]) {
      expect(hasWebAuthn(scope)).toBe(false)
      expect(detectSupport(scope)).toBe('no')
    }
  })

  it("an app's own browser is said as such before anything else", () => {
    expect(
      detectSupport({
        PublicKeyCredential: {},
        navigator: {
          userAgent: 'Mozilla/5.0 Instagram 300.0',
          credentials: { create },
        },
      })
    ).toBe('in-app')
  })
})
