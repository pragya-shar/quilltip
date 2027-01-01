// @vitest-environment happy-dom
/**
 * Balance's "Tips to you": the newest tip becomes the time Today's tips row
 * compares with once at least 99% of the first line of its row is in view,
 * not when the list only loaded.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { activityLists } from '../../components/pocket/activityModel'
import { ActivitySection } from '../../components/pocket/ActivitySection'
import {
  readRowsMemory,
  writeRowsMemory,
} from '../../components/today/rowsMemory'
import { thanksSeenAt } from '../../components/today/thanksSeen'
import { tipsSeenAt } from '../../components/today/tipsSeen'
import { fakePayments } from '../../lib/payments/fake'
import { paymentsStore } from '../../lib/payments/store'
import { NO_THANKS } from '../../lib/payments/thanks'
import type { ActivityView } from '../../lib/payments/types'

vi.mock('convex/react', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const views = fakePayments('ready')
const tips = (...at: number[]): ActivityView => ({
  ...views.writerActivity,
  items: at.map((time) => ({
    ...views.writerActivity.items[0]!,
    id: `tip${time}`,
    at: time,
  })),
})
const LOADING: ActivityView = {
  ...views.readerActivity,
  status: 'loading',
  items: [],
}

/** The lines the page watches, and how much of each is in view. A browser
 * tells of each at once, whatever the threshold, then past the threshold. */
const watched = new Map<Element, (entries: object[]) => void>()
const thresholds: unknown[] = []
class Watcher {
  constructor(
    private told: (entries: object[]) => void,
    options: { threshold: number }
  ) {
    thresholds.push(options.threshold)
  }
  observe = (line: Element) => void watched.set(line, this.told)
  disconnect = () => {
    for (const [line, told] of watched)
      if (told === this.told) watched.delete(line)
  }
}
const inView = (intersectionRatio = 1) =>
  act(() => {
    for (const told of [...watched.values()])
      told([{ isIntersecting: intersectionRatio > 0, intersectionRatio }])
  })

let root: Root
const show = (
  reader: ActivityView,
  writer: ActivityView,
  thanked: Record<string, number | null | undefined> = {}
) =>
  act(() =>
    root.render(
      h(ActivitySection, {
        activity: activityLists(reader, writer),
        balance: views.balance,
        thanks: {
          reader: {
            of: (id) =>
              id in thanked
                ? {
                    thanked: true,
                    writerName: 'Wen Hsu',
                    thankedAt: thanked[id],
                  }
                : null,
            settled: true,
          },
          writer: NO_THANKS,
        },
        headingLevel: 2,
      })
    )
  )
