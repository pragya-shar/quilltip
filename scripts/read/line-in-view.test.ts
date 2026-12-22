// @vitest-environment happy-dom
// The chosen line is brought into view by one move to its place: calls that
// come before that move has run (the bar's rows arriving in the same frame)
// name the same place, and a later call for another place takes the move
// there. The page here moves the way WebKit's does: a smooth move runs at
// the next frame, and a distance asked for meanwhile is added to the move
// under way; an instant move ends a move under way. Over a capped bar, and
// with less motion, the move is instant. A smooth move WebKit loses (rarely)
// is asked again at once, after a check.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepInView } from '@/components/read/LineEngine'
import { READ_BODY_ID } from '@/components/read/readIds'

/** Where the page is, and where a move under way takes it. */
let y = 0
let to: number | null = null
const moves: { top: number; behavior: unknown }[] = []
/** The chosen line's place in the page, and its height. */
let lineAt = 0
let lineHeight = 0
/** The bar's top in the view. */
let barTop = 0
const VIEW = 400
const ROOM = 16
let reduce = false
/** The browser loses the next smooth move: the page does not move. */
let lose = false

/** The next frame: the move under way runs to its end. */
const frame = () => {
  if (to !== null) y = to
  to = null
}

beforeEach(() => {
  y = 1000
  to = null
  moves.length = 0
  reduce = false
  lose = false
  vi.useFakeTimers()
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>A date, a name, a coin. She wrote it in pencil.</p></div><div class="qt-read__dock"></div>`
  document.documentElement.style.scrollPaddingTop = `${ROOM}px`
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    get: () => VIEW,
  })
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({ matches: reduce && query.includes('reduce') }) as MediaQueryList
  )
  const at = (top: number, height: number) =>
    ({
      top,
      bottom: top + height,
      height,
      left: 0,
      right: 100,
      width: 100,
    }) as DOMRect
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() =>
    at(lineAt - y, lineHeight)
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains('qt-read__dock')
        ? at(barTop, VIEW - barTop)
        : at(0, 0)
    }
  )
  const move = (options: ScrollToOptions, by: boolean) => {
    const top = Number(options.top)
    moves.push({ top, behavior: options.behavior })
    const target = by ? (to ?? y) + top : top
    if (options.behavior === 'instant') {
      y = target
      to = null
    } else if (lose) lose = false
    else to = target
  }
  window.scrollBy = ((options: ScrollToOptions) =>
    move(options, true)) as typeof window.scrollBy
  window.scrollTo = ((options: ScrollToOptions) =>
    move(options, false)) as typeof window.scrollTo
})

afterEach(() => {
  // A check still waiting belongs to this case only.
  window.dispatchEvent(new Event('wheel'))
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const LINE = { startOffset: 0, endOffset: 23 }

describe('keepInView', () => {
  it('two calls before the first move has run are one move: the line starts under the header', () => {
    // A line taller than the room between the header and the bar.
    barTop = 250
    lineAt = 1200
    lineHeight = 300
    keepInView(LINE)
    keepInView(LINE)
    frame()
    expect(lineAt - y).toBe(ROOM)
    expect(new Set(moves.map((move) => move.top)).size).toBe(1)
    // Still: nothing more to move.
    keepInView(LINE)
    frame()
    expect(lineAt - y).toBe(ROOM)
  })

  it('a call for another place, as the bar grows, takes the move there', () => {
    lineAt = 1300
    lineHeight = 30
    barTop = 300
    keepInView(LINE)
    // The bar's rows arrive: its top is higher, so is the line's place.
    barTop = 250
    keepInView(LINE)
    frame()
    expect(lineAt + lineHeight - y).toBe(barTop - 8)
  })

  it('with less motion the line comes at once, and a call after it does not move the page', () => {
    reduce = true
    barTop = 250
    lineAt = 1200
    lineHeight = 300
    keepInView(LINE)
    expect(lineAt - y).toBe(ROOM)
    expect(moves).toEqual([{ top: 1200 - ROOM, behavior: 'instant' }])
    keepInView(LINE)
    expect(moves).toHaveLength(1)
  })

  it('over a bar with no cap the line glides to its place: one smooth move', () => {
    barTop = 250
    lineAt = 1300
    lineHeight = 30
    keepInView(LINE)
    expect(moves).toEqual([{ top: 1300 + 30 - (250 - 8), behavior: 'smooth' }])
    frame()
    expect(lineAt + lineHeight - y).toBe(barTop - 8)
  })

  it('over a capped bar the line comes at once, and a call after it does not move the page', () => {
    document.querySelector('.qt-read__dock')!.setAttribute('data-capped', '178')
    barTop = 250
    lineAt = 1300
    lineHeight = 30
    keepInView(LINE)
    expect(moves).toEqual([{ top: 1300 + 30 - (250 - 8), behavior: 'instant' }])
    expect(lineAt + lineHeight - y).toBe(barTop - 8)
    keepInView(LINE)
    expect(moves).toHaveLength(1)
  })

  it('a bar capped after a smooth move was asked: the next call asks the place again, at once, and the move ends there', () => {
    barTop = 200
    lineAt = 1300
    lineHeight = 30
    keepInView(LINE)
    expect(moves.at(-1)?.behavior).toBe('smooth')
    // The cap lowers the bar's top before the move has run.
    document.querySelector('.qt-read__dock')!.setAttribute('data-capped', '178')
    barTop = 250
    keepInView(LINE)
    expect(moves.at(-1)).toEqual({
      top: 1300 + 30 - (250 - 8),
      behavior: 'instant',
    })
    expect(lineAt + lineHeight - y).toBe(barTop - 8)
    frame()
    expect(lineAt + lineHeight - y).toBe(barTop - 8)
  })

  it("a line above the header's room moves up to it: one smooth move over a bar with no cap", () => {
    barTop = 250
    lineAt = 1000 + 5
    lineHeight = 30
    keepInView(LINE)
    expect(moves).toEqual([{ top: 1000 + 5 - ROOM, behavior: 'smooth' }])
    frame()
    expect(lineAt - y).toBe(ROOM)
  })

  it("over a capped bar a line above the header's room is brought to it at once", () => {
    document.querySelector('.qt-read__dock')!.setAttribute('data-capped', '178')
    barTop = 250
    lineAt = 1000 + 5
    lineHeight = 30
    keepInView(LINE)
    expect(moves).toEqual([{ top: 1000 + 5 - ROOM, behavior: 'instant' }])
    expect(lineAt - y).toBe(ROOM)
  })

  it('a line already clear of the bar and the header leaves the page where it is', () => {
    barTop = 250
    lineAt = 1100
    lineHeight = 30
    keepInView(LINE)
    frame()
    expect(y).toBe(1000)
    expect(moves).toHaveLength(0)
  })
})

describe('a smooth move is asked once, and checked once', () => {
  const underBar = () => {
    barTop = 250
    lineAt = 1300
    lineHeight = 30
  }
  const placed = () => lineAt + lineHeight - y

  it('the same place asked twice before the first step is one ask', () => {
    underBar()
    keepInView(LINE)
    keepInView(LINE)
    expect(moves).toEqual([{ top: 1300 + 30 - (250 - 8), behavior: 'smooth' }])
    frame()
    expect(placed()).toBe(barTop - 8)
  })

  it('a lost move is asked again at once after the check time, and only then', () => {
    underBar()
    lose = true
    keepInView(LINE)
    frame()
    expect(y).toBe(1000)
    vi.advanceTimersByTime(299)
    expect(moves).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(moves.at(-1)).toEqual({
      top: 1300 + 30 - (250 - 8),
      behavior: 'instant',
    })
    expect(placed()).toBe(barTop - 8)
    // Once: no later check.
    vi.advanceTimersByTime(1000)
    expect(moves).toHaveLength(2)
  })

  it('a move that ran is not asked again', () => {
    underBar()
    keepInView(LINE)
    frame()
    vi.advanceTimersByTime(1000)
    expect(moves).toHaveLength(1)
  })

  it('a reader who scrolled is left alone', () => {
    underBar()
    lose = true
    keepInView(LINE)
    // The reader moves the page (a scrollbar, find in page): no wheel.
    y = 900
    vi.advanceTimersByTime(1000)
    expect(moves).toHaveLength(1)
    expect(y).toBe(900)
  })

  it('a wheel before the check stops it', () => {
    underBar()
    lose = true
    keepInView(LINE)
    window.dispatchEvent(new Event('wheel'))
    vi.advanceTimersByTime(1000)
    expect(moves).toHaveLength(1)
    expect(y).toBe(1000)
  })

  it('a key that scrolls stops the check; a key the page took (the line cursor) does not', () => {
    underBar()
    lose = true
    keepInView(LINE)
    const cursor = (event: Event) => event.preventDefault()
    document.body.addEventListener('keydown', cursor)
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      })
    )
    document.body.removeEventListener('keydown', cursor)
    // The cursor's next line, on the same line of the page: the same place.
    keepInView(LINE)
    expect(moves).toHaveLength(1)
    vi.advanceTimersByTime(300)
    expect(moves.at(-1)?.behavior).toBe('instant')
    expect(placed()).toBe(barTop - 8)

    lineAt = 1600
    lose = true
    keepInView(LINE)
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true })
    )
    vi.advanceTimersByTime(1000)
    expect(moves.at(-1)?.behavior).toBe('smooth')
  })

  it('a line already clear at the check is not moved', () => {
    underBar()
    lose = true
    keepInView(LINE)
    // The bar went down (its rows closed) before the check.
    barTop = 360
    vi.advanceTimersByTime(1000)
    expect(moves).toHaveLength(1)
    expect(y).toBe(1000)
  })
})
