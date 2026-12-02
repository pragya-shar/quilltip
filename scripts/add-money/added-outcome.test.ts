/**
 * Add money, once added: every combination of the state, against four
 * properties of what the sheet then says (`addedOutcome`).
 */
import { describe, expect, it } from 'vitest'
import {
  addedInput,
  addedOutcome,
  type AddedInput,
  type AddedOutcome,
} from '@/lib/addMoney/addedOutcome'
import type { DeviceKey, Reading } from '@/lib/addMoney/services'

const VALUES = {
  path: ['balance', 'tip'],
  signed: ['money', 'money-and-key'],
  newKey: ['not-listed', 'on', 'off', 'retired'],
  device: ['not-read', 'read-failed', 'tips-new', 'tips-other', 'no-tip'],
  balance: ['covers', 'short', 'unknown'],
  room: ['covers', 'short', 'unknown'],
  receipt: [false, true],
  late: [false, true],
} as const

/** Every combination of the inputs. */
function everyInput(): AddedInput[] {
  let all: Partial<AddedInput>[] = [{}]
  for (const [name, values] of Object.entries(VALUES)) {
    all = all.flatMap((partial) =>
      (values as readonly unknown[]).map((v) => ({ ...partial, [name]: v }))
    )
  }
  return all as AddedInput[]
}

const WORDS = { amount: '$10.00', until: 'Fri 4 Dec, 14:20', tip: '$5' }
const TABLE = everyInput().map((input) => ({
  input,
  outcome: addedOutcome(input, WORDS),
}))

const said = (o: AddedOutcome) =>
  [o.line, o.toast?.title, o.toast?.description].filter(
    (s): s is string => typeof s === 'string'
  )
const completedRead = (i: AddedInput) =>
  i.device !== 'not-read' && i.device !== 'read-failed'

describe('every combination of the state once added', () => {
  it('covers the whole table', () => {
    expect(TABLE).toHaveLength(2 * 2 * 4 * 5 * 3 * 3 * 2 * 2)
  })

  it('has an outcome', () => {
    for (const { input, outcome } of TABLE) {
      expect(outcome, JSON.stringify(input)).toEqual(
        expect.objectContaining({
          closes: expect.any(Boolean),
          waiting: expect.any(Boolean),
        })
      )
      // A toast only as the sheet closes, and only from a tip.
      expect(outcome.toast !== null, JSON.stringify(input)).toBe(outcome.closes)
      if (outcome.closes) expect(input.path).toBe('tip')
      // A line only from Balance.
      if (outcome.line !== null) expect(input.path).toBe('balance')
    }
  })

  it('never waits past the wait without a final word', () => {
    for (const { input, outcome } of TABLE) {
      const at = JSON.stringify(input)
      if (input.late) expect(outcome.waiting, at).toBe(false)
      // From a tip with its receipt in, the sheet has closed once late.
      if (input.late && input.path === 'tip' && input.receipt)
        expect(outcome.closes, at).toBe(true)
      // From Balance once late, no line still says a moment away.
      if (input.late && outcome.line)
        expect(outcome.line, at).not.toMatch(/in a moment/)
    }
  })

  it('says quick tips are on or off only from a completed read', () => {
    const claim =
      /(quick tips are (not )?on|approval is not on|quick tips stay on)/i
    for (const { input, outcome } of TABLE) {
      for (const sentence of said(outcome)) {
        if (!claim.test(sentence)) continue
        const at = `${JSON.stringify(input)}: ${sentence}`
        expect(completedRead(input), at).toBe(true)
        expect(input.signed, at).toBe('money-and-key')
        if (/quick tips are on/i.test(sentence)) {
          expect(input.newKey, at).toBe('on')
          expect(input.device, at).toBe('tips-new')
        }
      }
      // "Ready to tip" only where this device tips, by a completed read.
      if (said(outcome).some((s) => /ready to tip/i.test(s))) {
        const at = JSON.stringify(input)
        expect(input.balance, at).toBe('covers')
        expect(['tips-new', 'tips-other']).toContain(input.device)
        if (input.signed === 'money') expect(input.room).not.toBe('short')
      }
    }
  })

  it('never says a tip or money moved that did not', () => {
    for (const { input, outcome } of TABLE) {
      const at = JSON.stringify(input)
      for (const sentence of said(outcome)) {
        expect(sentence, at).not.toMatch(/nothing was (sent|signed)/i)
        expect(sentence, at).not.toMatch(/tip (was )?sent(?!\.$)|tipped/i)
      }
      if (outcome.toast) {
        // Money added: only after this deposit's own receipt.
        expect(input.receipt, at).toBe(true)
        expect(outcome.toast.title, at).toBe('$10.00 added')
        expect(outcome.toast.description, at).toMatch(/No tip was sent\.$/)
      }
      // The line never speaks of money.
      if (outcome.line) expect(outcome.line, at).not.toMatch(/\$|added/i)
    }
  })
})

