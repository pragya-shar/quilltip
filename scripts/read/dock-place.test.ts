// @vitest-environment happy-dom
/**
 * Where a sticky tip dock sits (shell/dockMeasure.ts): in the page's flow
 * when its height pinned is more than half the small viewport (`100svh`),
 * else pinned. The decision is made from two boxes, the dock and a `100svh`
 * ruler, watched by one ResizeObserver: a browser bar, a pinch zoom or an
 * iOS keyboard changes neither box, so a scroll never moves the dock; and
 * the dock holds still from a press to its result.
 *
 * The ResizeObserver here works as in a browser: it calls back once on
 * observe, and after that only when an observed box has a new size.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTLED_AFTER_MS, measureDock, restingCap } from '@/shell/dockMeasure'
import { watchInputModality } from '@/system/inputModality'

type View = {
  /** The viewport's width (the ruler's), CSS px. */
  width: number
  /** `100svh` (and the root's client height): the bars shown. */
  small: number
  /** `100lvh`, and `innerHeight` with the bars put away. */
  large: number
  /** Safari's page zoom, as `visualViewport.scale`. */
  zoom: number
}

type Row = View & {
  phone: string
  posture: 'upright' | 'on its side'
  /** The dock's height, pinned and in the flow. */
  dock: number
  /** Where the dock sat. */
  inFlow: boolean
}

/**
 * Device-measured 2026-12-10, iOS 27.2: Safari in the iOS Simulator, signed
 * out, on the read fixture article, at each Page Zoom step, both postures.
 * Every height is in zoomed CSS px. On the iPhone 18 Pro the dock was read
 * both pinned and in the flow, and the two were equal in every row; the
 * iPhone 18 Pro Max rows were read where the dock sat. The dock is 80 px
 * where its parts sit side by side (on its side, short and wide), 100 px
 * upright, 120 px on its side when its parts wrap to rows; 116 px on the
 * 18 Pro upright at 200%.
 */
const DEVICE_MEASURED: readonly Row[] = (
  [
    // phone, zoom, posture, width, 100svh, 100lvh, dock, in the flow
    ['iPhone 18 Pro', 1, 'upright', 402, 714, 754, 100, false],
    ['iPhone 18 Pro', 1, 'on its side', 874, 292, 402, 80, false],
    ['iPhone 18 Pro', 1.15, 'upright', 350, 620.9, 655.6, 100, false],
    ['iPhone 18 Pro', 1.15, 'on its side', 760, 253.9, 349.6, 80, false],
    ['iPhone 18 Pro', 1.25, 'upright', 322, 571.2, 603.2, 100, false],
    ['iPhone 18 Pro', 1.25, 'on its side', 699, 233.6, 321.6, 80, false],
    ['iPhone 18 Pro', 1.5, 'upright', 268, 476, 502.7, 100, false],
    ['iPhone 18 Pro', 1.5, 'on its side', 583, 194.7, 268, 120, true],
    ['iPhone 18 Pro', 1.75, 'upright', 230, 408, 430.8, 100, false],
    ['iPhone 18 Pro', 1.75, 'on its side', 499, 166.8, 229.7, 120, true],
    ['iPhone 18 Pro', 2, 'upright', 201, 357, 377, 116, false],
    ['iPhone 18 Pro', 2, 'on its side', 437, 146, 201, 120, true],
    ['iPhone 18 Pro Max', 1, 'upright', 440, 796, 836, 100, false],
    ['iPhone 18 Pro Max', 1, 'on its side', 956, 330, 440, 80, false],
    ['iPhone 18 Pro Max', 1.15, 'upright', 383, 692.2, 727, 100, false],
    ['iPhone 18 Pro Max', 1.15, 'on its side', 831, 287, 382.6, 80, false],
    ['iPhone 18 Pro Max', 1.25, 'upright', 352, 636.8, 668.8, 100, false],
    ['iPhone 18 Pro Max', 1.25, 'on its side', 765, 264, 352, 80, false],
    ['iPhone 18 Pro Max', 1.5, 'upright', 293, 530.7, 557.3, 100, false],
    ['iPhone 18 Pro Max', 1.5, 'on its side', 637, 220, 293.3, 120, true],
    ['iPhone 18 Pro Max', 1.75, 'upright', 251, 454.8, 477.7, 100, false],
    ['iPhone 18 Pro Max', 1.75, 'on its side', 546, 188.6, 251.4, 120, true],
    ['iPhone 18 Pro Max', 2, 'upright', 220, 398, 418, 100, false],
    ['iPhone 18 Pro Max', 2, 'on its side', 478, 165, 220, 120, true],
  ] as const
).map(([phone, zoom, posture, width, small, large, dock, inFlow]) => ({
  phone,
  zoom,
  posture,
  width,
  small,
  large,
  dock,
  inFlow,
}))

const row = (phone: string, zoom: number, posture: Row['posture']) =>
  DEVICE_MEASURED.find(
    (r) => r.phone === phone && r.zoom === zoom && r.posture === posture
  )!
const name = (r: Row) =>
  `${r.phone}, ${r.posture} at ${Math.round(r.zoom * 100)}%`

let current: View = { width: 800, small: 400, large: 400, zoom: 1 }
/** The dock's height pinned, and in the flow (the same unless a case says). */
let dockPinned = 0
let dockInFlow = 0
/** How many times the dock's height was read: each decision reads it. */
let heightReads = 0
let stop: (() => void) | null = null

const visible = Object.assign(new EventTarget(), {
  height: 400,
  width: 800,
  scale: 1,
  offsetTop: 0,
})

const observers = new Set<FakeResizeObserver>()
class FakeResizeObserver {
  private readonly last = new Map<Element, string>()
  constructor(private readonly callback: () => void) {
    observers.add(this)
  }
  observe(target: Element) {
    this.last.set(target, '')
  }
  disconnect() {
    this.last.clear()
    observers.delete(this)
  }
  /** Calls back if a box has a new size; says whether it did. */
  deliver() {
    let changed = false
    for (const [target, last] of this.last) {
      const size = sizeOf(target)
      if (size !== last) {
        this.last.set(target, size)
        changed = true
      }
    }
    if (changed) this.callback()
    return changed
  }
}

const dock = () => document.querySelector<HTMLElement>('.qt-read__dock')!
const inFlow = () => dock().hasAttribute('data-in-flow')
const sizeOf = (target: Element) =>
  target === dock()
    ? String(inFlow() ? dockInFlow : dockPinned)
    : `${current.width}x${current.small}`

/** The frames after a change: observers called back until no box moves. */
function frames() {
  for (let frame = 0; frame < 10; frame++) {
    let changed = false
    for (const observer of observers) changed = observer.deliver() || changed
    if (!changed) return frame
  }
  throw new Error('the boxes never settled')
}

