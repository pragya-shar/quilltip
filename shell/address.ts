import { modalFields } from '@/system/modalHistory'

/**
 * A change of the address inside one page view: a surface that renames its
 * own page (Write, once the account holds a draft: `/write/l-…` to
 * `/write/<id>`) without the person going anywhere. The router follows the
 * new path (`usePathname` reads it), so every reader of the path sees the
 * page's real address; the shell then treats that change as the same page
 * view:
 * - no reading-face upgrade, no closing of the sheets, no "navigated" mark;
 * - the header's back sees the same history entry with a new path, so Back
 *   still leaves to where the reader came from;
 * - focus and scroll stay where they are (the shell moves neither).
 * A real navigation after it behaves as usual, the upgrade included.
 */

let inView: string | null = null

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
 * rename test in e2e/early-taps.spec.ts in both engines: it fails if the
 * router stops following.
 */
export function replaceAddressInView(url: string) {
  const next = new URL(url, window.location.href)
  if (next.origin !== window.location.origin)
    throw new Error('replaceAddressInView: the address must stay on this site')
  inView = next.pathname
  window.history.replaceState(modalFields(window.history.state), '', next.href)
}

/** Whether the shell sees `pathname` because of replaceAddressInView. */
export function isAddressInView(pathname: string): boolean {
  return inView !== null && inView === pathname
}

/** The shell has handled the change. */
export function settleAddressInView() {
  inView = null
}
