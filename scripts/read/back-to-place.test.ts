// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { clearVisits, noteVisit } from '@/hooks/read/visit'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'

const ARTICLE = 'k57rdfxtrartc1e0000000000000000001'
let root: Root | null = null
let moves: number[] = []

const LINE = window.innerHeight / 3
let y = 0

let height = 4000
let laidOut: () => void = () => {}

/** The article, with the page at `from` and the saved sentence `sentenceAt` px
 * into the text; it began `gap` px below the reading line. Gives what it was
 * told of each scroll: whether the page is at its top, and whether it is at
 * rest. */
async function open(
  from: number,
  sentenceAt: number,
  {
    held = false,
    gap = 0,
    visited,
  }: {
    held?: boolean
    gap?: number
    visited?: { ratio: number; offset: number }
  } = {}
) {
  y = from
  const body = document.createElement('div')
  body.getBoundingClientRect = () => ({ top: -y, height }) as DOMRect
  const sentence = document.createRange()
  const box = () => ({ top: sentenceAt - y, height: 40 })
  sentence.getBoundingClientRect = () => box() as DOMRect
  const done = vi.fn()
  const told: [top: boolean, still: boolean][] = []
  function View() {
    useReadingPosition(ARTICLE, {
      body: () => body,
      sentence: () => sentence,
      gap: () => gap,
      there: () =>
        gap
          ? Math.abs(box().top - LINE - gap) <= 2
          : box().top <= LINE && box().top + box().height > LINE,
      held: () => held,
      visited: () => visited,
      onRestored: done,
      onScrolled: (top, still) => told.push([top, still]),
    })
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(View)))
  if (!held) await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
  return told
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  height = 4000
  // The first observer is the one that lives as long as the page.
  const callbacks: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        callbacks.push(callback)
      }
      observe() {}
      disconnect() {}
    }
  )
  laidOut = () => callbacks[0]!()
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  saveReadingProgress({ id: ARTICLE, ratio: 0.5, offset: 0.4 })
  moves = []
  vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
    y = to.top!
    moves.push(Math.round(y))
  }) as typeof window.scrollTo)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('back at a saved place', () => {
  it('does not move a page the browser already put back', async () => {
    await open(1590, 1590 + LINE - 10)
    expect(moves).toEqual([])
  })

  it('goes back to the very place, partway through the sentence', async () => {
    // Saved with the page at 1600 px: 0.4 of the text's 4000.
    await open(0, 1600 + LINE - 25)
    expect(moves).toEqual([1600])
  })

  it('brings the sentence to the reading line where the text has moved', async () => {
    await open(0, 2400)
    expect(moves.at(-1)).toBe(Math.round(2400 - LINE))
  })

  it('moves a scrolled page whose text no longer has the sentence there', async () => {
    await open(1500, 2400)
    expect(moves.at(-1)).toBe(Math.round(2400 - LINE))
  })

  it('beside a picture, stays where the browser put it back', async () => {
    await open(1590, 1590 + LINE + 120, { gap: 120 })
    expect(moves).toEqual([])
  })

  it('beside a picture, goes to the same part of it where the text has moved', async () => {
    await open(1500, 2400, { gap: 120 })
    expect(moves.at(-1)).toBe(Math.round(2400 - LINE - 120))
  })
})

describe('where the page is as it scrolls', () => {
  it('is told with each scroll, and once more when it comes to rest: at the top, or below it', async () => {
    const scrolled = await open(900, 0, { held: true })
    y = 0
    window.dispatchEvent(new Event('scroll'))
    expect(scrolled).toEqual([[true, false]])
    await vi.waitFor(() => expect(scrolled.at(-1)).toEqual([true, true]))
    y = 300
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('scroll'))
    expect(scrolled.slice(2)).toEqual([
      [false, false],
      [false, false],
    ])
    await vi.waitFor(() => expect(scrolled.at(-1)).toEqual([false, true]))
    expect(scrolled).toHaveLength(5)
  })
})

