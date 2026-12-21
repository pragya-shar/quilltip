import { describe, expect, it } from 'vitest'
import {
  addOperation,
  quickTipsOperation,
  readingFromSession,
  type SessionShape,
} from '@/lib/addMoney/operation'
import { keyPlan } from '@/lib/tab-ui/key-plan'
import { consentFigures } from '@/lib/addMoney/consent'

const XLM = 10_000_000
const MAX_AGE = 30 * 60 * 1000
const NOW = 1_000_000

function session(usd: number): SessionShape {
  return {
    userId: 'reader',
    status: 'open',
    tokens: [{ confirmed: String(1000 * XLM), available: String(1000 * XLM) }],
    prices: [{ token: 'xlm', usd, at: NOW }],
    priceMaxAgeMs: MAX_AGE,
    settlement: { enabled: true },
    ledger: { sequence: 100, closedAt: 1 },
  }
}

describe('the approval cap uses the server’s price', () => {
  for (const usd of [0.05, 0.12, 0.5])
    it(`at ${usd} dollars a Lumen, from the session to the key plan`, () => {
      const reading = readingFromSession(
        session(usd),
        {
          address: 'G'.padEnd(56, 'A'),
          keys: [],
          device: 'none',
          deviceKeyId: null,
        },
        NOW
      )
      expect(reading.priceUsd).toBe(usd)
      const add = addOperation(reading, 1000, true)!
      expect(add.priceUsd).toBe(usd)
      const quick = quickTipsOperation(reading)
      expect(quick.priceUsd).toBe(usd)
      // 1000 XLM is above $50 at each price: the cap is $50 of XLM.
      const plan = keyPlan({
        latestLedger: 100,
        tabBalanceAfter: add.balanceAfter,
        priceUsd: add.priceUsd,
      })
      expect(Number(plan.spendLimit)).toBe(
        Math.floor((5000 * XLM) / (usd * 100))
      )
    })

  it('makes no add request without a price', () => {
    const reading = readingFromSession(
      { ...session(0.12), prices: [] },
      { address: null, keys: [], device: null, deviceKeyId: null },
      NOW
    )
    expect(reading.priceUsd).toBeNull()
    expect(addOperation(reading, 1000, true)).toBeNull()
  })
})

describe('the price and the cap a reader consents to', () => {
  const input = {
    address: 'G'.padEnd(56, 'A'),
    keys: [],
    device: 'none' as const,
    deviceKeyId: null,
  }

  it('converts nothing at a price older than a tip may use', () => {
    const fresh = readingFromSession(session(0.12), input, NOW + MAX_AGE)
    expect(fresh.priceUsd).toBe(0.12)
    const old = readingFromSession(session(0.12), input, NOW + MAX_AGE + 1)
    expect(old.priceUsd).toBeNull()
    // The time stays, so the sheet can say when the price was read.
    expect(old.priceAt).toBe(NOW)
    expect(addOperation(old, 1000, true)).toBeNull()
    expect(quickTipsOperation(old).priceUsd).toBeNull()
  })

  it('caps the approval from what the balance can tip with, not the confirmed figure', () => {
    // 90 XLM on the network, 8 of them owed to accepted tips.
    const reading = {
      priceUsd: 0.12,
      confirmed: String(90 * XLM),
      available: String(82 * XLM),
    }
    const add = addOperation(reading, 100, true)!
    expect(BigInt(add.balanceAfter)).toBe(BigInt(82 * XLM) + BigInt(add.amount))
    expect(quickTipsOperation(reading).balance).toBe(String(82 * XLM))
  })

  it('sizes the deposit to read back as the amount, and prepares none that would pass the room', () => {
    const reading = { priceUsd: 0.123, available: '0' }
    // $10.00 at $0.123: 81.3008130 XLM read back as $9.99; one stroop more
    // reads back as $10.00.
    const add = addOperation(reading, 1000, false)!
    expect(add.amount).toBe('813008131')
    expect(add.balanceAfter).toBe('813008131')
    // A room the amount would pass: no request, never one sent short.
    expect(addOperation(reading, 1000, false, '813008130')).toBeNull()
    expect(addOperation(reading, 1000, false, '813008131')!.amount).toBe(
      add.amount
    )
  })

  it('prepares at a fresh price or with more room what it refused before, and refuses again with neither', () => {
    // "Try again" sends the same request with the reading of that press.
    const room = '813008130'
    const refused = () =>
      addOperation({ priceUsd: 0.123, available: '0' }, 1000, false, room)
    expect(refused()).toBeNull()
    expect(refused()).toBeNull()
    // A higher price: fewer lumens for the same dollars.
    expect(
      addOperation({ priceUsd: 0.1231, available: '0' }, 1000, false, room)!
        .amount
    ).toBe('812347685')
    expect(
      addOperation(
        { priceUsd: 0.123, available: '0' },
        1000,
        false,
        '813008131'
      )
    ).not.toBeNull()
    // A lower price: more lumens, further past the room.
    expect(
      addOperation({ priceUsd: 0.1229, available: '0' }, 1000, false, room)
    ).toBeNull()
  })

  for (const usd of [0.07, 0.1235, 0.1273, 0.33])
    it(`states the $50 cap as $50 at ${usd} dollars a Lumen`, () => {
      const plan = keyPlan({
        latestLedger: 100,
        tabBalanceAfter: String(10_000 * XLM),
        priceUsd: usd,
      })
      const { cap } = consentFigures(
        plan,
        { sequence: 100, closedAt: 0 },
        usd,
        'UTC'
      )
      expect(cap).toMatch(/\(≈ \$50\.00\)$/)
    })
})
