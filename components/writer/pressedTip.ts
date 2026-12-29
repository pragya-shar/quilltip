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
 * The account a tip pressed on this page waits for: the one that signed in
 * for it. Null when none waits. Only a look: `KeptOffer` takes the tip, and
 * checks it in full.
 */
export function tipWaitsFor(): string | null {
  try {
    const { savedAt, signedIn, account, intent } = JSON.parse(
      sessionStorage.getItem(PRESSED)!
    )
    return signedIn === true &&
      intent.kind === 'tip' &&
      intent.path === window.location.pathname &&
      Date.now() - savedAt <= KEPT_MS
      ? account || null
      : null
  } catch {
    return null
  }
}
