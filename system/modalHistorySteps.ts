import {
  MODAL_CLOSED,
  MODAL_DEPTH,
  MODAL_ENTRY_EVENT,
  VISIT_FIELD,
  attachModalHistory,
  historyFields,
  modalClosed,
  modalDepth,
} from './modalHistory'
import { LANDED_FIELD } from '@/lib/share/sharedLinePlace'

/**
 * The modal history's steps. useModal imports this file, so its code is
 * here, in the same task, whenever a modal opens; the page's first load
 * holds only the entries' fields and the listener that loads it when the
 * page is on a modal's entry (system/modalHistory.ts).
 *
 * An open modal (a sheet, a dialog) is one history entry, so the browser's
 * Back closes what is on top, as it does on a phone, and leaves the page
 * and its scroll position as they were.
 * - Opening a modal adds an entry at the same address. A modal opened
 *   before the person has done anything on the page (a deep link, a load)
 *   adds none, so Back leaves the page as usual.
 * - That entry is the same visit to the page, and says so: after a close the
 *   person reads on from it, and a reload finds their place by it.
 * - Back closes every modal above the entry it lands on, through the
 *   modal's own `onClose`.
 * - A close by the modal's own controls marks its entry closed at once
 *   (`replaceState`, never an asynchronous `history.back()` that could race
 *   a navigation started in the same task). Back from a closed entry, or
 *   onto one, goes one step further, so one Back always does the visible
 *   thing: it closes the modal under it, or leaves the page.
 * - A modal that opens while the browser is on a closed entry of this page
 *   takes that entry over: a sheet replacing another, or a quick close and
 *   open again, never adds entries.
 * - A page that loads or comes back from the back-forward cache on a
 *   modal's entry closes its modals and marks the entry closed.
 * The press hold after a close (system/pressGuard.ts) applies to a close
 * by Back too: it is a close like any other.
 */

/** What names the reader's visit to an article on an entry, and tells the
 * script before paint that it landed. */
function visitFields(state: unknown): Record<string, unknown> {
  const all = historyFields(state)
  const own: Record<string, unknown> = {}
  for (const name of [VISIT_FIELD, LANDED_FIELD])
    if (name in all) own[name] = all[name]
  return own
}

type Entry = { depth: number; close: () => void }

export type HistoryPort = {
  state: () => unknown
  push: (state: object) => void
  replace: (state: object) => void
  back: () => void
  /** The page's address now. */
  href: () => string
  /** Whether the person has done anything on this page yet. */
  active: () => boolean
}

export function createModalHistory(port: HistoryPort) {
  const open = new Map<object, Entry>()
  // Back steps this module took itself; they never step again.
  let own = 0
  // The address of the closed entry the browser is on, if any.
  let onClosed: string | null = null
  // A page view renamed in place (shell/address.ts): each new address and
  // the one it replaced. The entries under a renamed sheet keep the old one.
  const renamedFrom = new Map<string, string>()
  const sameView = (a: string | null, b: string) => {
    for (let at = a, steps = 0; at !== null && steps < 16; steps += 1) {
      if (at === b) return true
      at = renamedFrom.get(at) ?? null
    }
    return false
  }
  const mark = (extra: object) =>
    port.replace({ ...historyFields(port.state()), ...extra })
  return {
    opened(token: object, close: () => void) {
      if (open.has(token)) return
      const state = port.state()
      if (modalClosed(state) && onClosed === port.href()) {
        const depth = modalDepth(state)
        open.set(token, { depth, close })
        mark({ [MODAL_DEPTH]: depth, [MODAL_CLOSED]: false })
        onClosed = null
        return
      }
      if (!port.active()) return
      const depth = modalDepth(state) + 1
      open.set(token, { depth, close })
      port.push({ ...visitFields(state), [MODAL_DEPTH]: depth })
    },
    closed(token: object) {
      const entry = open.get(token)
      if (!entry) return
      open.delete(token)
      const state = port.state()
      // Not the entry the browser is on (the page changed first): Back
      // steps over it if it ever lands there.
      if (modalDepth(state) !== entry.depth || modalClosed(state)) return
      mark({ [MODAL_CLOSED]: true })
      onClosed = port.href()
    },
    /** Back or Forward landed on `state`. */
    popped(state: unknown) {
      const mine = own > 0
      if (mine) own -= 1
      const href = port.href()
      const fromClosed = !mine && sameView(onClosed, href)
      onClosed = modalClosed(state) ? href : null
      const depth = modalDepth(state)
      const above = [...open.entries()]
        .filter(([, entry]) => entry.depth > depth)
        .sort((a, b) => b[1].depth - a[1].depth)
      for (const [token, entry] of above) {
        open.delete(token)
        entry.close()
      }
      if (mine) return
      const empty =
        depth > 0 &&
        (modalClosed(state) ||
          ![...open.values()].some((entry) => entry.depth === depth))
      if (empty || fromClosed) {
        own += 1
        port.back()
      }
    },
    /** The browser's entry changed address in place, as the same page view. */
    renamed(from: string, to: string) {
      if (from === to) return
      // Only remembered for Back: a closed entry keeps the address it was
      // closed at, so a sheet that opens after the rename adds its own
      // entry, and Back from a page reached after it still lands on the
      // renamed address before the page under the sheets.
      renamedFrom.set(to, from)
    },
    /** The page loaded (a reload) on this entry. */
    settle() {
      const state = port.state()
      if (open.size === 0 && modalDepth(state) > 0 && !modalClosed(state))
        mark({ [MODAL_CLOSED]: true })
      if (modalClosed(port.state())) onClosed = port.href()
    },
    /** The page came back from the back-forward cache: close its modals. */
    restored() {
      const all = [...open.entries()].sort((a, b) => b[1].depth - a[1].depth)
      for (const [, entry] of all) entry.close()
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
      push: (state) => {
        window.history.pushState(state, '')
        // An entry at the same address: whoever counts the app's pages by
        // the history's length hears of it (shell/SheetHost.tsx).
        window.dispatchEvent(new Event(MODAL_ENTRY_EVENT))
      },
      replace: (state) => window.history.replaceState(state, ''),
      back: () => window.history.back(),
      href: () => window.location.href,
      active: () => {
        const activation = (
          navigator as Navigator & {
            userActivation?: { hasBeenActive: boolean }
          }
        ).userActivation
        return activation ? activation.hasBeenActive : true
      },
    })
    // Back, Forward and the back-forward cache reach it from here on.
    attachModalHistory(shared)
  }
  return shared
}
