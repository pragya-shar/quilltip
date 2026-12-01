import { modalFields, modalHistory } from '@/system/modalHistory'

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
 * A navigation away from this page has begun (a link, the browser's Back
 * or Forward, the header's back, a surface's own push) and has not arrived.
 * Until it arrives, a rename is not made: through the router it would cancel
 * a navigation that is still loading, and after Back it would rename the
 * entry the person went back to. The page being left does not need it: its
 * entry keeps the address it had, which still opens the same draft (`new`
 * before the draft is stored; `l-<uuid>` until the account has it, then the
 * editor renames it on the next visit).
 */
let leaving = false

/** The last rename skipped while leaving, and the path it was asked on. */
let skipped: { url: string; on: string } | null = null

/**
 * Notes that the person is leaving this page; `href` is where to, when
 * known. A link to this same path (a hash, the same page again) is not
 * leaving.
 */
export function noteLeaving(href?: string) {
  if (href !== undefined) {
    const to = new URL(href, window.location.href)
    if (
      to.origin === window.location.origin &&
      to.pathname === window.location.pathname
    )
      return
  }
  leaving = true
}

/**
 * The navigation ended. `stayed`: it ended on this same page, with no
 * change of path (a Back over an open sheet that cancelled it, a redirect
 * back here), so a rename skipped meanwhile is made now; without it a new
 * draft would keep the address `new`, which a reload opens empty. After a
 * change of path the page is gone and so is the rename.
 */
export function settleLeaving({ stayed = false }: { stayed?: boolean } = {}) {
  leaving = false
  const pending = skipped
  skipped = null
  if (!stayed || !pending) return
  // After the router has handled the event that ended the navigation.
  window.setTimeout(() => {
    if (!leaving && window.location.pathname === pending.on)
      replaceAddressInView(pending.url)
  }, 0)
}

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
  // Leaving: no rename now (see `leaving`); made later if the person stays.
  if (leaving) {
    skipped = { url: next.href, on: window.location.pathname }
    return
  }
  const from = window.location.href
  inView = next.pathname
  window.history.replaceState(modalFields(window.history.state), '', next.href)
  // The same page view at a new address, for the sheets' Back steps.
  modalHistory()?.renamed(from, window.location.href)
}

/** Whether the shell sees `pathname` because of replaceAddressInView. */
export function isAddressInView(pathname: string): boolean {
  return inView !== null && inView === pathname
}

/** The shell has handled the change. */
export function settleAddressInView() {
  inView = null
}
