// @vitest-environment happy-dom
/**
 * Where a sticky tip dock sits (shell/dockMeasure.ts): in the page's flow
 * when it is taller than half the small viewport (`100svh`), else pinned.
 * The small viewport never moves with a browser bar, a pinch zoom or an iOS
 * keyboard, so a scroll never moves the dock; and the dock holds still from
 * a press to its result.
 *
 * The viewport is modelled as iOS Safari reports it, measured in the iOS
 * Simulator (iPhone 18 Pro Max, Safari) on 2026-12-10: every height is in
 * zoomed CSS pixels, Safari's page zoom is `visualViewport.scale`, and the
 * bars change `innerHeight` and `visualViewport.height` between the small
 * and the large viewport while `100svh` stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTLED_AFTER_MS, measureDock } from '@/shell/dockMeasure'

type View = {
  /** innerWidth, CSS px. */
  width: number
  /** `100svh` (and the root's client height): the bars shown. */
  small: number
  /** `100lvh`: the bars put away. */
  large: number
  /** Safari's page zoom, as `visualViewport.scale`. */
  zoom: number
}

/** Measured views, with the dock's own height there (signed out). */
const MEASURED = {
  'upright at 100%': { width: 440, small: 796, large: 836, zoom: 1 },
  'upright at 150%': { width: 293, small: 530.7, large: 557.3, zoom: 1.5 },
  'upright at 200%': { width: 220, small: 398, large: 418, zoom: 2 },
  'on its side at 150%': { width: 637, small: 220, large: 293.3, zoom: 1.5 },
  'on its side at 200%': { width: 478, small: 165, large: 220, zoom: 2 },
} as const satisfies Record<string, View>
const UPRIGHT_DOCK = 100
const SIDE_DOCK = 120

let current: View = { ...MEASURED['upright at 100%'] }
let dockHeight = 0
let resizeDock: () => void = () => {}
let stop: (() => void) | null = null

const visible = Object.assign(new EventTarget(), {
  height: 796,
  width: 440,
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
  current = { ...MEASURED['upright at 100%'] }
  visible.height = current.small
  visible.width = current.width
  visible.scale = 1
  // happy-dom lays nothing out: the rulers measure the view.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const box = rect.call(this)
    const css = this.style.cssText
    const height = css.includes('100svh')
      ? current.small
      : css.includes('100lvh')
        ? current.large
        : null
    return height === null ? box : ({ ...box.toJSON(), height } as DOMRect)
  }
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: visible,
  })
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    get: () => current.width,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    get: () => visible.height,
  })
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    get: () => Math.round(current.small),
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

function resizeEvents() {
  visible.dispatchEvent(new Event('resize'))
  window.dispatchEvent(new Event('resize'))
}

/** A new view (a rotation, a page zoom, a resized browser), bars shown. */
function show(view: View, bars: 'shown' | 'hidden' = 'shown') {
  current = { ...view }
  visible.width = view.width
  visible.scale = view.zoom
  visible.height = bars === 'shown' ? view.small : view.large
  resizeEvents()
}

/** A view with no bars that come and go (a desktop browser). */
function plain(height: number, width = current.width) {
  show({ width, small: height, large: height, zoom: 1 })
}

/** Safari's bars hide (a scroll down) or show again (a scroll up). */
function bars(state: 'shown' | 'hidden') {
  visible.height = state === 'shown' ? current.small : current.large
  resizeEvents()
}

/** The dock's own height changes to `height`. */
function grow(height: number) {
  dockHeight = height
  resizeDock()
}

const inFlow = () => dock().hasAttribute('data-in-flow')
/** Mutation records, and a timer, are delivered. */
const settle = () => new Promise((done) => setTimeout(done, 0))

/** Five scroll cycles, each with a quiet two seconds at either end. */
function scrollCycles(): boolean[] {
  const seen: boolean[] = []
  for (let cycle = 0; cycle < 5; cycle++) {
    bars('hidden')
    vi.advanceTimersByTime(2000)
    seen.push(inFlow())
    bars('shown')
    vi.advanceTimersByTime(2000)
    seen.push(inFlow())
  }
  return seen
}

