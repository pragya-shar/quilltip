// Practice money again for a passkey account: when it is offered, what one
// press does, and the words for every answer. One rule for the balance page
// and the tip bar.
import { describe, expect, it } from 'vitest'
import {
  REFILL_CONFIRMING,
  REFILL_FINE,
  REFILL_ON_ITS_WAY,
  REFILL_SAID,
  REFILL_SAID_GONE,
  REFILL_START,
  dockRefillOf,
  refillAfter,
  refillNext,
  refillOffer,
  refillPressable,
  refillView,
  type RefillState,
  type RefillWhy,
} from '@/lib/pocket/practiceRefill'

const practice = (refillFor?: string) => ({
  practice: {
    started: true,
    keyHere: true,
    grantsOn: true,
    grantWaiting: false,
    ...(refillFor === undefined ? {} : { refillFor }),
  },
})

const NOW = 'offer-1'
const NEXT = 'offer-2'
const asking: RefillState = { phase: 'asking', refillFor: NOW }
const press = { type: 'press', refillFor: NOW } as const
const answer = (code: string | null) =>
  ({ type: 'answer', answer: { ok: false, code } }) as const
const read = (offer: string | null, waiting = false) =>
  ({ type: 'read', offer, waiting }) as const
const said = (why: RefillWhy, gone?: true): RefillState => ({
  phase: 'said',
  why,
  refillFor: NOW,
  ...(gone ? { gone } : {}),
})

const FINAL = ['today', 'all', 'key', 'budget'] as const
const PASSES = [
  'changed',
  'rate',
  'paused',
  'price',
  'sign-in',
  'no-answer',
] as const
const EVERY: readonly RefillWhy[] = [...FINAL, ...PASSES]

describe('refillOffer: the server alone says whether there is one', () => {
  it('a passkey account with an offer: that offer', () => {
    expect(refillOffer(practice(NOW), true)).toEqual({ refillFor: NOW })
  })

  it('no offer from the server: none, whatever else the balance says', () => {
    expect(refillOffer(practice(), true)).toBeNull()
    expect(refillOffer({ practice: null }, true)).toBeNull()
    expect(refillOffer({}, true)).toBeNull()
  })

  it('never a wallet account, and never while the kind is not known', () => {
    expect(refillOffer(practice(NOW), false)).toBeNull()
    expect(refillOffer(practice(NOW), null)).toBeNull()
  })
})

describe('nothing offered and nothing pressed', () => {
  it('draws nothing of a refill, and no press asks', () => {
    expect(refillView(REFILL_START, null)).toBeNull()
    expect(refillPressable(REFILL_START, null)).toBe(false)
  })

  it('an offer that goes takes its button with it', () => {
    expect(refillView(REFILL_START, NOW)).toEqual({
      button: 'idle',
      line: null,
    })
    const after = refillNext(REFILL_START, read(null))
    expect(after).toBe(REFILL_START)
    expect(refillView(after, null)).toBeNull()
  })
})

describe('one press', () => {
  it('asks once, for the offer it was drawn with', () => {
    expect(refillNext(REFILL_START, press)).toEqual(asking)
    expect(refillNext(asking, { ...press, refillFor: NEXT })).toBe(asking)
    expect(refillPressable(asking, NOW)).toBe(false)
    // Under way, whatever the balance shows meanwhile.
    for (const offer of [NOW, NEXT, null]) {
      expect(refillNext(asking, read(offer))).toBe(asking)
      expect(refillView(asking, offer)).toEqual({ button: 'busy', line: null })
    }
  })

  it('granted: on its way, with no button, until the balance shows it', () => {
    for (const ready of [true, false]) {
      const state = refillNext(asking, {
        type: 'answer',
        answer: { ok: true, ready },
      })
      expect(state).toEqual({ phase: 'on-its-way' })
      // The balance may still show the offer the grant used.
      for (const offer of [NOW, null])
        expect(refillView(state, offer)).toEqual({
          button: null,
          line: REFILL_ON_ITS_WAY,
        })
      expect(refillNext(state, press)).toBe(state)
      expect(refillNext(state, { type: 'landed' })).toEqual(REFILL_START)
    }
  })

  it('a grant being sent or waiting for the index is a state, not a refusal', () => {
    const sending = refillNext(asking, answer('PRACTICE_PENDING'))
    expect(refillView(sending, NOW)).toEqual({
      button: null,
      line: REFILL_ON_ITS_WAY,
    })
    const waiting = refillNext(asking, answer('PRACTICE_INDEX_WAITING'))
    expect(waiting).toEqual({ phase: 'confirming' })
    expect(refillView(waiting, null)).toEqual({
      button: null,
      line: REFILL_CONFIRMING,
    })
    expect(refillNext(waiting, press)).toBe(waiting)
    expect(refillNext(waiting, { type: 'landed' })).toEqual(REFILL_START)
  })

  it('an answer that comes when nothing was asked changes nothing', () => {
    for (const state of [
      REFILL_START,
      { phase: 'on-its-way' },
      said('today'),
    ] as RefillState[])
      expect(refillNext(state, answer('PRACTICE_BUSY'))).toBe(state)
  })
})

