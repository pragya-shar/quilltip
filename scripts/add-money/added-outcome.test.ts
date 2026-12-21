/**
 * Add money once added, and the quick tips sheet once its approval is
 * confirmed: every combination of the state, against four properties of
 * what the sheet then says (`addedOutcome`).
 *
 * Each property is a function that returns its first violation. The
 * properties are also checked against the faults they exist to catch:
 * each earlier fault is put back into the function, in memory, and the
 * property named for it must then fail.
 */
import { describe, expect, it } from 'vitest'
import {
  addedInput,
  addedOutcome,
  type AddedInput,
  type AddedOutcome,
} from '@/lib/addMoney/addedOutcome'
import { depositStroops } from '@/lib/addMoney/amounts'
import type { DeviceKey, Reading } from '@/lib/addMoney/services'
import {
  NEW_APPROVAL_LATE,
  NEW_APPROVAL_NOT_ON,
  NEW_APPROVAL_SOON,
  NEW_APPROVAL_WAITED_TOAST,
  QUICK_TIPS_LATE,
  QUICK_TIPS_NOT_ON,
  QUICK_TIPS_OFF_HERE,
  QUICK_TIPS_SOON,
  QUICK_TIPS_WAITED_TOAST,
  quickTipsOnLine,
} from '@/lib/addMoney/words'

