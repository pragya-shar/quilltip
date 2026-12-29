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

type Waiting = { account: string; articleId: string }

function waiting(): Waiting | null {
  try {
    const { savedAt, signedIn, account, intent } = JSON.parse(
      sessionStorage.getItem(PRESSED)!
    )
    return signedIn === true &&
      account &&
      intent.kind === 'tip' &&
      intent.path === window.location.pathname &&
      Date.now() - savedAt <= KEPT_MS
      ? { account, articleId: intent.articleId }
      : null
  } catch {
    return null
  }
}

/**
 * The account a tip pressed on this page waits for: the one that signed in
 * for it. Null when none waits. Only a look: `KeptOffer` takes the tip, and
 * checks it in full.
 */
export const tipWaitsFor = () => waiting()?.account ?? null

/** The article that tip is for. */
export const waitingArticle = () => waiting()?.articleId ?? null

/** The page cannot say whether that article can still be tipped. */
export const CHECK_FAILED = 'Quilltip could not check that article just now.'