describe('the state, from the reading', () => {
  const key = (keyId: number, over: Partial<DeviceKey> = {}): DeviceKey => ({
    keyId,
    publicKey: `${keyId}`.padStart(64, 'a'),
    validUntilLedger: 2_000_000,
    revoked: false,
    spendLimit: '500000000',
    acceptedTotal: '0',
    here: true,
    retired: false,
    ...over,
  })
  const reading = (over: Partial<Reading> = {}): Reading => ({
    userId: 'reader',
    address: 'G'.padEnd(56, 'A'),
    status: 'open',
    confirmed: '1000000000',
    available: '1000000000',
    priceUsd: 0.1,
    priceAt: 0,
    accepting: true,
    keys: [key(7), key(8)],
    device: 'ready',
    deviceKeyId: 7,
    ledger: null,
    ...over,
  })
  const input = (known: Reading | undefined, publicKey = key(8).publicKey) =>
    addedInput({
      path: 'tip',
      publicKey,
      known,
      needCents: 500,
      receipt: true,
      late: false,
    })

  it('names this device by its completed read', () => {
    expect(input(reading()).device).toBe('tips-other')
    expect(input(reading({ deviceKeyId: 8 })).device).toBe('tips-new')
    expect(input(reading({ device: null, deviceKeyId: null })).device).toBe(
      'not-read'
    )
    expect(
      input(reading({ device: 'storage-unavailable', deviceKeyId: null }))
        .device
    ).toBe('read-failed')
    expect(input(reading({ device: 'none', deviceKeyId: null })).device).toBe(
      'no-tip'
    )
    // Its working key turned off: it does not tip.
    expect(
      input(reading({ keys: [key(7, { revoked: true }), key(8)] })).device
    ).toBe('no-tip')
  })

  it('names the new key by the server list', () => {
    expect(input(reading()).newKey).toBe('on')
    expect(input(reading({ keys: [key(7)] })).newKey).toBe('not-listed')
    expect(
      input(reading({ keys: [key(7), key(8, { revoked: true })] })).newKey
    ).toBe('off')
    expect(
      input(reading({ keys: [key(7), key(8, { retired: true })] })).newKey
    ).toBe('retired')
  })

  it('weighs the balance and the room left on the working key against the tip', () => {
    // 100 XLM at $0.10: $10 against a $5 tip.
    expect(input(reading()).balance).toBe('covers')
    expect(input(reading({ available: '400000000' })).balance).toBe('short')
    expect(input(reading({ priceUsd: null })).balance).toBe('unknown')
    // 50 XLM limit, 30 used: $2 left against $5.
    expect(
      input(
        reading({
          keys: [key(7, { acceptedTotal: '300000000' }), key(8)],
        })
      ).room
    ).toBe('short')
    expect(input(reading()).room).toBe('covers')
    expect(
      input(reading({ keys: [key(7, { spendLimit: null }), key(8)] })).room
    ).toBe('unknown')
  })
})
