/**
 * What a tip button goes on with after a press that ended with no tip
 * (lib/payments/tipOffers.ts), and under which ids the next press asks
 * (lib/payments/pressUnder.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  goesOnAfter,
  pressUnder,
  renewedUnder,
  type Under,
} from '@/lib/payments/pressUnder'
import { tipOffers, type GoesOn } from '@/lib/payments/tipOffers'

const ME = 'user-a|session-1'
const LINE = { text: 'A line', startOffset: 4, endOffset: 10 }
const choice = (over: object = {}) => ({
  ...{ articleId: 'a1', amountCents: 100, highlight: null },
  ...over,
})
const goesOn = (over: Partial<GoesOn> = {}): GoesOn => ({
  ...{ requestId: 'x', names: ['p1'], first: 'p1' },
  madeAt: { steady: 0, wall: 0 },
  ...over,
})

beforeEach(() => tipOffers.clear())

describe('what a button offers again', () => {
  it('is that tip, for the same words, article and amount and the same session only', () => {
    tipOffers.keep(ME, choice({ highlight: LINE }), goesOn(), 100)
    const at = (pair: string | null, over: object) =>
      tipOffers.at(pair, choice({ highlight: LINE, ...over }))
    expect(at(ME, {})).toEqual(goesOn())
    expect([
      at(ME, { highlight: null }),
      at(ME, { highlight: { ...LINE, endOffset: 11 } }),
      at(ME, { articleId: 'a2' }),
      at(ME, { amountCents: 200 }),
      at('user-a|session-2', {}),
      at(null, {}),
    ]).toEqual([null, null, null, null, null, null])
    tipOffers.keepOnly(ME)
    expect(at(ME, {})).not.toBeNull()
    tipOffers.keepOnly(null)
    expect(at(ME, {})).toBeNull()
  })

  it('is what it showed as the finger went down', () => {
    tipOffers.keep(ME, choice(), goesOn(), 100)
    tipOffers.keep(ME, choice(), goesOn({ requestId: 'y', replaces: 'x' }), 200)
    tipOffers.end(ME, choice(), 300)
    tipOffers.keep(ME, choice(), goesOn({ requestId: 'z', first: 'p9' }), 400)
    const ids = [100, 101, 200, 201, 300, 301, 400, 401].map(
      (moment) => tipOffers.at(ME, choice(), moment)?.requestId ?? null
    )
    expect(ids).toEqual([null, 'x', 'x', 'y', 'y', null, null, 'z'])
  })

  it('says how old its newest id is, not how old the tip is', () => {
    const made = (n: number) => ({ madeAt: { steady: n, wall: n } })
    tipOffers.keep(ME, choice(), goesOn(made(5)))
    const next = { requestId: 'y', replaces: 'x', ...made(9) }
    tipOffers.keep(ME, choice(), goesOn(next))
    expect(tipOffers.at(ME, choice())?.madeAt).toEqual({ steady: 9, wall: 9 })
  })

  it('is found by each of its ids and by its first press, until its button has said how the tip ended', () => {
    const line = choice({ highlight: LINE })
    tipOffers.keep(ME, choice(), goesOn())
    tipOffers.keep(ME, choice(), goesOn({ requestId: 'y', replaces: 'x' }))
    tipOffers.keep(ME, choice(), goesOn({ requestId: 'z', replaces: 'y' }))
    tipOffers.keep(ME, line, goesOn({ requestId: 'q', first: 'p7' }))
    expect(tipOffers.ids(ME)).toEqual(['z', 'y', 'x', 'q'])
    const of = (id: string) => tipOffers.of(ME, { ids: [id] })
    expect(of('other')).toEqual([])
    expect(tipOffers.of(null, { ids: ['x'] })).toEqual([])
    for (const id of ['x', 'y', 'z', 'x'])
      expect(of(id)).toMatchObject([{ choice: choice(), first: 'p1' }])
    tipOffers.end(ME, choice())
    expect(of('x')).toEqual([])
    expect(tipOffers.at(ME, choice())).toBeNull()
    expect(tipOffers.of(ME, { ids: [], firsts: ['p7'] })).toMatchObject([
      { choice: line },
    ])
    expect(tipOffers.ids(ME)).toEqual(['q'])
  })
})

describe('the ids and names of a press', () => {
  const T = 'a'.repeat(16)
  const own = (text: string | null) =>
    pressUnder({ press: 'p2', goesOn: null, text, uuid: 'u' })

  it('on a button that offers no tip again: an id of its own, and nothing it goes on with', () => {
    expect(own(T)).toEqual({ requestId: `${T}-u`, leftPressId: [] })
    expect(own(null)).toEqual({ requestId: 'none-p2', leftPressId: [] })
  })

  it('on one that does: both ids, the presses that had it, and the first one, with or without a number', () => {
    const offer = goesOn({ requestId: 'y', replaces: 'x', names: ['p1'] })
    for (const text of [T, null])
      expect(
        pressUnder({ press: 'p2', goesOn: offer, text, uuid: 'u' })
      ).toEqual({
        ...{ requestId: 'y', replacesRequestId: 'x' },
        ...{ leftPressId: ['p1'], firstPressId: 'p1' },
      })
  })

  it('takes in the names of another entry of that tip, never its own, and at most eight', () => {
    const names = ['b', 'p2', 'c', 'd', 'e', 'f']
    const { leftPressId } = pressUnder({
      ...{ press: 'p2', goesOn: goesOn({ names }), text: T, uuid: 'u' },
      more: ['z', 'y', 'x', 'b'],
    })
    expect(leftPressId).toEqual(['z', 'y', 'x', 'b', 'c', 'd', 'e', 'f'])
  })

  it('once more after an end or an old id: a new id that still names what it had taken', () => {
    const under: Under = {
      ...{ requestId: 'x', leftPressId: ['p1'], firstPressId: 'p1' },
    }
    const next = renewedUnder(under, T, 'u')
    expect(next).toEqual({
      ...{ requestId: `${T}-u`, replacesRequestId: 'x' },
      ...{ leftPressId: ['p1'], firstPressId: 'p1' },
    })
    // Its button goes on with both of them, and the press after that as well.
    const offer = goesOnAfter('p2', next, { steady: 1, wall: 1 })
    expect(offer).toEqual({
      ...{ requestId: `${T}-u`, replaces: 'x' },
      ...{ names: ['p2', 'p1'], first: 'p1' },
      madeAt: { steady: 1, wall: 1 },
    })
    expect(
      pressUnder({ press: 'p3', goesOn: offer, text: T, uuid: 'v' })
    ).toEqual({
      ...{ requestId: `${T}-u`, replacesRequestId: 'x' },
      ...{ leftPressId: ['p2', 'p1'], firstPressId: 'p1' },
    })
  })

  it('a press of its own is the first press of what its button offers after it', () => {
    expect(goesOnAfter('p2', own(null), { steady: 1, wall: 1 })).toMatchObject({
      ...{ requestId: 'none-p2', names: ['p2'], first: 'p2' },
    })
    expect(
      goesOnAfter('p2', own(null), { steady: 1, wall: 1 })
    ).not.toHaveProperty('replaces')
  })
})
