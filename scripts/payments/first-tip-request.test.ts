/**
 * A first tip's request from its gift ask (lib/payments/firstTipRequest.ts):
 * a send uses its id and prepare only for exactly the ask's tip, and the
 * prepare goes to one prepare of that id with the granted key.
 */
import { describe, expect, it } from 'vitest'
import {
  FIRST_TIP_FOR_MS,
  firstPrepares,
  firstTipFor,
  freshForMs,
  pressTooOld,
  sameFirstTip,
} from '../../lib/payments/firstTipRequest'
import type {
  FirstPrepared,
  FirstTipRequest,
  TipTarget,
} from '../../lib/payments/types'

const ARTICLE = 'a1' as TipTarget['articleId']
const LINE = { text: 'A line', startOffset: 4, endOffset: 10 }
const request = (over: Partial<FirstTipRequest> = {}): FirstTipRequest => ({
  requestId: 'r1',
  articleId: ARTICLE,
  amountCents: 100,
  highlight: null,
  madeAt: { steady: 1_000, wall: 50_000 },
  ...over,
})
const revision = { from: 'g:1', to: 'g:2' }
const prepared = (keyId = 0) =>
  ({ prepareId: 'p1', keyId, revision }) as FirstPrepared

describe('a send is the first tip only when it is the same tip', () => {
  it('the same article and amount, with no line', () => {
    expect(
      sameFirstTip(request(), { kind: 'article', articleId: ARTICLE }, 100)
    ).toBe(true)
  })

  it('another amount, another article, or a line where the ask had none: not the same', () => {
    expect(
      sameFirstTip(request(), { kind: 'article', articleId: ARTICLE }, 200)
    ).toBe(false)
    expect(
      sameFirstTip(
        request(),
        { kind: 'article', articleId: 'a2' as TipTarget['articleId'] },
        100
      )
    ).toBe(false)
    expect(
      sameFirstTip(
        request(),
        { kind: 'passage', articleId: ARTICLE, passage: LINE },
        100
      )
    ).toBe(false)
  })

  it('a line: the same only with the same text, offsets and container paths', () => {
    const ask = request({ highlight: LINE })
    const at = (passage: typeof LINE & { startContainerPath?: string }) =>
      sameFirstTip(ask, { kind: 'passage', articleId: ARTICLE, passage }, 100)
    expect(at(LINE)).toBe(true)
    expect(at({ ...LINE, endOffset: 11 })).toBe(false)
    expect(at({ ...LINE, text: 'A lime' })).toBe(false)
    expect(at({ ...LINE, startContainerPath: '0/1' })).toBe(false)
    expect(
      sameFirstTip(ask, { kind: 'article', articleId: ARTICLE }, 100)
    ).toBe(false)
  })
})