describe('each answer that is not the money', () => {
  it("each of the server's codes has its own sentence", () => {
    for (const [code, why] of [
      ['PRACTICE_TODAY_USED', 'today'],
      ['PRACTICE_CAP_REACHED', 'all'],
      ['PRACTICE_KEY_NEEDED', 'key'],
      ['PRACTICE_BUSY', 'budget'],
      ['PRACTICE_REFILL_CHANGED', 'changed'],
      ['PRACTICE_RATE_LIMITED', 'rate'],
      ['PRACTICE_PRICE_UNAVAILABLE', 'price'],
      ['SIGN_IN_AGAIN', 'sign-in'],
      ['NOT_SIGNED_IN', 'sign-in'],
      ['PRACTICE_PAUSED', 'paused'],
      ['PRACTICE_NOT_READY', 'paused'],
      ['A_CODE_NOT_NAMED_HERE', 'paused'],
      [null, 'no-answer'],
    ] as const) {
      const state = refillNext(asking, answer(code))
      expect(state, String(code)).toEqual(said(why))
      expect(refillAfter({ ok: false, code }, NOW)).toEqual(state)
      expect(refillView(state, NOW)?.line, String(code)).toBe(REFILL_SAID[why])
    }
  })

  it('a "no" the same offer cannot change has no button', () => {
    for (const why of FINAL) {
      expect(refillView(said(why), NOW), why).toEqual({
        button: null,
        line: REFILL_SAID[why],
      })
      expect(refillNext(said(why), press)).toEqual(said(why))
    }
  })

  it('one that can pass keeps the press while there is an offer', () => {
    for (const why of PASSES.filter((w) => w !== 'changed')) {
      expect(refillView(said(why), NOW), why).toEqual({
        button: 'idle',
        line: REFILL_SAID[why],
      })
      expect(refillNext(said(why), press), why).toEqual(asking)
    }
  })

  it('after a changed offer the press waits for another one', () => {
    // The balance can still show the offer that was refused.
    expect(refillView(said('changed'), NOW)).toEqual({
      button: null,
      line: REFILL_SAID.changed,
    })
    expect(refillNext(said('changed'), press)).toEqual(said('changed'))
    // Another one: the press is for that one.
    expect(refillView(said('changed'), NEXT)).toEqual({
      button: 'idle',
      line: REFILL_SAID.changed,
    })
    expect(refillNext(said('changed'), { ...press, refillFor: NEXT })).toEqual({
      phase: 'asking',
      refillFor: NEXT,
    })
  })

  it('stays when the offer goes, with no button and no later refill in it', () => {
    for (const why of EVERY) {
      const gone = refillNext(said(why), read(null))
      expect(gone, why).toEqual(said(why, true))
      expect(refillNext(gone, read(null)), why).toBe(gone)
      const view = refillView(gone, null)
      expect(view?.button, why).toBeNull()
      expect(view?.line, why).toBe(REFILL_SAID_GONE[why] ?? REFILL_SAID[why])
      expect(view?.line, why).not.toMatch(
        /again|try|minutes|paused|right now|later|soon|tomorrow|next/i
      )
    }
  })

  it('an offer that comes after there was none replaces the answer', () => {
    for (const why of EVERY) {
      // The offer the press was for, still shown: the answer stands.
      expect(refillNext(said(why), read(NOW)), why).toEqual(said(why))
      expect(refillNext(said(why, true), read(NEXT)), why).toBe(REFILL_START)
      expect(refillNext(said(why, true), read(NOW)), why).toBe(REFILL_START)
    }
  })

  it('another offer replaces a final "no", also when the page never read "none" between them', () => {
    for (const why of FINAL)
      expect(refillNext(said(why), read(NEXT)), why).toBe(REFILL_START)
    // One that can pass keeps its line: its press is for the new offer.
    for (const why of PASSES) {
      expect(refillNext(said(why), read(NEXT)), why).toEqual(said(why))
      expect(refillPressable(said(why), NEXT), why).toBe(true)
    }
  })

  it('a grant that waits after all is on its way, whatever the press was told', () => {
    for (const why of EVERY)
      expect(refillNext(said(why), read(null, true)), why).toEqual({
        phase: 'on-its-way',
      })
  })

  it('money that came ends "no answer" and "none was added", and no final "no"', () => {
    for (const why of PASSES)
      expect(refillNext(said(why, true), { type: 'landed' }), why).toBe(
        REFILL_START
      )
    for (const why of FINAL)
      expect(refillNext(said(why, true), { type: 'landed' }), why).toEqual(
        said(why, true)
      )
    for (const state of [REFILL_START, asking])
      expect(refillNext(state, { type: 'landed' })).toBe(state)
  })
})

