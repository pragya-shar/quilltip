// @vitest-environment happy-dom
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useOpenAt } from '@/components/pocket/openAt'
import { RECEIPT_SHEET } from '@/components/pocket/sheetIds'
import { fakePayments } from '@/lib/payments/fake'
import type { ActivityItem } from '@/lib/pocket/types'
import { TIPS_TO_YOU, YOUR_TIPS } from '@/shell/pocket/tipsToYou'
import { sheetStack } from '@/shell/sheetStack'

// The balance opens at a heading only while that is what the person asked
// for last: not once they have acted, and not after a long wait.

let root: Root
let host: HTMLElement
const scrolled = vi.fn()

function Balance({ settled, tips }: { settled: boolean; tips: boolean }) {
  const own = useRef<HTMLDivElement>(null)
  useOpenAt(settled, own, null)
  return createElement(
    'div',
    { className: 'scroller', style: { overflowY: 'auto' } },
    createElement(
      'div',
      { ref: own },
      tips
        ? createElement('h4', { id: TIPS_TO_YOU, tabIndex: -1 }, 'Tips to you')
        : null
    )
  )
}
const draw = (settled: boolean, tips = true) =>
  act(() => root.render(createElement(Balance, { settled, tips })))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const ask = () =>
  act(
    () => void sheetStack.open('pocket', { at: TIPS_TO_YOU, since: Date.now() })
  )
const atTips = () => document.activeElement?.id === TIPS_TO_YOU

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  HTMLElement.prototype.scrollIntoView = scrolled
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  sheetStack.closeAll()
  vi.advanceTimersByTime(1_000)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  scrolled.mockReset()
  host.remove()
  window.location.hash = ''
})

it('goes there once the figures above it have settled, and once only', () => {
  ask()
  draw(false)
  pass(1_000)
  expect(atTips()).toBe(false)
  draw(true)
  pass(50)
  expect(atTips()).toBe(true)
  expect(scrolled).toHaveBeenCalledTimes(1)
  draw(false)
  draw(true)
  pass(50)
  expect(scrolled).toHaveBeenCalledTimes(1)
})

it.each(['pointerdown', 'touchstart', 'touchmove', 'keydown', 'wheel'])(
  'stays where the person is after a %s',
  (act) => {
    ask()
    draw(false)
    window.dispatchEvent(new Event(act))
    draw(true)
    pass(50)
    expect(atTips()).toBe(false)
    expect(scrolled).not.toHaveBeenCalled()
  }
)

it('stays where it opened when the figures take longer than four seconds', () => {
  ask()
  draw(false)
  pass(4_100)
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
})

it('counts the four seconds from the press, also when Balance came late', () => {
  ask()
  pass(4_100)
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
  expect(scrolled).not.toHaveBeenCalled()
})

it('stays where the person scrolled it, and only its own scroll counts', () => {
  const scroll = (target: EventTarget) =>
    target.dispatchEvent(new Event('scroll'))
  const beside = document.body.appendChild(document.createElement('div'))
  ask()
  draw(false)
  scroll(beside)
  // The page behind it: what scrolls this balance is nearer.
  scroll(document)
  // The sheet's clipped box, which scrolls by itself as the sheet slides in.
  host.style.overflowY = 'hidden'
  scroll(host)
  draw(true)
  pass(50)
  expect(atTips()).toBe(true)
  beside.remove()
  ;(document.activeElement as HTMLElement).blur()
  scrolled.mockReset()
  draw(false)
  ask()
  scroll(host.querySelector('.scroller')!)
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
  expect(scrolled).not.toHaveBeenCalled()
})

/** What a browser tells the balance when something in it gets its height. */
let grow = () => {}
const measured = () =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(changed: () => void) {
        grow = () => act(changed)
      }
      observe() {}
      disconnect() {
        grow = () => {}
      }
    }
  )

