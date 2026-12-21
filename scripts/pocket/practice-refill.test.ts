// Practice money again for a passkey account: when it is offered, what one
// press does, and the words for every answer. One rule for the balance page
// and the tip bar.
import { describe, expect, it } from 'vitest'
import {
  REFILL_CONFIRMING,
  REFILL_FINE,
  REFILL_NO_ANSWER,
  REFILL_ON_ITS_WAY,
  REFILL_REFUSED,
  REFILL_START,
  dockRefillOf,
  refillAfter,
  refillApplies,
  refillLow,
  refillNext,
  refillPressable,
  refillShown,
  refillView,
  type RefillRefusal,
  type RefillState,
} from '@/lib/pocket/practiceRefill'

const practice = (over: Record<string, boolean> = {}) => ({
  started: true,
  keyHere: true,
  grantsOn: true,
  grantWaiting: false,
  ...over,
})
const ready = (over: Record<string, boolean> = {}) => ({
  status: 'ready' as const,
  practice: practice(over),
})
const money = (cents: number) => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
})

describe('refillApplies: who can ask for practice money again', () => {
  it('a passkey account with practice money started, grants on and a key here', () => {
    expect(refillApplies(ready(), true)).toBe(true)
  })

  it('never a wallet account, and never while the kind is not known', () => {
    expect(refillApplies(ready(), false)).toBe(false)
    expect(refillApplies(ready(), null)).toBe(false)
  })

  it('not before practice money started, with grants off, or with no key on this phone', () => {
    for (const off of ['started', 'grantsOn', 'keyHere'])
      expect(refillApplies(ready({ [off]: false }), true), off).toBe(false)
  })

  it('not with no practice reading, and not while the balance is being withdrawn', () => {
    expect(refillApplies({ status: 'ready', practice: null }, true)).toBe(false)
    expect(refillApplies({ status: 'ready' }, true)).toBe(false)
    expect(
      refillApplies({ status: 'closing', practice: practice() }, true)
    ).toBe(false)
  })
})

describe('refillLow: when the balance page offers it', () => {
  const left = (cents: number, giftCents?: number) => ({
    practiceLeft: money(cents),
    limits: null,
    practice: { ...practice(), ...(giftCents ? { giftCents } : {}) },
  })

  it('below one gift: offered; a whole gift left: nothing to ask for', () => {
    expect(refillLow(left(499, 500))).toBe(true)
    expect(refillLow(left(0, 500))).toBe(true)
    expect(refillLow(left(500, 500))).toBe(false)
    expect(refillLow(left(900, 500))).toBe(false)
  })

  it('the gift not known: only once the usual tip cannot be paid', () => {
    const limits = {
      perTip: money(1000),
      dailyLeft: money(1000),
      minTip: money(10),
      defaultTip: money(100),
    }
    expect(refillLow({ practiceLeft: money(99), limits })).toBe(true)
    expect(refillLow({ practiceLeft: money(100), limits })).toBe(false)
    expect(refillLow(left(0))).toBe(true)
    expect(refillLow(left(1))).toBe(false)
  })

  it('practice money not counted: not offered', () => {
    expect(refillLow({ ...left(0, 500), practiceLeft: null })).toBe(false)
    expect(refillLow({ limits: null })).toBe(false)
  })
})

