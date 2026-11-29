// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSigner, storageRefused } from '@/lib/payments/live/signer'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { noteSentKey } from '@/lib/addMoney/keyRequests'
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
})