const NONE: ActivityView = { ...views.writerActivity, items: [] }
/** Tips the person sent: newest first, by their own time. */
const sent = (...at: number[]): ActivityView => ({
  ...views.readerActivity,
  items: at.map((time) => ({
    ...views.readerActivity.items[0]!,
    id: `sent${time}`,
    at: time,
  })),
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', Watcher)
  localStorage.clear()
  watched.clear()
  paymentsStore.set({ auth: 'signed-in', session: 'writer1|s1' })
  writeRowsMemory(localStorage, {
    account: 'writer1',
    draft: true,
    latest: null,
    tips: true,
    thanks: false,
    followed: null,
  })
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

test('nothing is seen while the other list holds the section back', () => {
  show(LOADING, tips(900, 700))
  inView()
  expect(tipsSeenAt('writer1')).toBeNull()
  expect(readRowsMemory(localStorage).tips).toBe(true)
  show(views.readerActivity, tips(900, 700))
  expect(tipsSeenAt('writer1')).toBeNull()
  inView(0)
  expect(tipsSeenAt('writer1')).toBeNull()
  inView()
  expect(tipsSeenAt('writer1')).toBe(900)
  expect(tipsSeenAt('writer2')).toBeNull()
  // The next visit to Today holds no space for the tips row; the draft stays.
  expect(readRowsMemory(localStorage)).toEqual({
    account: 'writer1',
    draft: true,
    followed: null,
    latest: null,
    tips: false,
    thanks: false,
  })
})

test('at least 99% of the first line counts, also in the first entry', () => {
  show(views.readerActivity, tips(900, 700))
  // The name's line of the newest row, whatever the row's height.
  expect([...watched.keys()].map((line) => line.className)).toEqual([
    'qt-activity__name',
  ])
  for (const ratio of [0.1, 0.5, 0.98]) {
    inView(ratio)
    expect(tipsSeenAt('writer1')).toBeNull()
  }
  expect(thresholds.at(-1)).toBe(0.99)
  inView(0.99)
  expect(tipsSeenAt('writer1')).toBe(900)
  expect(watched.size).toBe(0)
})

test('another tip that comes first at the same time is the one watched', () => {
  const line = () => [...watched.keys()]
  const [tip] = tips(900).items
  show(views.readerActivity, tips(900, 700))
  const [first] = line()
  show(views.readerActivity, {
    ...tips(),
    items: [{ ...tip!, id: 'other' }, tip!],
  })
  expect(line()).toHaveLength(1)
  expect(line()[0]).not.toBe(first)
  expect(line()[0]!.closest('li')!.previousElementSibling).toBeNull()
  expect(tipsSeenAt('writer1')).toBeNull()
  inView()
  expect(tipsSeenAt('writer1')).toBe(900)
})

test('a tip that arrives while Balance shows is seen once it is in view', () => {
  show(views.readerActivity, tips(700))
  inView()
  expect(tipsSeenAt('writer1')).toBe(700)
  show(views.readerActivity, tips(900, 700))
  inView()
  expect(tipsSeenAt('writer1')).toBe(900)
})

test('the tips a reader sent mark nothing', () => {
  show(views.readerActivity, { ...tips(), items: [] })
  inView()
  expect(tipsSeenAt('writer1')).toBeNull()
})

test('a writer’s thanks is seen once its own line is in view, by the time it was said', () => {
  writeRowsMemory(localStorage, {
    ...readRowsMemory(localStorage),
    thanks: { at: 2_000, tip: 'sent700' },
  })
  // The older tip was thanked last: its row is the one that says it.
  show(sent(900, 700, 500), NONE, { sent900: 1_000, sent700: 2_000 })
  const [line] = [...watched.keys()]
  expect(watched.size).toBe(1)
  expect(line!.className).toBe('qt-activity__detail')
  expect(line!.textContent).toBe('Wen thanked you')
  expect(line!.closest('li')).toBe(
    line!.closest('ul')!.querySelectorAll('li')[1]
  )
  inView(0.98)
  expect(thanksSeenAt('writer1')).toBeNull()
  inView()
  expect(thanksSeenAt('writer1')).toBe(2_000)
  // Today keeps no space for it, and the dock's dot is over; tips stay new.
  expect(readRowsMemory(localStorage)).toMatchObject({
    tips: true,
    thanks: false,
  })
})

test('an older thanks in view ends nothing while a later one waits off the list', () => {
  const later = { at: 3_000, tip: 'sent1' }
  writeRowsMemory(localStorage, {
    ...readRowsMemory(localStorage),
    thanks: later,
  })
  show(sent(900, 700, 500), NONE, { sent900: 1_000, sent700: 2_000 })
  inView()
  expect(thanksSeenAt('writer1')).toBe(2_000)
  expect(readRowsMemory(localStorage).thanks).toEqual(later)
})

test('a tip with no thanks, and a server that says no time, end nothing', () => {
  show(sent(900, 700), NONE)
  expect(watched.size).toBe(0)
  show(sent(900, 700), NONE, { sent900: undefined, sent700: null })
  expect(watched.size).toBe(0)
  inView()
  expect(thanksSeenAt('writer1')).toBeNull()
})
