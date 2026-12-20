// A tip for the reader's present choice that has no outcome yet: which of
// the reader's recent tips the bar holds a new press back for.
import { describe, expect, it } from 'vitest'
import {
  paidLines,
  pendingForChoice,
  type RecentOutcome,
} from '@/components/read/pendingElsewhere'

const LINE = { startOffset: 10, endOffset: 17, text: 'A line.' }
const tip = (over: Partial<RecentOutcome> = {}): RecentOutcome => ({
  requestId: 'r1',
  articleId: 'a1',
  amountCents: 100,
  state: 'pending',
  passage: LINE,
  ...over,
})
const choice = { articleId: 'a1', line: LINE, amountCents: 100 }

describe('a tip for the present choice with no outcome yet', () => {
  it('is found for the same line and amount, pending or uncertain', () => {
    expect(pendingForChoice([tip()], choice, null)).toBe('r1')
    expect(pendingForChoice([tip({ state: 'uncertain' })], choice, null)).toBe(
      'r1'
    )
  })

  it('is found for the article when no line is chosen and the tip had none', () => {
    const whole = { ...choice, line: null }
    expect(pendingForChoice([tip({ passage: null })], whole, null)).toBe('r1')
    // A line's tip does not hold the article's back, nor the other way.
    expect(pendingForChoice([tip()], whole, null)).toBeNull()
    expect(pendingForChoice([tip({ passage: null })], choice, null)).toBeNull()
  })

  it.each(['accepted', 'settled', 'failed', 'none', 'closed'])(
    'an ended tip (%s) holds nothing back',
    (state) => {
      expect(pendingForChoice([tip({ state })], choice, null)).toBeNull()
    }
  )

  it('another amount, another line or another article is not this choice', () => {
    expect(
      pendingForChoice([tip({ amountCents: 50 })], choice, null)
    ).toBeNull()
    for (const passage of [
      { ...LINE, startOffset: 11 },
      { ...LINE, endOffset: 18 },
      { ...LINE, text: 'A line!' },
    ])
      expect(pendingForChoice([tip({ passage })], choice, null)).toBeNull()
    expect(
      pendingForChoice([tip({ articleId: 'a2' })], choice, null)
    ).toBeNull()
  })

  it("the bar's own request is never held against itself; another one still is", () => {
    expect(pendingForChoice([tip()], choice, 'r1')).toBeNull()
    expect(
      pendingForChoice([tip(), tip({ requestId: 'r2' })], choice, 'r1')
    ).toBe('r2')
  })

  it('nothing known, or no amount chosen, holds nothing back', () => {
    expect(pendingForChoice(undefined, choice, null)).toBeNull()
    expect(pendingForChoice(null, choice, null)).toBeNull()
    expect(pendingForChoice([], choice, null)).toBeNull()
    expect(
      pendingForChoice([tip()], { ...choice, amountCents: null }, null)
    ).toBeNull()
  })
})

describe("the reader's paid lines, for the marks of a later visit", () => {
  it.each(['accepted', 'settled'])('a %s tip on a line is one', (state) => {
    expect(paidLines([tip({ state })], 'a1')).toEqual([LINE])
  })

  it.each(['pending', 'uncertain', 'failed', 'none', 'closed'])(
    'a tip that is %s gives no mark',
    (state) => {
      expect(paidLines([tip({ state })], 'a1')).toEqual([])
    }
  )

  it('leaves out a tip to the article and a tip on another article', () => {
    expect(
      paidLines(
        [
          tip({ state: 'settled', passage: null }),
          tip({ state: 'settled', articleId: 'a2' }),
        ],
        'a1'
      )
    ).toEqual([])
  })

  it('lists a line tipped twice once', () => {
    expect(
      paidLines(
        [
          tip({ state: 'settled' }),
          tip({ requestId: 'r2', state: 'accepted', amountCents: 500 }),
        ],
        'a1'
      )
    ).toEqual([LINE])
  })

  it('is not known until the read answers', () => {
    expect(paidLines(undefined, 'a1')).toBeUndefined()
    expect(paidLines([], 'a1')).toEqual([])
  })
})