const rect = HTMLElement.prototype.getBoundingClientRect
beforeEach(() => {
  current = { width: 800, small: 400, large: 400, zoom: 1 }
  visible.height = current.small
  visible.width = current.width
  visible.scale = 1
  heightReads = 0
  // happy-dom lays nothing out: the ruler measures the view.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const box = rect.call(this)
    if (!this.style.cssText.includes('100svh')) return box
    return {
      ...box.toJSON(),
      width: current.width,
      height: current.small,
    } as DOMRect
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
  observers.clear()
  vi.useRealTimers()
  HTMLElement.prototype.getBoundingClientRect = rect
})

/** Measures the dock at `pinned` px tall (`flow` px in the flow). */
function start(pinned: number, flow = pinned) {
  dockPinned = pinned
  dockInFlow = flow
  Object.defineProperty(dock(), 'offsetHeight', {
    configurable: true,
    get: () => {
      heightReads++
      return inFlow() ? dockInFlow : dockPinned
    },
  })
  stop = measureDock(dock(), () =>
    document.querySelector<HTMLElement>('.qt-dock__origin')
  )
  frames()
}

function resizeEvents() {
  visible.dispatchEvent(new Event('resize'))
  window.dispatchEvent(new Event('resize'))
}

/** A new view (a rotation, a page zoom, a resized browser), with the dock
 * at its height there. */
function show(view: View, bars: 'shown' | 'hidden' = 'shown', height?: number) {
  current = {
    width: view.width,
    small: view.small,
    large: view.large,
    zoom: view.zoom,
  }
  visible.width = view.width
  visible.scale = view.zoom
  visible.height = bars === 'shown' ? view.small : view.large
  if (height !== undefined) dockPinned = dockInFlow = height
  resizeEvents()
  frames()
}

/** A view with no bars that come and go (a desktop browser). */
function plain(height: number, width = current.width, dockHeight?: number) {
  show({ width, small: height, large: height, zoom: 1 }, 'shown', dockHeight)
}

/** Safari's bars hide (a scroll down) or show again (a scroll up). */
function bars(state: 'shown' | 'hidden') {
  visible.height = state === 'shown' ? current.small : current.large
  resizeEvents()
  window.dispatchEvent(new Event('scroll'))
  frames()
}

/** The dock's own height changes to `height`. */
function grow(height: number) {
  dockPinned = dockInFlow = height
  frames()
}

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

/** The last input: a key, or a pointer (touch, mouse, pen). */
const lastInput = (input: 'keyboard' | 'pointer') => {
  watchInputModality()
  document.dispatchEvent(
    input === 'keyboard'
      ? new KeyboardEvent('keydown', { key: 'Escape' })
      : new Event('pointerdown')
  )
}
/** Focus goes to a control in the article, out of the bar. */
const focusOut = () => {
  const link = document.createElement('button')
  document.body.prepend(link)
  link.focus()
}

describe('iOS Safari Page Zoom, device-measured', () => {
  for (const r of DEVICE_MEASURED)
    for (const first of ['shown', 'hidden'] as const)
      it(`${name(r)}, loaded with the bars ${first}: ${r.inFlow ? 'in the flow' : 'pinned'}, and no scroll moves it`, () => {
        vi.useFakeTimers()
        show(r, first)
        start(r.dock)
        expect(inFlow()).toBe(r.inFlow)
        expect(scrollCycles()).toEqual(Array(10).fill(r.inFlow))
      })

  // The same page at the same zoom and posture is placed the same way,
  // whatever came before: a fresh load, a rotation from the other posture,
  // or a zoom step from the next zoom.
  for (const r of DEVICE_MEASURED) {
    const other = row(
      r.phone,
      r.zoom,
      r.posture === 'upright' ? 'on its side' : 'upright'
    )
    const zooms = [1, 1.15, 1.25, 1.5, 1.75, 2]
    const next = row(
      r.phone,
      zooms[zooms.indexOf(r.zoom) + 1] ?? 1.75,
      r.posture
    )
    it(`${name(r)}: the same after a rotation, a zoom step or bars hidden first`, () => {
      vi.useFakeTimers()
      const placed: boolean[] = []
      for (const before of [other, next, r]) {
        stop?.()
        observers.clear()
        show(before, before === r ? 'hidden' : 'shown')
        start(before.dock)
        show(r, 'shown', r.dock)
        vi.advanceTimersByTime(SETTLED_AFTER_MS * 2)
        placed.push(inFlow())
      }
      expect(placed).toEqual([r.inFlow, r.inFlow, r.inFlow])
    })
  }

  it('the first layout at a narrower width (Safari, at a load on its side) ends where the view does', () => {
    // iPhone 18 Pro at 125% on its side: laid out first 600 wide, where the
    // dock wraps to 120 px, then 699 wide, where it is 80 px.
    const full = row('iPhone 18 Pro', 1.25, 'on its side')
    show({ ...full, width: 600 })
    start(120)
    expect(inFlow()).toBe(true)
    show(full, 'shown', full.dock)
    expect(inFlow()).toBe(false)
  })

  it('a Safari banner that shortens the small viewport counts after a quiet second; dismissed, at once', () => {
    vi.useFakeTimers()
    // iPhone 18 Pro at 115% on its side: the banner took 253.9 to 195.1.
    const full = row('iPhone 18 Pro', 1.15, 'on its side')
    show(full)
    start(110)
    expect(inFlow()).toBe(false)
    show({ ...full, small: 195.1 })
    expect(inFlow()).toBe(false)
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    // 110 is more than half of 195.1.
    expect(inFlow()).toBe(true)
    show(full)
    expect(inFlow()).toBe(false)
  })

  it('a pinch zoom never decides', () => {
    show(row('iPhone 18 Pro Max', 1, 'upright'))
    start(380)
    expect(inFlow()).toBe(false)
    const reads = heightReads
    visible.scale = 2
    visible.height = current.small / 2
    resizeEvents()
    frames()
    expect(heightReads).toBe(reads)
    expect(inFlow()).toBe(false)
  })
})

