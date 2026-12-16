import { refreshStored } from '@/lib/auth/rejectedToken'
import { paymentsStore, tokenPair } from '@/lib/payments/store'

/**
 * Whether this page holds a session: a stored session token, the one the
 * page's Convex client sends, with its refresh token stored beside it. Read
 * at the tap, with nothing awaited, so it is known while the page's sign-in
 * state still loads. A page that holds one makes no passkey account
 * (`ALREADY_SIGNED_IN`).
 *
 * A token stored alone is not a session: the auth library keeps a token
 * the server rejected when it has no refresh token to replace it, and the
 * page reads signed out. Once the page's sign-in state has loaded as
 * signed out, no stored token counts either: the server has answered for
 * this page, and it still refuses a caller whose session lives.
 */
export const signedInHere = (): boolean =>
  paymentsStore.get().auth !== 'signed-out' &&
  tokenPair() !== null &&
  refreshStored()