const VALUES = {
  path: ['balance', 'tip'],
  signed: ['money', 'money-and-key', 'key'],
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

type Outcome = typeof addedOutcome
type Row = { input: AddedInput; outcome: AddedOutcome }
const WORDS = { amount: '$10.00', until: 'Fri 4 Dec, 14:20', tip: '$5' }
const tableOf = (outcomeOf: Outcome): Row[] =>
  everyInput().map((input) => ({ input, outcome: outcomeOf(input, WORDS) }))
const TABLE = tableOf(addedOutcome)

const said = (o: AddedOutcome) =>
  [o.line, o.toast?.title, o.toast?.description, o.problem?.body].filter(
    (s): s is string => typeof s === 'string'
  )
const completedRead = (i: AddedInput) =>
  i.device !== 'not-read' && i.device !== 'read-failed'
const withKey = (i: AddedInput) => i.signed !== 'money'
/** Sentences about quick tips where no other approval works here. */
const QUICK_TIPS_SENTENCES: string[] = [
  QUICK_TIPS_SOON,
  QUICK_TIPS_LATE,
  QUICK_TIPS_OFF_HERE,
  QUICK_TIPS_NOT_ON,
  QUICK_TIPS_WAITED_TOAST.description,
]
/** Sentences about a new approval where an earlier one works here. */
const NEW_APPROVAL_SENTENCES: string[] = [
  NEW_APPROVAL_SOON,
  NEW_APPROVAL_LATE,
  NEW_APPROVAL_NOT_ON,
  NEW_APPROVAL_WAITED_TOAST.description,
]
/** Sentences that claim nothing of this device now. */
const CONDITIONAL: string[] = [
  QUICK_TIPS_SOON,
  QUICK_TIPS_LATE,
  QUICK_TIPS_WAITED_TOAST.description,
]
/** A sentence that says quick tips are on. */
const saysOn = (s: string) => /^Quick tips are on\b/.test(s)
/** A sentence that says the new key is not on here. */
const saysOff = (s: string) =>
  s === QUICK_TIPS_OFF_HERE ||
  s === NEW_APPROVAL_NOT_ON ||
  s === QUICK_TIPS_NOT_ON

/** The first row a check refuses, or null. */
function firstFailure(
  table: Row[],
  check: (row: Row) => string | null
): string | null {
  for (const row of table) {
    const why = check(row)
    if (why) return `${why}: ${JSON.stringify(row.input)}`
  }
  return null
}

/** 1. Every combination has an outcome, of a shape the sheets can show. */
const hasAnOutcome = (table: Row[]) =>
  firstFailure(table, ({ input, outcome: o }) => {
    if (typeof o.closes !== 'boolean' || typeof o.waiting !== 'boolean')
      return 'no outcome'
    if ((o.toast !== null) !== o.closes) return 'a toast without a close'
    if (o.closes && input.path !== 'tip') return 'closes from Balance'
    if (o.problem && input.signed !== 'key') return 'a problem in Add money'
    if (o.problem && (o.closes || o.waiting)) return 'a problem that moves on'
    if (o.line && input.path === 'tip' && input.signed !== 'key')
      if (!input.receipt || !o.waiting) return 'a line from a tip, not waiting'
    return null
  })

/** 2. No wait outlasts 20 s, and nothing promises a change without one. */
const noWaitOutlastsItsTime = (table: Row[]) =>
  firstFailure(table, ({ input, outcome: o }) => {
    if (input.late) {
      if (o.waiting) return 'still waiting once late'
      if (o.line && /in a moment/.test(o.line)) return '"in a moment" once late'
      if (input.receipt && input.path === 'tip' && input.signed !== 'key')
        if (!o.closes) return 'a tip that has not closed once late'
      if (input.receipt && input.signed === 'key')
        if (!o.closes && !o.problem && !o.line)
          return 'quick tips with no final word once late'
    } else {
      // `late` is set only by the timer, which runs only while it waits.
      if (o.line && /in a moment/.test(o.line) && !o.waiting)
        return '"in a moment" with no wait running'
      if (input.path === 'tip' && input.receipt && !o.closes && !o.problem)
        if (!o.waiting) return 'a tip that neither closes nor waits'
    }
    return null
  })

/** 3. Quick tips are said to be on or off only from a completed read, for
 * this device as it is; Ready to tip only where it tips, with room. */
const claimsFollowARead = (table: Row[]) =>
  firstFailure(table, ({ input, outcome: o }) => {
    for (const s of said(o)) {
      if (QUICK_TIPS_SENTENCES.includes(s) && input.device === 'tips-other')
        return `"${s}" beside a working approval`
      if (NEW_APPROVAL_SENTENCES.includes(s) && input.device !== 'tips-other')
        return `"${s}" with no earlier approval`
      if (saysOn(s) || saysOff(s) || QUICK_TIPS_SENTENCES.includes(s)) {
        if (!withKey(input)) return `"${s}" with no key signed`
        // The conditional ones ("once they are on", "in a moment") claim
        // nothing of the device now.
        if (!CONDITIONAL.includes(s) && !completedRead(input))
          return `"${s}" with no completed read`
      }
      if (saysOff(s) && input.newKey === 'not-listed')
        return `"${s}" for a key not listed`
      if (saysOn(s) && (input.newKey !== 'on' || input.device !== 'tips-new'))
        return `"${s}" when this device does not tip with the new key`
      if (/ready to tip/i.test(s)) {
        if (input.balance !== 'covers') return 'Ready without the balance'
        if (input.device !== 'tips-new' && input.device !== 'tips-other')
          return 'Ready where this device does not tip'
        if (input.room === 'short') return 'Ready with no room left'
      }
    }
    return null
  })

/** 4. Nothing says a tip or money moved that did not. */
const nothingMovedThatDidNot = (table: Row[]) =>
  firstFailure(table, ({ input, outcome: o }) => {
    for (const s of said(o)) {
      if (/nothing was (sent|signed)/i.test(s)) return `"${s}"`
      // "No tip was sent." is the one sentence about sending.
      if (
        /\bsent\b|\bsending\b|tipped/i.test(s.replace(/No tip was sent\./g, ''))
      )
        return `"${s}" speaks of something sent`
      if (input.signed === 'key' && /\$|added/i.test(s))
        return `"${s}" speaks of money for a key alone`
    }
    if (o.toast) {
      if (!input.receipt) return 'a toast before the confirmation'
      // A deposit's toast names a figure, so the testnet line follows; a
      // key's toast has no figure and ends on the sentence itself.
      const end =
        input.signed === 'key'
          ? /No tip was sent\.$/
          : /No tip was sent\. Stellar testnet\. No cash value\.$/
      if (!end.test(o.toast.description))
        return 'a toast that does not say no tip was sent'
      if (input.signed !== 'key' && o.toast.title !== '$10.00 added')
        return 'a deposit toast that does not name the amount'
    }
    if (o.line && /\$|added/i.test(o.line)) return 'a line about money'
    return null
  })

const PROPERTIES = {
  'every combination has an outcome': hasAnOutcome,
  'no wait outlasts its time': noWaitOutlastsItsTime,
  'claims follow a completed read': claimsFollowARead,
  'nothing moved that did not': nothingMovedThatDidNot,
} as const

describe('every combination of the state once confirmed', () => {
  it('covers the whole table', () => {
    expect(TABLE).toHaveLength(2 * 3 * 4 * 5 * 3 * 3 * 2 * 2)
  })

  for (const [name, property] of Object.entries(PROPERTIES))
    it(name, () => {
      expect(property(TABLE)).toBeNull()
    })
})

/**
 * The earlier faults, put back in memory: each wraps the function and
 * changes what it returns in the states where the fault was. The property
 * named for each must fail.
 */
const FAULTS: Array<{
  name: string
  property: keyof typeof PROPERTIES
  outcomeOf: Outcome
}> = [
  {
    name: 'a stuck "in a moment": the line promises a change, nothing waits',
    property: 'no wait outlasts its time',
    outcomeOf: (i, w) => {
      const o = addedOutcome(i, w)
      return o.line && /in a moment/.test(o.line) ? { ...o, waiting: false } : o
    },
  },
  {
    name: '"not on" beside a working approval',
    property: 'claims follow a completed read',
    outcomeOf: (i, w) => {
      const o = addedOutcome(i, w)
      return o.line === NEW_APPROVAL_NOT_ON
        ? { ...o, line: QUICK_TIPS_OFF_HERE }
        : o
    },
  },
  {
    name: '"not on yet" from a read before the deposit (the key not listed)',
    property: 'claims follow a completed read',
    outcomeOf: (i, w) => {
      const o = addedOutcome(i, w)
      return i.path === 'balance' &&
        i.signed === 'money-and-key' &&
        i.newKey === 'not-listed' &&
        i.device === 'no-tip'
        ? { ...o, line: QUICK_TIPS_OFF_HERE, waiting: false }
        : o
    },
  },
  {
    name: 'a wait past 20 s',
    property: 'no wait outlasts its time',
    outcomeOf: (i, w) => addedOutcome({ ...i, late: false }, w),
  },
  {
    name: '"on" without a completed read',
    property: 'claims follow a completed read',
    outcomeOf: (i, w) => {
      const o = addedOutcome(i, w)
      return i.path === 'balance' &&
        i.signed === 'money-and-key' &&
        i.device === 'not-read'
        ? { ...o, line: quickTipsOnLine(w.until!) }
        : o
    },
  },
  {
    name: '"Ready to tip" with no room left on the approval',
    property: 'claims follow a completed read',
    outcomeOf: (i, w) =>
      addedOutcome(i.room === 'short' ? { ...i, room: 'covers' } : i, w),
  },
  {
    name: 'the quick tips sheet waiting for ever after a confirmed set-up',
    property: 'no wait outlasts its time',
    outcomeOf: (i, w) =>
      addedOutcome(i.signed === 'key' ? { ...i, late: false } : i, w),
  },
]

describe('each earlier fault, put back, fails the property named for it', () => {
  for (const fault of FAULTS)
    it(fault.name, () => {
      expect(
        PROPERTIES[fault.property](tableOf(fault.outcomeOf))
      ).not.toBeNull()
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

  it('$1.00 added for a $1 tip covers the tip, and the toast does not say "still not enough"', () => {
    // $0.123 a Lumen: the plain conversion of $1.00 read back as 99 cents.
    const priceUsd = 0.123
    const added = depositStroops(100, priceUsd)!
    const state = addedInput({
      path: 'tip',
      publicKey: null,
      known: reading({ available: added, confirmed: added, priceUsd }),
      needCents: 100,
      receipt: true,
      late: false,
    })
    expect(state.balance).toBe('covers')
    const { toast } = addedOutcome(state, {
      amount: '$1.00',
      until: null,
      tip: '$1',
    })
    expect(toast?.title).toBe('$1.00 added')
    expect(toast?.description).not.toMatch(/Still not enough/)
  })
})
