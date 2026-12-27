// The hold of the reader's present choice by an earlier tip, and how its
// end is followed: one step per render, from the reader's recent tips.
import { describe, expect, it } from 'vitest'
import {
  followHold,
  heldShown,
  NO_HOLD,
  noteOwnIds,
  noteSentHere,
  sentByThisPage,
  usedByThisPage,
  type HoldInput,
  type HoldTrack,
} from '@/components/read/heldChoice'
import type { RecentOutcome } from '@/components/read/pendingElsewhere'

const LINE = { startOffset: 10, endOffset: 17, text: 'A line.' }
const tip = (over: Partial<RecentOutcome> = {}): RecentOutcome => ({
  requestId: 'r1',
  articleId: 'a1',
  amountCents: 100,
  state: 'pending',
  passage: LINE,
  ...over,
})
const base: HoldInput = {
  recent: [tip()],
  choice: { articleId: 'a1', line: LINE, amountCents: 100 },
  idle: true,
  session: 'u1|s',
  own: () => false,
}
/** The steps, each from the one before. */
const steps = (...inputs: Partial<HoldInput>[]): HoldTrack =>
  inputs.reduce<HoldTrack>(
    (track, over) => followHold(track, { ...base, ...over }),
    NO_HOLD
  )
const words = (track: HoldTrack) =>
  heldShown(track, 'Sent $1. You tipped Tomás.')

describe('the request that holds the present choice', () => {
  it('is remembered, and the button reads as it being checked', () => {
    const track = steps({})
    expect(track.holder).toMatchObject({ requestId: 'r1', own: false })
    expect(words(track)).toEqual({
      face: 'checking',
      said: 'Checking your earlier tip for this.',
      end: null,
    })
  })

  it('gives the same object back when nothing changed', () => {
    const track = steps({})
    expect(followHold(track, base)).toBe(track)
    expect(followHold(NO_HOLD, { ...base, recent: [] })).toBe(NO_HOLD)
  })
})

describe('how it ended', () => {
  it.each(['accepted', 'settled'])(
    '%s: Sent on the button, and the sentence',
    (state) => {
      const track = steps({}, { recent: [tip({ state })] })
      expect(track.holder).toBeNull()
      expect(track.end).toMatchObject({ outcome: 'sent', face: true })
      expect(words(track)).toEqual({
        face: 'sent',
        said: null,
        end: 'Your earlier tip was sent.',
      })
    }
  )

  it('failed: the usual button at once, and a sentence with no claim about a charge', () => {
    const track = steps({}, { recent: [tip({ state: 'failed' })] })
    expect(words(track)).toEqual({
      face: null,
      said: null,
      end: 'Your earlier tip did not complete.',
    })
  })

  it('gone from the answer, a read that failed, or another account: no end', () => {
    for (const over of [
      { recent: [] },
      { recent: undefined },
      { session: 'u2|s', recent: [tip({ state: 'accepted' })] },
    ])
      expect(steps({}, over)).toEqual(NO_HOLD)
  })

  it('another amount or line before it ended: no end for this choice', () => {
    expect(
      steps(
        {},
        { choice: { ...base.choice, amountCents: 200 } },
        { recent: [tip({ state: 'accepted' })] }
      )
    ).toEqual(NO_HOLD)
    expect(
      steps(
        {},
        { choice: { ...base.choice, line: { ...LINE, startOffset: 11 } } },
        { recent: [tip({ state: 'accepted' })] }
      )
    ).toEqual(NO_HOLD)
  })
})

describe('the end stands until the reader moves on', () => {
  const ended = () => steps({}, { recent: [tip({ state: 'failed' })] })

  it('stays through new answers for the same choice', () => {
    const track = ended()
    expect(
      followHold(track, { ...base, recent: [tip({ state: 'failed' })] })
    ).toBe(track)
  })

  it.each<[string, Partial<HoldInput>]>([
    ['another amount', { choice: { ...base.choice, amountCents: 200 } }],
    ['another line', { choice: { ...base.choice, line: null } }],
    ['another account', { session: 'u2|s' }],
    ['a press (the phase is no longer idle)', { idle: false }],
  ])('goes with %s', (_, over) => {
    const track = followHold(ended(), {
      ...base,
      recent: [tip({ state: 'failed' })],
      ...over,
    })
    expect(track.end).toBeNull()
  })
})

