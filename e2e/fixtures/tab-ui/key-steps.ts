/**
 * Notes each WebCrypto call and each IndexedDB write that the fixture's device
 * setup makes through the tab library, when it starts and when it settles, so
 * a late start-up names the call that did not settle (#658). The calls are
 * wrapped only while the setup runs; the returned function restores them.
 *
 * Reading a report: a write that is held but whose transaction still
 * commits ends with "called" then "committed"; a hung transaction ends at
 * "called".
 *
 * The note on a WebCrypto call handles the browser's own promise, so a call
 * that rejected without being awaited would raise no unhandled-rejection
 * event. Every call in the setup is awaited, so nothing changes today; it
 * would matter if the setup started a call and did not await it.
 */
export function traceKeyCalls(note: (step: string) => void): () => void {
  const undo: (() => void)[] = []
  let calls = 0

  const subtle = globalThis.crypto?.subtle
  if (subtle)
    for (const name of [
      'generateKey',
      'exportKey',
      'sign',
      'verify',
    ] as const) {
      const original = subtle[name] as (...args: unknown[]) => Promise<unknown>
      const traced = function (this: SubtleCrypto, ...args: unknown[]) {
        const label = `${name} #${++calls}`
        note(`${label} called`)
        const result = original.apply(this, args)
        result.then(
          () => note(`${label} done`),
          (error: unknown) => note(`${label} failed (${errorName(error)})`)
        )
        return result
      }
      // An own property over the prototype method; deleting it restores that.
      Object.defineProperty(subtle, name, {
        configurable: true,
        writable: true,
        value: traced,
      })
      undo.push(() => {
        delete (subtle as unknown as Record<string, unknown>)[name]
      })
    }

  const stores = globalThis.IDBObjectStore?.prototype
  if (stores)
    for (const name of ['add', 'put'] as const) {
      const original = stores[name] as (...args: unknown[]) => IDBRequest
      const traced = function (this: IDBObjectStore, ...args: unknown[]) {
        const label = `${this.name}.${name} #${++calls}`
        note(`${label} called`)
        let request: IDBRequest
        try {
          request = original.apply(this, args)
        } catch (error) {
          note(`${label} threw (${errorName(error)})`)
          throw error
        }
        request.addEventListener('success', () => note(`${label} done`))
        request.addEventListener('error', () => note(`${label} failed`))
        this.transaction.addEventListener('complete', () =>
          note(`${label} committed`)
        )
        this.transaction.addEventListener('abort', () =>
          note(`${label} aborted`)
        )
        return request
      }
      Object.defineProperty(stores, name, {
        configurable: true,
        writable: true,
        value: traced,
      })
      undo.push(() =>
        Object.defineProperty(stores, name, {
          configurable: true,
          writable: true,
          value: original,
        })
      )
    }

  return () => undo.forEach((restore) => restore())
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : String(error)
}