it('stays at the heading while what comes late above it pushes it down', () => {
  measured()
  ask()
  draw(true)
  pass(50)
  expect(scrolled).toHaveBeenCalledTimes(1)
  // The browser tells of that scroll a frame later: it is not the person's.
  host.querySelector('.scroller')!.dispatchEvent(new Event('scroll'))
  pass(500)
  grow()
  expect(scrolled).toHaveBeenCalledTimes(2)
  expect(atTips()).toBe(true)
  // Four seconds after the press it moves no more.
  pass(4_000)
  grow()
  expect(scrolled).toHaveBeenCalledTimes(2)
})

/** Scrolled to `to`, which moves the heading by as much; told of `after` ms
 * later. */
function scrollsTo(to: number, after = 0) {
  const scroller = host.querySelector('.scroller')!
  const heading = host.querySelector(`#${TIPS_TO_YOU}`)!
  scroller.scrollTop = to
  heading.getBoundingClientRect = () => new DOMRect(0, -to, 300, 20)
  pass(after)
  scroller.dispatchEvent(new Event('scroll'))
}

it.each(['pointerdown', 'touchmove', 'keydown', 'wheel', 'scroll'])(
  'follows no more once the person did a %s',
  (act) => {
    measured()
    ask()
    draw(true)
    pass(500)
    if (act === 'scroll') scrollsTo(80)
    else host.querySelector('.scroller')!.dispatchEvent(new Event(act))
    grow()
    expect(scrolled).toHaveBeenCalledTimes(1)
  }
)

it('knows its own scroll when a slow browser tells of it late', () => {
  measured()
  scrolled.mockImplementation(() => {
    host.querySelector('.scroller')!.scrollTop = 900
  })
  ask()
  draw(true)
  pass(550)
  const scroller = host.querySelector('.scroller')!
  scroller.dispatchEvent(new Event('scroll'))
  grow()
  expect(scrolled).toHaveBeenCalledTimes(2)
  // Something above grew, and the browser kept the heading in its place.
  scroller.scrollTop = 1_200
  pass(500)
  scroller.dispatchEvent(new Event('scroll'))
  grow()
  expect(scrolled).toHaveBeenCalledTimes(3)
  // The person's own.
  pass(500)
  scrollsTo(300)
  grow()
  expect(scrolled).toHaveBeenCalledTimes(3)
})

it('follows no more once something else has the focus', () => {
  measured()
  ask()
  draw(true)
  pass(500)
  ;(document.activeElement as HTMLElement).blur()
  grow()
  expect(scrolled).toHaveBeenCalledTimes(1)
})

it('never goes to a heading outside its own balance', () => {
  const other = document.body.appendChild(document.createElement('h4'))
  other.id = TIPS_TO_YOU
  other.tabIndex = -1
  window.location.hash = `#${TIPS_TO_YOU}`
  draw(true, false)
  pass(50)
  expect(document.activeElement).not.toBe(other)
  expect(scrolled).not.toHaveBeenCalled()
  other.remove()
})

it('opens as ever with no such list, and when nobody asked', () => {
  ask()
  draw(true, false)
  pass(50)
  expect(scrolled).not.toHaveBeenCalled()
  act(() => sheetStack.closeAll())
  pass(1_000)
  draw(true)
  pass(50)
  expect(scrolled).not.toHaveBeenCalled()
})

it('goes there when asked again while it is open', () => {
  act(() => void sheetStack.open('pocket'))
  draw(true)
  pass(50)
  expect(atTips()).toBe(false)
  window.dispatchEvent(new Event('pointerdown'))
  ask()
  pass(50)
  expect(atTips()).toBe(true)
  expect(sheetStack.get().filter((entry) => entry.open)).toHaveLength(1)
})

it('follows the # of its own page', () => {
  window.location.hash = `#${TIPS_TO_YOU}`
  draw(true)
  pass(50)
  expect(atTips()).toBe(true)
})

