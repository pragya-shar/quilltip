import { withFragment } from '@/lib/auth/returnPath'
import { POCKET } from '@/shell/navigation'

/**
 * Sign in, then back to the balance page: what `signInHref(POCKET.href)`
 * (shell/signIn.ts) returns, written out because that module brings the
 * sheet stack into the page's first load. A plain link, so it works with no
 * script (scripts/pocket/signed-out-landing.test.ts keeps the two equal).
 */
export const SIGN_IN_BACK = `${POCKET.signIn}?returnTo=${encodeURIComponent(POCKET.href)}`

/**
 * The same link, back to the section `hash` (`location.hash`) names: a
 * link to `/pocket#pocket-activity-writer` signs in and opens there again.
 * A fragment `withFragment` does not keep leaves `SIGN_IN_BACK` as it is.
 */
export function signInBackTo(hash: string, path: string = POCKET.href): string {
  return `${POCKET.signIn}?returnTo=${encodeURIComponent(withFragment(path, hash))}`
}
