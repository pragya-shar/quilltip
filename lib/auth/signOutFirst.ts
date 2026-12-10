/**
 * A sign-in while this browser still holds a session ends that session
 * first. Convex Auth stores a new account's token over a held one without
 * telling the page's Convex client, which then keeps acting as the earlier
 * account until its next token fetch. A sign-out first, finished before the
 * sign-in starts, makes every sign-in start from signed out: the client
 * drops the earlier session (`clearAuth`) and takes the new one.
 */

/**
 * The session held here did not end, so no sign-in was made. A TypeError,
 * so every sign-in screen shows its connection copy ("We could not reach
 * Quilltip, so you are not signed in…"): the usual cause is the server's
 * answer to the sign-out not arriving.
 */
export class SignOutUnfinished extends TypeError {
  constructor() {
    super('The session held here did not end, so no sign-in was made.')
    this.name = 'SignOutUnfinished'
  }
}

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
    if (first.held()) {
      if (
        !(await first.signOut()) ||
        !(await first.clientSignedOut()) ||
        first.held()
      )
        throw new SignOutUnfinished()
    }
    return signIn(...args)
  }
}
