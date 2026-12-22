// A tip for the reader's present choice that has no outcome yet: which of
// the reader's recent tips the bar holds a new press back for.
import { describe, expect, it, vi } from 'vitest'
import {
  watchChoiceDeadlines,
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
const theirs = { requestId: 'r1', own: false }

describe('a tip for the present choice with no outcome yet', () => {
  it('releases a stale choice on an open page without announcing a payment or touching another account', () => {
    vi.useFakeTimers()
    try {
      const update = vi.fn()
      const rows = [
        tip({ state: 'uncertain', blocksForMs: 2_000 }),
        tip({ requestId: 'r2', blocksForMs: 3_000 }),
      ]
      const stop = watchChoiceDeadlines(rows, update)
      vi.setSystemTime(Date.now() + 86_400_000)
      vi.advanceTimersByTime(1_999)
      expect(update).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      expect(update).toHaveBeenLastCalledWith([
        { ...rows[0], blocksForMs: 0 },
        rows[1],
      ])
      stop()
      vi.advanceTimersByTime(5_000)
      expect(update).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('is found for the same line and amount, pending or uncertain', () => {
    expect(pendingForChoice([tip()], choice)).toEqual(theirs)
    expect(pendingForChoice([tip({ state: 'uncertain' })], choice)).toEqual(
      theirs
    )
  })

  it('holds only the exact refreshable choice with time left from the server', () => {
    const row = tip({ state: 'failed', mayRefresh: true, blocksForMs: 1 })
    expect(pendingForChoice([row], choice)).toEqual(theirs)
    expect(pendingForChoice([row], { ...choice, line: null })).toBeNull()
    expect(pendingForChoice([row], { ...choice, amountCents: 50 })).toBeNull()
    expect(pendingForChoice([row], { ...choice, articleId: 'a2' })).toBeNull()
    for (const change of [
      { blocksForMs: 0 },
      { blocksForMs: undefined },
      { blocksForMs: -1 },
      { mayRefresh: undefined },
      { state: 'accepted' },
    ])
      expect(pendingForChoice([{ ...row, ...change }], choice)).toBeNull()
  })

  it('is found for the article when no line is chosen and the tip had none', () => {
    const whole = { ...choice, line: null }
    expect(pendingForChoice([tip({ passage: null })], whole)).toEqual(theirs)
    // A line's tip does not hold the article's back, nor the other way.
    expect(pendingForChoice([tip()], whole)).toBeNull()
    expect(pendingForChoice([tip({ passage: null })], choice)).toBeNull()
  })

  it.each(['accepted', 'settled', 'failed', 'none', 'closed'])(
    'an ended tip (%s) holds nothing back',
    (state) => {
      expect(pendingForChoice([tip({ state })], choice)).toBeNull()
    }
  )

  it('another amount, another line or another article is not this choice', () => {
    expect(pendingForChoice([tip({ amountCents: 50 })], choice)).toBeNull()
    for (const passage of [
      { ...LINE, startOffset: 11 },
      { ...LINE, endOffset: 18 },
      { ...LINE, text: 'A line!' },
    ])
      expect(pendingForChoice([tip({ passage })], choice)).toBeNull()
    expect(pendingForChoice([tip({ articleId: 'a2' })], choice)).toBeNull()
  })

  it("a request this page sent itself still holds the choice, marked as its own; another one's is preferred", () => {
    const ours = (id: string) => id === 'r1'
    expect(pendingForChoice([tip()], choice, ours)).toEqual({
      requestId: 'r1',
      own: true,
    })
    expect(
      pendingForChoice([tip(), tip({ requestId: 'r2' })], choice, ours)
    ).toEqual({ requestId: 'r2', own: false })
  })

  it('nothing known, or no amount chosen, holds nothing back', () => {
    expect(pendingForChoice(undefined, choice)).toBeNull()
    expect(pendingForChoice(null, choice)).toBeNull()
    expect(pendingForChoice([], choice)).toBeNull()
    expect(
      pendingForChoice([tip()], { ...choice, amountCents: null })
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
