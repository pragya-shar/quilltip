import { afterEach, beforeEach, expect, test, vi } from 'vitest'

/**
 * Read next on the server (components/read/readNext.ts): one read a minute for
 * all who open an article. The real read runs against a stand-in backend behind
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
    asked: 0,
  })
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    const { args } = JSON.parse(String(init.body)) as {
      args: [{ articleId: string }]
    }
    backend.asked += 1
    if (backend.takes)
      await new Promise((resolve, reject) => {
        setTimeout(resolve, backend.takes)
        init.signal!.addEventListener('abort', () =>
          reject(init.signal!.reason)
        )
      })
    if (backend.down) return new Response('', { status: 503 })
    const value = backend.titles.map((title) => ({
      id: `after-${args[0].articleId}`,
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

test('ten at once ask once, and each article has its own list', async () => {
  await Promise.all(Array.from({ length: 10 }, () => titles()))
  expect(backend.asked).toBe(1)
  expect(await readNextFor('b2', LIMIT)).toEqual([
    {
      id: 'after-b2',
      title: 'The Lamp',
      href: '/noor/the-lamp',
      opening: 'It came on every evening.',
    },
  ])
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
