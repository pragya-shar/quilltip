// @vitest-environment happy-dom
// The chosen line is brought into view by one move to its place: calls that
// come before that move has run (the bar's rows arriving in the same frame)
// name the same place, and a later call for another place takes the move
// there. The page here moves the way WebKit's does: a smooth move runs at
// the next frame, and a distance asked for meanwhile is added to the move
// under way.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepInView } from '@/components/read/LineEngine'
import { READ_BODY_ID } from '@/components/read/readIds'
import { lineMovesStarted } from '@/shell/pageMove'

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
/** The page's height: its largest offset is this less the view. */
let pageHeight = 0
/** The window's height and the root's: the same, unless a case sets them. */
let inner = VIEW
let client = VIEW

/** The next frame: the move under way runs to its end. */
const frame = () => {
  if (to !== null) y = to
  to = null
}

beforeEach(() => {
  y = 1000
  to = null
  pageHeight = 5000
  inner = VIEW
  client = VIEW
  moves.length = 0
  reduce = false
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>A date, a name, a coin. She wrote it in pencil.</p></div><div class="qt-read__dock"></div>`
  document.documentElement.style.scrollPaddingTop = `${ROOM}px`
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    get: () => inner,
  })
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    get: () => client,
  })
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    get: () => pageHeight,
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
    } else to = target
  }
  window.scrollBy = ((options: ScrollToOptions) =>
    move(options, true)) as typeof window.scrollBy
  window.scrollTo = ((options: ScrollToOptions) =>
    move(options, false)) as typeof window.scrollTo
})

afterEach(() => {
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

  it('at the end of the page a line under the bar is not a move: no scroll, not counted', () => {
    pageHeight = 1000 + VIEW
    barTop = 250
    lineAt = 1300
    lineHeight = 30
    const counted = lineMovesStarted()
    keepInView(LINE)
    frame()
    expect(moves).toHaveLength(0)
    expect(lineMovesStarted()).toBe(counted)
  })

  it('short of the end of the page, the move goes to the end and is counted', () => {
    pageHeight = 1050 + VIEW
    barTop = 250
    lineAt = 1300
    lineHeight = 30
    const counted = lineMovesStarted()
    keepInView(LINE)
    frame()
    expect(moves).toEqual([{ top: 1050, behavior: 'smooth' }])
    expect(lineMovesStarted()).toBe(counted + 1)
  })

  it('less than a pixel to go is not a move: no scroll, not counted', () => {
    barTop = 250
    lineHeight = 30
    // The line ends half a pixel under its place above the bar.
    lineAt = 1000 + barTop - 8 - lineHeight + 0.5
    const counted = lineMovesStarted()
    keepInView(LINE)
    frame()
    expect(moves).toHaveLength(0)
    expect(lineMovesStarted()).toBe(counted)
  })

  it('a page past the end taken here (the window taller than the root) does not move up for a line under the bar', () => {
    // A classic horizontal scrollbar: the window is 15 px taller than the
    // root, and the page is at its real end.
    inner = VIEW + 15
    pageHeight = 1000 + VIEW
    barTop = 250
    lineAt = 1300
    lineHeight = 30
    const counted = lineMovesStarted()
    keepInView(LINE)
    frame()
    expect(moves).toHaveLength(0)
    expect(lineMovesStarted()).toBe(counted)
  })

  it("a line above the header's room moves up to it, and the move is counted", () => {
    barTop = 250
    lineAt = 1000 + 5
    lineHeight = 30
    const counted = lineMovesStarted()
    keepInView(LINE)
    frame()
    expect(moves).toEqual([{ top: 1000 + 5 - ROOM, behavior: 'smooth' }])
    expect(lineAt - y).toBe(ROOM)
    expect(lineMovesStarted()).toBe(counted + 1)
  })

  it('the same line at the top of the page is not a move: no scroll, not counted', () => {
    y = 0
    barTop = 250
    lineAt = 5
    lineHeight = 30
    const counted = lineMovesStarted()
    keepInView(LINE)
    frame()
    expect(moves).toHaveLength(0)
    expect(lineMovesStarted()).toBe(counted)
  })

  it("with a phone browser's bars hidden (the window taller than the root), the move goes to the page's height less the window's", () => {
    inner = VIEW + 15
    y = 900
    pageHeight = 1000 + VIEW
    barTop = 250
    lineAt = 1300
    lineHeight = 30
    keepInView(LINE)
    frame()
    expect(moves).toEqual([{ top: pageHeight - inner, behavior: 'smooth' }])
  })

  it("with the page pinched in (the root taller than the window), the move goes to the page's height less the root's", () => {
    inner = VIEW - 20
    y = 900
    pageHeight = 1000 + VIEW
    barTop = 250
    lineAt = 1300
    lineHeight = 30
    keepInView(LINE)
    frame()
    expect(moves).toEqual([{ top: pageHeight - client, behavior: 'smooth' }])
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
