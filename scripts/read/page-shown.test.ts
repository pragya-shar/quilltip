// When a page came in front of its reader, and whether a press came with it
// (components/read/pageShown.ts).
import { describe, expect, it } from 'vitest'
import { WITH_PAGE_MS, pageClock } from '@/components/read/pageShown'

type Entry = { name: string; startTime: number; activationStart?: number }

/** A window whose clock the test moves, with the browser's own records. */
function page({
  path = '/tomas/ledger',
  loadedFor = path,
  paint = 300 as number | null,
  activation,
  unreadable = false,
  hidden = false,
  views = null as Entry[] | null,
}: {
  path?: string
  loadedFor?: string | null
  paint?: number | null
  activation?: number
  unreadable?: boolean
  /** Opened in the background. */
  hidden?: boolean
  /** The browser's own record of when the page was in view, where it
   * keeps one. */
  views?: Entry[] | null
} = {}) {
  const state = { at: 0, path, hidden }
  const shows: ((event: Event) => void)[] = []
  const looks: (() => void)[] = []
  const win = {
    document: {
      get visibilityState() {
        return state.hidden ? 'hidden' : 'visible'
      },
      addEventListener: (_: 'visibilitychange', listener: () => void) =>
        void looks.push(listener),
    },
    addEventListener: (_: 'pageshow', listener: (event: Event) => void) =>
      void shows.push(listener),
    location: {
      get pathname() {
        return state.path
      },
    },
    performance: {
      now: () => state.at,
      getEntriesByName: (name: string): Entry[] => {
        if (unreadable) throw new Error('not here')
        return name === 'first-contentful-paint' && paint !== null
          ? [{ name, startTime: paint }]
          : []
      },
      getEntriesByType: (type: string): Entry[] => {
        if (unreadable) throw new Error('not here')
        if (type === 'visibility-state') return views ?? []
        return type === 'navigation' && loadedFor !== null
          ? [
              {
                name: `https://quilltip.example${loadedFor}?from=feed`,
                startTime: 0,
                activationStart: activation,
              },
            ]
          : []
      },
    },
  }
  return {
    win: win as never,
    at: (ms: number) => void (state.at = ms),
    go: (to: string) => void (state.path = to),
    pageshow: (persisted: boolean) =>
      shows.forEach((listener) => listener({ persisted } as never)),
    look: (inView: boolean) => {
      state.hidden = !inView
      looks.forEach((listener) => listener())
    },
  }
}

describe('a press that comes with the page', () => {
  it('is one made less than the limit after the first paint, whenever it is handled', () => {
    const { win, at } = page({ paint: 300 })
    at(350)
    const clock = pageClock(win)
    clock.showing()
    expect(clock.cameWithPage(300 + 250)).toBe(true)
    expect(clock.cameWithPage(300 + WITH_PAGE_MS - 1)).toBe(true)
    expect(clock.cameWithPage(300 + WITH_PAGE_MS)).toBe(false)
    // A busy page that gets to an early press late: judged by its own time.
    at(9000)
    expect(clock.cameWithPage(300 + 250)).toBe(true)
    expect(clock.cameWithPage(8990)).toBe(false)
  })

  it('says how long the page had been up at the press', () => {
    const { win, at } = page({ paint: 300 })
    at(350)
    const clock = pageClock(win)
    clock.showing()
    expect(clock.upFor(300 + 250)).toBe(250)
    expect(clock.upFor(5300)).toBe(5000)
  })

  it('counts from the limit figure the bar documents: one and a half seconds', () => {
    expect(WITH_PAGE_MS).toBe(1500)
  })

  it('counts from now where the first paint cannot be read: too soon, never taken on a guess', () => {
    for (const made of [
      page({ paint: null }),
      page({ unreadable: true }),
    ] as const) {
      // The page has been up a long time when the clock is first asked.
      made.at(60_000)
      const clock = pageClock(made.win)
      clock.showing()
      expect(clock.cameWithPage(60_000 + 100)).toBe(true)
      expect(clock.cameWithPage(60_000 + WITH_PAGE_MS)).toBe(false)
    }
  })

  it('counts a page the browser prepared ahead from the moment it was put in view', () => {
    // Painted at 300 ms, in the background; in front of the reader at 20 s.
    const { win, at } = page({ paint: 300, activation: 20_000 })
    at(400)
    const clock = pageClock(win)
    clock.showing()
    expect(clock.cameWithPage(20_000 + 250)).toBe(true)
    expect(clock.cameWithPage(20_000 + WITH_PAGE_MS)).toBe(false)
  })

  it('takes no account of an activation time of 0 or none', () => {
    for (const activation of [0, undefined]) {
      const { win, at } = page({ paint: 300, activation })
      at(400)
      const clock = pageClock(win)
      clock.showing()
      expect(clock.cameWithPage(300 + WITH_PAGE_MS)).toBe(false)
    }
  })

  it('counts again from a return out of the back-forward cache, and not from a page show that is not one', () => {
    const { win, at, pageshow } = page({ paint: 300 })
    at(350)
    const clock = pageClock(win)
    clock.showing()
    // The first show of a fresh load: the paint stands.
    pageshow(false)
    expect(clock.cameWithPage(300 + WITH_PAGE_MS)).toBe(false)
    // The reader left and came Back, a minute on.
    at(60_000)
    pageshow(true)
    expect(clock.cameWithPage(60_000 + 250)).toBe(true)
    expect(clock.cameWithPage(60_000 + WITH_PAGE_MS)).toBe(false)
  })
})

