/** Where a tab keeps what a reader pressed before signing in (INTENT_KEY,
 * lib/auth/intentStore), as text: the page's first load carries none of it. */
const PRESSED = 'quilltip:sign-in-intent'
/** How long it is kept there (INTENT_TTL_MS). */
const KEPT_MS = 30 * 60_000

/** Something was pressed before signing in, on any page. */
export function anyPressed(): boolean {
  try {
    return !!sessionStorage.getItem(PRESSED)
  } catch {
    return false
  }
}

/**
 * A tip pressed on this page waits to be offered again, to the reader who
 * signed in for it. Only a look: `KeptOffer` takes it, and checks it in full.
 */
export function tipWaits(): boolean {
  try {
    const { savedAt, signedIn, intent } = JSON.parse(
      sessionStorage.getItem(PRESSED)!
    )
    return (
      signedIn === true &&
      intent.kind === 'tip' &&
      intent.path === window.location.pathname &&
      Date.now() - savedAt <= KEPT_MS
    )
  } catch {
    return false
  }
}
