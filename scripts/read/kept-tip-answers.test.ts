import { afterEach, beforeEach, expect, test, vi } from 'vitest'

/**
 * What the server keeps of the tip bar's facts (components/read/tipState.ts):
 * a yes and a price in force, for a minute and for every visitor. The page's
 * real reads run against a stand-in backend behind `fetch`, over an in-memory
 * model of `unstable_cache`: an entry per key.
 */

vi.mock('@/lib/walletTip/flag', () => ({ WALLET_TIP_ON: true }))

const store = new Map<string, unknown>()
vi.mock('next/cache', () => ({
  unstable_cache: (read: () => Promise<unknown>, key: string[]) => async () => {
    const name = JSON.stringify(key)
    if (!store.has(name)) store.set(name, await read())
    return store.get(name)
  },
}))

const { articleTippable, articleWalletTippable, publicTipTerms } =
  await import('../../components/read/tipState')

const LIMIT = 400
const START = Date.UTC(2026, 11, 28, 12, 0, 5)
const backend = {
  yes: true,
  /** The age limit of the price, from START. Null: no price. */
  priceFor: 3_600_000 as number | null,
  /** How long an answer takes. */
  takes: 0,
  down: false,
  /** The name of every query asked. */
  asked: [] as string[],
}

const answerTo = (path: string, now: number) => {
  switch (path) {
    case 'balance:tipContext':
      return { tippable: backend.yes, reason: null, ownArticle: false }
    case 'walletTips:terms':
      return { eligible: backend.yes, reason: null }
    case 'balance:publicTipTerms':
      return backend.priceFor === null
        ? null
        : {
            perTipCents: 500,
            minTipCents: 1,
            quickTipMaxCents: 500,
            defaultTipCents: 100,
            priceUsd: now,
            priceAt: START,
            priceMaxAgeMs: backend.priceFor,
          }
  }
  throw new Error(`No stand-in for ${path}`)
}

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'http://127.0.0.1:3210')
  store.clear()
  Object.assign(backend, {
    yes: true,
    priceFor: 3_600_000,
    takes: 0,
    down: false,
    asked: [],
  })
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    const { path } = JSON.parse(String(init.body)) as { path: string }
    backend.asked.push(path)
    if (backend.takes)
      await new Promise((resolve, reject) => {
        setTimeout(resolve, backend.takes)
        init.signal!.addEventListener('abort', () =>
          reject(init.signal!.reason)
        )
      })
    if (backend.down) return new Response('', { status: 503 })
    const value = answerTo(path, Date.now())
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

for (const [what, ask] of [
  ['tips', articleTippable],
  ['tips from a wallet', articleWalletTippable],
] as const) {
  test(`${what}: a yes serves every visitor for a minute, and is asked again in the next`, async () => {
    for (let visit = 0; visit < 5; visit += 1) {
      // Each visitor has another time left: the answer is one for all.
      expect(await ask('a1', LIMIT - visit)).toBe(true)
      later(10_000)
    }
    expect(backend.asked).toHaveLength(1)
    // Tips were switched off: said within the minute.
    backend.yes = false
    later(10_000)
    expect(await ask('a1', LIMIT)).toBe(false)
    expect(backend.asked).toHaveLength(2)
  })

  test(`${what}: a no is asked again on the next visit`, async () => {
    backend.yes = false
    expect(await ask('a1', LIMIT)).toBe(false)
    expect(await ask('a1', LIMIT)).toBe(false)
    expect(backend.asked).toHaveLength(2)
    // The writer just added their address.
    backend.yes = true
    expect(await ask('a1', LIMIT)).toBe(true)
  })

  test(`${what}: ten at once ask once, for a yes and for a no`, async () => {
    for (const yes of [true, false]) {
      backend.yes = yes
      backend.asked = []
      store.clear()
      const answers = await Promise.all(
        Array.from({ length: 10 }, () => ask('a1', LIMIT))
      )
      expect(answers).toEqual(Array(10).fill(yes))
      expect(backend.asked).toHaveLength(1)
    }
  })

  test(`${what}: each article has its own answer`, async () => {
    expect(await ask('a1', LIMIT)).toBe(true)
    backend.yes = false
    expect(await ask('b2', LIMIT)).toBe(false)
    expect(await ask('a1', LIMIT)).toBe(true)
  })
}

test('a price serves every visitor for a minute, and is asked again in the next', async () => {
  const first = await publicTipTerms(LIMIT)
  expect(first).toMatchObject({ perTipCents: 500, priceUsd: START })
  later(50_000)
  expect(await publicTipTerms(LIMIT - 1)).toEqual(first)
  expect(backend.asked).toHaveLength(1)
  later(10_000)
  expect(await publicTipTerms(LIMIT)).not.toEqual(first)
  expect(backend.asked).toHaveLength(2)
})

test('a price past its own time is asked again, inside the minute too', async () => {
  backend.priceFor = 20_000
  await publicTipTerms(LIMIT)
  later(19_000)
  await publicTipTerms(LIMIT)
  expect(backend.asked).toHaveLength(1)
  later(1_000)
  // The backend has no newer price: it says so, and the old one is not shown.
  backend.priceFor = null
  expect(await publicTipTerms(LIMIT)).toBeNull()
  expect(backend.asked).toHaveLength(2)
})

test('no price is asked again on the next visit', async () => {
  backend.priceFor = null
  expect(await publicTipTerms(LIMIT)).toBeNull()
  backend.priceFor = 3_600_000
  expect(await publicTipTerms(LIMIT)).toMatchObject({ perTipCents: 500 })
  expect(backend.asked).toHaveLength(2)
})

test('an answer that comes too late, or not at all, is not kept', async () => {
  const ask = () =>
    Promise.all([
      articleTippable('a1', 40),
      articleWalletTippable('a1', 40),
      publicTipTerms(40),
    ])
  backend.takes = 120
  expect(await ask()).toEqual([null, null, undefined])
  // Past the moment the late answers would have come.
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(store.size).toBe(0)
  backend.takes = 0
  backend.down = true
  expect(await ask()).toEqual([null, null, undefined])
  expect(store.size).toBe(0)
  backend.down = false
  expect(await ask()).toEqual([
    true,
    true,
    expect.objectContaining({ perTipCents: 500 }),
  ])
  expect(backend.asked).toHaveLength(9)
})

test('a visitor with time left does not lose it to one who had none', async () => {
  backend.takes = 80
  const hurried = articleTippable('a1', 20)
  const patient = articleTippable('a1', 2_000)
  expect(await hurried).toBeNull()
  expect(await patient).toBe(true)
})

test('no time left: no question', async () => {
  expect(await articleTippable('a1', 0)).toBeNull()
  expect(await articleWalletTippable('a1', 0)).toBeNull()
  expect(await publicTipTerms(0)).toBeUndefined()
  expect(backend.asked).toEqual([])
})
