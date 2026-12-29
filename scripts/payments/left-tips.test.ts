// @vitest-environment happy-dom
/**
 * First tips this browser asked for and never signed
 * (lib/payments/leftTips.ts): found again for exactly the same tip, by the
 * same session only, until the tip is sent or nothing of it can be left.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FirstTipRequest, TipTarget } from '../../lib/payments/types'
import type * as LeftTips from '../../lib/payments/leftTips'

const KEY = 'qt:first-tip:left'
const NOW = Date.UTC(2026, 11, 28, 6)
const MINE = 'reader-1|session-1'
const LINE = { text: 'A line', startOffset: 4, endOffset: 10 }
const ARTICLE = 'a1' as TipTarget['articleId']
const choice = (over: object = {}) => ({
  articleId: ARTICLE,
  amountCents: 100,
  highlight: null,
  ...over,
})
const request = (over: Partial<FirstTipRequest> = {}): FirstTipRequest => ({
  requestId: 'r1',
  articleId: ARTICLE,
  amountCents: 100,
  highlight: null,
  madeAt: { steady: 1_000, wall: Date.now() },
  ...over,
})

let leftTips: typeof LeftTips.leftTips
let LEFT_LIFE_MS: number
let leftChoiceOf: typeof LeftTips.leftChoiceOf
/** A page load: the module fresh, the browser's storage kept. */
async function page() {
  vi.resetModules()
  ;({ leftTips, LEFT_LIFE_MS, leftChoiceOf } =
    await import('../../lib/payments/leftTips'))
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  window.localStorage.clear()
  await page()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('a request that was left', () => {
  it('is found for the same tip by the session that asked, with the clocks of when it was made', () => {
    leftTips.leave(MINE, request())
    expect(leftTips.find(MINE, choice())).toEqual({
      requestId: 'r1',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
      madeAt: { steady: 1_000, wall: NOW },
    })
    expect(leftTips.has(MINE, 'r1')).toBe(true)
  })

  it('is never found for another amount, article or line, nor by another session of the same reader', () => {
    leftTips.leave(MINE, request({ highlight: LINE }))
    const other = [
      choice(),
      choice({ highlight: LINE, amountCents: 200 }),
      choice({ highlight: LINE, articleId: 'a2' }),
      choice({ highlight: { ...LINE, text: 'A lime' } }),
      choice({ highlight: { ...LINE, startOffset: 5 } }),
      choice({ highlight: { ...LINE, endOffset: 11 } }),
    ]
    expect(other.map((each) => leftTips.find(MINE, each))).toEqual(
      other.map(() => null)
    )
    const same = choice({ highlight: LINE })
    expect({
      same: leftTips.find(MINE, same)?.requestId,
      nextSession: leftTips.find('reader-1|session-2', same),
      nobody: leftTips.find(null, same),
      hasNext: leftTips.has('reader-1|session-2', 'r1'),
    }).toEqual({ same: 'r1', nextSession: null, nobody: null, hasNext: false })
  })

  it('is kept for the tip as the page names it: a line, or the article', () => {
    expect(
      leftChoiceOf({ kind: 'passage', articleId: ARTICLE, passage: LINE }, 100)
    ).toEqual(choice({ highlight: LINE }))
    expect(leftChoiceOf({ kind: 'article', articleId: ARTICLE }, 100)).toEqual(
      choice()
    )
  })

  it('is written by no one signed out', () => {
    leftTips.leave(null, request())
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  it('holds no prepare and no key: an id and what it is for', () => {
    leftTips.leave(
      MINE,
      request({ prepared: { prepareId: 'p1', keyId: 1 } as never })
    )
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual([
      {
        session: MINE,
        requestId: 'r1',
        articleId: 'a1',
        amountCents: 100,
        highlight: null,
        at: NOW,
      },
    ])
  })
})

describe('how long it is kept', () => {
  it('a reload keeps it, with the wall clock only: a steady clock of another page says nothing', async () => {
    leftTips.leave(MINE, request())
    await page()
    expect(leftTips.find(MINE, choice())?.madeAt).toEqual({
      steady: null,
      wall: NOW,
    })
  })

  it('once the tip is sent under it, nothing is found: a second tip of the same line is a new one', () => {
    leftTips.leave(MINE, request())
    leftTips.leave(MINE, request({ requestId: 'r2', amountCents: 200 }))
    leftTips.take('r1')
    expect({
      sent: leftTips.find(MINE, choice()),
      other: leftTips.find(MINE, choice({ amountCents: 200 }))?.requestId,
    }).toEqual({ sent: null, other: 'r2' })
    leftTips.take('r2')
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  it('past the time in which the server can hold anything for it, nothing is found', () => {
    leftTips.leave(MINE, request())
    vi.setSystemTime(NOW + LEFT_LIFE_MS - 1)
    expect(leftTips.has(MINE, 'r1')).toBe(true)
    vi.setSystemTime(NOW + LEFT_LIFE_MS)
    expect(leftTips.has(MINE, 'r1')).toBe(false)
    // A clock set back as far says as little of its age.
    vi.setSystemTime(NOW - LEFT_LIFE_MS)
    expect(leftTips.has(MINE, 'r1')).toBe(false)
  })

  it('the same request left twice is one entry, and only the last few are kept', () => {
    leftTips.leave(MINE, request())
    leftTips.leave(MINE, request())
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toHaveLength(1)
    for (let i = 2; i < 6; i++)
      leftTips.leave(MINE, request({ requestId: `r${i}`, amountCents: i }))
    expect([1, 2, 3, 4, 5].filter((i) => leftTips.has(MINE, `r${i}`))).toEqual([
      2, 3, 4, 5,
    ])
  })

  it.each([
    ['another reader', 'reader-2|session-2', false],
    ['nobody', null, false],
    ['the session that asked', MINE, true],
  ])('with %s here: only that session’s own', (_name, here, stays) => {
    leftTips.leave(MINE, request({ highlight: LINE }))
    leftTips.keepOnly(here)
    expect(leftTips.has(MINE, 'r1')).toBe(stays)
    expect(window.localStorage.getItem(KEY)?.includes(LINE.text) ?? false).toBe(
      stays
    )
  })

  it('one too old to be found goes from the browser too', () => {
    leftTips.leave(MINE, request({ highlight: LINE }))
    vi.setSystemTime(NOW + LEFT_LIFE_MS)
    leftTips.keepOnly(MINE)
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  it('nothing is written, and nobody hears of it, when nothing goes', () => {
    const heard = vi.fn()
    const stop = leftTips.subscribe(heard)
    leftTips.keepOnly(null)
    leftTips.leave(MINE, request({ highlight: LINE }))
    leftTips.keepOnly(MINE)
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })

  it('a sign-out leaves nothing', () => {
    leftTips.leave(MINE, request())
    leftTips.clear()
    expect(leftTips.has(MINE, 'r1')).toBe(false)
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })
})

describe('a browser that does not keep it', () => {
  it('refuses to: this page still finds it', () => {
    const refuse = () => {
      throw new Error('refused')
    }
    vi.stubGlobal('localStorage', {
      getItem: refuse,
      setItem: refuse,
      removeItem: refuse,
    })
    leftTips.leave(MINE, request())
    expect(leftTips.find(MINE, choice())?.requestId).toBe('r1')
    leftTips.take('r1')
    expect(leftTips.find(MINE, choice())).toBeNull()
  })

  it.each([
    ['not JSON', '{'],
    ['another shape', '{"a":1}'],
    ['entries without their fields', '[null, {"requestId": "r1"}]'],
  ])('%s in its place: nothing is found, and nothing fails', (_name, text) => {
    window.localStorage.setItem(KEY, text)
    expect(leftTips.find(MINE, choice())).toBeNull()
    leftTips.leave(MINE, request())
    expect(leftTips.has(MINE, 'r1')).toBe(true)
  })
})

describe('who hears of a change', () => {
  it('this page at its own, and at another tab writing or clearing the list', () => {
    const heard = vi.fn()
    const stop = leftTips.subscribe(heard)
    const before = leftTips.version()
    leftTips.leave(MINE, request())
    expect(heard).toHaveBeenCalledTimes(1)
    expect(leftTips.version()).not.toBe(before)
    leftTips.take('r1')
    // Nothing of it was left: no change.
    leftTips.take('r1')
    expect(heard).toHaveBeenCalledTimes(2)
    for (const key of [KEY, null, 'another'])
      window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(heard).toHaveBeenCalledTimes(4)
    stop()
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    expect(heard).toHaveBeenCalledTimes(4)
  })
})
