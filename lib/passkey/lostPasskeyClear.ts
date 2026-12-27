/** Storage key for this tab's lost passkey (`lib/passkey/lostPasskey.ts`). */
export const LOST_PASSKEY_KEY = 'quilltip:passkey:lost'

/**
 * Forgets this tab's lost passkey: on any sign-in (`signInSession`), since a
 * record is only ever written while signed out, so it never passes to the
 * next person who uses this tab.
 */
export function forgetLostPasskey(): void {
  try {
    if (typeof window !== 'undefined')
      window.sessionStorage.removeItem(LOST_PASSKEY_KEY)
  } catch {
    // Nothing kept is the safe reading.
  }
}
