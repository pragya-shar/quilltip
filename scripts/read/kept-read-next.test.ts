import { afterEach, beforeEach, expect, test, vi } from 'vitest'

/**
 * Read next on the server (components/read/readNext.ts): one read a minute for
 * all article pages. The real read runs against a stand-in backend behind
 * `fetch`, over an in-memory model of `unstable_cache`: an entry per key.
 */

const store = new Map<string, unknown>()
vi.mock('next/cache', () => ({
  unstable_cache: (read: () => Promise<unknown>, key: string[]) => async () => {
    const name = JSON.stringify(key)
    if (!store.has(name)) store.set(name, await read())
    return store.get(name)
  },
}))

const { readNextFor } = await import('../../components/read/readNext')

const LIMIT = 400
const backend = {
  titles: ['The Lamp'],
  takes: 0,
  down: false,
  oldBackend: false,
  asked: 0,
}

beforeEach(() => {
  vi.useFakeTimers({
    now: Date.UTC(2026, 11, 28, 12, 0, 5),
    toFake: ['Date'],
  })
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'http://127.0.0.1:3210')
  store.clear()
  Object.assign(backend, {
    titles: ['The Lamp'],
    takes: 0,
    down: false,
    oldBackend: false,
    asked: 0,
  })
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    const { args } = JSON.parse(String(init.body)) as {
      args: [Record<string, unknown>]
    }
    expect(args).toEqual([{}])
    backend.asked += 1
    if (backend.takes)
      await new Promise((resolve, reject) => {
        setTimeout(resolve, backend.takes)
        init.signal!.addEventListener('abort', () =>
          reject(init.signal!.reason)
        )
      })
    if (backend.oldBackend)
      return new Response(
        JSON.stringify({
          status: 'error',
          errorMessage:
            'ArgumentValidationError: Missing required field articleId',
          logLines: [],
        }),
        { status: 560 }
      )
    if (backend.down) return new Response('', { status: 503 })
    const value = backend.titles.map((title, index) => ({
      id: `post-${index}`,
      title,
      slug: 'the-lamp',
      username: 'noor',
      opening: 'It came on every evening.',
    }))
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
})

const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const titles = async (limitMs = LIMIT) =>
  (await readNextFor('a1', limitMs)).map((item) => item.title)

test('one read serves every visitor for a minute, and the next minute reads again', async () => {
  for (let visit = 0; visit < 5; visit += 1) {
    // Each visitor has another time left: the list is one for all.
    expect(await titles(LIMIT - visit)).toEqual(['The Lamp'])
    later(10_000)
  }
  expect(backend.asked).toBe(1)
  // That article was hidden: gone from the list within the minute.
  backend.titles = ['A Letter Home']
  later(10_000)
  expect(await titles()).toEqual(['A Letter Home'])
  expect(backend.asked).toBe(2)
})

test('different articles share one read while each skips its own link, including during a burst', async () => {
  backend.titles = ['The Lamp', 'A Letter Home', 'The Pond']
  const view = async (id: string) =>
    (await readNextFor(id, LIMIT)).map((item) => item.title)
  const first = await Promise.all(
    ['post-0', 'post-1', 'post-2', 'outside'].map(view)
  )
  expect(first).toEqual([
    ['A Letter Home', 'The Pond'],
    ['The Lamp', 'The Pond'],
    ['The Lamp', 'A Letter Home'],
    ['The Lamp', 'A Letter Home'],
  ])
  expect((await readNextFor('post-1', LIMIT))[0]).toEqual({
    id: 'post-0',
    title: 'The Lamp',
    href: '/noor/the-lamp',
    opening: 'It came on every evening.',
  })
  expect(backend.asked).toBe(1)
  later(60_000)
  backend.titles = ['The Lamp']
  expect(await view('post-0')).toEqual([])
  expect(await view('post-1')).toEqual(['The Lamp'])
  expect(backend.asked).toBe(2)
})

test('a list that comes too late, or not at all, is left out and not kept', async () => {
  backend.takes = 120
  expect(await readNextFor('a1', 40)).toEqual([])
  // Past the moment the late list would have come.
  await new Promise((resolve) => setTimeout(resolve, 200))
  backend.takes = 0
  backend.down = true
  expect(await titles()).toEqual([])
  expect(store.size).toBe(0)
  backend.down = false
  expect(await titles()).toEqual(['The Lamp'])
})

test('no time left: no question', async () => {
  expect(await readNextFor('a1', 0)).toEqual([])
  expect(backend.asked).toBe(0)
})

test('an older backend requiring an article ID leaves no list or cached refusal, then recovers in the same minute', async () => {
  backend.oldBackend = true
  expect(await readNextFor('a1', LIMIT)).toEqual([])
  expect(await readNextFor('a2', LIMIT)).toEqual([])
  expect(backend.asked).toBe(2)
  expect(store.size).toBe(0)
  backend.oldBackend = false
  expect(await titles()).toEqual(['The Lamp'])
  expect(await titles()).toEqual(['The Lamp'])
  expect(backend.asked).toBe(3)
  expect(store.size).toBe(1)
})
