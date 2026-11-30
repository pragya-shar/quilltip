/**
 * Stand-ins for what pages of one browser share: the Web Locks manager and
 * localStorage. A test opens several pages on one browser.
 *
 * Locks follow the Web Locks API: one holder per name, waiters granted in
 * order, `ifAvailable` answers null at once when the name is held, and a
 * lock is freed when its callback's promise settles or its page closes.
 *
 * Storage lags between pages, as some browsers keep a copy per page: a
 * page reads its own copy, and another page's writes reach it only at
 * `sync()`. Writes go through to the shared copy at once.
 */
import type { LockManagerLike } from '@/lib/browser/crossTabLock'

type Waiter = {
  page: Page
  grant: (lock: object) => void
}

export type Page = {
  locks: LockManagerLike
  storage: Storage
  /** Takes the other pages' writes into this page's copy. */
  sync(): void
  /** Frees every lock this page holds or waits for. */
  close(): void
  /** Names this page holds now. */
  holding(): string[]
}

export function browser() {
  const holders = new Map<
    string,
    { page: Page; free: () => void; steal: () => void }
  >()
  const queues = new Map<string, Waiter[]>()
  const shared = new Map<string, string>()
  const pages: Page[] = []

  function grantNext(name: string) {
    const queue = queues.get(name) ?? []
    while (queue.length > 0 && !holders.has(name)) {
      const next = queue.shift()!
      if (!pages.includes(next.page)) continue
      next.grant({ name })
    }
  }

  function open(): Page {
    const copy = new Map(shared)
    const page: Page = {
      locks: {
        request(name, options, callback) {
          if (options.signal && options.ifAvailable)
            return Promise.reject(new DOMException('both', 'NotSupportedError'))
          return new Promise((resolve, reject) => {
            const run = (lock: object | null) => {
              let free = () => {}
              if (lock) {
                free = () => {
                  if (holders.get(name)?.free !== free) return
                  holders.delete(name)
                  grantNext(name)
                }
                // Taken over: the holder's request rejects, as Web Locks
                // does, and the name goes to the taker.
                const steal = () => {
                  if (holders.get(name)?.free !== free) return
                  holders.delete(name)
                  reject(new DOMException('The lock was stolen', 'AbortError'))
                }
                holders.set(name, { page, free, steal })
              }
              Promise.resolve()
                .then(() => callback(lock))
                .then(
                  (value) => {
                    free()
                    resolve(value)
                  },
                  (error) => {
                    free()
                    reject(error)
                  }
                )
            }
            if (options.steal) holders.get(name)?.steal()
            if (!holders.has(name)) return run({ name })
            if (options.ifAvailable) return run(null)
            const queue = queues.get(name) ?? []
            const waiter = { page, grant: run }
            queue.push(waiter)
            queues.set(name, queue)
            const abort = () => {
              const at = queue.indexOf(waiter)
              if (at < 0) return
              queue.splice(at, 1)
              reject(new DOMException('The wait was ended', 'AbortError'))
            }
            if (options.signal?.aborted) abort()
            else options.signal?.addEventListener('abort', abort)
          })
        },
      },
      storage: {
        get length() {
          return copy.size
        },
        key: (i: number) => [...copy.keys()][i] ?? null,
        getItem: (k: string) => copy.get(k) ?? null,
        setItem: (k: string, v: string) => {
          copy.set(k, v)
          shared.set(k, v)
        },
        removeItem: (k: string) => {
          copy.delete(k)
          shared.delete(k)
        },
        clear: () => {
          copy.clear()
          shared.clear()
        },
      },
      sync() {
        copy.clear()
        for (const [k, v] of shared) copy.set(k, v)
      },
      close() {
        pages.splice(pages.indexOf(page), 1)
        for (const [, holder] of [...holders])
          if (holder.page === page) holder.free()
      },
      holding: () =>
        [...holders].filter(([, h]) => h.page === page).map(([name]) => name),
    }
    pages.push(page)
    return page
  }

  return { open }
}

/** Holds `name` in `page` until the returned function is called. */
export function freeze(page: Page, name: string): () => void {
  let thaw = () => {}
  void page.locks.request(name, {}, () => new Promise<void>((r) => (thaw = r)))
  return () => thaw()
}