describe('the decision is made from the two boxes only', () => {
  it('a visualViewport resize, an innerHeight change and a scroll decide nothing', () => {
    vi.useFakeTimers()
    show({ width: 437, small: 146, large: 201, zoom: 2 })
    start(120)
    expect(inFlow()).toBe(true)
    const reads = heightReads
    for (const height of [201, 173, 147, 146, 90, 201]) {
      visible.height = height
      resizeEvents()
      window.dispatchEvent(new Event('scroll'))
      visible.dispatchEvent(new Event('scroll'))
      frames()
      vi.advanceTimersByTime(SETTLED_AFTER_MS)
    }
    expect(heightReads).toBe(reads)
    expect(inFlow()).toBe(true)
  })

  for (const [pinned, flow, expected] of [
    [110, 130, false],
    [120, 100, true],
  ] as const)
    it(`a dock ${pinned} px pinned and ${flow} px in the flow, at 230: ${expected ? 'in the flow' : 'pinned'}, and it stays`, () => {
      // A height that changed with the placement would flip the dock each
      // frame; the height is read pinned, so it is decided once.
      plain(230)
      start(pinned, flow)
      expect(inFlow()).toBe(expected)
      const seen: boolean[] = []
      for (let frame = 0; frame < 5; frame++) {
        frames()
        seen.push(inFlow())
      }
      expect(seen).toEqual(Array(5).fill(expected))
    })

  it('one line: more than half is in the flow, half or less pinned, whatever came before', () => {
    plain(400)
    start(240)
    expect(inFlow()).toBe(true)
    grow(201)
    expect(inFlow()).toBe(true)
    grow(200)
    expect(inFlow()).toBe(false)
    grow(201)
    expect(inFlow()).toBe(true)
    stop?.()
    observers.clear()
    start(200)
    expect(inFlow()).toBe(false)
  })

  it('a bar that rests as one row is placed by its height when open, read pinned, and may take two thirds while room for the text stays', () => {
    for (const [small, open, rest, rests, flow] of [
      // At rest: one row. Open it would take 60%: it stays pinned.
      [400, 240, 56, true, false],
      // Open it would take 70%: it sits open in the flow.
      [400, 280, 56, true, true],
      // Open now (the reader chose a line): the same two answers.
      [400, 240, 240, true, false],
      [400, 280, 280, true, true],
      // A dock that does not rest keeps the half.
      [400, 240, 240, false, true],
      [400, 200, 200, false, false],
      // A short view (a small phone on its side), past half: pinned only
      // while 8rem (128 px) of the view stays above the open bar.
      [300, 160, 56, true, false],
      [300, 180, 56, true, true],
      [250, 130, 56, true, true],
      // Half or less is pinned however short the view, as any dock is.
      [200, 100, 56, true, false],
    ] as const) {
      plain(small)
      const reads: string[] = []
      dock().toggleAttribute('data-rests', rests)
      Object.defineProperty(dock(), 'offsetHeight', {
        configurable: true,
        get: () => {
          const measured = dock().hasAttribute('data-measure')
          reads.push(
            `${measured ? 'open' : 'now'}, ${inFlow() ? 'flow' : 'pinned'}`
          )
          return measured ? open : rest
        },
      })
      stop = measureDock(dock(), () =>
        document.querySelector<HTMLElement>('.qt-dock__origin')
      )
      frames()
      expect([small, open, rest, rests, inFlow()]).toEqual([
        small,
        open,
        rest,
        rests,
        flow,
      ])
      // The height is read pinned: open for a bar that rests, else as it
      // is. The mark does not stay.
      expect([...new Set(reads)]).toEqual([
        rests ? 'open, pinned' : 'now, pinned',
      ])
      expect(dock().hasAttribute('data-measure')).toBe(false)
      dock().removeAttribute('data-rests')
      stop?.()
      observers.clear()
    }
  })

  it('a bar in the flow because it is too tall open is still read pinned at the next view', () => {
    plain(400)
    dock().setAttribute('data-rests', '')
    Object.defineProperty(dock(), 'offsetHeight', {
      configurable: true,
      // In the flow the bar does not rest (read.css): only pinned is it a row.
      get: () => (dock().hasAttribute('data-measure') || inFlow() ? 280 : 56),
    })
    stop = measureDock(dock(), () =>
      document.querySelector<HTMLElement>('.qt-dock__origin')
    )
    frames()
    expect(inFlow()).toBe(true)
    // A taller view: 280 of 440 is under two thirds, and the bar is pinned.
    plain(440)
    frames()
    expect(inFlow()).toBe(false)
  })

  it('a bar that stops being one that rests (a session found) is placed again at the half, at once', async () => {
    plain(400)
    dock().setAttribute('data-rests', '')
    start(240)
    // 60%: pinned for a bar that rests.
    expect(inFlow()).toBe(false)
    // The reader's own bar: the half, decided at once.
    dock().removeAttribute('data-rests')
    await settle()
    expect(inFlow()).toBe(true)
  })

  it('a session found while an end stands moves nothing until the end has gone; then the half', async () => {
    plain(400)
    dock().setAttribute('data-rests', '')
    start(240)
    expect(inFlow()).toBe(false)
    // An end stands in the bar: the dock's own changes are held.
    dock().querySelector('.qt-tip')!.setAttribute('data-phase', 'needs-funds')
    await settle()
    grow(280)
    expect(inFlow()).toBe(false)
    // Its new kind is held too, while the end stands.
    dock().removeAttribute('data-rests')
    await settle()
    expect(inFlow()).toBe(false)
    // The reader moves on: the end goes, and the bar is placed at the half.
    dock().querySelector('.qt-tip')!.setAttribute('data-phase', 'idle')
    await settle()
    expect(inFlow()).toBe(true)
  })

  it('a desktop browser zoom (width and small viewport both change) is one decision, no flip', () => {
    vi.useFakeTimers()
    plain(720, 1280, 80)
    start(80)
    expect(inFlow()).toBe(false)
    // 250%: 512 by 288 CSS px, and the dock wraps to 160 px in the same frame.
    const seen: boolean[] = []
    plain(288, 512, 160)
    seen.push(inFlow())
    for (let step = 0; step < 4; step++) {
      vi.advanceTimersByTime(SETTLED_AFTER_MS)
      frames()
      seen.push(inFlow())
    }
    expect(seen).toEqual([true, true, true, true, true])
    // Back to 100%.
    plain(720, 1280, 80)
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
    show({ width: 440, small: 796, large: 836, zoom: 1 })
    start(120)
    const field = dock().querySelector('input')!
    field.focus()
    visible.height = 380
    resizeEvents()
    frames()
    expect(inFlow()).toBe(false)
    dock().querySelector('button')!.focus()
    for (const height of [450, 600, 796]) {
      visible.height = height
      resizeEvents()
      frames()
      expect(inFlow()).toBe(false)
    }
  })

  it('a keyboard that resizes the content (Android) decides nothing while a field has focus, nor on its way down', async () => {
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
})

describe('the dock holds still from a press to its result', () => {
  beforeEach(() => {
    current = { width: 800, small: 400, large: 400, zoom: 1 }
  })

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
      observers.clear()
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
    expect(document.querySelector('[aria-hidden="true"]')).toBeNull()
  })
})

