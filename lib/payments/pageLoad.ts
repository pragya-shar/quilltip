/**
 * Which load of which page a tip was pressed on
 * (`scripts/payments/page-load.test.ts`).
 *
 * A tip is sent only by the load it was pressed on. Any other page, and this
 * one once it was loaded again or came back from where the browser kept it,
 * only asks the server about it (lib/payments/leftovers.ts). So:
 *
 * - each load has a mark, and a tip's entry carries the mark of the load it
 *   was pressed on (`OutboxEntry.load`);
 * - a page that is put away (the back-forward cache, a freeze) takes a new
 *   mark then, and once more when it comes back. A send that was under way
 *   finds a mark that is no longer the page's, and stops;
 * - while a load has a tip with no end it holds a lock across tabs under its
 *   mark. The browser frees it when the page goes. Another tab that gets the
 *   lock knows that nobody sends that tip any more.
 */
import {
  crossTabLockName,
  crossTabLocks,
  type LockManagerLike,
} from '@/lib/browser/crossTabLock'

export type PageLoad = {
  /** This load's mark: a new value for each load, never reused. */
  mark(): string
  /** From the press on, until `letGo`: this load has a tip with no end. */
  hold(): void
  /** No tip of this load is without an end. */
  letGo(): void
  /** The page was put away or came back: a new load from now. */
  renew(away?: boolean): void
  /** The page is put away now: nothing is begun on it. */
  away(): boolean
  subscribe(listener: () => void): () => void
}

/** The lock a load holds while it has a tip with no end. */
export const loadLockName = (mark: string) => crossTabLockName('load', mark)

const newMark = () => {
  try {
    return globalThis.crypto.randomUUID()
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export function createPageLoad(
  locks: () => LockManagerLike | null = crossTabLocks
): PageLoad {
  let mark = newMark()
  let free: (() => void) | null = null
  let isAway = false
  const listeners = new Set<() => void>()
  const letGo = () => {
    free?.()
    free = null
  }
  return {
    mark: () => mark,
    hold() {
      if (free) return
      const over = new Promise<void>((resolve) => {
        free = resolve
      })
      // Asked for in the press itself, before the entry is written: a tab
      // that reads the entry asks for the lock after this one. It waits only
      // for a tab that is looking at it.
      try {
        void locks()
          ?.request(loadLockName(mark), { mode: 'exclusive' }, () => over)
          .catch(() => {})
      } catch {
        // No lock: the mark and the entry still stop a second sender.
      }
    },
    letGo,
    away: () => isAway,
    renew(away = false) {
      isAway = away
      letGo()
      mark = newMark()
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** This page's own, with the browser's events for a page put away. */
export const pageLoad: PageLoad = createPageLoad()

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const putAway = () => pageLoad.renew(true)
  const back = () => pageLoad.renew()
  // Put away. Not only when the browser says that it keeps the page: one it
  // does not keep has nothing more to send either.
  window.addEventListener('pagehide', putAway)
  document.addEventListener('freeze', putAway)
  // Back again: the page was not told each time it was put away.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted || pageLoad.away()) back()
  })
  document.addEventListener('resume', back)
  // On screen with none of the two said (a page that only began to leave).
  document.addEventListener('visibilitychange', () => {
    if (pageLoad.away() && document.visibilityState === 'visible') back()
  })
}
