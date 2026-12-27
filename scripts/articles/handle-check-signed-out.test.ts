/// <reference types="vite/client" />
/**
 * The link check before sign-up (convex/handles.ts checkHandleSignedOut):
 * only available, taken or invalid; a reserved name answers taken; the
 * caller is counted before anything is read; sign-up's own rules decide.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  SIGNED_OUT_CHECKS_ALL,
  SIGNED_OUT_CHECKS_PER_CALLER,
  SIGNED_OUT_CHECK_WINDOW_MS,
} from '../../convex/handles'
import {
  findHandleOwner,
  findHandleOwnerEveryIndex,
} from '../../convex/lib/handleOwner'
import { callerKey, signGate } from '../../convex/lib/passkey/callerGate'

const modules = import.meta.glob('../../convex/**/*.ts')
const SECRET = 'test-gate-secret-0123456789abcdef'

const KEYS = ['SITE_URL', 'PASSKEY_GATE_SECRET', 'CONVEX_CLOUD_URL']
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  vi.useFakeTimers({ toFake: ['Date'] })
  process.env.SITE_URL = 'http://localhost:4510'
  delete process.env.PASSKEY_GATE_SECRET
  delete process.env.CONVEX_CLOUD_URL
})
afterEach(() => {
  vi.useRealTimers()
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const jess = await ctx.db.insert('users', {
      email: 'jess@example.test',
      username: 'Jess',
      usernameLower: 'jess',
      createdAt: 1,
      updatedAt: 1,
    })
    // An older account without usernameLower, matched exactly.
    await ctx.db.insert('users', {
      email: 'anu@example.test',
      username: 'Anu',
      createdAt: 1,
      updatedAt: 1,
    })
    // Not yet chosen: the shape a new account is given.
    await ctx.db.insert('users', {
      email: 'new@example.test',
      username: 'q6da1413b91a046bf95c',
      usernameLower: 'q6da1413b91a046bf95c',
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.insert('usernameHistory', {
      userId: jess,
      username: 'JessWrites',
      usernameLower: 'jesswrites',
      retiredAt: 1,
    })
    return { jess }
  })
  return { t, ids }
}

type T = Awaited<ReturnType<typeof setup>>['t']
const check = (
  t: T,
  handle: string,
  gate?: Awaited<ReturnType<typeof signGate>>
) =>
  t.mutation(
    api.handles.checkHandleSignedOut,
    gate ? { handle, gate } : { handle }
  )

async function code(promise: Promise<unknown>) {
  try {
    await promise
    return 'ANSWERED'
  } catch (error) {
    const data = (error as { data?: { code?: string } }).data
    return data?.code ?? `UNEXPECTED: ${(error as Error).message}`
  }
}

const limitRows = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('rateLimits').collect()).filter((r) =>
      r.key.startsWith('handle-check:')
    )
  )

describe('the answer', () => {
  it.each([
    ['Mara_writes', 'available'],
    ['  Mara_writes  ', 'available'],
    ['jess', 'taken'],
    ['JESS', 'taken'],
    ['Anu', 'taken'],
    ['jesswrites', 'taken'],
    ['admin', 'taken'],
    ['Today', 'taken'],
    ['signin', 'taken'],
    ['ab', 'invalid'],
    ['has space', 'invalid'],
    ['dash-name', 'invalid'],
    ['a'.repeat(31), 'invalid'],
    ['a'.repeat(5000), 'invalid'],
    ['q6da1413b91a046bf95c', 'invalid'],
    ['', 'invalid'],
  ])('%j is %s', async (handle, status) => {
    const { t } = await setup()
    expect(await check(t, handle)).toEqual({ status })
  })

  it('a reserved name and a taken one give the same answer, and nothing else', async () => {
    const { t } = await setup()
    const reserved = await check(t, 'admin')
    const taken = await check(t, 'jess')
    expect(reserved).toEqual(taken)
    expect(Object.keys(reserved)).toEqual(['status'])
  })

  it('ignores who is signed in: a writer’s own link is taken here', async () => {
    const { t, ids } = await setup()
    const jess = testReader(t, ids.jess)
    expect(
      await jess.mutation(api.handles.checkHandleSignedOut, { handle: 'Jess' })
    ).toEqual({ status: 'taken' })
  })

  it('reads every index whoever holds the link, with the same answer as the usual lookup', async () => {
    const { t } = await setup()
    for (const handle of ['jess', 'Anu', 'jesswrites', 'admin', 'Mara']) {
      await t.run(async (ctx) => {
        const query = vi.spyOn(ctx.db, 'query')
        const every = await findHandleOwnerEveryIndex(ctx, handle)
        expect(query).toHaveBeenCalledTimes(3)
        query.mockRestore()
        expect(every).toEqual(await findHandleOwner(ctx, handle))
      })
    }
  })
})