describe('a surface with one control (the tip bar)', () => {
  it('"again" brings the press back only where a press may ask', () => {
    for (const why of PASSES)
      expect(refillNext(said(why), { type: 'again' }), why).toBe(REFILL_START)
    for (const state of [
      REFILL_START,
      asking,
      { phase: 'on-its-way' },
      { phase: 'confirming' },
      ...FINAL.map((why) => said(why)),
    ] as RefillState[])
      expect(refillNext(state, { type: 'again' })).toBe(state)
  })

  it('draws one thing: the button, or the line in its place', () => {
    const slot = (state: RefillState, offer: string | null = NOW) =>
      dockRefillOf(refillView(state, offer)!)
    expect(slot(REFILL_START)).toEqual({ state: 'offer' })
    expect(slot(asking)).toEqual({ state: 'asking' })
    expect(slot({ phase: 'on-its-way' })).toEqual({
      state: 'on-its-way',
      line: REFILL_ON_ITS_WAY,
    })
    expect(slot({ phase: 'confirming' })).toEqual({
      state: 'on-its-way',
      line: REFILL_CONFIRMING,
    })
    for (const why of EVERY) {
      expect(slot(said(why)), why).toEqual({
        state: 'said',
        line: REFILL_SAID[why],
      })
      expect(slot(said(why, true), null), why).toEqual({
        state: 'said',
        line: REFILL_SAID_GONE[why] ?? REFILL_SAID[why],
      })
    }
  })
})

describe('the words', () => {
  const ALL_LINES = [
    REFILL_ON_ITS_WAY,
    REFILL_CONFIRMING,
    ...Object.values(REFILL_SAID),
    ...Object.values(REFILL_SAID_GONE),
  ]

  it('each line the tip bar may show is short enough for its two-line box at 320 px', () => {
    // The read suite measures the real box (read.spec.ts, "whole at 320
    // px"), also with Linux's wider fonts: 67 characters fit there, 72 do
    // not. This keeps a new sentence from reaching a browser run too long.
    for (const line of ALL_LINES)
      expect(line.length, line).toBeLessThanOrEqual(67)
  })

  it('none promises more money, names tomorrow, or has a straight apostrophe', () => {
    for (const line of ALL_LINES) {
      expect(line).not.toMatch(/tomorrow|come back|once a day|for now|later/i)
      expect(line).not.toContain("'")
    }
  })

  it("a shared budget with no room does not read as the reader's own limit, as a day's end, or as none left for anyone", () => {
    expect(REFILL_SAID.budget).toBe(
      'There isn’t enough in the shared practice budget for this refill.'
    )
    expect(REFILL_SAID.budget).not.toMatch(/\byou\b|your/i)
    expect(REFILL_SAID.budget).not.toMatch(
      /today|tomorrow|given out|every reader/i
    )
    for (const own of ['today', 'all'] as const)
      expect(REFILL_SAID[own]).toMatch(/^You have had/)
  })

  it('say testnet practice money with no cash value', () => {
    expect(REFILL_FINE).toBe(
      'Testnet practice money from Quilltip. It has no cash value.'
    )
  })
})
