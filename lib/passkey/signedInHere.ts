import { refreshStored } from '@/lib/auth/rejectedToken'
import { tokenPair } from '@/lib/payments/store'

/**
 * Whether this page holds a session: a stored session token, the one the
 * page's Convex client sends, with its refresh token stored beside it. Read
 * at the tap, with nothing awaited, so it is known while the page's sign-in
 * state still loads. A page that holds one makes no passkey account
 * (`ALREADY_SIGNED_IN`).
 *
 * A token stored alone is not a session: the auth library keeps a token
 * the server rejected when it has no refresh token to replace it. The
 * page's own sign-in state does not decide it: a session another tab has
 * just stored reads signed out here until the server confirms it, and a
 * press meanwhile must not make a second account.
 */
export const signedInHere = (): boolean =>
  tokenPair() !== null && refreshStored()
