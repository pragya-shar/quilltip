/**
 * Whether this browser has WebAuthn. Its own module, with no WebAuthn
 * library behind it, so a page can decide to draw the passkey button
 * without loading the ceremony (`lib/passkey/ceremony.ts`).
 */

/** What the check reads: the page's globals, or a stand-in in tests. */
export type WebAuthnScope = {
  PublicKeyCredential?: unknown
  navigator?: { credentials?: unknown }
}

/**
 * A passkey is offered only where the whole ceremony can run: the page has
 * `navigator.credentials.create`, and `PublicKeyCredential` is a function,
 * which is the passkey library's own rule before any prompt
 * (`@simplewebauthn/browser` `browserSupportsWebAuthn`). WebKit on Linux
 * has an object there and passkeys work, but the library refuses: until the
 * ceremony runs without that check, such a browser is told it has no
 * passkeys, with the ways on that go with it.
 */
export function hasWebAuthn(scope: WebAuthnScope): boolean {
  return (
    typeof scope.PublicKeyCredential === 'function' &&
    typeof (scope.navigator?.credentials as { create?: unknown } | null)
      ?.create === 'function'
  )
}

export function passkeysSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    hasWebAuthn({
      PublicKeyCredential: window.PublicKeyCredential,
      navigator: typeof navigator === 'undefined' ? undefined : navigator,
    })
  )
}
