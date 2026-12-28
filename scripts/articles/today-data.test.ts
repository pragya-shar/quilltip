import { beforeEach, expect, test, vi } from 'vitest'

// readToday with the cache and the backend replaced: which reads go through
// the cache, which go straight to the backend, and that a failure is
// returned as "unreachable" (and so never stored by the cache).
const calls = vi.hoisted(() => ({
  cached: [] as unknown[][],
  direct: [] as unknown[][],
  limits: [] as number[],
  fail: false,
  hang: false,
}))

vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...args: unknown[]) => Promise<unknown>) =>
    (...args: unknown[]) => {
      calls.cached.push(args)
      return fn(...args)
    },
}))

// The read aborts its own request at the limit (lib/seo/publicQuery.ts).
vi.mock('../../lib/seo/publicQuery', () => ({
  publicQuery: async (limitMs: number, _ref: unknown, args: unknown) => {
    calls.limits.push(limitMs)
    calls.direct.push([args])
    if (calls.hang) return new Promise(() => {})
    if (calls.fail) throw new Error('backend down')
    return {
      window: { index: 0, startsAt: 0, endsAt: 1 },
      opening: null,
      more: [],
    }
  },
}))

const { readToday } = await import('../../components/today/data')

beforeEach(() => {
  calls.cached = []
  calls.direct = []
  calls.limits = []
  calls.fail = false
})

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
/** The last moment of the hour that NOW is in. */
const HOUR_END = (Math.floor(NOW / HOUR) + 1) * HOUR - 1

test('a reader with no skip list reads through the cache, keyed by the minute', async () => {
  const data = await readToday(NOW, [])
  expect(data.status).toBe('ready')
  expect(calls.cached).toEqual([[Math.floor(NOW / 60_000)]])
  expect(calls.direct).toEqual([[{ at: HOUR_END }]])
})

test('a skip list never uses the cache', async () => {
  const data = await readToday(NOW, ['k57a1b2c3d4e5f6g7h8'])
  expect(data.status).toBe('ready')
  expect(calls.cached).toEqual([])
  expect(calls.direct).toEqual([
    [
      {
        at: HOUR_END,
        exclude: ['k57a1b2c3d4e5f6g7h8'],
      },
    ],
  ])
})

test.each([[[]], [['k57a1b2c3d4e5f6g7h8']]])(
  'the backend is asked one thing for the whole hour, so it can keep its answer (skip list %j)',
  async (skip: string[]) => {
    const start = Math.floor(NOW / HOUR) * HOUR
    for (const at of [0, 1, 59_999, 60_000, 1_800_000, HOUR - 1])
      await readToday(start + at, skip)
    expect(new Set(calls.direct.map((args) => JSON.stringify(args))).size).toBe(
      1
    )
    await readToday(start - 1, skip)
    await readToday(start + HOUR, skip)
    expect(
      calls.direct.slice(-2).map(([args]) => (args as { at: number }).at)
    ).toEqual([start - 1, start + 2 * HOUR - 1])
  }
)

test('a failed read is unreachable', async () => {
  calls.fail = true
  expect(await readToday(NOW, [])).toEqual({ status: 'unreachable' })
  expect(await readToday(NOW, ['k57a1b2c3d4e5f6g7h8'])).toEqual({
    status: 'unreachable',
  })
})

test('a skip-list read is aborted at the limit; the cached read may fill until its cap', async () => {
  await readToday(NOW, [])
  await readToday(NOW, ['k57a1b2c3d4e5f6g7h8'])
  expect(calls.limits).toEqual([10_000, 1500])
})

test('the page still answers at the read limit while the cached read goes on', async () => {
  vi.useFakeTimers()
  try {
    calls.hang = true
    const answer = readToday(NOW, [])
    await vi.advanceTimersByTimeAsync(1500)
    expect(await answer).toEqual({ status: 'unreachable' })
  } finally {
    calls.hang = false
    vi.useRealTimers()
  }
})