describe('iOS Safari page zoom, as measured', () => {
  for (const [name, view, height, expected] of [
    ['upright at 100%', MEASURED['upright at 100%'], UPRIGHT_DOCK, false],
    ['upright at 150%', MEASURED['upright at 150%'], UPRIGHT_DOCK, false],
    ['upright at 200%', MEASURED['upright at 200%'], UPRIGHT_DOCK, false],
    ['on its side at 150%', MEASURED['on its side at 150%'], SIDE_DOCK, true],
    ['on its side at 200%', MEASURED['on its side at 200%'], SIDE_DOCK, true],
  ] as const)
    for (const first of ['shown', 'hidden'] as const)
      it(`${name}, loaded with the bars ${first}: ${expected ? 'in the flow' : 'pinned'}, and no scroll moves it`, () => {
        vi.useFakeTimers()
        show(view, first)
        start(height)
        expect(inFlow()).toBe(expected)
        expect(scrollCycles()).toEqual(Array(10).fill(expected))
      })

  it('a rotation decides again, each way', () => {
    show(MEASURED['upright at 200%'])
    start(UPRIGHT_DOCK)
    expect(inFlow()).toBe(false)
    dockHeight = SIDE_DOCK
    show(MEASURED['on its side at 200%'])
    expect(inFlow()).toBe(true)
    expect(dock().style.position).toBe('static')
    dockHeight = UPRIGHT_DOCK
    show(MEASURED['upright at 200%'])
    expect(inFlow()).toBe(false)
    expect(dock().style.position).toBe('')
  })

  it('a page zoom decides again: a dock with a wrapped line, pinned at 100%, sits in the flow at 200%', () => {
    start(240)
    expect(inFlow()).toBe(false)
    show(MEASURED['upright at 200%'])
    expect(inFlow()).toBe(true)
    show(MEASURED['upright at 100%'])
    expect(inFlow()).toBe(false)
  })

  it('a pinch zoom never decides', () => {
    start(380)
    expect(inFlow()).toBe(false)
    visible.scale = 2
    visible.height = current.small / 2
    resizeEvents()
    expect(inFlow()).toBe(false)
  })
})

describe('the small viewport is the height', () => {
  it('a browser bar that takes 18% and gives it back never moves a dock at 48%', () => {
    vi.useFakeTimers()
    show({ width: 800, small: 400, large: 488, zoom: 1 })
    start(192)
    expect(getComputedStyle(dock()).position).toBe('sticky')
    expect(inFlow()).toBe(false)
    expect(scrollCycles()).toEqual(Array(10).fill(false))
    expect(dock().style.position).toBe('')
  })

  it('an iOS keyboard (the visible area only) never moves the dock', () => {
    start(120)
    const field = dock().querySelector('input')!
    field.focus()
    visible.height = 380
    resizeEvents()
    expect(inFlow()).toBe(false)
    dock().querySelector('button')!.focus()
    for (const height of [450, 600, 796]) {
      visible.height = height
      resizeEvents()
      expect(inFlow()).toBe(false)
    }
  })

  it('a keyboard that resizes the content decides nothing while a field has focus, nor on its way down', async () => {
    vi.useFakeTimers()
    plain(400)
    start(120)
    dock().querySelector('input')!.focus()
    // `resizes-content`: the small viewport shrinks with it.
    plain(180)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    expect(inFlow()).toBe(false)
    dock().querySelector('button')!.focus()
    await vi.advanceTimersByTimeAsync(0)
    const seen: boolean[] = []
    for (const height of [190, 240, 320, 400]) {
      plain(height)
      vi.advanceTimersByTime(100)
      seen.push(inFlow())
    }
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    seen.push(inFlow())
    expect(seen).toEqual([false, false, false, false, false])
  })

  it('a browser made shorter for good counts once it has stayed a while', () => {
    vi.useFakeTimers()
    plain(400)
    start(170)
    expect(inFlow()).toBe(false)
    // Split screen: the browser is 300 tall from now on, at the same width.
    plain(300)
    // At once, still against 400: a keyboard on its way down may give it back.
    expect(inFlow()).toBe(false)
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    // 170 is more than half of 300.
    expect(inFlow()).toBe(true)
  })

  it('a dock taller than half of the small viewport sits in the flow, and comes back below 45%', () => {
    plain(400)
    start(240)
    expect(inFlow()).toBe(true)
    grow(190)
    expect(inFlow()).toBe(true)
    grow(170)
    expect(inFlow()).toBe(false)
  })
})

describe('the dock holds still from a press to its result', () => {
  beforeEach(() => plain(400, 800))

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
    // In this view the end holds the dock's own change.
    grow(210)
    expect(inFlow()).toBe(false)
    // A rotation: 210 is more than half of 340.
    plain(340, 700)
    expect(inFlow()).toBe(true)
    expect(dock().style.position).toBe('static')
  })

  it('an end that stands does not hold a browser made shorter for good either', async () => {
    vi.useFakeTimers()
    start(170)
    const line = document.createElement('p')
    line.className = 'qt-read__dock-line qt-read__dock-retry'
    line.textContent = 'Tipping did not load. Try again'
    dock().querySelector('.qt-read__control')!.append(line)
    await vi.advanceTimersByTimeAsync(0)
    expect(inFlow()).toBe(false)
    // Split screen: 300 tall from now on, at the same width.
    plain(300)
    expect(inFlow()).toBe(false)
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    expect(inFlow()).toBe(true)
  })

  it('an end that stands is not moved by the bars', async () => {
    vi.useFakeTimers()
    show({ width: 800, small: 400, large: 488, zoom: 1 })
    start(190)
    const tip = dock().querySelector<HTMLElement>('.qt-tip')!
    tip.setAttribute('data-phase', 'needs-funds')
    await vi.advanceTimersByTimeAsync(0)
    expect(scrollCycles()).toEqual(Array(10).fill(false))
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
    plain(340, 700)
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
