/**
 * A sign-in while this browser still holds a session ends that session
 * first. Convex Auth stores a new account's token over a held one without
 * telling the page's Convex client, which then keeps acting as the earlier
 * account until its next token fetch. A sign-out first, finished before the
 * sign-in starts, makes every sign-in start from signed out: the client
 * drops the earlier session (`clearAuth`) and takes the new one.
 */

/**
 * No sign-in was made, because the session held here did not end cleanly.
 * `stillSignedIn` says what is true afterwards: the earlier session is
 * still held here, or this browser is now signed out. Each screen says
 * which (lib/auth/authErrors.ts). A TypeError, so a screen with no copy of
 * its own shows its connection copy.
 */
export class SignOutUnfinished extends TypeError {
  constructor(readonly stillSignedIn: boolean) {
    super('The session held here did not end, so no sign-in was made.')
    this.name = 'SignOutUnfinished'
  }
}

/** A sign-in that failed after its sign-out first had ended the earlier
 * session: the failure is the sign-in's own, and this browser is now
 * signed out. */
export const signedOutFirst = (error: unknown): boolean =>
  (error as { signedOutFirst?: boolean } | null)?.signedOutFirst === true

export type SignOutFirst = {
  /** Whether a session token is held now (in memory or in storage). */
  held: () => boolean
  /** The app's sign-out of the held session; true when it ended here. */
  signOut: () => Promise<boolean>
  /** True once the page's Convex client has dropped the session; false
   * when that was not seen within its limit. */
  clientSignedOut: () => Promise<boolean>
}

/**
 * `signIn`, preceded by a finished sign-out whenever a session is held.
 * A sign-out that did not end, a client that kept the session, or a
 * session held again by the time it ended (another tab signed in
 * meanwhile) stops the sign-in with `SignOutUnfinished`: never a sign-in
 * over a held session.
 */
export function signInAfterSignOut<A extends unknown[], R>(
  first: SignOutFirst,
  signIn: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
  return async (...args) => {
    if (!first.held()) return signIn(...args)
    if (
      !(await first.signOut()) ||
      !(await first.clientSignedOut()) ||
      first.held()
    )
      throw new SignOutUnfinished(first.held())
    try {
      return await signIn(...args)
    } catch (error) {
      if (typeof error === 'object' && error !== null)
        Object.assign(error, { signedOutFirst: true })
      throw error
    }
  }
}
