/**
 * A signed-in caller makes no passkey account: the server refuses it with
 * this code, and a page that holds a session refuses it before the system
 * sheet opens (`signedInHere`), so no passkey is saved for an account that
 * is never made. Shaped as a server refusal. Its own module, so the words
 * that name it load nothing else.
 */
export const ALREADY_SIGNED_IN = 'ALREADY_SIGNED_IN'
