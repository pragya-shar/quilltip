/**
 * Signing in, for surfaces: the sheet (`openSignIn`, `SIGN_IN_SHEET`) and
 * the sign-in page's address (`signInHref`). The shell's own first-load
 * code imports `./openSignIn` alone, so the address rules
 * (lib/auth/safeReturnPath) stay out of every page's first load; they load
 * with a surface that builds the link.
 */
export { SIGN_IN_SHEET, openSignIn } from './openSignIn'

// The sign-in page's address lives in its own module, so a server page
// can write it without loading the sheet registry (and with it the
// sign-in sheet) into that page's first load.
export { signInHref } from './signInHref'
