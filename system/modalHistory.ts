/**
 * An open modal (a sheet, a dialog) is one history entry, so the browser's
 * Back closes what is on top, as it does on a phone, and leaves the page
 * and its scroll position as they were.
 * - Opening a modal adds an entry at the same address. A modal opened
 *   before the person has done anything on the page (a deep link, a load)
 *   adds none, so Back leaves the page as usual.
 * - Back closes every modal above the entry it lands on. An entry whose
 *   modal is gone already (closed under another, the page left, a reload)
 *   is stepped over, so one Back never seems to do nothing.
 * - Closing a modal by its own controls takes its entry away again, so a
 *   later Back neither reopens it nor skips a page. A modal that opens in
 *   the same task (one sheet replacing another) takes the entry over.
 * The press hold after a close (system/pressGuard.ts) applies to a close
 * by Back too: it is a close like any other.
 */

type Entry = { depth: number; close: () => void }

export type HistoryPort = {
  state: () => unknown
  push: (state: object) => void
  back: () => void
  /** Whether the person has done anything on this page yet. */
  active: () => boolean
  later: (run: () => void) => () => void
}

const KEY = 'qtModal'

/** How many modal entries deep a history entry is (0: a page). */
export function modalDepth(state: unknown): number {
  const depth =
    state && typeof state === 'object'
      ? (state as Record<string, unknown>)[KEY]
      : undefined
  return typeof depth === 'number' ? depth : 0
}

export function createModalHistory(port: HistoryPort) {
  const open = new Map<object, Entry>()
  // A modal closed by its controls: its entry goes at the end of the task,
  // unless another modal opens first and takes it over.
  let pending: { depth: number; cancel: () => void } | null = null
  // Back steps this module made itself, not the person.
  let own = 0
  const top = () => modalDepth(port.state())
  return {
    opened(token: object, close: () => void) {
      if (open.has(token)) return
      if (pending) {
        pending.cancel()
        open.set(token, { depth: pending.depth, close })
        pending = null
        return
      }
      if (!port.active()) return
      const depth = top() + 1
      open.set(token, { depth, close })
      port.push({ [KEY]: depth })
    },
    closed(token: object) {
      const entry = open.get(token)
      if (!entry) return
      open.delete(token)
      // Not the entry the browser is on (a page change came first): it is
      // stepped over if Back ever lands on it.
      if (top() !== entry.depth) return
      const cancel = port.later(() => {
        pending = null
        own += 1
        port.back()
      })
      pending = { depth: entry.depth, cancel }
    },
    /** Back or Forward landed on `state`. */
    popped(state: unknown) {
      if (own > 0) {
        own -= 1
        return
      }
      const depth = modalDepth(state)
      const above = [...open.entries()]
        .filter(([, entry]) => entry.depth > depth)
        .sort((a, b) => b[1].depth - a[1].depth)
      for (const [token, entry] of above) {
        open.delete(token)
        entry.close()
      }
      if (depth > 0 && ![...open.values()].some((e) => e.depth === depth))
        port.back()
    },
    /** A page that loads on a modal's entry (a reload): step off it. */
    settle() {
      if (open.size === 0 && top() > 0) port.back()
    },
  }
}

let shared: ReturnType<typeof createModalHistory> | null = null

/** The page's modal history; null on the server. */
export function modalHistory() {
  if (typeof window === 'undefined') return null
  if (!shared) {
    shared = createModalHistory({
      state: () => window.history.state,
      push: (state) => window.history.pushState(state, ''),
      back: () => window.history.back(),
      active: () => {
        const activation = (
          navigator as Navigator & {
            userActivation?: { hasBeenActive: boolean }
          }
        ).userActivation
        return activation ? activation.hasBeenActive : true
      },
      later: (run) => {
        const id = window.setTimeout(run, 0)
        return () => window.clearTimeout(id)
      },
    })
    const history = shared
    window.addEventListener('popstate', (event) => history.popped(event.state))
  }
  return shared
}
