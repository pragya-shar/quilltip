/**
 * Whether this browser has WebAuthn. Its own module, with no WebAuthn
 * library behind it, so a page can decide to draw the passkey button
 * without loading the ceremony (`lib/passkey/ceremony.ts`).
 */
export function passkeysSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.create === 'function'
  )
}
