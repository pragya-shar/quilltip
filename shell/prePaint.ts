/**
 * What the shell knows before the first paint, from the browser alone, set
 * on <html> by one small script (with the CSP nonce) in the root layout:
 * - `data-theme`: a light or dark choice stored by the legacy pages
 *   (next-themes, key "theme"), so crossing never flashes the other theme;
 * - `data-session="held"`: this browser holds a Convex Auth token, so the
 *   balance item shows the neutral "Balance" instead of "Sign in" until the
 *   amount arrives (no flash, no width change). With no script, nobody can
 *   be signed in, and "Sign in" is a plain link.
 * - `data-tip-accepted-here`: this device has had a tip accepted, so
 *   lines meant only for a device's first tip (the article's testnet line
 *   in the dock) are hidden from the first paint. The key is written on an
 *   accepted tip (`markTipAcceptedHere`) and read on the next load, never
 *   mid-page. Sign-out removes it (`forgetTipAcceptedHere`, a shell
 *   cleanup in shell/signOut): the next person on this device sees those
 *   lines until their own first accepted tip here.
 * `hasAuthToken` is the same test for code that runs later (Today's rows).
 */

/** Convex Auth keeps its token under keys that start with this. */
export const AUTH_TOKEN_PREFIX = '__convexAuthJWT'

/** The attribute on <html> that says a session token is held. */
export const SESSION_ATTR = 'data-session'

/** The device's mark of an accepted tip, in localStorage. */
export const TIP_ACCEPTED_KEY = 'quilltip:tip-accepted-here'

/** The attribute on <html> it sets before the first paint. */
export const TIP_ACCEPTED_ATTR = 'data-tip-accepted-here'

/** This device has had a tip accepted: from the next page load on, lines
 * for a first tip are gone. Never throws (storage may be blocked). */
export function markTipAcceptedHere(storage: Pick<Storage, 'setItem'>) {
  try {
    storage.setItem(TIP_ACCEPTED_KEY, '1')
  } catch {
    // Storage blocked: the line shows again next time, which is true.
  }
}

/** Sign-out: the next person on this device has not tipped here yet.
 * Never throws. */
export function forgetTipAcceptedHere(storage: Pick<Storage, 'removeItem'>) {
  try {
    storage.removeItem(TIP_ACCEPTED_KEY)
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** Whether this browser holds a session token (signed in, or was). */
export function hasAuthToken(
  storage: Pick<Storage, 'key' | 'length'>
): boolean {
  try {
    for (let i = 0; i < storage.length; i++) {
      if (storage.key(i)?.startsWith(AUTH_TOKEN_PREFIX)) return true
    }
  } catch {
    // Storage blocked: treat as signed out.
  }
  return false
}

/** The pre-paint script, plain ES5, never throws. */
export const PRE_PAINT_SCRIPT = [
  'try{',
  'var d=document.documentElement,s=localStorage,t=s.getItem("theme");',
  'if(t==="light"||t==="dark")d.dataset.theme=t;',
  `if(s.getItem("${TIP_ACCEPTED_KEY}")==="1")d.setAttribute("${TIP_ACCEPTED_ATTR}","");`,
  'for(var i=0;i<s.length;i++){var k=s.key(i);',
  `if(k&&k.indexOf("${AUTH_TOKEN_PREFIX}")===0){d.setAttribute("${SESSION_ATTR}","held");break}}`,
  '}catch(e){}',
].join('')
