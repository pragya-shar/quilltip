// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The functions behind Shelf's own button.
import { removePlace, restorePlace } from '@/components/shelf/places'
import { readPlaces, savePlace } from '@/hooks/read/readingPlace'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'

const HEIGHT = 4000

let root: Root | null = null
let y = 0
let moves: number[] = []
let clock = 1

const keep = (articleId: string, percent: number) =>
  savePlace({
    articleId,
    href: `/kim/${articleId}`,
    title: articleId,
    sentence: 'She lit the lamp.',
    percent,
    updatedAt: clock++,
    finished: percent >= 0.98,
  })

/** An article read to `percent` on an earlier visit. */
function read(articleId: string, percent: number) {
  saveReadingProgress({ id: articleId, ratio: percent, offset: 0.4 })
  keep(articleId, percent)
}

/** Opens the article at its top, with the view's own save beside the hook. */
async function open(articleId: string) {
  y = 0
  moves = []
  const body = document.createElement('div')
  body.getBoundingClientRect = () =>
    ({ top: -y, bottom: HEIGHT - y, height: HEIGHT }) as DOMRect
  function View() {
    useReadingPosition(articleId, {
      body: () => body,
      onSave: ({ ratio }) => keep(articleId, ratio),
    })
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(View)))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)))
  return moves.length
}

/** The reader turns the wheel, and the page scrolls to `to`. */
function scrollTo(to: number) {
  window.dispatchEvent(new Event('wheel'))
  y = to
  window.dispatchEvent(new Event('scroll'))
}

/** The page goes to the background, which saves what waits. */
const leave = () => window.dispatchEvent(new Event('pagehide'))

async function close() {
  await act(async () => root?.unmount())
  root = null
}

/** Opens and closes it again: how often the page was moved to a place. */
async function visit(articleId: string) {
  const count = await open(articleId)
  await close()
  return count
}

/** Every article this browser remembers a place of, in either store. */
const remembered = () => [
  ...new Set([
    ...readReadingProgress().map((entry) => entry.id),
    ...readPlaces().map((place) => place.articleId),
  ]),
]

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/kim/half')
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y })
  vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
    y = to.top!
    moves.push(Math.round(y))
  }) as typeof window.scrollTo)
})

afterEach(async () => {
  await close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('at most 20 articles have a place in this browser', () => {
  it('returns to a half-read article among 19 finished ones', async () => {
    read('half', 0.5)
    for (let i = 1; i <= 19; i++) read(`end-${i}`, 1)
    expect(remembered()).toHaveLength(20)
    expect(await visit('half')).toBeGreaterThan(0)
  })

  it('forgets a half-read article once 20 newer ones have a place', async () => {
    read('half', 0.5)
    for (let i = 1; i <= 20; i++) read(`end-${i}`, 1)
    expect(readPlaces().map((place) => place.articleId)).not.toContain('half')
    expect(remembered()).toHaveLength(20)
    expect(await visit('half')).toBe(0)
  })

  it('counts half-read and finished articles together', () => {
    for (let i = 1; i <= 20; i++) read(`half-${i}`, 0.5)
    for (let i = 1; i <= 20; i++) read(`end-${i}`, 1)
    expect(remembered()).toHaveLength(20)
  })

  it('saves no place that Shelf cannot show, when the reader has gone on to another page', async () => {
    for (let i = 1; i <= 20; i++) read(`other-${i}`, 0.5)
    await open('half')
    scrollTo(1500)
    history.replaceState(null, '', '/today')
    await close()
    expect(remembered()).toHaveLength(20)
    expect(remembered()).not.toContain('half')
  })
})

describe('a place removed on Shelf', () => {
  it('is gone: the article opens at its top', async () => {
    read('half', 0.5)
    expect(await visit('half')).toBeGreaterThan(0)
    expect(removePlace('half')).not.toBeNull()
    expect(remembered()).toEqual([])
    expect(await visit('half')).toBe(0)
  })

  it('comes back with Undo, and the article returns to it', async () => {
    read('half', 0.5)
    const removed = removePlace('half')!
    restorePlace(removed)
    expect(readPlaces()).toHaveLength(1)
    expect(await visit('half')).toBeGreaterThan(0)
  })

  it('stays gone when a page that was open with it saves late', async () => {
    read('half', 0.5)
    await open('half')
    scrollTo(1800)
    removePlace('half')
    leave()
    expect(remembered()).toEqual([])
  })

  it('stays gone when its place was first saved on that open page', async () => {
    await open('half')
    scrollTo(1500)
    leave()
    expect(remembered()).toEqual(['half'])
    scrollTo(1800)
    removePlace('half')
    leave()
    expect(remembered()).toEqual([])
  })

  it('gets a new place once the reader reads on in that page', async () => {
    read('half', 0.5)
    await open('half')
    removePlace('half')
    leave()
    expect(remembered()).toEqual([])
    scrollTo(1800)
    leave()
    expect(remembered()).toEqual(['half'])
  })
})