describe('the caller limit', () => {
  beforeEach(() => {
    process.env.SITE_URL = 'https://app.example.test'
    process.env.PASSKEY_GATE_SECRET = SECRET
  })
  const gateFor = async (
    address: string,
    purpose: 'handle-check' | 'passkey' = 'handle-check'
  ) => signGate(SECRET, await callerKey(SECRET, address), Date.now(), purpose)

  it('a cloud deployment whose site is localhost is not local: no key, no answer, nothing counted', async () => {
    process.env.SITE_URL = 'http://localhost:4510'
    delete process.env.PASSKEY_GATE_SECRET
    process.env.CONVEX_CLOUD_URL = 'https://some-name.convex.cloud'
    const { t } = await setup()
    for (let i = 0; i < 5; i++)
      expect(await code(check(t, `Mara${i}`))).toBe('CHECK_UNAVAILABLE')
    expect(await limitRows(t)).toEqual([])
    // On this machine the same site needs no key.
    process.env.CONVEX_CLOUD_URL = 'http://127.0.0.1:3210'
    expect(await check(t, 'Mara')).toEqual({ status: 'available' })
  })

  it('refuses a key signed for the passkey routes', async () => {
    const { t } = await setup()
    expect(
      await code(check(t, 'Mara', await gateFor('203.0.113.7', 'passkey')))
    ).toBe('CHECK_UNAVAILABLE')
    expect(await limitRows(t)).toEqual([])
  })

  it('has a limit for all callers together: past it there is no answer', async () => {
    const { t } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.insert('rateLimits', {
        key: 'handle-check-all',
        windowStart: Date.now(),
        count: SIGNED_OUT_CHECKS_ALL,
      })
    })
    expect(await code(check(t, 'Mara', await gateFor('203.0.113.7')))).toBe(
      'CHECK_UNAVAILABLE'
    )
  })

  it('its rows are removed a day later', async () => {
    const { t } = await setup()
    const old = Date.now() - 24 * 60 * 60_000 - SIGNED_OUT_CHECK_WINDOW_MS
    await t.run(async (ctx) => {
      await ctx.db.insert('rateLimits', {
        key: 'handle-check:old',
        windowStart: old,
        count: 1,
      })
      await ctx.db.insert('rateLimits', {
        key: 'handle-check:new',
        windowStart: Date.now(),
        count: 1,
      })
    })
    await t.mutation(internal.passkeys.pruneLimits, {})
    expect((await limitRows(t)).map((r) => r.key)).toEqual(['handle-check:new'])
  })

  it('a hosted site refuses a call with no key, a forged key or an old key, and counts nothing', async () => {
    const { t } = await setup()
    const good = await gateFor('203.0.113.7')
    expect(await code(check(t, 'Mara'))).toBe('CHECK_UNAVAILABLE')
    expect(
      await code(
        check(t, 'Mara', { ...good, mac: 'A'.repeat(good.mac.length) })
      )
    ).toBe('CHECK_UNAVAILABLE')
    const old = await gateFor('203.0.113.7')
    vi.setSystemTime(Date.now() + 61_000)
    expect(await code(check(t, 'Mara', old))).toBe('CHECK_UNAVAILABLE')
    expect(await limitRows(t)).toEqual([])
  })

  it('a hosted site with no secret refuses every call', async () => {
    delete process.env.PASSKEY_GATE_SECRET
    const { t } = await setup()
    expect(await code(check(t, 'Mara'))).toBe('CHECK_UNAVAILABLE')
  })

  it('counts each caller before the lookup: past the limit even a free link is refused, and another caller is not', async () => {
    const { t } = await setup()
    for (let i = 0; i < SIGNED_OUT_CHECKS_PER_CALLER; i++)
      expect(await check(t, `Mara${i}`, await gateFor('203.0.113.7'))).toEqual({
        status: 'available',
      })
    expect(
      await code(check(t, 'Mara_free', await gateFor('203.0.113.7')))
    ).toBe('RATE_LIMITED')
    expect(await check(t, 'Mara_free', await gateFor('198.51.100.2'))).toEqual({
      status: 'available',
    })
    // The counter holds a keyed hash, never the address.
    const rows = await limitRows(t)
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.key).not.toContain('203.0.113')
    // The window ends, and the caller may check again.
    vi.setSystemTime(Date.now() + SIGNED_OUT_CHECK_WINDOW_MS)
    expect(await check(t, 'Mara_free', await gateFor('203.0.113.7'))).toEqual({
      status: 'available',
    })
  })
})
