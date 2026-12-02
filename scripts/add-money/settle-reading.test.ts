/**
 * This device's quick tips as the sheets read them: a completed read
 * replaces the value, a read in progress changes nothing.
 */
import { describe, expect, it } from 'vitest'
import { deviceTips, readKeyState, settleReading } from '@/lib/addMoney/devices'
import type { DeviceKey, Reading } from '@/lib/addMoney/services'

const key = (keyId: number, revoked = false): DeviceKey => ({
  keyId,
  publicKey: `${keyId}`.padStart(64, 'a'),
  validUntilLedger: 2_000_000,
  revoked,
  spendLimit: '500000000',
  acceptedTotal: '0',
  here: true,
  retired: false,
})

function reading(over: Partial<Reading> = {}): Reading {
  return {
    userId: 'reader',
    address: 'G'.padEnd(56, 'A'),
    status: 'open',
    confirmed: '100',
    available: '100',
    priceUsd: 0.1,
    priceAt: 0,
    accepting: true,
    keys: [key(7)],
    device: 'ready',
    deviceKeyId: 7,
    ledger: null,
    ...over,
  }
}

describe('a read in progress changes nothing', () => {
  it('keeps the last completed keys and device, with the newest money', () => {
    const last = reading()
    const next = reading({
      available: '200',
      keys: [key(7), key(8)],
      device: null,
      deviceKeyId: null,
    })
    const settled = settleReading(last, next)
    expect(settled.device).toBe('ready')
    expect(settled.deviceKeyId).toBe(7)
    expect(settled.keys).toEqual(last.keys)
    expect(settled.available).toBe('200')
  })

  it('with no completed read yet, is not known', () => {
    const next = reading({ device: null, deviceKeyId: null })
    expect(settleReading(null, next).device).toBeNull()
  })

  it('never carries another reader’s read over', () => {
    const last = reading()
    const next = reading({
      userId: 'another',
      device: null,
      deviceKeyId: null,
      keys: [],
    })
    expect(settleReading(last, next)).toBe(next)
  })
})

describe('a completed read replaces the value', () => {
  it('a key turned off after it was on reads as off', () => {
    const last = reading()
    const next = reading({
      keys: [key(7, true)],
      device: 'revoked',
      deviceKeyId: null,
    })
    expect(settleReading(last, next)).toBe(next)
  })
})

describe('settling, at its edges', () => {
  it('a wallet still loading for the same reader is not another reader', () => {
    const last = reading()
    const next = reading({ address: null, device: null, deviceKeyId: null })
    expect(settleReading(last, next).device).toBe('ready')
  })

  it('takes whether a key is turned off or replaced from the newest list', () => {
    const last = reading()
    const next = reading({
      keys: [{ ...key(7, true), retired: true }],
      device: null,
      deviceKeyId: null,
    })
    const settled = settleReading(last, next)
    expect(settled.keys[0]).toMatchObject({
      keyId: 7,
      revoked: true,
      retired: true,
    })
  })
})

describe('what a sheet may say of the new key', () => {
  const sent = key(8).publicKey!

  it('only from a completed read that lists it', () => {
    // Held here and on chain, but this device's read has not finished.
    expect(
      readKeyState(
        reading({ keys: [key(7), key(8)], device: null, deviceKeyId: null }),
        sent
      )
    ).toBe('waiting')
    // A completed read from before the key was listed.
    expect(readKeyState(reading(), sent)).toBe('waiting')
    // A completed read that lists it.
    expect(
      readKeyState(reading({ keys: [key(7), key(8)], deviceKeyId: 8 }), sent)
    ).toBe('on')
  })
})

describe('what a sheet may say, at its edges', () => {
  const sent = key(8).publicKey!

  it('says nothing of the new key while this device tips with another approval', () => {
    expect(
      readKeyState(reading({ keys: [key(7), key(8)], deviceKeyId: 7 }), sent)
    ).toBe('waiting')
  })

  it('says nothing of it after a read that failed (reported as no storage)', () => {
    expect(
      readKeyState(
        reading({
          keys: [key(7), key(8)],
          device: 'storage-unavailable',
          deviceKeyId: null,
        }),
        sent
      )
    ).toBe('waiting')
  })

  it('says off when the new key itself is turned off', () => {
    expect(
      readKeyState(
        reading({ keys: [key(7), key(8, true)], deviceKeyId: 7 }),
        sent
      )
    ).toBe('off')
  })
})

describe('whether this device tips now', () => {
  it('only on a working key that is neither turned off nor replaced', () => {
    expect(deviceTips(reading())).toBe(true)
    expect(deviceTips(reading({ keys: [key(7, true)] }))).toBe(false)
    expect(deviceTips(reading({ keys: [{ ...key(7), retired: true }] }))).toBe(
      false
    )
    expect(deviceTips(reading({ device: 'none', deviceKeyId: null }))).toBe(
      false
    )
  })
})
