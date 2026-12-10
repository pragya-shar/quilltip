// @vitest-environment happy-dom
/**
 * Where a sticky tip dock sits (shell/dockMeasure.ts): in the page's flow
 * when it is taller than half the visible height, else pinned. The visible
 * height is the largest seen at the current width, so a browser bar or a
 * keyboard on its way down never moves the dock; and the dock holds still
 * from a press to its result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTLED_AFTER_MS, measureDock } from '@/shell/dockMeasure'

let width = 800
/** The large viewport (`100lvh`): 0, not known, unless a test sets it. */
let lvh = 0
let dockHeight = 0
let resizeDock: () => void = () => {}
let stop: (() => void) | null = null

const visible = Object.assign(new EventTarget(), {
  height: 400,
  width: 800,
  scale: 1,
  offsetTop: 0,
})

class FakeResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe() {
    resizeDock = () => this.callback()
  }
  disconnect() {
    resizeDock = () => {}
  }
}

const rect = HTMLElement.prototype.getBoundingClientRect
beforeEach(() => {
  width = 800
  lvh = 0
  visible.height = 400
  // happy-dom lays nothing out: the `100lvh` ruler measures `lvh`.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const box = rect.call(this)
    return this.style.cssText.includes('100lvh')
      ? ({ ...box.toJSON(), height: lvh } as DOMRect)
      : box
  }
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: visible,
  })
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    get: () => width,
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: FakeResizeObserver,
  })
  document.head.innerHTML =
    '<style>.qt-read__dock { position: sticky; }</style>'
  document.body.innerHTML = `
    <div class="qt-read__dock">
      <div class="qt-read__control">
        <div class="qt-tip" data-phase="idle"><button>Tip</button></div>
      </div>
      <input aria-label="Amount" />
    </div>
    <span class="qt-dock__origin"></span>`
})

afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
  HTMLElement.prototype.getBoundingClientRect = rect
})

const dock = () => document.querySelector<HTMLElement>('.qt-read__dock')!

/** Measures the dock at `height` px tall. */
function start(height: number) {
  dockHeight = height
  Object.defineProperty(dock(), 'offsetHeight', {
    configurable: true,
    get: () => dockHeight,
  })
  stop = measureDock(dock(), () =>
    document.querySelector<HTMLElement>('.qt-dock__origin')
  )
}

/** The visible area at `height` (and `to`, a new width). */
function view(height: number, to = width) {
  width = to
  visible.height = height
  visible.dispatchEvent(new Event('resize'))
}

/** The dock's own height changes to `height`. */
function grow(height: number) {
  dockHeight = height
  resizeDock()
}

const inFlow = () => dock().hasAttribute('data-in-flow')
/** Mutation records, and a timer, are delivered. */
const settle = () => new Promise((done) => setTimeout(done, 0))

describe('the visible height is the largest at this width', () => {
  it('a browser bar that takes 18% and gives it back never moves a dock at 48%', () => {
    start(192)
    expect(getComputedStyle(dock()).position).toBe('sticky')
    const seen = [inFlow()]
    for (const height of [328, 400, 328, 400, 328]) {
      view(height)
      seen.push(inFlow())
    }
    expect(seen).toEqual([false, false, false, false, false, false])
    expect(dock().style.position).toBe('')
  })

  it('a keyboard on its way down, with focus already back on a button, leaves a dock at normal text pinned', async () => {
    start(120)
    const field = dock().querySelector('input')!
    field.focus()
    view(180)
    expect(inFlow()).toBe(false)
    // The sheet closes: focus goes back to its opener while the keyboard
    // is still going down.
    dock().querySelector('button')!.focus()
    await settle()
    const seen: boolean[] = []
    for (const height of [190, 240, 320, 400]) {
      view(height)
      seen.push(inFlow())
    }
    expect(seen).toEqual([false, false, false, false])
  })

  it('a new width starts again from the height seen there', () => {
    start(190)
    view(340)
    // Still against the 400 seen at this width: pinned.
    expect(inFlow()).toBe(false)
    // A rotation: 340 is now the largest at the new width, and 190 is more
    // than half of it.
    view(340, 700)
    expect(inFlow()).toBe(true)
    expect(dock().style.position).toBe('static')
  })

  it('a browser made shorter for good counts once it has stayed a while', () => {
    vi.useFakeTimers()
    lvh = 400
    start(170)
    expect(inFlow()).toBe(false)
    // Split screen: the browser is 300 tall from now on, at the same width.
    lvh = 300
    view(300)
    // At once, still against 400: a bar or a keyboard may give it back.
    expect(inFlow()).toBe(false)
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    // 170 is more than half of 300.
    expect(inFlow()).toBe(true)
  })

  it('a browser bar that stays shown, with the large viewport known, still never moves a dock at 48%', () => {
    vi.useFakeTimers()
    lvh = 400
    start(192)
    view(328)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    expect(inFlow()).toBe(false)
  })

  it('a keyboard that shrinks the large viewport too never lowers the largest height while a field has focus, nor on its way down', () => {
    vi.useFakeTimers()
    lvh = 400
    start(120)
    dock().querySelector('input')!.focus()
    // `resizes-content`: the layout, and so `100lvh`, shrinks with it.
    lvh = 180
    view(180)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    expect(inFlow()).toBe(false)
    dock().querySelector('button')!.focus()
    vi.advanceTimersByTime(0)
    const seen: boolean[] = []
    for (const height of [190, 240, 320, 400]) {
      lvh = height
      view(height)
      vi.advanceTimersByTime(100)
      seen.push(inFlow())
    }
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    seen.push(inFlow())
    expect(seen).toEqual([false, false, false, false, false])
  })

  it('a dock taller than half of the largest height sits in the flow, and comes back below 45%', () => {
    start(240)
    expect(inFlow()).toBe(true)
    grow(190)
    expect(inFlow()).toBe(true)
    grow(170)
    expect(inFlow()).toBe(false)
  })
})