describe('a press in a pinned bar asks for it: its own changes may take two thirds until the reader reads on', () => {
  /** The page is scrolled to `y`. */
  const scrollTo = (y: number) => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
    window.dispatchEvent(new Event('scroll'))
    frames()
  }
  const press = () => dock().querySelector<HTMLElement>('.qt-tip button')!
  beforeEach(() => scrollTo(1000))
  afterEach(() => {
    lastInput('pointer')
    scrollTo(0)
  })

  /** A reader's own bar with one button, 133 px, on a phone upright at 200%
   * page zoom; with the amounts' row it is 193 px. */
  const oneButton = (small = 357) => {
    plain(small, 201)
    start(133)
    expect(inFlow()).toBe(false)
  }

  it('the amounts come after the press (money arrived): the bar stays where it is; with no press it is placed at the half', () => {
    for (const small of [357, 377])
      for (const pressed of [true, false]) {
        oneButton(small)
        if (pressed) press().click()
        grow(193)
        expect([small, pressed, inFlow()]).toEqual([small, pressed, !pressed])
        stop?.()
        observers.clear()
      }
  })

  it('no further than two thirds, with 8rem of the view above it; past that it goes in the flow, and the press is over', () => {
    oneButton()
    press().click()
    grow(229)
    expect(inFlow()).toBe(false)
    grow(230)
    expect(inFlow()).toBe(true)
    grow(193)
    expect(inFlow()).toBe(true)
    // A tall view: two thirds.
    plain(600, 390, 133)
    expect(inFlow()).toBe(false)
    press().click()
    grow(400)
    expect(inFlow()).toBe(false)
    grow(401)
    expect(inFlow()).toBe(true)
  })

  it('until the reader reads on by more than a screen, up or down', () => {
    for (const away of [1, -1]) {
      scrollTo(1000)
      oneButton()
      press().click()
      grow(193)
      scrollTo(1000 + away * 357)
      expect(inFlow()).toBe(false)
      scrollTo(1000 + away * 358)
      expect(inFlow()).toBe(true)
      stop?.()
      observers.clear()
    }
  })

  it('a later press counts from where the page is then', () => {
    oneButton()
    press().click()
    grow(193)
    scrollTo(1300)
    press().click()
    scrollTo(1600)
    expect(inFlow()).toBe(false)
    scrollTo(1658)
    expect(inFlow()).toBe(true)
  })

  it('a new view is placed as a fresh load is', () => {
    oneButton()
    press().click()
    grow(193)
    expect(inFlow()).toBe(false)
    plain(377, 201)
    expect(inFlow()).toBe(true)
  })

  it('a press in a bar that sits in the flow does not pin it', () => {
    plain(357, 201)
    start(193)
    expect(inFlow()).toBe(true)
    press().click()
    grow(200)
    expect(inFlow()).toBe(true)
  })

  it('a new kind (a session found) after the press is placed at the half, at once', async () => {
    plain(400)
    dock().setAttribute('data-rests', '')
    start(240)
    press().click()
    expect(inFlow()).toBe(false)
    dock().removeAttribute('data-rests')
    await settle()
    expect(inFlow()).toBe(true)
  })

  it('read on while a press is under way: placed when it ends', async () => {
    oneButton()
    press().click()
    const tip = dock().querySelector('.qt-tip')!
    tip.setAttribute('data-phase', 'sending')
    await settle()
    grow(193)
    scrollTo(1400)
    expect(inFlow()).toBe(false)
    tip.setAttribute('data-phase', 'idle')
    await settle()
    expect(inFlow()).toBe(true)
  })

  it('a keyboard reader’s focus in the bar holds it, however tall it grows, until focus leaves', async () => {
    oneButton()
    lastInput('keyboard')
    press().focus()
    grow(300)
    expect(inFlow()).toBe(false)
    // Focus moves inside the bar, and the page scrolls: still held.
    dock().querySelector<HTMLElement>('input')!.focus()
    press().focus()
    scrollTo(2000)
    await settle()
    await settle()
    expect(inFlow()).toBe(false)
    focusOut()
    await settle()
    await settle()
    expect(inFlow()).toBe(true)
  })

  it('a new view decides through the keyboard hold too', () => {
    oneButton()
    lastInput('keyboard')
    press().focus()
    grow(193)
    expect(inFlow()).toBe(false)
    plain(377, 201)
    expect(inFlow()).toBe(true)
  })
})

describe('a field with the keyboard up holds the decision until the blur', () => {
  it('a dock that grows while a field has focus moves only at the blur, once, from the sizes then', async () => {
    vi.useFakeTimers()
    plain(400)
    start(120)
    dock().querySelector('input')!.focus()
    // An iOS keyboard: no box changes but the dock's own.
    grow(300)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    expect(inFlow()).toBe(false)
    const reads = heightReads
    dock().querySelector('button')!.focus()
    await vi.advanceTimersByTimeAsync(0)
    // 300 is more than half of 400: one decision, with no box changed.
    expect(heightReads - reads).toBe(1)
    expect(inFlow()).toBe(true)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    expect(heightReads - reads).toBe(1)
    expect(inFlow()).toBe(true)
  })

  it('a keyboard that resizes the content (Android): no decision while a field has focus; at the blur, one, against the small viewport before the keyboard', async () => {
    vi.useFakeTimers()
    plain(400)
    start(120)
    dock().querySelector('input')!.focus()
    // `resizes-content`: the small viewport shrinks, and the dock grows.
    plain(180, current.width, 250)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    expect(inFlow()).toBe(false)
    const reads = heightReads
    dock().querySelector('button')!.focus()
    await vi.advanceTimersByTimeAsync(0)
    // The keyboard is still up. The shorter small viewport never counted
    // (a field had focus): 250 of 400 is more than half.
    expect(heightReads - reads).toBe(1)
    expect(inFlow()).toBe(true)
    // The keyboard goes down: the same view as before it, the same place.
    plain(400)
    vi.advanceTimersByTime(SETTLED_AFTER_MS)
    expect(inFlow()).toBe(true)
  })

  it('a rotation with the keyboard up (Android) decides at the blur, in the flow while the keyboard is up, then pinned as a fresh load is', async () => {
    vi.useFakeTimers()
    plain(800, 400, 100)
    start(100)
    dock().querySelector('input')!.focus()
    // The keyboard comes up upright, then the phone turns on its side with
    // it still up: a new width, a small viewport of 150, the dock in rows.
    plain(450)
    plain(150, 800, 120)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    // A field has focus: nothing is decided, not even for the new width.
    expect(inFlow()).toBe(false)
    dock().querySelector('button')!.focus()
    await vi.advanceTimersByTimeAsync(0)
    // At the blur, from the sizes then: 120 of 150, in the flow while the
    // keyboard is on its way down.
    expect(inFlow()).toBe(true)
    // Down: a larger small viewport is a new view at once. 120 of 360 is
    // pinned, as a fresh load on its side is.
    plain(360)
    expect(inFlow()).toBe(false)
    vi.advanceTimersByTime(SETTLED_AFTER_MS * 3)
    expect(inFlow()).toBe(false)
  })
})

