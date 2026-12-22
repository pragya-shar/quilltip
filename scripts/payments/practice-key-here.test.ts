// @vitest-environment happy-dom
/**
 * Whether this browser holds a live practice key (`practiceKeyHere` in the
 * signer's device reading): a granted, unrevoked key the server lists, within
 * its acceptance window, whose public key is in this browser's key store.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASSPHRASE, READER, SCOPE, TAB } from '../tab/helpers'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { ACCEPT_MARGIN_LEDGERS } from '@/lib/stellar/v2/tab/session-key'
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
  validUntilLedger: 50_000,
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
    expect(reading.practiceKeyId).toBe(0)
  })

  it('names the practice key itself, not a key of the reader’s own beside it', async () => {
    const granted = await heldKey()
    const personal = await heldKey()
    const keys = [
      device({ keyId: 0, publicKey: granted, granted: true }),
      device({ keyId: 4, publicKey: personal, validUntilLedger: 90_000 }),
    ]
    for (const devices of [keys, [...keys].reverse()]) {
      const reading = await createSigner(READER).deviceState(
        devices,
        clock,
        NOW
      )
      expect(reading.practiceKeyId).toBe(0)
    }
  })

  it('waits for a ledger and observes the same acceptance cutoff as signing', async () => {
    const publicKey = (await heldKey()).toUpperCase()
    const signer = createSigner(READER)
    const devices = [
      device({
        publicKey,
        granted: true,
        validUntilLedger: clock.sequence + ACCEPT_MARGIN_LEDGERS + 1,
      }),
    ]
    expect((await signer.deviceState(devices, null, NOW)).practiceKeyHere).toBe(
      false
    )
    const live = await signer.deviceState(devices, clock, NOW)
    expect(live.practiceKeyHere).toBe(true)
    // The first ledger that refuses a tip from it, as Convex counts it.
    expect(live.practiceCutoffLedger).toBe(
      devices[0]!.validUntilLedger - ACCEPT_MARGIN_LEDGERS
    )
    expect(
      (await signer.deviceState(devices, clock, NOW + 5_000)).practiceKeyHere
    ).toBe(false)
  })

  it('a different ready key cannot stand in for an unusable granted key', async () => {
    const granted = await heldKey()
    const personal = await heldKey()
    await createSessionKeyStore().markUnusable(
      SCOPE,
      granted,
      'ledger-mismatch'
    )
    const reading = await createSigner(READER).deviceState(
      [
        device({ keyId: 0, publicKey: granted, granted: true }),
        device({ keyId: 1, publicKey: personal }),
      ],
      clock,
      NOW
    )
    expect(reading.state).toBe('ready')
    expect(reading.practiceKeyHere).toBe(false)
    expect(reading.practiceKeyId).toBeUndefined()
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
