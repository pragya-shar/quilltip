// @vitest-environment happy-dom
/**
 * The lines a reader kept, over the real paging hook of Convex and a server
 * played here. The server leaves out a line whose article no longer opens, so
 * a page can be empty with older lines behind it.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { KeptView } from '@/components/shelf/types'

vi.mock('@/lib/convex/useQueryState', () => ({ useVisibleQuery: () => null }))
vi.mock('@/lib/auth/privateView', () => ({
  useVisibleAuth: () => ({ isLoading: false, isAuthenticated: true }),
}))

const { liveShelf } = await import('@/hooks/shelf/useLiveShelf')

type Opts = { numItems: number; cursor: string | null }
/** Each stored line, newest first: its text, or null where the article no longer opens. */
let stored: (string | null)[] = []
/** What was asked, in order, and the answers that are held back. */
let asked: [from: number, lines: number][] = []
let held = false
let heard = new Set<() => void>()
/** An answer is drawn up once and kept, as the client keeps it. */
let answers = new Map<string, unknown>()

const client = {
  watchQuery: (
    _query: unknown,
    { paginationOpts }: { paginationOpts: Opts }
  ) => {
    const from = Number(paginationOpts.cursor ?? 0)
    const to = from + paginationOpts.numItems
    const key = `${from}:${to}`
    return {
      localQueryResult: () => {
        if (held && !answers.has(key)) return undefined
        if (!answers.has(key))
          answers.set(key, {
            page: stored
              .slice(from, to)
              .flatMap((text, at) =>
                text === null ? [] : [{ id: `line-${from + at}`, text }]
              ),
            isDone: to >= stored.length,
            continueCursor: String(to),
          })
        return answers.get(key)
      },
      onUpdate: (tell: () => void) => {
        asked.push([from, paginationOpts.numItems])
        heard.add(tell)
        return () => heard.delete(tell)
      },
      journal: () => undefined,
    }
  },
} as unknown as ConvexReactClient

/** What the Shelf was given, each time it was drawn. */
let drawn: KeptView[] = []
function Shelf({ signedIn }: { signedIn: boolean }) {
  drawn.push(liveShelf.useKept(signedIn))
  return null
}

let root: Root
const open = (signedIn = true) =>
  act(async () => {
    root.render(
      createElement(
        ConvexProvider,
        { client },
        createElement(Shelf, { signedIn })
      )
    )
  })
const answer = () =>
  act(async () => {
    held = false
    for (const tell of [...heard]) tell()
  })
const now = () => drawn.at(-1)!
const texts = () => {
  const view = now()
  return view.status === 'ready' ? view.items.map((line) => line.text) : null
}
/** Whether the Shelf was ever told that nothing is kept. */
const saidEmpty = () =>
  drawn.some((view) => view.status === 'ready' && view.items.length === 0)
const gone = (lines: number) => Array<null>(lines).fill(null)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  stored = []
  asked = []
  held = false
  heard = new Set()
  answers = new Map()
  drawn = []
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

test('a first page with a line is shown, and more is asked only by the reader', async () => {
  stored = ['Newest.', ...gone(19), 'Older.']
  await open()
  expect(texts()).toEqual(['Newest.'])
  expect(now()).toMatchObject({ canLoadMore: true, loadingMore: false })
  expect(asked).toEqual([[0, 20]])
})

test('a first page with no line is asked on from, and the older line is shown', async () => {
  stored = [...gone(20), 'Older.']
  await open()
  expect(texts()).toEqual(['Older.'])
  expect(now()).toMatchObject({ canLoadMore: false })
  expect(asked).toEqual([
    [0, 20],
    [20, 50],
  ])
  expect(saidEmpty()).toBe(false)
})

test('two pages with no line are both passed, each asked once', async () => {
  stored = [...gone(75), 'Oldest.', ...gone(60)]
  await open()
  expect(texts()).toEqual(['Oldest.'])
  expect(now()).toMatchObject({ canLoadMore: true })
  expect(asked).toEqual([
    [0, 20],
    [20, 50],
    [70, 50],
  ])
  expect(saidEmpty()).toBe(false)
})

test('the Shelf still loads while the next page is on its way', async () => {
  stored = [...gone(20), 'Older.']
  await open()
  drawn = []
  await act(async () => root.unmount())
  root = createRoot(document.createElement('div'))
  // The first page is known here; the next one is held.
  const first = answers.get('0:20')
  answers = new Map([['0:20', first]])
  held = true
  await open()
  expect(now()).toEqual({ status: 'loading' })
  await answer()
  expect(texts()).toEqual(['Older.'])
  expect(saidEmpty()).toBe(false)
})

test('when no kept line opens any more the Shelf is empty, and nothing more is asked', async () => {
  stored = gone(25)
  await open()
  expect(now()).toMatchObject({
    status: 'ready',
    items: [],
    canLoadMore: false,
  })
  expect(asked).toEqual([
    [0, 20],
    [20, 50],
  ])
})

test('when the last line shown is taken away, the older ones come', async () => {
  stored = ['Newest.', ...gone(19), 'Older.']
  await open()
  expect(texts()).toEqual(['Newest.'])
  drawn = []
  // The server gives the same page again, now without the line.
  answers.set('0:20', {
    ...(answers.get('0:20') as object),
    page: [],
  })
  await answer()
  expect(texts()).toEqual(['Older.'])
  expect(asked).toEqual([
    [0, 20],
    [20, 50],
  ])
  expect(saidEmpty()).toBe(false)
})

test('a reader with no kept line, and one who is signed out, have an empty Shelf at once', async () => {
  await open()
  expect(now()).toMatchObject({ status: 'ready', items: [] })
  expect(asked).toEqual([[0, 20]])
  asked = []
  await open(false)
  expect(now()).toMatchObject({
    status: 'ready',
    items: [],
    canLoadMore: false,
  })
  expect(asked).toEqual([])
})