/** A bar that rests (a newcomer's tip bar): one row of `rest` px at rest,
 * `open` px open, and its first rows (to the end of the tip button's row)
 * `head` px from its top. Returns each height read, with whether the dock
 * was open, capped and pinned for it. */
/** The tip button's row, 52 px, ending `head` px from the dock's top (or
 * where `at` says, read each time). */
function buttonRow(head: number, at = () => head) {
  const row = document.createElement('div')
  row.className = 'qt-read__dock-row'
  dock().append(row)
  Object.defineProperties(row, {
    offsetParent: { configurable: true, get: () => dock() },
    offsetTop: { configurable: true, get: () => at() - 52 },
    offsetHeight: { configurable: true, get: () => 52 },
  })
}

function startResting(
  open: number,
  head: number,
  rest = 56,
  at?: () => number
) {
  dock().setAttribute('data-rests', '')
  buttonRow(head, at)
  const reads: string[] = []
  Object.defineProperty(dock(), 'offsetHeight', {
    configurable: true,
    get: () => {
      const measured = dock().hasAttribute('data-measure')
      reads.push(
        [
          measured ? 'open' : 'now',
          dock().hasAttribute('data-capped') ? 'capped' : 'whole',
          inFlow() ? 'flow' : 'pinned',
        ].join(', ')
      )
      return measured ? open : rest
    },
  })
  stop = measureDock(dock(), () =>
    document.querySelector<HTMLElement>('.qt-dock__origin')
  )
  frames()
  return reads
}

/** Where the dock sits: in the flow, pinned whole, or pinned with its cap. */
const placed = () =>
  inFlow()
    ? 'flow'
    : dock().hasAttribute('data-capped')
      ? `capped ${dock().getAttribute('data-capped')}, ${dock().style.getPropertyValue('--qt-dock-cap')}`
      : 'pinned'

