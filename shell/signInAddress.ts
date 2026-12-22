import { SIGN_IN_PATH } from './navigation'
import { isSigningOut } from './signOut/state'

/**
 * The sign-in page's address, with the way back to a path of this site that
 * the caller wrote itself: an article's own address, never one read from a
 * query or typed by a person (`signInHref` checks those first). The sign-in
 * page checks every return path it is given (lib/auth/returnPath.ts), so
 * leaving the check out here gives nobody another way back; it keeps the
 * check's code out of the article's first load.
 */
export function signInAddress(
  ownPath: string,
  storage: Parameters<typeof isSigningOut>[0] = null
): string {
  return isSigningOut(storage)
    ? SIGN_IN_PATH
    : `${SIGN_IN_PATH}?returnTo=${encodeURIComponent(ownPath)}`
}