describe('one press', () => {
  const press = { type: 'press' } as const
  const answer = (code: string | null) =>
    ({ type: 'answer', answer: { ok: false, code } }) as const

  it('asks once: a second press while asking changes nothing', () => {
    const asking = refillNext(REFILL_START, press)
    expect(asking).toEqual({ phase: 'asking' })
    expect(refillNext(asking, press)).toBe(asking)
    expect(refillPressable(asking)).toBe(false)
    expect(refillView(asking)).toEqual({ button: 'busy', line: null })
  })

  it('granted: on its way, with no button, until the balance shows it', () => {
    for (const isReady of [true, false]) {
      const state = refillNext(
        { phase: 'asking' },
        { type: 'answer', answer: { ok: true, ready: isReady } }
      )
      expect(state).toEqual({ phase: 'on-its-way' })
      expect(refillView(state)).toEqual({
        button: null,
        line: REFILL_ON_ITS_WAY,
      })
      expect(refillNext(state, press)).toBe(state)
      expect(refillNext(state, { type: 'landed' })).toEqual(REFILL_START)
    }
  })

  it('a grant being sent or waiting for the index is a state, not a refusal', () => {
    const sending = refillNext({ phase: 'asking' }, answer('PRACTICE_PENDING'))
    expect(refillView(sending)).toEqual({
      button: null,
      line: REFILL_ON_ITS_WAY,
    })
    const waiting = refillNext(
      { phase: 'asking' },
      answer('PRACTICE_INDEX_WAITING')
    )
    expect(waiting).toEqual({ phase: 'confirming' })
    expect(refillView(waiting)).toEqual({
      button: null,
      line: REFILL_CONFIRMING,
    })
    expect(refillNext(waiting, press)).toBe(waiting)
    expect(refillNext(waiting, { type: 'landed' })).toEqual(REFILL_START)
  })

  it("each of the day's three refusals has its own sentence and no button", () => {
    const said = (code: string) =>
      refillView(refillNext({ phase: 'asking' }, answer(code)))
    expect(said('PRACTICE_TODAY_USED')).toEqual({
      button: null,
      line: "You have had today's practice money.",
    })
    expect(said('PRACTICE_CAP_REACHED')).toEqual({
      button: null,
      line: 'You have had all the practice money for this account.',
    })
    expect(said('PRACTICE_BUSY')).toEqual({
      button: null,
      line: 'There isn’t enough in the shared practice budget for this refill.',
    })
  })

  it("a shared budget with no room does not read as the reader's own limit, as a day's end, or as none left for anyone", () => {
    expect(REFILL_REFUSED.budget).toBe(
      'There isn’t enough in the shared practice budget for this refill.'
    )
    expect(REFILL_REFUSED.budget).not.toMatch(/\byou\b|your/i)
    expect(REFILL_REFUSED.budget).not.toMatch(
      /today|tomorrow|given out|every reader/i
    )
    for (const own of ['today', 'all'] as const)
      expect(REFILL_REFUSED[own]).toMatch(/^You have had/)
  })

  it('no refusal promises more money or names tomorrow', () => {
    for (const line of [
      ...Object.values(REFILL_REFUSED),
      REFILL_NO_ANSWER,
      REFILL_CONFIRMING,
      REFILL_ON_ITS_WAY,
    ])
      expect(line).not.toMatch(/tomorrow|come back|once a day|for now/i)
  })

  it('a refusal that may pass keeps the press', () => {
    for (const [code, why] of [
      ['PRACTICE_RATE_LIMITED', 'rate'],
      ['PRACTICE_PRICE_UNAVAILABLE', 'price'],
      ['PRACTICE_PAUSED', 'paused'],
      ['PRACTICE_NOT_READY', 'paused'],
      ['A_CODE_NOT_NAMED_HERE', 'paused'],
    ] as const) {
      const state = refillNext({ phase: 'asking' }, answer(code))
      expect(state, code).toEqual({ phase: 'said', why })
      expect(refillView(state)).toEqual({
        button: 'idle',
        line: REFILL_REFUSED[why],
      })
      expect(refillNext(state, press)).toEqual({ phase: 'asking' })
    }
  })

  it('signed out on the server: say so, and keep the press', () => {
    for (const code of ['SIGN_IN_AGAIN', 'NOT_SIGNED_IN'])
      expect(refillAfter({ ok: false, code })).toEqual({
        phase: 'said',
        why: 'sign-in',
      })
    // The browser may still believe it is signed in: no line without a
    // control. A press asks again.
    const state: RefillState = { phase: 'said', why: 'sign-in' }
    expect(refillPressable(state)).toBe(true)
    expect(refillView(state)).toEqual({
      button: 'idle',
      line: REFILL_REFUSED['sign-in'],
    })
    expect(refillNext(state, press)).toEqual({ phase: 'asking' })
  })

  it('no answer: said plainly, and a press asks again', () => {
    const state = refillNext({ phase: 'asking' }, answer(null))
    expect(refillView(state)).toEqual({
      button: 'idle',
      line: REFILL_NO_ANSWER,
    })
    expect(refillNext(state, press)).toEqual({ phase: 'asking' })
  })

  it('an answer that comes when nothing was asked changes nothing', () => {
    for (const state of [
      REFILL_START,
      { phase: 'on-its-way' },
      { phase: 'said', why: 'today' },
    ] as RefillState[])
      expect(refillNext(state, answer('PRACTICE_BUSY'))).toBe(state)
  })

  it('"landed" moves only a waiting state', () => {
    for (const state of [
      REFILL_START,
      { phase: 'asking' },
      { phase: 'said', why: 'all' },
      { phase: 'no-answer' },
    ] as RefillState[])
      expect(refillNext(state, { type: 'landed' })).toBe(state)
  })
})

