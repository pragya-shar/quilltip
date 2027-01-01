// @vitest-environment happy-dom
// A page that lands on the line its address names scrolls itself there. That
// is not the reader's place: the one they had is kept, and the article is not
// finished, until they move the page. From then on every place counts, also
// the very one the page had landed at.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  landHere,
  markReader,
  movedFromPut,
  placeOfVisit,
} from '@/components/read/landedBefore'
import { readerMoved } from '@/components/read/readingInput'
import {
  FINISHED_AT,
  READING_PLACE_KEY,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { clearVisits, noteVisit, visit } from '@/hooks/read/visit'

const FIRST = 3000
let BODY = FIRST
let laidOut = () => {}
const VIEW = 800
/** The text begins 100 px down, and 300 px follow it. */
const END = 100 + FIRST + 300 - VIEW
const end = () => 100 + BODY + 300 - VIEW
const ARTICLE = { articleId: 'a', href: '/tomas/ledger', title: 'The Ledger' }
const BEFORE = { percent: 0.06, finished: false }
const readTo = (scroll: number) => (VIEW - 100 + scroll) / BODY

type Body = HTMLElement & { qtReadingInputPath?: string }
let scroll = 0
let root: Root
let body: Body

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const scrollTo = (next: number) => {
  act(() => {
    scroll = Math.max(0, Math.min(end(), next))
    window.dispatchEvent(new Event('scroll'))
  })
  wait(400)
}
/** A touch, a wheel or a key, as the page's own script notes it. */
const input = () =>
  act(() => {
    body.qtReadingInputPath = location.pathname
    window.dispatchEvent(new Event('wheel'))
  })
const saved = () => {
  const [place] = readPlaces()
  return { percent: place!.percent, finished: place!.finished }
}
const seen = () =>
  localStorage.setItem(
    READING_PLACE_KEY,
    JSON.stringify([
      { ...ARTICLE, ...BEFORE, sentence: 'First.', updatedAt: 1 },
    ])
  )

/** The hook as the article's view uses it. */
function View() {
  useReadingPosition(ARTICLE.articleId, {
    body: () => body,
    visited: placeOfVisit,
    onSave: ({ ratio, offset }) => {
      noteVisit({ place: { ratio, offset } })
      savePlace({
        ...ARTICLE,
        sentence: 'Here.',
        percent: ratio,
        updatedAt: 2,
        finished: ratio >= FINISHED_AT,
      })
    },
    onStay: ({ ratio, offset }) => noteVisit({ place: { ratio, offset } }),
    onScrolled: (top, still) => {
      if (readerMoved(body) || (still && movedFromPut()))
        markReader(top ? 'top' : 'text')
    },
  })
  return null
}
function open(address: string, state: object = { router: 1 }) {
  history.replaceState(state, '', ARTICLE.href + address)
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(View)))
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  scroll = 0
  BODY = FIRST
  const callbacks: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(call: () => void) {
        callbacks.push(call)
      }
      observe() {}
      disconnect() {}
    }
  )
  laidOut = () => callbacks[0]!()
  body = document.createElement('div')
  body.getBoundingClientRect = () =>
    ({ top: 100 - scroll, height: BODY }) as DOMRect
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scroll)
  vi.stubGlobal('innerHeight', VIEW)
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(
    () => end() + VIEW
  )
  seen()
})
afterEach(() => {
  act(() => root.unmount())
  clearVisits()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function font(more: number, first: 'scroll' | 'layout') {
  BODY += more
  const move = () =>
    act(() => {
      scroll += more
      window.dispatchEvent(new Event('scroll'))
    })
  const observe = () => act(() => laidOut())
  if (first === 'scroll') {
    move()
    observe()
  } else {
    observe()
    move()
  }
}
const again = (at: number) => {
  act(() => {
    scroll = at
    landHere()
  })
  scrollTo(at)
}
describe('a font that comes after the landing', () => {
  it.each([
    ['scroll told first', 'scroll' as const, 0],
    ['layout told first', 'layout' as const, 0],
    ['landing 60 ms later', 'scroll' as const, 60],
    ['landing 400 ms later', 'scroll' as const, 400],
  ])('keeps the older place: %s', (_, first, later) => {
    open('#s-12-2')
    act(() => laidOut())
    again(1500)
    expect(saved()).toEqual(BEFORE)
    font(140, first)
    if (later) wait(later)
    again(1644)
    wait(1000)
    expect(saved()).toEqual(BEFORE)
  })
  it('keeps it where no landing follows (a late picture above the line)', () => {
    open('#s-12-2')
    act(() => laidOut())
    again(1500)
    font(140, 'scroll')
    wait(1000)
    expect(saved()).toEqual(BEFORE)
  })
  it('a late picture, then the reader moves up from the end: not finished', () => {
    open('#s-12-2')
    act(() => laidOut())
    again(END)
    font(140, 'scroll')
    wait(1000)
    input()
    scrollTo(end() - 40)
    expect(saved().finished).toBe(false)
  })
})

describe('at the end where the page landed', () => {
  const reload = () => {
    act(() => root.unmount())
    delete body.qtReadingInputPath
    open('#s-12-2', history.state as object)
  }
  it('the visit remembers where the reader is, and no store does', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    again(END)
    input()
    scrollTo(END - 60)
    expect(visit()?.place?.ratio).toBeCloseTo(readTo(END - 60), 3)
    expect(localStorage.length).toBe(0)
    reload()
    wait(3000)
    input()
    scrollTo(END - 90)
    expect(visit()?.place?.ratio).toBeCloseTo(readTo(END - 90), 3)
    expect(localStorage.length).toBe(0)
    scrollTo(1200)
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })
  it('one who reads up within the wait of that place is stored there', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    again(END)
    input()
    act(() => {
      scroll = END - 60
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(20)
      expect(localStorage.length).toBe(0)
      scroll = 1200
      window.dispatchEvent(new Event('scroll'))
    })
    // This place waits to be stored, so a sign-out elsewhere can end it.
    expect(localStorage.getItem(READING_PLACE_KEY)).toBe('[]')
    wait(400)
    expect(saved().percent).toBeCloseTo(readTo(1200), 3)
    expect(saved().finished).toBe(false)
  })
  it('Home within the wait of that place finishes nothing', () => {
    open('#s-12-2')
    again(END)
    input()
    act(() => {
      scroll = END - 60
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(20)
      scroll = 0
      window.dispatchEvent(new Event('scroll'))
    })
    wait(1000)
    expect(saved()).toEqual(BEFORE)
  })
  it('one who read down to the end is still at the end after a reload', () => {
    open('#s-4-3')
    again(900)
    input()
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
    reload()
    wait(3000)
    input()
    scrollTo(END - 30)
    expect(saved().finished).toBe(true)
  })
})
