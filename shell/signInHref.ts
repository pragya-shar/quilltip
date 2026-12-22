import { getSafeReturnPath } from '@/lib/auth/safeReturnPath'
import { SIGN_IN_PATH } from './navigation'
import { signInAddress } from './signInAddress'

/**
 * The sign-in page's address, with the way back: written here and in
 * `signInAddress` alone, so no surface writes `/login`, `/signin` or a query
 * of its own.
 * `SIGN_IN_PATH` is `/signin` once the shell's page is in the route tree,
 * `/login` until then; the return path goes in `returnTo` (only a path on
 * this site; anything else falls back to `/`), and is left out while a
 * sign-out runs (shell/signOut/session.ts): the reader asked to leave.
 */
export function signInHref(
  returnTo?: string,
  storage: Pick<
    Storage,
    'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'
  > | null = null
): string {
  if (!returnTo) return SIGN_IN_PATH
  return signInAddress(getSafeReturnPath(returnTo), storage)
}
