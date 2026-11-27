/**
 * While a person is signing out, nothing writes a return path or a sign-in
 * intent: a page that sees "not signed in" in that moment must not send
 * them back to it after the next sign-in, or keep what they were doing for
 * the next person on this browser. The guard holds from the start of
 * sign-out until someone signs in again (or the page reloads).
 */
let signingOut = false

export function beginSigningOut() {
  signingOut = true
}

export function endSigningOut() {
  signingOut = false
}

export function isSigningOut(): boolean {
  return signingOut
}