describe('the place saved', () => {
  const place = () => readReadingProgress().find(({ id }) => id === ARTICLE)
  const scrollTo = (to: number) => {
    y = to
    window.dispatchEvent(new Event('scroll'))
  }
  const frame = () => new Promise((done) => requestAnimationFrame(done))

  it('is where the reader scrolled', async () => {
    await open(900, 0, { held: true })
    laidOut()
    await frame()
    scrollTo(1000)
    await vi.waitFor(() => expect(place()?.offset).toBe(0.25))
  })

  it('stays as it was where the text is laid out again and the browser scrolls the page', async () => {
    await open(900, 0, { held: true })
    laidOut()
    await frame()
    scrollTo(1000)
    await vi.waitFor(() => expect(place()?.offset).toBe(0.25))
    const before = place()
    // Said before the observer runs, and with the frame after it.
    height = 5000
    scrollTo(1034)
    laidOut()
    scrollTo(1035)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toEqual(before)
    // The reader's next scroll counts, in the new layout.
    await frame()
    scrollTo(1500)
    await vi.waitFor(() => expect(place()?.offset).toBe(0.3))
  })

  it('is where the reader scrolled as the text was laid out again', async () => {
    await open(900, 0, { held: true })
    laidOut()
    height = 5000
    window.dispatchEvent(new Event('wheel'))
    scrollTo(1500)
    laidOut()
    window.dispatchEvent(new Event('pagehide'))
    expect(place()?.offset).toBe(0.3)
  })
})

// A sheet that was opened and closed has an entry of its own, and the browser
// keeps a scroll for each entry.
describe('the scroll the browser brings back', () => {
  const place = () => readReadingProgress().find(({ id }) => id === ARTICLE)
  const scrollTo = (to: number) => {
    y = to
    window.dispatchEvent(new Event('scroll'))
  }
  const step = () => window.dispatchEvent(new PopStateEvent('popstate'))
  beforeEach(() => {
    history.replaceState({ app: true }, '')
    noteVisit()
  })
  afterEach(() => {
    clearVisits()
    history.replaceState(null, '')
  })

  it('on a step inside the visit, does not move the reader or their place', async () => {
    const scrolled = await open(900, 0, { held: true })
    window.dispatchEvent(new Event('wheel'))
    scrollTo(2000)
    await vi.waitFor(() => expect(scrolled.at(-1)).toEqual([false, true]))
    const before = place()
    expect(before?.offset).toBe(0.5)
    scrolled.length = 0
    step()
    scrollTo(700)
    expect(y).toBe(2000)
    // A closed sheet's entry is stepped over: twice, and the page can be on
    // its way back between the two.
    y = 710
    step()
    scrollTo(710)
    expect(y).toBe(2000)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toEqual(before)
    expect(scrolled).toEqual([])
  })

  it('on a step inside the visit, leaves a reader at the title there', async () => {
    await open(0, 0, { held: true })
    step()
    scrollTo(700)
    expect(y).toBe(0)
  })

  it.each(['wheel', 'keydown', 'pointerdown'])(
    'lets the reader go on at once (%s)',
    async (input) => {
      await open(900, 0, { held: true })
      step()
      window.dispatchEvent(new Event(input))
      scrollTo(1000)
      expect(y).toBe(1000)
      await vi.waitFor(() => expect(place()?.offset).toBe(0.25))
    }
  )

  it('on a step to another visit, stands', async () => {
    await open(900, 0, { held: true })
    history.replaceState({ app: true }, '')
    noteVisit()
    step()
    scrollTo(700)
    expect(y).toBe(700)
  })

  it('a moment after the page loaded and went to their place, goes back to it', async () => {
    await open(0, 1600 + LINE - 25, { visited: { ratio: 0.5, offset: 0.4 } })
    expect(y).toBe(1600)
    const before = place()
    scrollTo(700)
    await vi.waitFor(() => expect(y).toBe(1600))
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toEqual(before)
  })
})
