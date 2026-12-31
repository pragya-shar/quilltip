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
      // Of an earlier release: it names no press, and stands for the first one.
      names: [],
      first: 'r1',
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

describe('what the next press of the same tip goes on with', () => {
  const by = (press: string, over: object = {}) =>
    request({ names: [press], first: 'p1', ...over } as never)
  const found = (down?: { steady: number | null; wall: number }) =>
    leftTips.find(MINE, choice(), down)
  const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? '[]')

  it('is both ids, the presses that may have the row, and the first press', async () => {
    leftTips.leave(MINE, by('p2', { replaces: 'r0', names: ['p2', 'p1'] }))
    for (const load of [async () => {}, page]) {
      await load()
      expect(found()).toMatchObject({
        ...{ requestId: 'r1', replaces: 'r0' },
        ...{ names: ['p2', 'p1'], first: 'p1' },
      })
    }
  })

  it('an entry of an earlier release stands for its press: by its oldest id', () => {
    leftTips.leave(MINE, request({ requestId: 'none-p9' }))
    expect(found()).toMatchObject({ names: [], first: 'p9' })
    leftTips.take('none-p9')
    leftTips.leave(MINE, request({ replaces: 'r0' } as never))
    expect(found()).toMatchObject({ names: [], first: 'r0' })
  })

  it('names at most eight presses, the newest first, and keeps the first press', () => {
    for (let i = 1; i <= 12; i++) leftTips.leave(MINE, by(`p${i}`))
    expect(found()).toMatchObject({
      names: [12, 11, 10, 9, 8, 7, 6, 5].map((i) => `p${i}`),
      first: 'p1',
    })
  })

  it('an older press that ends late writes nothing over the entry of a later one', () => {
    leftTips.leave(MINE, by('p1'))
    leftTips.leave(MINE, by('p2', { replaces: 'r0' }))
    const before = stored()
    leftTips.leave(MINE, by('p1', { replaces: 'other' }))
    expect(stored()).toEqual(before)
    expect(['p1', 'p2'].map((p) => leftTips.isOf(MINE, 'r1', p))).toEqual([
      false,
      true,
    ])
    // Nor does the end of its release take that entry away.
    leftTips.closed(MINE, 'r1', 'p1')
    expect(leftTips.has(MINE, 'r1')).toBe(true)
    leftTips.closed(MINE, 'r1', 'p2')
    expect(leftTips.has(MINE, 'r1')).toBe(false)
  })

  it('stands as long as the last press under it needs, from the oldest clock', () => {
    leftTips.leave(MINE, by('p1'))
    vi.setSystemTime(NOW + LEFT_LIFE_MS - 1)
    leftTips.leave(MINE, by('p2', { madeAt: { steady: 9, wall: Date.now() } }))
    vi.setSystemTime(NOW + LEFT_LIFE_MS + 1)
    expect(found()?.madeAt.wall).toBe(NOW)
  })

  it.each([
    ['names', { names: 'p1' }, { names: [], first: 'p1' }],
    ['one name', { names: [7, 'p 1', 'p2'] }, { names: ['p2'], first: 'p1' }],
    ['the first press', { first: {} }, { names: ['p1'], first: 'r1' }],
    ['the other id', { replaces: '' }, { names: ['p1'], first: 'p1' }],
  ])(
    'a damaged field is no reason to lose the entry: %s',
    (_name, bad, wanted) => {
      leftTips.leave(MINE, by('p1'))
      window.localStorage.setItem(
        KEY,
        JSON.stringify([{ ...stored()[0], ...bad }])
      )
      expect(found()).toMatchObject({ requestId: 'r1', ...wanted })
      expect(found()).not.toHaveProperty('replaces')
    }
  )

  describe('once the page has learned that the tip was accepted', () => {
    it('nothing goes on with it, and the entry stays with its mark, also when it is left once more', async () => {
      leftTips.leave(MINE, by('p1'))
      leftTips.mark(['r1'])
      const gone = () => [found(), leftTips.has(MINE, 'r1')]
      expect(gone()).toEqual([null, false])
      leftTips.leave(MINE, by('p2'))
      leftTips.take('r1')
      expect(gone()).toEqual([null, false])
      await page()
      expect(gone()).toEqual([null, false])
      expect(stored()).toMatchObject([{ requestId: 'r1', acceptedAt: NOW }])
    })

    it('a press that ends later is marked as it is written: under that id, and under one that replaced it', () => {
      leftTips.mark(['r0'])
      leftTips.leave(MINE, by('p1', { requestId: 'r0' }))
      leftTips.leave(MINE, by('p1', { replaces: 'r0', amountCents: 200 }))
      expect(
        stored().map((x: { acceptedAt?: number }) => x.acceptedAt)
      ).toEqual([NOW, NOW])
    })

    it('every entry of that tip is marked: by its replaced id, by its first press, and by what those lead to', () => {
      leftTips.leave(MINE, by('p1', { requestId: 'a', replaces: 'x' }))
      leftTips.leave(MINE, by('p5', { requestId: 'b', amountCents: 2 }))
      const other = { requestId: 'c', amountCents: 3, first: 'p9' }
      leftTips.leave(MINE, by('p9', other))
      leftTips.mark(['x'])
      expect(['a', 'b', 'c'].map((id) => leftTips.has(MINE, id))).toEqual([
        false,
        false,
        true,
      ])
      leftTips.mark([], ['p9'])
      expect(leftTips.has(MINE, 'c')).toBe(false)
    })

    it('a marked one goes first when the list is full', () => {
      for (const i of [1, 2, 3, 4])
        leftTips.leave(
          MINE,
          by(`p${i}`, { requestId: `r${i}`, first: `p${i}`, amountCents: i })
        )
      leftTips.mark(['r3'])
      leftTips.leave(
        MINE,
        by('p5', { requestId: 'r5', first: 'p5', amountCents: 5 })
      )
      expect(stored().map((x: { requestId: string }) => x.requestId)).toEqual([
        ...['r5', 'r4', 'r2', 'r1'],
      ])
    })

    it('another reader here does not hear of it', () => {
      leftTips.mark(['r1'])
      leftTips.keepOnly('reader-2|session-2')
      leftTips.leave('reader-2|session-2', by('p1'))
      expect(leftTips.has('reader-2|session-2', 'r1')).toBe(true)
    })
  })

  describe('is what this page showed as the finger went down', () => {
    const down = () => ({ steady: performance.now(), wall: Date.now() })
    const after = (ms: number) => vi.advanceTimersByTime(ms)

    it('an acceptance that it learns after that changes nothing for this press, and the next one is its own', () => {
      leftTips.leave(MINE, by('p1'))
      after(10)
      const finger = down()
      leftTips.mark(['r1'])
      expect(found(finger)?.requestId).toBe('r1')
      after(10)
      expect(found(down())).toBeNull()
    })

    it('of two entries of the same tip it takes the one that stood first then', () => {
      leftTips.leave(MINE, by('p1'))
      after(10)
      const finger = down()
      after(10)
      leftTips.leave(MINE, by('p7', { requestId: 'r7', first: 'p7' }))
      after(10)
      expect(found(finger)?.requestId).toBe('r1')
      expect(found(down())?.requestId).toBe('r7')
    })

    it('an entry that went after that is still the one that the reader saw', () => {
      const stop = leftTips.subscribe(() => {})
      leftTips.leave(MINE, by('p1'))
      after(10)
      const finger = down()
      after(10)
      window.localStorage.removeItem(KEY)
      window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
      expect(found(finger)?.requestId).toBe('r1')
      after(10)
      expect(found(down())).toBeNull()
      stop()
    })

    it('a press from before this page could read the list has only the wall clock to say it', async () => {
      leftTips.leave(MINE, by('p1'))
      vi.setSystemTime(NOW + 50)
      leftTips.mark(['r1'])
      await page()
      const pressed = (wall: number) => found({ steady: null, wall })
      expect(pressed(NOW + 49)?.requestId).toBe('r1')
      expect(pressed(NOW + 50)).toBeNull()
      expect(pressed(NOW + 51)).toBeNull()
    })
  })
})

