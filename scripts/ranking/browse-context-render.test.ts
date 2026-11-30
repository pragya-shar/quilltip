// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSE_CONTEXT } from '../../components/articles/ArticlesBrowseDiscoveryHeader'

// The browse line as the reading room renders it (#939): the component that
// owns the line, with the real reading-room hook, over a stand-in for
// convex/react. The plain listing answers with its browse meta; a title
// search takes the client scan, whose order comes from
// articles:getRankingOrder. A call site that drops the sort or the meta
// loses the line, and these tests fail.

type Answer = (args: Record<string, unknown>) => unknown
let answers: Record<string, Answer> = {}
let search = new URLSearchParams()

/** One stable answer per function and arguments, as a live query gives. */
const memo = new Map<string, unknown>()
function answer(ref: unknown, args: unknown) {
  if (args === 'skip') return undefined
  const name = getFunctionName(ref as never)
  const key = `${name} ${JSON.stringify(args)}`
  if (!memo.has(key)) {
    const reply = answers[name]
    memo.set(key, reply ? reply(args as Record<string, unknown>) : undefined)
  }
  return memo.get(key)
}

vi.mock('convex/react', () => ({
  useQuery: (ref: unknown, args: unknown) => answer(ref, args),
  usePaginatedQuery: (ref: unknown, args: unknown) =>
    args === 'skip'
      ? { results: [], status: 'LoadingFirstPage', loadMore: () => {} }
      : { results: answer(ref, args), status: 'Exhausted', loadMore: () => {} },
  useQueries: (queries: Record<string, { query: unknown; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, q]) => [key, answer(q.query, q.args)])
    ),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/articles',
  useSearchParams: () => search,
}))
vi.mock('next/link', () => import('../../e2e/fixtures/nft/link'))
vi.mock('@/components/providers/AuthContext', () => ({
  useAuth: () => ({ user: null, isLoading: false }),
}))
// The cards and the "continue reading" shelf play no part in the line.
vi.mock('../../components/articles/ContinueReading', () => ({
  ContinueReading: () => null,
}))
vi.mock('../../components/articles/ReadingRoomCard', () => ({
  ReadingRoomCard: () => null,
}))
// Only the reading-room hooks, so the rest of the hook index is not loaded.
vi.mock('@/hooks/convex', () => import('../../hooks/convex/useArticles'))

const { ReadingRoom } = await import('../../components/articles/ReadingRoom')

/** The rows a title search matches: one writer's two articles. */
const ROWS = [1, 2].map((n) => ({
  articleId: `article${n}`,
  writerId: 'writer1',
  title: `Lamp ${n}`,
  publishedAt: 1_000 * n,
  createdAt: 1_000 * n,
}))
const LIST = { articles: [], total: 0, page: 1, limit: 9, totalPages: 0 }

/**
 * The backend: the plain listing with `meta` as its browse meta, or, for a
 * title search, the client scan with `ranking` as getRankingOrder's answer.
 */
function serve(meta: object, ranking: object) {
  answers = {
    'articles:listArticles': (args) =>
      Array.isArray(args.bookmarkIds) && args.bookmarkIds.length === 0
        ? { ...LIST, supportsSearchScan: true }
        : args.allowSearchScan
          ? { ...LIST, scanRequired: true }
          : { ...LIST, browseMeta: meta },
    'articles:scanReadingRoomSearch': () => ROWS,
    'articles:getRankingOrder': () => ({ order: [], featured: [], ...ranking }),
    'articles:loadReadingRoomSearchPage': () => [],
  }
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  memo.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function lineFor(query: string) {
  search = new URLSearchParams(query)
  await act(async () => root.render(createElement(ReadingRoom)))
  const lines = host.querySelectorAll('p.browse-context')
  expect(lines.length).toBeLessThanOrEqual(1)
  return lines[0]?.textContent ?? null
}

const STOPPED = { rankingWindowShort: true }

describe('the reading room shows the browse line of its listing (#939)', () => {
  it('the plain listing, stopped: Featured, "most tipped" and trending', async () => {
    serve({ ...STOPPED, featuredFallback: true }, {})
    expect(await lineFor('view=featured')).toBe(BROWSE_CONTEXT.featuredStopped)
    memo.clear()
    serve(STOPPED, {})
    expect(await lineFor('sort=most_tipped')).toBe(
      BROWSE_CONTEXT.orderIncomplete
    )
    expect(await lineFor('view=trending')).toBe(BROWSE_CONTEXT.orderIncomplete)
  })

  it('the plain listing, counted: its own lines, and none for "most tipped"', async () => {
    serve({}, {})
    expect(await lineFor('view=featured')).toBe(BROWSE_CONTEXT.featured)
    expect(await lineFor('sort=most_tipped')).toBeNull()
  })

  it('the client scan, stopped: the order answer carries the stop to the line', async () => {
    serve({}, STOPPED)
    expect(await lineFor('view=featured&search=lamp')).toBe(
      BROWSE_CONTEXT.featuredStopped
    )
    expect(await lineFor('sort=most_tipped&search=lamp')).toBe(
      BROWSE_CONTEXT.orderIncomplete
    )
  })

  it('the client scan, counted to zero: the true-zero line', async () => {
    serve({}, {})
    expect(await lineFor('view=featured&search=lamp')).toBe(
      BROWSE_CONTEXT.featuredNone
    )
  })
})
