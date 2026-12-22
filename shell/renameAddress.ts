import { loadedModalHistory, modalFields } from '@/system/modalHistory'
import { isLeaving, markInView, whenStayed } from './address'

// Only the editor renames its page, so only it loads this file; the shell's
// side of a rename is in shell/address.ts.

/**
 * Replaces the address with `url` (same origin), as the same page view.
 *
 * The router follows through Next.js's native History API support: a
 * `history.replaceState` whose state is the page's own data (here, only an
 * open sheet's fields, system/modalHistory.ts) updates `usePathname` with
 * no request and no new render of the page. A state that carries the
 * router's own fields is taken as the router's write and ignored, so this
 * function never passes them on; the router copies them onto the new state
 * itself. `useParams` keeps the route params the page was drawn with.
 * Checked against Next.js 16.4.6 (`copyNextJsInternalHistoryState` and the
 * `replaceState` patch in `client/components/app-router`). On an upgrade,
 * read the "Native History API" section of the linking guide and run the
 * test in e2e/early-taps.spec.ts in both engines: it fails if the
 * router stops following.
 */
export function replaceAddressInView(url: string) {
  const next = new URL(url, window.location.href)
  if (next.origin !== window.location.origin)
    throw new Error('replaceAddressInView: the address must stay on this site')
  // Leaving: no rename now (see `leaving` in shell/address.ts); made later if the person stays.
  if (isLeaving()) {
    const on = window.location.pathname
    whenStayed(() => {
      if (!isLeaving() && window.location.pathname === on)
        replaceAddressInView(next.href)
    })
    return
  }
  const from = window.location.href
  markInView(next.pathname)
  window.history.replaceState(modalFields(window.history.state), '', next.href)
  // The same page view at a new address, for the sheets' Back steps. Not
  // here yet: no modal has opened in this document, so none of its entries
  // has an older address for a Back to land on (an entry before the load
  // it started on is another document's).
  loadedModalHistory()?.renamed(from, window.location.href)
}
