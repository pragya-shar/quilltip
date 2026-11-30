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
 * WebAuthn is here when the page has `PublicKeyCredential` and
 * `navigator.credentials.create`. `PublicKeyCredential` is a function in
 * most engines and an object in WebKit on Linux, where passkeys work the
 * same: only its absence says no.
 */
export function hasWebAuthn(scope: WebAuthnScope): boolean {
  const pkc = scope.PublicKeyCredential
  return (
    (typeof pkc === 'function' || (typeof pkc === 'object' && pkc !== null)) &&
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