describe("a send takes the ask's prepare only while it lasts, by both clocks, and its request always", () => {
  const target = { kind: 'article', articleId: ARTICLE } as const
  /** `steady` and `wall` ms after the request was made. */
  const after = (steady: number, wall = steady) => ({
    steady: 1_000 + steady,
    wall: 50_000 + wall,
  })
  const asked = request({ prepared: prepared() })
  const read = (at: ReturnType<typeof after>, first = asked) => ({
    sends: firstTipFor(first, target, 100, at),
    fresh: freshForMs(first, at),
  })

  it('the same tip, inside the time from when the request was made: the request with its prepare', () => {
    expect(read(after(0))).toEqual({ sends: asked, fresh: FIRST_TIP_FOR_MS })
    expect(read(after(FIRST_TIP_FOR_MS - 1))).toEqual({
      sends: asked,
      fresh: 1,
    })
  })

  it('later than that: the same request, without a prepare that may be past its 5 minutes', () => {
    expect(FIRST_TIP_FOR_MS).toBeLessThan(5 * 60_000)
    expect(read(after(FIRST_TIP_FOR_MS))).toEqual({
      sends: request(),
      fresh: 0,
    })
    expect(read(after(60 * 60_000))).toEqual({ sends: request(), fresh: 0 })
  })

  it('a device that slept: the steady clock stood still, the wall clock moved on, and the wall clock decides', () => {
    expect(read(after(2_000, 6 * 60_000))).toEqual({
      sends: request(),
      fresh: 0,
    })
  })

  it('a wall clock set back: the steady clock decides', () => {
    expect(read(after(FIRST_TIP_FOR_MS, -60_000))).toEqual({
      sends: request(),
      fresh: 0,
    })
    expect(read(after(2_000, -60_000))).toEqual({
      sends: asked,
      fresh: FIRST_TIP_FOR_MS - 2_000,
    })
  })

  it("a steady clock before the request (another page's): no prepare from the ask", () => {
    expect(read(after(-1, 0))).toEqual({ sends: request(), fresh: 0 })
  })

  it('a request from before a reload has no steady clock: the wall clock alone, and one set back says nothing', () => {
    const before = request({
      madeAt: { steady: null, wall: 50_000 },
      prepared: prepared(),
    })
    expect(read(after(-900, 10_000), before)).toEqual({
      sends: before,
      fresh: FIRST_TIP_FOR_MS - 10_000,
    })
    expect(read(after(5_000, -1), before).fresh).toBe(0)
  })

  it('another tip: never the request, at any age', () => {
    expect(firstTipFor(asked, target, 200, after(0))).toBeNull()
    expect(firstTipFor(asked, target, 200, after(FIRST_TIP_FOR_MS))).toBeNull()
  })
})

describe('the prepare goes to one prepare of its id, with its key', () => {
  it('given once: a second prepare of the same id asks the server', () => {
    const held = firstPrepares()
    held.offer('r1', prepared())
    expect(held.take({ requestId: 'r1', keyId: 0 })).toEqual(prepared())
    expect(held.take({ requestId: 'r1', keyId: 0 })).toBeNull()
  })

  it('keeps a stopped gift response for its own press only', () => {
    const held = firstPrepares()
    const { revision: stoppedRevision, ...rest } = prepared()
    const reply = { ...rest, sameSavedTip: 'earlier', stoppedRevision }
    held.offer('r1', reply)
    expect(held.take({ requestId: 'r1', keyId: 0 })).toEqual(reply)
    expect(held.take({ requestId: 'r1', keyId: 0 })).toBeNull()
    held.offer('r1', { ...rest, stoppedRevision })
    expect(held.take({ requestId: 'r1', keyId: 0 })).toBeNull()
  })

  it('another id gets nothing, and the prepare stays for its own id', () => {
    const held = firstPrepares()
    held.offer('r1', prepared())
    expect(held.take({ requestId: 'r2', keyId: 0 })).toBeNull()
    expect(held.take({ requestId: 'r1', keyId: 0 })).toEqual(prepared())
  })

  it('one that says nothing of the other tips is no answer for this press: the server is asked', () => {
    const held = firstPrepares()
    const { revision: _, ...bare } = prepared()
    held.offer('r1', prepared())
    held.offer('r1', bare)
    expect(held.take({ requestId: 'r1', keyId: 0 })).toBeNull()
  })

  it('another key gets nothing, and the prepare is dropped', () => {
    const held = firstPrepares()
    held.offer('r1', prepared(0))
    expect(held.take({ requestId: 'r1', keyId: 1 })).toBeNull()
    expect(held.take({ requestId: 'r1', keyId: 0 })).toBeNull()
  })
})

describe('a press is too old to send anything by itself from four minutes on', () => {
  const PRESSED = 1_800_000_000_000
  it.each([
    ['just made', 0, false],
    ['a moment under four minutes', FIRST_TIP_FOR_MS - 1, false],
    ['four minutes', FIRST_TIP_FOR_MS, true],
    ['an hour', 60 * 60_000, true],
    // The clock was set back since: its age is not known.
    ['made after the time the clock shows now', -1, true],
    ['at no known time', NaN, true],
  ])('%s: %s ms, %s', (_, age, old) => {
    expect(pressTooOld(PRESSED, PRESSED + age)).toBe(old)
  })

  it('with no time of the press at all, it is old', () => {
    expect(pressTooOld(undefined as never, PRESSED)).toBe(true)
  })
})
