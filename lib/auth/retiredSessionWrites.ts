/**
 * A retired page stores no session of the account it held again
 * (lib/auth/accountMove.ts). The auth library stores the answer of every
 * token refresh, whatever the connection does with it (`setToken` in
 * @convex-dev/auth react/client), so a refresh under way when the page
 * retired could put that account back in this browser after another tab
 * removed or replaced it.
 *
 * The refusal is on the page's `Storage.prototype.setItem`, not on a
 * storage object given to the library: the library acts on another tab's
 * change only when the event's storage area is the very object it was
 * given, so it keeps `localStorage` itself. Each page has its own
 * prototype, so other tabs are as before, and so are this page's reads,
 * removals and other keys.
 */
import { tokenSubject } from './tokenSubject'

/** The auth library's stored keys, as `<name>_<deployment>`. */
const SESSION_TOKEN = '__convexAuthJWT_'
const REFRESH_TOKEN = '__convexAuthRefreshToken_'

type Setter = { setItem(key: string, value: string): void }

/**
 * From now on `proto.setItem` refuses, silently:
 * 1. a session token of `account`, of any account when `account` is
 *    undefined (the page held none), and one whose subject does not read;
 * 2. a refresh token of a session refused in 1 or of `session` (the
 *    page's own), of any session when `account` is undefined, and one that
 *    does not read.
 * The library stores the session token first, then its refresh token,
 * whose `<id>|<sessionId>` names the same session. A session of another
 * account (a passkey made here before the page retired) is stored as
 * before, and so is every other key.
 */
export function refuseSessionWrites(
  proto: Setter,
  account: string | undefined,
  session: string | undefined
): void {
  const refused = new Set(session ? [session] : [])
  const refuses = (key: string, value: string): boolean => {
    if (key.startsWith(SESSION_TOKEN)) {
      const [user, id] = tokenSubject(value)?.split('|') ?? []
      if (!user || !id) return true
      if (account !== undefined && user !== account) return false
      refused.add(id)
      return true
    }
    if (key.startsWith(REFRESH_TOKEN)) {
      const [tokenId, id, ...rest] = value.split('|')
      if (!tokenId || !id || rest.length > 0) return true
      return account === undefined || refused.has(id)
    }
    return false
  }
  const setItem = proto.setItem
  proto.setItem = function (this: unknown, key: string, value: string) {
    if (refuses(String(key), String(value))) return
    return setItem.call(this, key, value)
  }
}
