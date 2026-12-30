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
 *   mark, and the tip's entry is written only once the browser has given it.
 *   The browser frees it when the page goes. Another tab that gets the lock
 *   knows that nobody sends that tip any more.
 */
import {
  crossTabLockName,
  crossTabLocks,
  type LockManagerLike,
} from '@/lib/browser/crossTabLock'

export type PageLoad = {
  /** This load's mark: a new value for each load, never reused. */
  mark(): string
  /**
   * This load has a tip with no end from now on, until `letGo`. `answer` is
   * told once whether the load holds its lock: at once where it holds it
   * already, or where this browser has no locks (the mark and the entry still
   * stop a second sender). No: the browser refuses, `letGo` came first, or it
   * did not come within `waitMs`.
   */
  hold(answer: (held: boolean) => void, waitMs: number): void
  /** No tip of this load is without an end. Whoever still waits for the lock
   * is told no before this returns. */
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

/** One request for the lock: who waits for it, and its end. */
type Lock = {
  held: boolean
  waits: Set<(held: boolean) => void>
  end: () => void
}

export function createPageLoad(
  locks: () => LockManagerLike | null = crossTabLocks
): PageLoad {
  let mark = newMark()
  let lock: Lock | null = null
  let isAway = false
  const listeners = new Set<() => void>()
  /** Asks the browser for this load's lock, once somebody waits for it. The
   * browser answers in its own time: a tab that asks later may have it first. */
  const ask = (manager: LockManagerLike, mine: Lock) => {
    let free = () => {}
    const over = new Promise<void>((resolve) => {
      free = resolve
    })
    mine.end = () => {
      if (lock === mine) lock = null
      free()
      for (const wait of [...mine.waits]) wait(false)
    }
    try {
      manager
        .request(loadLockName(mark), { mode: 'exclusive' }, () => {
          mine.held = true
          for (const wait of [...mine.waits]) wait(true)
          // Over already where nobody waits for it any more: it goes back at
          // once.
          return over
        })
        // Refused or taken away: it is not held any more.
        .then(mine.end, mine.end)
    } catch {
      mine.end()
    }
  }
  const letGo = () => lock?.end()
  return {
    mark: () => mark,
    hold(answer, waitMs) {
      const manager = locks()
      if (!manager || lock?.held) return answer(true)
      const asked = lock ?? { held: false, waits: new Set(), end: () => {} }
      const since = Date.now()
      const wait = (held: boolean) => {
        clearTimeout(timer)
        asked.waits.delete(wait)
        // By the clock too: a page that slept runs no timer.
        const waited = Date.now() - since
        answer(held && waited >= 0 && waited <= waitMs)
      }
      const timer = setTimeout(() => {
        wait(false)
        if (!asked.held && asked.waits.size === 0) asked.end()
      }, waitMs)
      asked.waits.add(wait)
      if (lock) return
      lock = asked
      ask(manager, asked)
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
