/**
 * Add money, once added: every combination of the state, against four
 * properties of what the sheet then says (`addedOutcome`).
 *
 * The properties are checked against the faults they exist to catch:
 * `node scripts/add-money/added-outcome-mutations.mjs` puts each earlier
 * fault back into the function in turn (a stuck "in a moment", "not on"
 * beside a working approval, "not on yet" from a read before the deposit,
 * and more) and expects this file to fail for each.
 */
import { describe, expect, it } from 'vitest'
import {
  addedInput,
  addedOutcome,
  type AddedInput,
  type AddedOutcome,
} from '@/lib/addMoney/addedOutcome'
import type { DeviceKey, Reading } from '@/lib/addMoney/services'
import {
  NEW_APPROVAL_LATE,
  NEW_APPROVAL_NOT_ON,
  NEW_APPROVAL_SOON,
  QUICK_TIPS_LATE,
  QUICK_TIPS_OFF_HERE,
  QUICK_TIPS_SOON,
} from '@/lib/addMoney/words'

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
const QUICK_TIPS_SENTENCES: string[] = [
  QUICK_TIPS_SOON,
  QUICK_TIPS_LATE,
  QUICK_TIPS_OFF_HERE,
]
const NEW_APPROVAL_SENTENCES: string[] = [
  NEW_APPROVAL_SOON,
  NEW_APPROVAL_LATE,
  NEW_APPROVAL_NOT_ON,
]

describe('every combination of the state once added', () => {
  it('covers the whole table', () => {
    expect(TABLE).toHaveLength(2 * 2 * 4 * 5 * 3 * 3 * 2 * 2)
  })

  it('has an outcome', () => {
    for (const { input, outcome } of TABLE) {
      const at = JSON.stringify(input)
      expect(outcome, at).toEqual(
        expect.objectContaining({
          closes: expect.any(Boolean),
          waiting: expect.any(Boolean),
        })
      )
      // A toast only as the sheet closes, and only from a tip.
      expect(outcome.toast !== null, at).toBe(outcome.closes)
      if (outcome.closes) expect(input.path, at).toBe('tip')
      // From a tip, a line only while it waits after the receipt.
      if (outcome.line !== null && input.path === 'tip') {
        expect(input.receipt, at).toBe(true)
        expect(outcome.waiting, at).toBe(true)
      }
    }
  })

  it('never waits past the wait without a final word, and never says it waits without waiting', () => {
    for (const { input, outcome } of TABLE) {
      const at = JSON.stringify(input)
      if (input.late) {
        expect(outcome.waiting, at).toBe(false)
        // From a tip with its receipt in, the sheet has closed once late.
        if (input.path === 'tip' && input.receipt)
          expect(outcome.closes, at).toBe(true)
        // No line still says a moment away.
        if (outcome.line) expect(outcome.line, at).not.toMatch(/in a moment/)
      } else {
        // `late` is set only by the timer, which runs only while the
        // outcome waits: whatever promises a change must be waiting.
        if (outcome.line && /in a moment/.test(outcome.line))
          expect(outcome.waiting, at).toBe(true)
        if (input.path === 'tip' && input.receipt && !outcome.closes)
          expect(outcome.waiting, at).toBe(true)
      }
    }
  })

  it('says quick tips are on or off only from a completed read, for this device as it is', () => {
    for (const { input, outcome } of TABLE) {
      for (const sentence of said(outcome)) {
        const at = `${JSON.stringify(input)}: ${sentence}`
        const quickTips = QUICK_TIPS_SENTENCES.includes(sentence)
        const newApproval = NEW_APPROVAL_SENTENCES.includes(sentence)
        // The quick tips sentences only where no other approval works
        // here; the new-approval ones only where one does.
        if (quickTips) expect(input.device, at).not.toBe('tips-other')
        if (newApproval) expect(input.device, at).toBe('tips-other')
        if (quickTips || newApproval || /quick tips are on/i.test(sentence)) {
          expect(input.signed, at).toBe('money-and-key')
          // Anything but "checking": from a completed read only.
          expect(completedRead(input), at).toBe(true)
        }
        // "Not on" only for a key the server lists.
        if (
          sentence === QUICK_TIPS_OFF_HERE ||
          sentence === NEW_APPROVAL_NOT_ON
        )
          expect(input.newKey, at).not.toBe('not-listed')
        if (/quick tips are on/i.test(sentence)) {
          expect(input.newKey, at).toBe('on')
          expect(input.device, at).toBe('tips-new')
        }
      }
      // "Ready to tip" only where this device tips, with room on the
      // approval it tips with, and the balance covers the tip.
      if (said(outcome).some((s) => /ready to tip/i.test(s))) {
        const at = JSON.stringify(input)
        expect(input.balance, at).toBe('covers')
        expect(['tips-new', 'tips-other'], at).toContain(input.device)
        expect(input.room, at).not.toBe('short')
      }
    }
  })

  it('never says a tip or money moved that did not', () => {
    for (const { input, outcome } of TABLE) {
      const at = JSON.stringify(input)
      for (const sentence of said(outcome)) {
        // "No tip was sent." is the one sentence about sending; once it is
        // taken out, nothing may speak of a tip or money being sent.
        const rest = sentence.replace(/No tip was sent\./g, '')
        expect(rest, at).not.toMatch(/\bsent\b|\bsending\b|tipped/i)
        expect(sentence, at).not.toMatch(/nothing was (sent|signed)/i)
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
