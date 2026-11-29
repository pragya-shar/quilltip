import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { deviceKeyFor } from '@/lib/addMoney/deviceKey'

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
    const first = await deviceKeyFor(scope, store)
    const again = await deviceKeyFor(scope, store)
    expect(again.publicKey).toBe(first.publicKey)
    expect(await store.list(scope)).toHaveLength(1)
  })

  it('makes a new one once the pending key is bound on chain', async () => {
    const store = createSessionKeyStore({
      // A protected key: an in-page pending key is never reused (#764).
      indexedDB: new IDBFactory(),
    })
    const first = await deviceKeyFor(scope, store)
    await store.bindKeyIds(scope, [{ keyId: 4, publicKey: first.publicKey }])
    const next = await deviceKeyFor(scope, store)
    expect(next.publicKey).not.toBe(first.publicKey)
  })
})
