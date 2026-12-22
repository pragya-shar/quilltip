// @vitest-environment happy-dom
/**
 * Which keys of the balance are on another device (`otherKeyIds` in the
 * signer's device reading): live keys this browser neither holds nor ever
 * held, and nothing at all where its own keys, or the ledger, are not known.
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

const heldKey = async () =>
  (await createSessionKeyStore().generate(SCOPE)).info.publicKey
const device = (o: Partial<ServerDevice>): ServerDevice => ({
  keyId: 9,
  publicKey: 'ab'.repeat(32),
  validUntilLedger: 50_000,
  revoked: false,
  granted: true,
  ...o,
})
const othersOf = async (
  devices: ServerDevice[],
  ledger: typeof clock | null = clock,
  now = NOW
) => (await createSigner(READER).deviceState(devices, ledger, now)).otherKeyIds

describe('the keys on another device', () => {
  it('a live key this browser does not hold, never its own', async () => {
    const here = await heldKey()
    expect(
      await othersOf([
        device({ keyId: 1, publicKey: here }),
        device({ keyId: 2 }),
        device({ keyId: 3, publicKey: 'cd'.repeat(32), granted: false }),
      ])
    ).toEqual([2, 3])
    // Its own key alone: known, and none.
    expect(await othersOf([device({ keyId: 1, publicKey: here })])).toEqual([])
  })

  it('its own key however the server writes it, and one it can no longer use', async () => {
    const here = await heldKey()
    expect(
      await othersOf([device({ keyId: 1, publicKey: here.toUpperCase() })])
    ).toEqual([])
    await createSessionKeyStore().markUnusable(SCOPE, here, 'ledger-mismatch')
    expect(await othersOf([device({ keyId: 1, publicKey: here })])).toEqual([])
  })

  it('a key this browser held and forgot is not another device’s', async () => {
    const older = await heldKey()
    const devices = [device({ keyId: 4, publicKey: older })]
    expect(await othersOf(devices)).toEqual([])
    await createSessionKeyStore().forget(SCOPE, older)
    expect(await othersOf(devices)).toEqual([])
  })

  it('its own key where the browser keeps no notes', async () => {
    const here = await heldKey()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError')
    })
    const devices = [device({ keyId: 1, publicKey: here }), device({})]
    expect(await othersOf(devices)).toEqual([9])
    expect(await othersOf(devices)).toEqual([9])
  })

  it('no key that is stopped, has no public key yet, or is past its last ledger', async () => {
    const last = clock.sequence + ACCEPT_MARGIN_LEDGERS + 1
    expect(
      await othersOf([
        device({ keyId: 1, revoked: true }),
        device({ keyId: 2, publicKey: null }),
        device({ keyId: 3, validUntilLedger: last - 1 }),
        device({ keyId: 4, validUntilLedger: last }),
      ])
    ).toEqual([4])
    // One ledger later Quilltip refuses that one too.
    expect(
      await othersOf(
        [device({ keyId: 4, validUntilLedger: last })],
        clock,
        NOW + 5_000
      )
    ).toEqual([])
  })
})

describe('not known', () => {
  it('without a ledger', async () => {
    expect(await othersOf([device({})], null)).toBeUndefined()
  })

  it('while this browser’s keys cannot be read', async () => {
    for (const error of [
      new DOMException('later', 'InvalidStateError'),
      new DOMException('no', 'SecurityError'),
    ]) {
      const read = vi.spyOn(IDBFactory.prototype, 'open')
      read.mockImplementation(() => {
        throw error
      })
      expect(await othersOf([device({})])).toBeUndefined()
      read.mockRestore()
    }
  })

  it('in a browser that cannot hold a key', async () => {
    vi.stubGlobal('navigator', { ...navigator, locks: undefined })
    expect(await othersOf([device({})])).toBeUndefined()
  })
})
