import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { deviceKeyFor, NoCrossTabLocksError } from '@/lib/addMoney/deviceKey'
import type { LockManagerLike } from '@/lib/browser/crossTabLock'

// Any lock manager: deviceKeyFor only checks that one exists.
const locks = { request: async () => undefined } as unknown as LockManagerLike
const none = new Set<string>()

const scope = {
  tabContractId: 'C'.padEnd(56, 'A'),
  readerAddress: 'C'.padEnd(56, 'B'),
}

describe('this browser’s quick-tips key', () => {
  it('reuses the pending key, so a retried request asks for the same one', async () => {
    const store = createSessionKeyStore({
      // A protected key: an in-page pending key is never reused (#764).
      indexedDB: new IDBFactory(),
    })
    const first = await deviceKeyFor(scope, store, none, locks)
    const again = await deviceKeyFor(scope, store, none, locks)
    expect(again.publicKey).toBe(first.publicKey)
    expect(await store.list(scope)).toHaveLength(1)
  })

  it('makes a new one once the pending key is bound on chain', async () => {
    const store = createSessionKeyStore({
      // A protected key: an in-page pending key is never reused (#764).
      indexedDB: new IDBFactory(),
    })
    const first = await deviceKeyFor(scope, store, none, locks)
    await store.bindKeyIds(scope, [{ keyId: 4, publicKey: first.publicKey }])
    const next = await deviceKeyFor(scope, store, none, locks)
    expect(next.publicKey).not.toBe(first.publicKey)
  })

  it('makes and offers no key in a browser without Web Locks', async () => {
    const store = createSessionKeyStore({
      indexedDB: new IDBFactory(),
      forceFallback: true,
    })
    await expect(deviceKeyFor(scope, store, none, null)).rejects.toBeInstanceOf(
      NoCrossTabLocksError
    )
    expect(await store.list(scope)).toHaveLength(0)
    // Nor is a pending key from before offered.
    await deviceKeyFor(scope, store, none, locks)
    await expect(deviceKeyFor(scope, store, none, null)).rejects.toBeInstanceOf(
      NoCrossTabLocksError
    )
  })
})