// A press for one tip: its receipt opens over the balance where the balance
// does not show its row, once, and never late.
describe('opened for one tip', () => {
  /** The room under the heading, and where the tip's row ends below it. */
  const ROOM = 600
  const wanted = (id: string): ActivityItem => ({
    ...fakePayments('ready').readerActivity.items[0]!,
    id,
  })
  function List({
    tip,
    row,
    heading = true,
  }: {
    tip: ActivityItem | null
    row?: number
    heading?: boolean
  }) {
    const own = useRef<HTMLDivElement>(null)
    useOpenAt(true, own, tip)
    const measured = (box: HTMLElement | null) => {
      if (box) box.getBoundingClientRect = () => new DOMRect(0, 40, 300, row)
    }
    return createElement(
      'div',
      { className: 'scroller', style: { overflowY: 'auto' } },
      createElement(
        'div',
        { ref: own },
        heading
          ? createElement('h4', { id: YOUR_TIPS, tabIndex: -1 }, 'Your tips')
          : null,
        tip && row !== undefined
          ? createElement('li', { 'data-tip': tip.id, ref: measured })
          : null
      )
    )
  }
  const show = (props: Parameters<typeof List>[0]) => {
    act(() => root.render(createElement(List, props)))
    const scroller = host.querySelector('.scroller')!
    Object.defineProperty(scroller, 'clientHeight', { value: ROOM })
    const heading = host.querySelector<HTMLElement>(`#${YOUR_TIPS}`)
    if (heading)
      heading.getBoundingClientRect = () => new DOMRect(0, 40, 300, 20)
    pass(50)
  }
  const press = (tip: string) =>
    act(
      () =>
        void sheetStack.open('pocket', {
          at: YOUR_TIPS,
          since: Date.now(),
          tip,
        })
    )
  const receipts = () =>
    sheetStack
      .get()
      .filter((entry) => entry.id === RECEIPT_SHEET && entry.open)
      .map((entry) => (entry.props as { item: ActivityItem }).item.id)

  it('leaves the receipt closed while the row is whole on the screen', () => {
    press('here')
    show({ tip: wanted('here'), row: ROOM })
    expect(document.activeElement?.id).toBe(YOUR_TIPS)
    expect(receipts()).toEqual([])
  })

  it.each([
    ['ends below the screen', { row: ROOM + 1 }],
    ['is not in the list', {}],
    ['has no list at all', { heading: false }],
  ])('opens the receipt when the row %s', (why, props) => {
    const tip = wanted(why)
    press(tip.id)
    show({ tip, ...props })
    expect(receipts()).toEqual([tip.id])
  })

  it('goes to the heading at once, and opens the receipt when the tip is known', () => {
    const tip = wanted('asked')
    press(tip.id)
    show({ tip: null })
    expect(document.activeElement?.id).toBe(YOUR_TIPS)
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(receipts()).toEqual([])
    pass(3_000)
    show({ tip })
    expect(receipts()).toEqual([tip.id])
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('opens nothing later for a row that was on the screen and moved', () => {
    press('moved')
    show({ tip: wanted('moved'), row: 100 })
    show({ tip: wanted('moved'), row: ROOM + 1 })
    expect(receipts()).toEqual([])
  })

  it.each([
    ['the person acted', () => window.dispatchEvent(new Event('pointerdown'))],
    ['four seconds went by', () => pass(4_100)],
  ])('stays closed when the tip is known only after %s', (why, before) => {
    press(why)
    show({ tip: null })
    before()
    show({ tip: wanted(why) })
    expect(receipts()).toEqual([])
  })

  it('opens once in a visit, also when it was closed at once and the balance is asked again', () => {
    const tip = wanted('once')
    press('once')
    show({ tip })
    expect(receipts()).toEqual(['once'])
    act(() => sheetStack.close(RECEIPT_SHEET))
    show({ tip })
    press('once')
    show({ tip })
    expect(receipts()).toEqual([])
    expect(document.activeElement?.id).toBe(YOUR_TIPS)
  })
})
