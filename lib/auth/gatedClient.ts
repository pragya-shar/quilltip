import { ConvexReactClient } from 'convex/react'

type AuthConfig = Parameters<ConvexReactClient['setAuth']>

/**
 * The Convex client of every page, with the session token checked where it
 * reaches the connection: the connection acts as the account the page was
 * showing, or as nobody, never as another account.
 *
 * Why here. Convex Auth's provider hands its token fetcher to Convex's
 * `ConvexProviderWithAuth`, which passes it to `client.setAuth`. Every token
 * the connection ever sends comes through that fetcher. When Convex Auth
 * stores a token for another account over a held one (another tab signed
 * in, with no sign-out here), the provider does not call `setAuth` again,
 * and the connection goes on as the earlier account until its next fetch.
 * So the fetcher handed to the connection is wrapped here:
 * - a token for the account the connection last took, or a first token,
 *   passes;
 * - a token for another account, with no signed-out state between, is
 *   never handed over: the fetcher answers none, so the client drops its
 *   session and reports signed out at once, and the page asks to load again
 *   (lib/auth/accountMove.ts);
 * - `recheck` makes the connection fetch again through the check as soon as
 *   the page sees the stored token move (components/providers/AuthSessionProvider.tsx),
 *   with the same callbacks the provider gave, so its state stays in step.
 *   For another account it ends the connection's session first.
 * The comparison loads with the first session, so a signed-out page carries
 * none of it.
 */
export class GatedConvexClient extends ConvexReactClient {
  /** The token last handed to the connection; null since a sign-out. */
  handed: string | null = null
  /** The session moved to another account under this page: the connection
   * holds none until the page loads again or signs out. */
  moved = false
  private config: AuthConfig | null = null

  override setAuth(...config: AuthConfig) {
    this.config = config
    const [fetchToken, ...callbacks] = config
    super.setAuth(
      async (args) => {
        const token = await fetchToken(args)
        if (!token) return token
        const { admit } = await import('./accountMove')
        return admit(token, this)
      },
      ...callbacks
    )
  }

  /**
   * Fetches the token again through the check. `drop`: the stored token
   * names another account, so the connection's session ends first. The
   * fetch pauses the connection, and a clear made while it is paused never
   * reaches the server, which would go on acting as the earlier account.
   */
  recheck(drop = false) {
    if (!this.config) return
    if (drop) this.clearAuth()
    this.setAuth(...this.config)
  }

  /** The page is signed out: the next account starts afresh. */
  forget() {
    this.handed = null
    this.moved = false
  }
}