describe('a request this page sent itself', () => {
  const own = (id: string) => id === 'r1'

  it('holds, and is never called an earlier tip', () => {
    expect(words(steps({ own })).said).toBe('Checking your tip for this.')
  })

  it('failed: the usual button at once, and its own sentence with no claim about a charge', () => {
    const track = steps({ own }, { own, recent: [tip({ state: 'failed' })] })
    expect(track.holder).toBeNull()
    expect(words(track)).toEqual({
      face: null,
      said: null,
      end: 'Your tip did not complete.',
    })
  })

  it("accepted: Sent, in the bar's own words", () => {
    const track = steps({ own }, { own, recent: [tip({ state: 'accepted' })] })
    expect(words(track)).toEqual({
      face: 'sent',
      said: null,
      end: 'Sent $1. You tipped Tomás.',
    })
  })

  it('is known by every id its tip has had on this page', () => {
    noteOwnIds('press-1', [['other-1'], ['first-1', 'press-1']])
    expect(usedByThisPage('press-1')).toBe(true)
    expect(usedByThisPage('first-1')).toBe(true)
    expect(usedByThisPage('other-1')).toBe(false)
  })
})

describe('a request whose Sent the bar has shown itself', () => {
  const shown = (id: string) => id === 'r1'

  it('does not hold the choice while the read still lists it as open', () => {
    expect(steps({ shown })).toEqual(NO_HOLD)
  })

  it('held before its Sent was known here: dropped with no end, and a later end shows nothing', () => {
    const held = steps({})
    expect(held.holder).toMatchObject({ requestId: 'r1' })
    const after = followHold(held, { ...base, shown })
    expect(after).toEqual(NO_HOLD)
    expect(
      followHold(after, {
        ...base,
        shown,
        recent: [tip({ state: 'accepted' })],
      })
    ).toEqual(NO_HOLD)
  })

  it('another request for the same choice still holds', () => {
    expect(
      steps({ shown, recent: [tip(), tip({ requestId: 'r2' })] }).holder
    ).toMatchObject({ requestId: 'r2' })
  })

  it('is noted by the id of the Sent phase', () => {
    noteSentHere('sent-1')
    noteSentHere(null)
    expect(sentByThisPage('sent-1')).toBe(true)
    expect(sentByThisPage('sent-2')).toBe(false)
  })
})

describe('while the bar shows its own phase', () => {
  it('the hold waits, and its end is read when the bar is idle again', () => {
    const track = steps(
      {},
      { idle: false, recent: [tip({ state: 'accepted' })] }
    )
    expect(track.holder).toMatchObject({ requestId: 'r1' })
    expect(
      followHold(track, { ...base, recent: [tip({ state: 'accepted' })] }).end
    ).toMatchObject({
      outcome: 'sent',
    })
  })
})

it('holds a prior session preparation as checking until released or paid', () => {
  const wait = tip({ priorSession: true, blocksForMs: 1 })
  const held = steps({ recent: [wait] })
  expect(words(held)).toEqual({
    face: 'checking',
    said: 'Quilltip is still checking an earlier try at this tip. This can take up to six minutes. If it did not go through, you can tip again then.',
    end: null,
  })
  expect(
    followHold(held, { ...base, recent: [{ ...wait, blocksForMs: 0 }] }).holder
  ).toBeNull()
  const paid = followHold(held, {
    ...base,
    recent: [tip({ state: 'accepted' })],
  })
  expect(words(paid)).toMatchObject({
    face: 'sent',
    end: 'Your earlier tip was sent.',
  })
  expect(
    words(steps({ recent: [tip({ state: 'uncertain' })] })).said
  ).not.toContain('six minutes')
})
