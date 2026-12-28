import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LIBRARY_TEXTS, pathOf } from '../../lib/library/texts'

/**
 * How often the sitemap asks the backend for its articles. The real route runs
 * against a stand-in backend behind `fetch`, over an in-memory model of
 * `unstable_cache`: an entry per key, and none for a read that threw.
 */

const store = new Map<string, unknown>()
vi.mock('next/cache', () => ({
  unstable_cache:
    (read: (...args: unknown[]) => Promise<unknown>, key: string[]) =>
    async (...args: unknown[]) => {
      const name = JSON.stringify([key, args])
      if (!store.has(name)) store.set(name, await read(...args))
      return store.get(name)
    },
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))

const { default: sitemap } = await import('../../app/sitemap')

const MINUTE = 60_000
// Twelve o'clock, so that an hour of the clock begins here.
const START = Date.UTC(2026, 11, 28, 12)
const backend = {
  /** The pages of articles, by writer. */
  pages: [] as string[][],
  /** The cursor whose page fails. Undefined: none. */
  failsAt: undefined as string | null | undefined,
  libraryOpen: false,
  /** The cursor of each page asked for. */
  asked: [] as (string | null)[],
}

const answerTo = (path: string, args: unknown) => {
  if (path === 'articleCredits:libraryTexts')
    return backend.libraryOpen ? LIBRARY_TEXTS.map(pathOf) : null
  if (path !== 'articles:listSitemapEntries')
    throw new Error(`No stand-in for ${path}`)
  const { numItems, cursor } = (
    args as [{ paginationOpts: { numItems: number; cursor: string | null } }]
  )[0].paginationOpts
  expect(numItems).toBe(100)
  backend.asked.push(cursor)
  if (cursor === backend.failsAt) return undefined
  const at = Number(cursor ?? 0)
  return {
    page: (backend.pages[at] ?? []).map((username) => ({
      username,
      slug: `by-${username}`,
      lastModified: START,
    })),
    isDone: at + 1 >= backend.pages.length,
    continueCursor: String(at + 1),
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'http://127.0.0.1:3210')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  store.clear()
  Object.assign(backend, {
    pages: [['ana', 'noor'], ['kim']],
    failsAt: undefined,
    libraryOpen: false,
    asked: [],
  })
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    const { path, args } = JSON.parse(String(init.body)) as {
      path: string
      args: unknown
    }
    const value = answerTo(path, args)
    if (value === undefined) return new Response('', { status: 503 })
    return new Response(
      JSON.stringify({ status: 'success', value, logLines: [] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The writers whose articles the sitemap names, and whether /library is in. */
async function read() {
  const paths = (await sitemap()).map(({ url }) => new URL(url).pathname)
  expect(paths).toContain('/privacy')
  return {
    writers: paths.flatMap((path) => /^\/(\w+)\/by-/.exec(path)?.[1] ?? []),
    library: paths.includes('/library'),
  }
}

test('ten crawlers at once, and all others in the hour, share one read', async () => {
  const all = ['ana', 'noor', 'kim']
  for (const { writers } of await Promise.all(Array.from({ length: 10 }, read)))
    expect(writers).toEqual(all)
  expect(backend.asked).toEqual([null, '1'])

  backend.pages[0]!.unshift('new')
  vi.setSystemTime(START + 59 * MINUTE)
  expect((await read()).writers).toEqual(all)
  expect(backend.asked).toHaveLength(2)

  vi.setSystemTime(START + 60 * MINUTE)
  expect((await read()).writers).toEqual(['new', ...all])
  expect(backend.asked).toHaveLength(4)
})

test.each([null, '1'])(
  'a read that fails at a page (%s) names no article and is not kept',
  async (cursor) => {
    backend.failsAt = cursor
    expect((await read()).writers).toEqual([])
    backend.failsAt = undefined
    expect((await read()).writers).toEqual(['ana', 'noor', 'kim'])
    // A failure after a good read changes nothing in that hour.
    backend.failsAt = cursor
    expect((await read()).writers).toEqual(['ana', 'noor', 'kim'])
  }
)

test('an empty list is not kept', async () => {
  backend.pages = [[]]
  expect((await read()).writers).toEqual([])
  backend.pages = [['ana']]
  expect((await read()).writers).toEqual(['ana'])
})

test('whether the Library is open is asked apart, each minute', async () => {
  expect((await read()).library).toBe(false)
  backend.libraryOpen = true
  vi.setSystemTime(START + MINUTE)
  expect(await read()).toEqual({
    writers: ['ana', 'noor', 'kim'],
    library: true,
  })
  expect(backend.asked).toHaveLength(2)
})