describe('the dock holds still from a press to its result', () => {
  it('an end line that makes the dock taller than half moves nothing until the line has gone', async () => {
    start(160)
    expect(inFlow()).toBe(false)
    const control = dock().querySelector<HTMLElement>('.qt-read__control')!
    const tip = dock().querySelector<HTMLElement>('.qt-tip')!
    // The press: taken, then sending; the dock may change height under it.
    control.setAttribute('data-taken', 'true')
    tip.setAttribute('data-phase', 'sending')
    grow(230)
    expect(inFlow()).toBe(false)
    // The result: not sent, said in a line that wraps.
    control.removeAttribute('data-taken')
    tip.setAttribute('data-phase', 'idle')
    const line = document.createElement('p')
    line.className = 'qt-read__dock-line qt-read__dock-retry'
    line.textContent = 'Nothing was sent. Tap to tip again.'
    control.append(line)
    await settle()
    grow(240)
    expect(inFlow()).toBe(false)
    // The line goes and the dock keeps its new height: decided now.
    line.remove()
    await settle()
    expect(inFlow()).toBe(true)
  })

  it('an end that stands (add money, a retry line) does not hold a new width: on its side at large text, the dock goes into the flow', async () => {
    start(190)
    expect(inFlow()).toBe(false)
    const tip = dock().querySelector<HTMLElement>('.qt-tip')!
    tip.setAttribute('data-phase', 'needs-funds')
    const line = document.createElement('p')
    line.className = 'qt-read__dock-line qt-read__dock-retry'
    line.textContent = 'Tipping did not load. Try again'
    dock().querySelector('.qt-read__control')!.append(line)
    await settle()
    // At this width the end holds the dock's own change.
    grow(210)
    expect(inFlow()).toBe(false)
    // A rotation: 210 is more than half of 340.
    view(340, 700)
    expect(inFlow()).toBe(true)
    expect(dock().style.position).toBe('static')
  })

  it('an end that stands does not hold a browser made shorter for good either', async () => {
    vi.useFakeTimers()
    lvh = 400
    start(170)
    const line = document.createElement('p')
    line.className = 'qt-read__dock-line qt-read__dock-retry'
    line.textContent = 'Tipping did not load. Try again'
    dock().querySelector('.qt-read__control')!.append(line)
    await vi.advanceTimersByTimeAsync(0)
    expect(inFlow()).toBe(false)
    // Split screen: 300 tall from now on, at the same width.
    lvh = 300
    view(300)
    expect(inFlow()).toBe(false)
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    expect(inFlow()).toBe(true)
  })

  it('a focused checkbox, or an element made not editable, brings no keyboard and holds nothing', () => {
    for (const html of [
      '<input type="checkbox" aria-label="Keep" />',
      '<input type="radio" aria-label="One" />',
      '<div contenteditable="false" tabindex="0">Words</div>',
    ]) {
      stop?.()
      start(160)
      const control = document.createElement('div')
      control.innerHTML = html
      dock().append(control)
      ;(control.firstElementChild as HTMLElement).focus()
      grow(240)
      expect(inFlow(), html).toBe(true)
      control.remove()
      grow(160)
      expect(inFlow(), html).toBe(false)
    }
  })

  it('a press in flight holds a new width until its result', async () => {
    start(190)
    const control = dock().querySelector<HTMLElement>('.qt-read__control')!
    control.setAttribute('data-taken', 'true')
    view(340, 700)
    expect(inFlow()).toBe(false)
    control.removeAttribute('data-taken')
    await settle()
    expect(inFlow()).toBe(true)
  })

  it('a first tip end note that wraps holds the dock too', async () => {
    start(160)
    const note = document.createElement('span')
    note.className = 'qt-read__peek-words'
    note.setAttribute('data-wraps', '')
    dock().prepend(note)
    await settle()
    grow(230)
    expect(inFlow()).toBe(false)
    note.remove()
    grow(160)
    await settle()
    expect(inFlow()).toBe(false)
  })

  it('a stop leaves the dock where it was and the page as it was', () => {
    start(240)
    expect(inFlow()).toBe(true)
    stop?.()
    stop = null
    expect(inFlow()).toBe(false)
    expect(dock().style.position).toBe('')
    expect(document.documentElement.hasAttribute('data-docked')).toBe(false)
  })
})
