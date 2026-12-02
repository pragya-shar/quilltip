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
 *
 * The rename itself is in shell/renameAddress.ts, which only the editor
 * loads; this file holds what every page needs: the leaving flag and the
 * shell's view of a rename.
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

/** A rename skipped while leaving, made if the person stays. */
let onStayed: (() => void) | null = null
/** The editor's first open, waiting for the navigation to end. */
let onSettled: (() => void) | null = null

/**
 * Notes that the person is leaving this page; `href` is where to, when
 * known. A link to this same path (a hash, the same page again) is not
 * leaving; while a navigation away loads, it replaces that navigation, so
 * the person stays.
 */
export function noteLeaving(href?: string) {
  if (href !== undefined) {
    const to = new URL(href, window.location.href)
    if (
      to.origin === window.location.origin &&
      to.pathname === window.location.pathname
    ) {
      if (leaving) settleLeaving({ stayed: true })
      return
    }
  }
  leaving = true
}

/**
 * The navigation ended. `stayed`: it ended on this same page (a Back or
 * Forward step between this page's own entries, SheetHost; a link to this
 * same path, `noteLeaving`), so a rename skipped meanwhile is made now;
 * without it a new draft would keep the address `new`, which a reload
 * opens empty. After a change of path the page is gone and so is the
 * rename. A page restored from the back-forward cache also ends it.
 * A navigation that ends on this same path in another way (a redirect back
 * here) leaves the flag set until the next change of path or reload: a
 * rename waits, and an editor that has not opened its draft yet shows its
 * empty frame. No path in the app ends that way today.
 */
export function settleLeaving({ stayed = false }: { stayed?: boolean } = {}) {
  leaving = false
  const run = onStayed
  const then = onSettled
  onStayed = onSettled = null
  // After the router has handled the event that ended the navigation.
  if (stayed && run) window.setTimeout(run, 0)
  if (then) window.setTimeout(then, 0)
}

// A page restored from the back-forward cache: whatever navigation was
// under way when it was left is over.
if (typeof window !== 'undefined')
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) settleLeaving()
  })

/** Whether a navigation away is under way (see `leaving`). */
export const isLeaving = () => leaving

/** Keeps a rename skipped while leaving, made if the person stays. */
export function whenStayed(run: () => void) {
  onStayed = run
}

/**
 * Runs `run` once the navigation under way ends, on this page or another.
 * The editor's first open waits with it (hooks/write/useDraft.ts).
 */
export function whenSettled(run: () => void) {
  onSettled = run
}

/** The shell is to see `pathname` as the same page view. */
export function markInView(pathname: string) {
  inView = pathname
}

/** Whether the shell sees `pathname` because of replaceAddressInView. */
export function isAddressInView(pathname: string): boolean {
  return inView !== null && inView === pathname
}

/** The shell has handled the change. */
export function settleAddressInView() {
  inView = null
}
