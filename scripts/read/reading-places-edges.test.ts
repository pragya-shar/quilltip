// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  readShelfPlaces,
  removePlace,
  restorePlace,
} from '@/components/shelf/places'
import {
  readPlaces,
  resumePlaces,
  savePlace,
  clearReadingPlaces,
  READING_PLACE_KEY,
  LEGACY_PROGRESS_KEY,
  cookieIds,
  OPENED_COOKIE,
  FINISHED_COOKIE,
  markOpened,
} from '@/hooks/read/readingPlace'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'
// What the two lists hold at their edges: old browsers, a full store, Undo late,
// storage that cannot be read.
let clock = 1
const keep = (id: string, percent = 0.5) =>
  savePlace({
    articleId: id,
    href: `/kim/${id}`,
    title: id,
    sentence: 'x '.repeat(90),
    percent,
    updatedAt: clock++,
    finished: percent >= 0.98,
  })
const older = (id: string) =>
  saveReadingProgress({ id, ratio: 0.5, offset: 0.4 })
const all = () =>
  new Set([
    ...readPlaces().map((p) => p.articleId),
    ...readReadingProgress().map((p) => p.id),
  ])
beforeEach(() => {
  localStorage.clear()
  clearReadingPlaces()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
it('two old lists of 20 become one of 20 at the next Shelf or article', () => {
  for (let i = 0; i < 20; i++) keep('new' + i)
  localStorage.setItem(
    LEGACY_PROGRESS_KEY,
    JSON.stringify(
      Array.from({ length: 20 }, (_, i) => ({
        id: 'old' + i,
        ratio: 0.5,
        offset: 0.4,
      }))
    )
  )
  expect(all().size).toBe(40)
  readShelfPlaces()
  expect(all().size).toBe(20)
})
it('an older list alone never makes more than 20', () => {
  localStorage.removeItem(READING_PLACE_KEY)
  for (let i = 0; i < 20; i++) older('old' + i)
  resumePlaces()
  expect(all().size).toBe(20)
  keep('first')
  older('first')
  expect(all().size).toBeLessThanOrEqual(20)
  expect([...all()]).toEqual(['first'])
})
it('a full store: the new place is not there, and leaves no other trace', () => {
  keep('a')
  older('a')
  const real = localStorage
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => real.getItem(k),
    removeItem: (k: string) => real.removeItem(k),
    setItem: (k: string, v: string) => {
      if (v.length > (real.getItem(k)?.length ?? 0)) throw new Error('quota')
      real.setItem(k, v)
    },
  })
  keep('b')
  expect([...all()]).toEqual(['a'])
  expect(removePlace('a')).not.toBeNull()
  expect(all().size).toBe(0)
})
it('Undo after 20 newer places brings nothing back in either list', () => {
  keep('a')
  older('a')
  const removed = removePlace('a')!
  for (let i = 0; i < 20; i++) keep('n' + i)
  restorePlace(removed)
  expect(all().size).toBe(20)
  expect(all().has('a')).toBe(false)
})
it('a removal leaves both cookies; a clear empties both; the text is at most 80 characters', () => {
  markOpened('a')
  keep('a', 1)
  keep('b')
  markOpened('b')
  expect(readPlaces().every((p) => p.sentence.length <= 80)).toBe(true)
  removePlace('b')
  expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual(['b', 'a'])
  expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual(['a'])
  clearReadingPlaces()
  expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
  expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
})

/** Mounts the hook over a tall text at its top. */
async function open(
  options: Partial<Parameters<typeof useReadingPosition>[1]>
) {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  let y = 0
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y })
  window.scrollTo = ((to: ScrollToOptions) => {
    y = to.top!
  }) as typeof window.scrollTo
  const body = document.createElement('div')
  body.getBoundingClientRect = () =>
    ({ top: -y, bottom: 4000 - y, height: 4000 }) as DOMRect
  const root = createRoot(document.createElement('div'))
  function View() {
    useReadingPosition('a', { body: () => body, onSave: () => {}, ...options })
    return null
  }
  await act(async () => root.render(createElement(View)))
  await act(async () => new Promise((done) => setTimeout(done, 80)))
  return {
    at: () => y,
    to: (next: number) => {
      y = next
      window.dispatchEvent(new Event('scroll'))
    },
    end: () => act(async () => root.unmount()),
  }
}
it('with storage that cannot be read, Back still returns to this tab’s own place', async () => {
  vi.stubGlobal('localStorage', {
    getItem() {
      throw new Error('blocked')
    },
    setItem() {
      throw new Error('blocked')
    },
    removeItem() {
      throw new Error('blocked')
    },
  })
  const page = await open({ visited: () => ({ ratio: 0.5, offset: 0.45 }) })
  expect(page.at()).toBeGreaterThan(400)
  await page.end()
})
it('a clear in another tab: the page tells its view nothing more of a scroll from before it', async () => {
  const told: boolean[] = []
  const page = await open({
    onScrolled: (_top, still) => void told.push(still),
  })
  window.dispatchEvent(new Event('wheel'))
  page.to(1500)
  const before = told.length
  clearReadingPlaces()
  await act(async () => new Promise((done) => setTimeout(done, 220)))
  expect(told).toHaveLength(before)
  await page.end()
})
