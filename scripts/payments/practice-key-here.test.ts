// @vitest-environment happy-dom
/**
 * Whether this browser holds a live practice key (`practiceKeyHere` in the
 * signer's device reading): a granted, unrevoked key the server lists, not
 * past its last ledger, whose public key is in this browser's key store.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASSPHRASE, READER, SCOPE, TAB } from '../tab/helpers'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { createSigner, type ServerDevice } from '@/lib/payments/live/signer'
import { installWebLocks } from '../browser/webLocks'

installWebLocks()

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)
const clock = { sequence: 1_000, closedAt: NOW }

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
  vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
  localStorage.clear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

async function heldKey() {
  const key = await createSessionKeyStore().generate(SCOPE)
  return key.info.publicKey
}

const device = (o: Partial<ServerDevice>): ServerDevice => ({
  keyId: 0,
  publicKey: null,
  validUntilLedger: 2_000,
  revoked: false,
  ...o,
})

describe('a practice key on this device', () => {
  it('is here when the server lists a live granted key this browser holds', async () => {
    const publicKey = await heldKey()
    const reading = await createSigner(READER).deviceState(
      [device({ publicKey, granted: true })],
      clock,
      NOW
    )
    expect(reading.practiceKeyHere).toBe(true)
  })

  it('is not here for a granted key another browser holds', async () => {
    await heldKey()
    const reading = await createSigner(READER).deviceState(
      [device({ publicKey: 'ab'.repeat(32), granted: true })],
      clock,
      NOW
    )
    expect(reading.practiceKeyHere).toBe(false)
  })

  it('is not here for a granted key that is revoked, or past its last ledger', async () => {
    const publicKey = await heldKey()
    for (const d of [
      device({ publicKey, granted: true, revoked: true }),
      device({ publicKey, granted: true, validUntilLedger: 999 }),
    ]) {
      const reading = await createSigner(READER).deviceState([d], clock, NOW)
      expect(reading.practiceKeyHere).toBe(false)
    }
  })

  it('is not here for a key this browser holds that is not granted', async () => {
    const publicKey = await heldKey()
    const reading = await createSigner(READER).deviceState(
      [device({ publicKey })],
      clock,
      NOW
    )
    expect(reading.practiceKeyHere).toBe(false)
  })
})