describe('a bar that rests, too tall open: pinned with its height capped while its first rows fit', () => {
  afterEach(() => {
    document.documentElement.style.fontSize = ''
  })

  it('the cap leaves 8rem of the small viewport above the bar, and never less than half of it', () => {
    // Half the view is more than 8rem (16 px text): half.
    expect(restingCap(357, 16)).toBe(178)
    expect(restingCap(377, 16)).toBe(188)
    expect(restingCap(256, 16)).toBe(128)
    // Under 256 px 8rem is more: 8rem.
    expect(restingCap(240, 16)).toBe(112)
    expect(restingCap(146, 16)).toBe(18)
    // Larger text: 8rem of it.
    expect(restingCap(357, 24)).toBe(165)
  })

  for (const [small, open, head, rem, rests, expected] of [
    // Page Zoom 200% upright (201 by 357 and 377): the open bar is past two
    // thirds; its first rows fit under the cap, at it, and one px past it.
    [357, 279, 110, 16, true, 'capped 178, 178px'],
    [357, 279, 178, 16, true, 'capped 178, 178px'],
    [357, 279, 179, 16, true, 'flow'],
    [377, 279, 110, 16, true, 'capped 188, 188px'],
    [377, 279, 189, 16, true, 'flow'],
    // Page Zoom 200% on its side (406 by 146): no room even for the rows.
    [146, 120, 110, 16, true, 'flow'],
    // Past two thirds, by a pixel and short of it: capped, then whole.
    [400, 268, 110, 16, true, 'capped 200, 200px'],
    [400, 266, 110, 16, true, 'pinned'],
    // Between half and two thirds, 8rem above the open bar or not.
    [300, 172, 110, 16, true, 'pinned'],
    [300, 173, 150, 16, true, 'capped 150, 150px'],
    [300, 173, 151, 16, true, 'flow'],
    // Under 256 px the cap is 8rem from the top, at and past the rows.
    [240, 200, 112, 16, true, 'capped 112, 112px'],
    [240, 200, 113, 16, true, 'flow'],
    // Larger text: its 8rem.
    [357, 279, 165, 24, true, 'capped 165, 165px'],
    [357, 279, 166, 24, true, 'flow'],
    // A bar that does not rest (a signed-in reader's) keeps the half, with
    // no cap, though its first rows would fit under one: in the flow past
    // it.
    [357, 279, 110, 16, false, 'flow'],
    [300, 290, 60, 16, false, 'flow'],
    [357, 170, 110, 16, false, 'pinned'],
  ] as const)
    it(`${open} px open, its first rows ${head}, in ${small} at ${rem} px text${rests ? '' : ', not a bar that rests'}: ${expected}`, () => {
      document.documentElement.style.fontSize = `${rem}px`
      plain(small)
      if (rests) startResting(open, head)
      else {
        buttonRow(head)
        dockPinned = dockInFlow = open
        start(open)
      }
      expect(placed()).toBe(expected)
    })

  /** The bar's first row, from `top` to `bottom` px. */
  const firstRow = (top: number, bottom: number) => {
    const row = document.createElement('div')
    row.className = 'qt-read__top'
    dock().prepend(row)
    Object.defineProperties(row, {
      offsetParent: { configurable: true, get: () => dock() },
      offsetTop: { configurable: true, get: () => top },
      offsetHeight: { configurable: true, get: () => bottom - top },
    })
  }

  it('a short, wide view (667 by 200): the button beside the first row, the bar stays in the flow, as before', () => {
    plain(200, 667)
    // The button's row (8 to 60 px) starts beside the first row (8 to
    // 52): 60 px is under the cap of 72, and the bar is in the flow all
    // the same.
    firstRow(8, 52)
    startResting(160, 60)
    expect(placed()).toBe('flow')
  })

  it('the same bar in rows, its button under its first row, is capped while the rows fit', () => {
    plain(200, 667)
    firstRow(8, 16)
    startResting(160, 70)
    expect(placed()).toBe('capped 72, 72px')
  })

  it('a bar with no row for its button is placed by its whole height, as before', () => {
    plain(357)
    dock().setAttribute('data-rests', '')
    start(279)
    expect(placed()).toBe('flow')
  })

  it('the height is read open, whole and pinned, every time; the cap and the place scrolled to stay', () => {
    plain(357)
    const reads = startResting(279, 110)
    expect(placed()).toBe('capped 178, 178px')
    dock().scrollTop = 40
    // A new view decides again: still read whole, and the cap is kept.
    plain(377)
    expect(placed()).toBe('capped 188, 188px')
    expect([...new Set(reads)]).toEqual(['open, whole, pinned'])
    expect(dock().hasAttribute('data-measure')).toBe(false)
    expect(dock().scrollTop).toBe(40)
    // A view where it pins whole drops the cap; one too short (on its
    // side) puts it in the flow with none.
    plain(500)
    expect(placed()).toBe('pinned')
    plain(146, 406)
    expect(placed()).toBe('flow')
    plain(357, 201)
    expect(placed()).toBe('capped 178, 178px')
  })

  it('a stop takes the cap away', () => {
    plain(357)
    startResting(279, 110)
    expect(placed()).toBe('capped 178, 178px')
    stop?.()
    stop = null
    expect(placed()).toBe('pinned')
  })

  /** The first rows' end as the bar draws them: `drawn` there, the
   * measured `head` whole. */
  const drawnAt = (head: number, drawn: { at: number }) => () =>
    dock().hasAttribute('data-measure') ? head : drawn.at

  /** The dock's top on the screen: 179 pinned, 5000 in the flow; and the
   * page's moves. */
  const onScreen = () => {
    Object.defineProperty(dock(), 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: inFlow() ? 5000 : 179 }) as DOMRect,
    })
    return vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  }

  it('first rows that fit measured whole but not as the capped bar draws them: in the flow, until an input changes', async () => {
    plain(357, 201)
    const moves = onScreen()
    // A classic scrollbar narrows the capped bar: its rows end at 190.
    const drawn = { at: 190 }
    startResting(279, 110, 56, drawnAt(110, drawn))
    expect(placed()).toBe('flow')
    // Placed so from the start: the page is not moved for it.
    expect(moves).not.toHaveBeenCalled()
    moves.mockRestore()
    // The same inputs: it stays in the flow, however often it is asked.
    show({ width: 201, small: 357, large: 357, zoom: 1 })
    dock().setAttribute('data-open', '')
    await settle()
    frames()
    expect(placed()).toBe('flow')
    // A new view is a new input: capped again, and held as drawn there.
    drawn.at = 150
    plain(377, 201)
    expect(placed()).toBe('capped 188, 188px')
  })

  it("a press's words that make the drawn rows too tall put the capped bar in the flow, once", async () => {
    plain(357, 201)
    const drawn = { at: 110 }
    // 300 px as drawn, whole in the flow.
    startResting(279, 110, 300, drawnAt(110, drawn))
    expect(placed()).toBe('capped 178, 178px')
    // A passkey closed: the words take the capped bar's width and push the
    // button's row to 230.
    const moves = onScreen()
    drawn.at = 230
    const words = document.createElement('p')
    words.className = 'qt-read__who'
    dock().prepend(words)
    words.setAttribute('data-said', '')
    await settle()
    expect(placed()).toBe('flow')
    // The bar the reader saw stays in view with its words: the page moves
    // under it to the bar's place in the flow, its first rows (230 px)
    // ending at the foot of the view (357), so its top is at 127, not 179.
    expect(moves).toHaveBeenCalledWith({ top: 4873, behavior: 'instant' })
    moves.mockRestore()
    // The words go and the bar is placed again from the same inputs: no
    // way back to capped, so no flicker.
    drawn.at = 110
    words.removeAttribute('data-said')
    await settle()
    grow(60)
    expect(placed()).toBe('flow')
  })

  it('a wallet tip’s reason standing in the capped bar holds the drawn check; its idle control does not', async () => {
    plain(357, 201)
    const drawn = { at: 110 }
    startResting(279, 110, 56, drawnAt(110, drawn))
    const wallet = document.createElement('div')
    wallet.className = 'qt-tip qt-read__wallet-tip'
    dock().append(wallet)
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    // Its reason pushes the button's row past the cap: read in the capped
    // bar, which holds.
    drawn.at = 230
    const reason = document.createElement('p')
    reason.className = 'qt-tip__note'
    wallet.append(reason)
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    // The reason goes and the bar's own words push the row past: the idle
    // control holds nothing, so the bar is in the flow.
    reason.remove()
    const words = document.createElement('p')
    words.setAttribute('data-said', '')
    dock().prepend(words)
    await settle()
    expect(placed()).toBe('flow')
  })

  it('a field with the keyboard up holds the drawn check until the blur', async () => {
    plain(357, 201)
    const drawn = { at: 110 }
    startResting(279, 110, 56, drawnAt(110, drawn))
    const field = dock().querySelector('input')!
    field.focus()
    drawn.at = 230
    dock().append(document.createElement('p'))
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    field.blur()
    await settle()
    expect(placed()).toBe('flow')
  })

  it('a press in flight holds the drawn check until its result', async () => {
    plain(357, 201)
    const drawn = { at: 110 }
    startResting(279, 110, 56, drawnAt(110, drawn))
    const tip = dock().querySelector('.qt-tip')!
    tip.setAttribute('data-phase', 'sending')
    await settle()
    drawn.at = 230
    dock().append(document.createElement('p'))
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    tip.setAttribute('data-phase', 'idle')
    await settle()
    expect(placed()).toBe('flow')
  })
})

