// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSigner, storageRefused } from '@/lib/payments/live/signer'
import {
  TabClientError,
  closeTabDb,
  createSessionKeyStore,
} from '@/lib/stellar/v2/tab'
import { noteSentKey } from '@/lib/addMoney/keyRequests'
import {
  browserReservationDeps,
  openKeySetup,
  openScopes,
} from '@/lib/addMoney/keyReservation'
import { installWebLocks } from '../browser/webLocks'

// happy-dom has no Web Locks; without them the signer reads unavailable.
installWebLocks()

const TAB = StrKey.encodeContract(Buffer.alloc(32, 5))
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0)
const clock = { sequence: 1_000, closedAt: NOW }

afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

describe('the payments engine reads this device as Add money does', () => {
  it('counts a key prepared for a review never sent as nothing, and a sent one as confirming', async () => {
    vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
    vi.stubEnv(
      'NEXT_PUBLIC_NETWORK_PASSPHRASE',
      'Test SDF Network ; September 2015'
    )
    const reader = Keypair.random().publicKey()
    const key = await createSessionKeyStore().generate({
      tabContractId: TAB,
      readerAddress: reader,
    })
    const signer = createSigner(reader)
    expect(await signer.deviceState([], clock, NOW)).toMatchObject({
      state: 'needs-setup',
      view: 'none',
    })
    noteSentKey(TAB, reader, {
      publicKey: key.info.publicKey,
      hash: 'h',
      maxTime: Math.floor(NOW / 1000) + 300,
    })
    expect(await signer.deviceState([], clock, NOW)).toMatchObject({
      state: 'checking',
      view: 'pending',
    })
  })
})

describe('the payments engine ends a key setup once it binds the key', () => {
  it('a setup of this page whose sent key the engine binds ends at that bind', async () => {
    vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
    vi.stubEnv(
      'NEXT_PUBLIC_NETWORK_PASSPHRASE',
      'Test SDF Network ; September 2015'
    )
    const reader = Keypair.random().publicKey()
    const key = await createSessionKeyStore().generate({
      tabContractId: TAB,
      readerAddress: reader,
    })
    const setup = await openKeySetup(browserReservationDeps(), {
      tab: TAB,
      reader,
      maxTime: Math.floor(Date.now() / 1000) + 300,
      ledgerOffset: 0,
      bound: async () => new Set(),
    })
    if (typeof setup === 'string') throw new Error(setup)
    expect(
      await setup.sent({
        publicKey: key.info.publicKey,
        hash: 'h',
        maxTime: Math.floor(Date.now() / 1000) + 300,
      })
    ).toBe('sent')
    expect(openScopes()).toHaveLength(1)
    await createSigner(reader).deviceState(
      [
        {
          keyId: 7,
          publicKey: key.info.publicKey,
          validUntilLedger: 2_000_000,
          revoked: false,
        } as never,
      ],
      clock,
      NOW
    )
    expect(openScopes()).toEqual([])
  })
})

describe('which failed key-store reads mean no storage', () => {
  it('only a refusal: SecurityError, or no IndexedDB at all', () => {
    expect(
      storageRefused(Object.assign(new Error('x'), { name: 'SecurityError' }))
    ).toBe(true)
    // IndexedDB also throws this in passing states: read again, not "no storage".
    expect(
      storageRefused(
        Object.assign(new Error('x'), { name: 'InvalidStateError' })
      )
    ).toBe(false)
    expect(storageRefused(new Error('a passing failure'))).toBe(false)
    expect(storageRefused(null)).toBe(false)
  })

  it('reads the browser’s refusal through the tab database’s wrap', () => {
    const blocked = Object.assign(new Error('x'), { name: 'SecurityError' })
    expect(
      storageRefused(
        new TabClientError(
          'STORAGE_UNAVAILABLE',
          'Could not open the tab database.',
          blocked
        )
      )
    ).toBe(true)
    expect(
      storageRefused(
        new TabClientError(
          'STORAGE_UNAVAILABLE',
          'Could not open the tab database.',
          Object.assign(new Error('x'), { name: 'InvalidStateError' })
        )
      )
    ).toBe(false)
  })

  it('a site with its data blocked reads no storage, not checking', async () => {
    vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
    vi.stubEnv(
      'NEXT_PUBLIC_NETWORK_PASSPHRASE',
      'Test SDF Network ; September 2015'
    )
    await closeTabDb()
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw Object.assign(new Error('blocked'), { name: 'SecurityError' })
    })
    try {
      const device = await createSigner(
        Keypair.random().publicKey()
      ).deviceState([], clock, NOW)
      expect(device).toMatchObject({
        state: 'unavailable',
        view: 'storage-unavailable',
      })
    } finally {
      open.mockRestore()
      await closeTabDb()
    }
  })
})