describe('a surface with one control (the tip bar)', () => {
  it('"again" brings the press back only where a press may ask', () => {
    for (const state of [
      { phase: 'no-answer' },
      { phase: 'said', why: 'rate' },
      { phase: 'said', why: 'paused' },
      { phase: 'said', why: 'price' },
      { phase: 'said', why: 'sign-in' },
    ] as RefillState[])
      expect(refillNext(state, { type: 'again' })).toEqual(REFILL_START)
    for (const state of [
      REFILL_START,
      { phase: 'asking' },
      { phase: 'on-its-way' },
      { phase: 'confirming' },
      { phase: 'said', why: 'today' },
      { phase: 'said', why: 'all' },
      { phase: 'said', why: 'budget' },
    ] as RefillState[])
      expect(refillNext(state, { type: 'again' })).toBe(state)
  })

  it('draws one thing: the button, or the line in its place', () => {
    expect(dockRefillOf(refillView(REFILL_START))).toEqual({ state: 'offer' })
    expect(dockRefillOf(refillView({ phase: 'asking' }))).toEqual({
      state: 'asking',
    })
    expect(dockRefillOf(refillView({ phase: 'on-its-way' }))).toEqual({
      state: 'on-its-way',
      line: REFILL_ON_ITS_WAY,
    })
    expect(dockRefillOf(refillView({ phase: 'confirming' }))).toEqual({
      state: 'on-its-way',
      line: REFILL_CONFIRMING,
    })
    expect(dockRefillOf(refillView({ phase: 'no-answer' }))).toEqual({
      state: 'said',
      line: REFILL_NO_ANSWER,
    })
    for (const why of Object.keys(REFILL_REFUSED) as RefillRefusal[])
      expect(dockRefillOf(refillView({ phase: 'said', why }))).toEqual({
        state: 'said',
        line: REFILL_REFUSED[why],
      })
    // The server still waits for a grant: on its way, whatever the press.
    expect(dockRefillOf(refillShown(REFILL_START, true))).toEqual({
      state: 'on-its-way',
      line: REFILL_ON_ITS_WAY,
    })
  })
})

describe('the words', () => {
  it('each line the tip bar may show is short enough for its two-line box at 320 px', () => {
    // The read suite measures the real box (read.spec.ts, "whole at 320
    // px"), also with Linux's wider fonts: 67 characters fit there, 72 do
    // not. This keeps a new sentence from reaching a browser run too long.
    for (const line of [
      REFILL_ON_ITS_WAY,
      REFILL_CONFIRMING,
      REFILL_NO_ANSWER,
      ...Object.values(REFILL_REFUSED),
    ])
      expect(line.length, line).toBeLessThanOrEqual(67)
  })

  it('say testnet practice money with no cash value', () => {
    expect(REFILL_FINE).toBe(
      'Testnet practice money from Quilltip. It has no cash value.'
    )
  })
})