describe('while the receipt or an end stands over a capped bar, only a new view moves it', () => {
  /** A newcomer's capped bar, 279 px open with its first rows ending at
   * `head()`, in 201 by 357; the reader's own bar (no `data-rests`) is
   * as tall as the open one. */
  const cappedNewcomer = (head = () => 110) => {
    plain(357, 201)
    dock().setAttribute('data-rests', '')
    buttonRow(110, head)
    Object.defineProperty(dock(), 'offsetHeight', {
      configurable: true,
      get: () =>
        dock().hasAttribute('data-measure') ||
        !dock().hasAttribute('data-rests')
          ? 279
          : 56,
    })
    stop = measureDock(dock(), () =>
      document.querySelector<HTMLElement>('.qt-dock__origin')
    )
    frames()
    expect(placed()).toBe('capped 178, 178px')
  }
  /** The receipt, its heading ending 56 px under its top. */
  const receipt = () => {
    const part = document.createElement('section')
    part.className = 'qt-receipt'
    const heading = document.createElement('h2')
    Object.defineProperties(heading, {
      offsetTop: { configurable: true, get: () => 8 },
      offsetHeight: { configurable: true, get: () => 48 },
    })
    part.append(heading)
    dock().append(part)
    return part
  }
  /** The reader reads on: the receipt folds to its row over the bar. With
   * `focused`, focus goes to the row's words (it was in the receipt). */
  const fold = (part: Element, focused = false) => {
    const row = document.createElement('div')
    row.className = 'qt-tipped'
    const words = document.createElement('span')
    words.tabIndex = -1
    row.append(words)
    part.replaceWith(row)
    if (focused) words.focus()
  }
  /** "Use a wallet": the wallet tip's control, idle (no phase). */
  const walletControl = () => {
    const control = document.createElement('div')
    control.className = 'qt-tip qt-read__wallet-tip'
    dock().append(control)
  }
  // The last input is kept by the page, not the test: a pointer again.
  afterEach(() => lastInput('pointer'))

  it('the receipt keeps the bar capped and pinned when the session is found under it, and through its own changes', async () => {
    cappedNewcomer()
    const part = receipt()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    grow(300)
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    // Put away: the reader's own bar, at the half, as for any reader.
    fold(part)
    await settle()
    expect(placed()).toBe('flow')
  })

  it('a new view under the receipt gets its own cap, whatever the first rows under it, while its heading fits', async () => {
    let head = 110
    cappedNewcomer(() => head)
    receipt()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    // The rows under the receipt would not fit a cap of 188.
    head = 200
    plain(377, 201)
    expect(placed()).toBe('capped 188, 188px')
    plain(300, 320)
    expect(placed()).toBe('capped 150, 150px')
    // On its side at 200% (406 by 146): a cap of 18 px, under the heading.
    plain(146, 406)
    expect(placed()).toBe('flow')
    plain(357, 201)
    expect(placed()).toBe('capped 178, 178px')
  })

  it('a money error (not sent) keeps the bar capped when the session is found; placed once it goes', async () => {
    cappedNewcomer()
    const tip = dock().querySelector('.qt-tip')!
    tip.setAttribute('data-phase', 'failed')
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    tip.setAttribute('data-phase', 'idle')
    await settle()
    expect(placed()).toBe('flow')
  })

  it('with nothing standing, the session found places the bar at once', async () => {
    cappedNewcomer()
    dock().removeAttribute('data-rests')
    await settle()
    expect(placed()).toBe('flow')
  })

  it('an idle wallet control is no end: the session found places the bar at once', async () => {
    cappedNewcomer()
    walletControl()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    expect(placed()).toBe('flow')
  })

  it('under the receipt, with an idle wallet control: held, then placed when the receipt folds', async () => {
    cappedNewcomer()
    walletControl()
    lastInput('pointer')
    const part = receipt()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    fold(part)
    await settle()
    expect(placed()).toBe('flow')
  })

  it('the receipt folded by a key, focus on its row: the bar stays capped until focus leaves it', async () => {
    cappedNewcomer()
    const part = receipt()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    lastInput('keyboard')
    fold(part, true)
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    // Focus moves inside the bar: still held.
    dock().querySelector<HTMLElement>('.qt-tip button')!.focus()
    await settle()
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    focusOut()
    await settle()
    await settle()
    expect(placed()).toBe('flow')
  })

  it('the receipt folded with a pointer as the last input, focus on its row: placed at once', async () => {
    cappedNewcomer()
    const part = receipt()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    lastInput('pointer')
    fold(part, true)
    await settle()
    expect(placed()).toBe('flow')
  })

  it('a new view decides through the keyboard hold', async () => {
    cappedNewcomer()
    const part = receipt()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    lastInput('keyboard')
    fold(part, true)
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    plain(377, 201)
    expect(placed()).toBe('flow')
  })

  it('during the keyboard hold the drawn check does nothing, though the rows under the row are past the cap', async () => {
    let head = 110
    cappedNewcomer(() => head)
    const moves = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    const part = receipt()
    await settle()
    dock().removeAttribute('data-rests')
    await settle()
    lastInput('keyboard')
    head = 200
    fold(part, true)
    await settle()
    expect(placed()).toBe('capped 178, 178px')
    expect(moves).not.toHaveBeenCalled()
    moves.mockRestore()
  })
})

describe('a capped bar brings what it says into its own view, never moving the page', () => {
  /** The dock's box and a part's, as the layout would give them. */
  const boxAt = (el: Element, top: number, bottom: number) =>
    Object.defineProperties(el, {
      getBoundingClientRect: {
        configurable: true,
        value: () => ({ top, bottom, height: bottom - top }) as DOMRect,
      },
      getClientRects: {
        configurable: true,
        value: () => [{ top, bottom }],
      },
    })
  const capped = () => {
    plain(357)
    startResting(279, 110)
    expect(placed()).toBe('capped 178, 178px')
    dock().style.paddingTop = '8px'
    boxAt(dock(), 179, 357)
  }
  const say = (className: string, top: number, bottom: number) => {
    const part = document.createElement('p')
    part.className = className
    boxAt(part, top, bottom)
    dock().append(part)
    return part
  }

  it('a reason that comes over the bar while the reader is at its foot is scrolled into view, from its top', async () => {
    capped()
    dock().scrollTop = 85
    say('qt-tip__note', 150, 190)
    await settle()
    // 37 px above the bar's view (its top, less its padding).
    expect(dock().scrollTop).toBe(48)
  })

  it("a press under way under the bar's view is scrolled up into it, no further than its top allows", async () => {
    capped()
    dock().scrollTop = 0
    const tip = dock().querySelector<HTMLElement>('.qt-tip')!
    boxAt(tip, 340, 380)
    tip.setAttribute('data-phase', 'sending')
    await settle()
    expect(dock().scrollTop).toBe(23)
  })

  it("words taller than the bar's view are scrolled up to their top, not their foot", async () => {
    capped()
    dock().scrollTop = 0
    // 200 px of words under a view of 170 (357 less 179 and its padding).
    say('qt-tip__note', 250, 450)
    await settle()
    // Its top comes to the view's top (250 - 187); its foot stays under.
    expect(dock().scrollTop).toBe(63)
  })

  it('what is in view already, or was said before, moves nothing', async () => {
    capped()
    dock().scrollTop = 30
    say('qt-tip__note', 200, 240)
    await settle()
    expect(dock().scrollTop).toBe(30)
    const said = dock().querySelector('.qt-tip__note')!
    boxAt(said, 100, 140)
    said.setAttribute('class', 'qt-tip__note')
    await settle()
    expect(dock().scrollTop).toBe(30)
  })

  it('opened, the bar shows its first rows', async () => {
    capped()
    dock().scrollTop = 60
    dock().setAttribute('data-open', '')
    await settle()
    expect(dock().scrollTop).toBe(0)
  })

  it('a receipt over a bar the reader has scrolled shows from the bar’s top', async () => {
    capped()
    // During a first tip the bar keeps its height, so it can be scrolled.
    dock().scrollTop = 30
    const receipt = document.createElement('div')
    receipt.className = 'qt-receipt'
    dock().append(receipt)
    await settle()
    expect(dock().scrollTop).toBe(0)
  })

  it('a bar with no cap is never scrolled', async () => {
    plain(500)
    startResting(279, 110)
    expect(placed()).toBe('pinned')
    boxAt(dock(), 221, 500)
    dock().scrollTop = 85
    say('qt-tip__note', 150, 190)
    dock().setAttribute('data-open', '')
    await settle()
    expect(dock().scrollTop).toBe(85)
  })

  it("the toasts sit on the capped bar's own top, whatever it holds scrolled out above it", async () => {
    capped()
    dock().scrollTop = 100
    // Its first row, scrolled out of view above the bar's top.
    boxAt(dock().firstElementChild!, 79, 130)
    window.dispatchEvent(new Event('scroll'))
    await new Promise((done) => requestAnimationFrame(done))
    await new Promise((done) => requestAnimationFrame(done))
    await new Promise((done) => requestAnimationFrame(done))
    expect(document.documentElement.style.getPropertyValue('--qt-dock-h')).toBe(
      '178px'
    )
  })
})

