import { ConvexError } from 'convex/values'

export const KEY_UNPROTECTED_MESSAGE =
  'Quick tips need a protected key. This key wasn’t accepted.'

/** The flag is a client declaration. It cannot attest to the key’s storage. */
export function requireProtectedKey(extractable: boolean | undefined): void {
  if (extractable !== false) {
    throw new ConvexError({
      code: 'TAB_KEY_UNPROTECTED',
      message: KEY_UNPROTECTED_MESSAGE,
    })
  }
}