describe('a tab opened in the background', () => {
  it('counts from the first time it is in view, not from a paint nobody saw', () => {
    const { win, at, look } = page({ paint: 300, hidden: true })
    at(400)
    const clock = pageClock(win)
    clock.showing()
    // Not looked at yet: nothing is taken.
    at(30_000)
    expect(clock.cameWithPage(30_000)).toBe(true)
    look(true)
    expect(clock.cameWithPage(30_250)).toBe(true)
    expect(clock.cameWithPage(30_000 + WITH_PAGE_MS)).toBe(false)
  })

  it("reads the browser's own record where the clock started after the reader looked", () => {
    // Hidden from the start, in view at 30 s; the page's code ran at 31 s.
    const { win, at } = page({
      paint: 300,
      views: [
        { name: 'hidden', startTime: 0 },
        { name: 'visible', startTime: 30_000 },
      ],
    })
    at(31_000)
    const clock = pageClock(win)
    clock.showing()
    expect(clock.cameWithPage(31_100)).toBe(true)
    expect(clock.cameWithPage(30_000 + WITH_PAGE_MS)).toBe(false)
  })

  it('does not count a return to a tab that was in view before', () => {
    const { win, at, look } = page({
      paint: 300,
      views: [{ name: 'visible', startTime: 0 }],
    })
    at(400)
    const clock = pageClock(win)
    clock.showing()
    at(20_000)
    look(false)
    at(90_000)
    look(true)
    expect(clock.cameWithPage(90_100)).toBe(false)
  })
})

describe('a computer that slept after the page came up', () => {
  // The page is up at 300 ms and the reader looks at it for 500 ms; then
  // the lid closes for an hour.
  it('where the clock stood still: the rest of the limit, and no more', () => {
    const { win, at } = page({ paint: 300 })
    at(350)
    const clock = pageClock(win)
    clock.showing()
    // Awake again: the clock reads 800 as when it slept.
    at(800)
    expect(clock.cameWithPage(900)).toBe(true)
    expect(clock.cameWithPage(300 + WITH_PAGE_MS)).toBe(false)
  })

  it('where the clock jumped by the sleep: a press then is taken, for a page long in view', () => {
    const { win, at } = page({ paint: 300 })
    at(350)
    const clock = pageClock(win)
    clock.showing()
    at(800 + 3_600_000)
    expect(clock.cameWithPage(800 + 3_600_000 + 50)).toBe(false)
  })

  it('a page that came up after the sleep is judged from then, on either clock', () => {
    for (const slept of [0, 3_600_000]) {
      const { win, at, go } = page({ paint: 300, loadedFor: '/', path: '/' })
      at(350)
      const clock = pageClock(win)
      at(800 + slept)
      go('/tomas/ledger')
      clock.showing()
      expect(clock.cameWithPage(800 + slept + 250)).toBe(true)
      expect(clock.cameWithPage(800 + slept + WITH_PAGE_MS)).toBe(false)
    }
  })
})

describe('an article the app shows in the same document', () => {
  it('keeps the first paint for the page the document was loaded for', () => {
    const { win, at } = page({ paint: 300, path: '/tomas/ledger' })
    at(900)
    const clock = pageClock(win)
    // The bar's mount on that page: no new arrival.
    clock.showing()
    expect(clock.cameWithPage(300 + WITH_PAGE_MS)).toBe(false)
  })

  it('counts from when the article is shown, not from when its link was pressed', () => {
    // Loaded for the feed; the reader presses a card at 40 s, the article
    // is slow and is shown at 42 s.
    const { win, at, go } = page({ paint: 300, loadedFor: '/', path: '/' })
    at(350)
    const clock = pageClock(win)
    at(40_000)
    go('/tomas/ledger')
    at(42_000)
    clock.showing()
    // 250 ms after the text appears, 2.25 s after the press on the card.
    expect(clock.cameWithPage(42_250)).toBe(true)
    expect(clock.cameWithPage(42_000 + WITH_PAGE_MS)).toBe(false)
  })

  it('counts again for the next article, and for the first one when the reader comes Back to it', () => {
    const { win, at, go } = page({ paint: 300, path: '/tomas/ledger' })
    at(350)
    const clock = pageClock(win)
    clock.showing()
    at(30_000)
    go('/ana/harbour')
    clock.showing()
    expect(clock.cameWithPage(30_100)).toBe(true)
    // Back inside the app, to the page the document was loaded for: it is
    // shown again, long after its first paint.
    at(50_000)
    go('/tomas/ledger')
    clock.showing()
    expect(clock.cameWithPage(50_100)).toBe(true)
    expect(clock.cameWithPage(50_000 + WITH_PAGE_MS)).toBe(false)
  })

  it('counts from the showing where the document was loaded for an address it cannot read', () => {
    const { win, at } = page({ paint: 300, loadedFor: null })
    at(10_000)
    const clock = pageClock(win)
    clock.showing()
    expect(clock.cameWithPage(10_100)).toBe(true)
    expect(clock.cameWithPage(10_000 + WITH_PAGE_MS)).toBe(false)
  })
})