describe('a note never takes the pinned bar over half of the screen', () => {
  /** What is drawn: a row with no box when `shown` says no. */
  const drawn = (el: Element, shown: () => boolean, height = () => 0) =>
    Object.defineProperties(el, {
      getClientRects: {
        configurable: true,
        value: () => (shown() ? [{ top: 0, bottom: height() }] : []),
      },
      offsetHeight: {
        configurable: true,
        get: () => (shown() ? height() : 0),
      },
    })
  const tight = () => dock().hasAttribute('data-tight')
  const tip = () => dock().querySelector<HTMLElement>('.qt-tip button')!

  /** A bar in a small viewport of 568 (half is 284): `bar` px without its
   * note, and with it `bar` and the note, or `alone` where the note has the
   * bar to itself. The usual rows are not drawn then. */
  const heights = { bar: 200, note: 0, alone: 0 }
  const startBar = (bar: number) => {
    plain(568, 320)
    Object.assign(heights, { bar, note: 0, alone: 0 })
    drawn(tip(), () => !tight())
    drawn(dock(), () => true)
    Object.defineProperty(dock(), 'offsetHeight', {
      configurable: true,
      get: () => (tight() ? heights.alone : heights.bar + heights.note),
    })
    stop = measureDock(dock(), () =>
      document.querySelector<HTMLElement>('.qt-dock__origin')
    )
    frames()
  }
  /** The bar's box changed: its observer is called. */
  const changed = () => {
    dockPinned = dockInFlow = dockPinned + 1
    frames()
  }
  /** An earlier tip's end over the bar, with its way on. */
  const end = (note: number, alone: number) => {
    const row = document.createElement('p')
    row.className = 'qt-read__off'
    drawn(
      row,
      () => true,
      () => heights.note
    )
    dock().append(row)
    const on = document.createElement('button')
    on.className = 'qt-read__keep-on'
    drawn(on, tight)
    dock().append(on)
    Object.assign(heights, { note, alone })
    changed()
    return { row, on }
  }
  const gone = (parts: { row: Element; on: Element }) => {
    parts.row.remove()
    parts.on.remove()
    heights.note = 0
    changed()
  }

  it('past half: the note has the bar to itself, pinned; the usual bar is back when it goes', () => {
    startBar(200)
    expect([tight(), placed()]).toEqual([false, 'pinned'])
    const parts = end(120, 260)
    expect([tight(), placed()]).toEqual([true, 'pinned'])
    gone(parts)
    expect([tight(), placed()]).toEqual([false, 'pinned'])
  })

  it('at half, to the pixel: the usual bar; one more: the note alone', () => {
    startBar(200)
    end(84, 180)
    expect([tight(), placed()]).toEqual([false, 'pinned'])
    heights.note = 85
    changed()
    expect([tight(), placed()]).toEqual([true, 'pinned'])
  })

  it('on load, with the note there already: the same', () => {
    plain(568, 320)
    startBar(200)
    stop!()
    expect(tight()).toBe(false)
    const row = document.createElement('p')
    row.className = 'qt-read__off'
    drawn(
      row,
      () => true,
      () => heights.note
    )
    dock().append(row)
    Object.assign(heights, { note: 120, alone: 260 })
    stop = measureDock(dock(), () =>
      document.querySelector<HTMLElement>('.qt-dock__origin')
    )
    frames()
    expect([tight(), placed()]).toEqual([true, 'pinned'])
  })

  it('a bar that stands in the page without the note keeps its place and its usual form', () => {
    startBar(300)
    expect(placed()).toBe('flow')
    end(120, 260)
    expect([tight(), placed()]).toEqual([false, 'flow'])
  })

  it('past half even alone: pinned at half, scrolled inside, until it goes', () => {
    startBar(200)
    const parts = end(300, 320)
    expect([tight(), placed()]).toEqual([true, 'capped 284, 284px'])
    gone(parts)
    expect([tight(), placed()]).toEqual([false, 'pinned'])
  })

  it('a larger view has room for both: the usual bar', () => {
    startBar(200)
    end(120, 260)
    plain(700, 320)
    expect([tight(), placed()]).toEqual([false, 'pinned'])
  })

  it('from a press to its result the bar keeps its form', () => {
    startBar(200)
    const parts = end(120, 260)
    const press = dock().querySelector('.qt-tip')!
    press.setAttribute('data-phase', 'sending')
    heights.note = 10
    changed()
    expect(tight()).toBe(true)
    press.setAttribute('data-phase', 'idle')
    changed()
    expect(tight()).toBe(false)
    gone(parts)
  })

  it('focus on a row the note took goes to the note, to be read; its way on is the next stop', () => {
    startBar(200)
    tip().focus()
    const { row, on } = end(120, 260)
    expect(document.activeElement).toBe(row)
    expect(row.tabIndex).toBe(-1)
    expect(row.nextElementSibling).toBe(on)
  })

  it('focus in the article, or on a control that stays, is left alone', () => {
    startBar(200)
    focusOut()
    const reading = document.activeElement
    const parts = end(120, 260)
    expect(document.activeElement).toBe(reading)
    parts.on.focus()
    changed()
    expect(document.activeElement).toBe(parts.on)
  })

  it('the way back to the usual bar goes with the page', () => {
    startBar(200)
    end(120, 260)
    stop!()
    stop = null
    expect(tight()).toBe(false)
  })
})