describe('for whoever closes it, and for the page that sent it', () => {
  const by = (press: string, over: object = {}) =>
    request({ names: [press], first: 'p1', ...over } as never)
  const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? '[]')

  it('an entry is found by either of its ids, with every name, and not once it was accepted', () => {
    leftTips.leave(MINE, by('p2', { replaces: 'r0', names: ['p2', 'p1'] }))
    for (const id of ['r1', 'r0'])
      expect(leftTips.under(MINE, id)).toMatchObject({
        ...{ requestId: 'r1', replaces: 'r0', names: ['p2', 'p1'] },
      })
    expect([
      leftTips.under(MINE, 'r2'),
      leftTips.under('reader-2|session-2', 'r1'),
    ]).toEqual([null, null])
    leftTips.mark(['r0'])
    expect(leftTips.under(MINE, 'r1')).toBeNull()
  })

  it('an entry with no name is one of an earlier release, and speaks for its press alone', () => {
    leftTips.leave(MINE, request())
    expect(['p1', undefined].map((p) => leftTips.isOf(MINE, 'r1', p))).toEqual([
      false,
      true,
    ])
  })

  it('an entry of a tip whose end nobody can tell goes on, and never proves that it was not sent', async () => {
    leftTips.leave(MINE, by('p1'), true)
    await page()
    // Another tab asks whether the id is one that was never signed.
    expect([
      leftTips.has(MINE, 'r1'),
      leftTips.isOf(MINE, 'r1'),
      leftTips.isOf(MINE, 'r1', 'p1'),
    ]).toEqual([true, false, false])
    expect(leftTips.find(MINE, choice())).toMatchObject({ requestId: 'r1' })
    // The next press that ends with nothing signed says that of itself.
    leftTips.leave(MINE, by('p2', { names: ['p2', 'p1'] }))
    expect(leftTips.isOf(MINE, 'r1', 'p2')).toBe(true)
    expect(stored()).toHaveLength(1)
    expect(stored()[0]).not.toHaveProperty('lost')
  })

  it('what a press took off the list comes back with its mark, and stops a late press of another tab', () => {
    const tip = by('p1')
    leftTips.leave(MINE, tip)
    leftTips.take('r1')
    expect(leftTips.mark(['r1'], ['p1'], { session: MINE, tip })).toEqual([
      'p1',
    ])
    expect(stored()).toMatchObject([{ requestId: 'r1', acceptedAt: NOW }])
    leftTips.leave(MINE, by('p0'))
    expect(leftTips.has(MINE, 'r1')).toBe(false)
  })

  it('says the first press of each entry that it marked, for the buttons that still offer it', () => {
    leftTips.leave(MINE, by('p2', { first: 'p9' }))
    expect(leftTips.mark(['r1'])).toEqual(['p9'])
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
