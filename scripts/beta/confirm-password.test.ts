/// <reference types="vite/client" />
// "Confirm it's you" on the server (convex/confirm.ts): the caller's own
// password makes the session they hold fresh for ten minutes, that session
// only; nothing is replaced. convex-test, in memory.
import { withSlowPassword } from '../lib/slowPassword'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { FRESH_SESSION_MAX_AGE_MS } from '../../convex/lib/freshSession'

vi.setConfig({ testTimeout: 60_000 })
const modules = import.meta.glob('../../convex/**/*.ts')
type T = ReturnType<typeof convexTest>

const PASSWORD = 'the right passphrase'
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0)

beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { extractable: true })
  process.env.JWT_PRIVATE_KEY = (await exportPKCS8(keys.privateKey))
    .trimEnd()
    .replace(/\n/g, ' ')
  process.env.JWKS = JSON.stringify({
    keys: [{ use: 'sig', ...(await exportJWK(keys.publicKey)) }],
  })
  process.env.CONVEX_SITE_URL = 'https://backend.example.test'
  process.env.SITE_URL = 'https://app.example.test'
})
afterEach(() => vi.useRealTimers())

const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof ConvexError ? String(e.data) : 'error')
  )

/** The "<userId>|<sessionId>" a session token names. */
function subjectOf(token: string): string {
  const payload = token.split('.')[1] ?? ''
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
  return String((JSON.parse(json) as { sub: string }).sub)
}

async function account(t: T, email: string, flow: 'signUp' | 'signIn') {
  const answer = await t.action(api.auth.signIn, {
    provider: 'password',
    params: { email, password: PASSWORD, flow },
  })
  return t.withIdentity({ subject: subjectOf(answer.tokens!.token) })
}

const at = (ms: number) => vi.setSystemTime(T0 + ms)
const sessions = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('authSessions').collect()).length)

describe('confirming makes the held session fresh', () => {
  test('after ten minutes the session is not fresh; the password makes it fresh for ten more, to the ms', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    // The session's own creation time (the test clock moves only when set).
    const created = await t.run(async (ctx) =>
      Math.max(
        ...(await ctx.db.query('authSessions').collect()).map(
          (row) => row._creationTime
        )
      )
    )
    vi.setSystemTime(created + FRESH_SESSION_MAX_AGE_MS)
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(true)
    vi.setSystemTime(created + FRESH_SESSION_MAX_AGE_MS + 1)
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
    const before = await sessions(t)
    at(20 * 60_000)
    expect(
      await kim.action(api.confirm.confirmPassword, { password: PASSWORD })
    ).toEqual({ fresh: true })
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(true)
    // Nothing replaced: the same sessions, the same token works.
    expect(await sessions(t)).toBe(before)
    at(20 * 60_000 + FRESH_SESSION_MAX_AGE_MS)
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(true)
    at(20 * 60_000 + FRESH_SESSION_MAX_AGE_MS + 1)
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
  })

  test('another session of the same person is not made fresh by it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const phone = await account(t, 'kim@example.test', 'signUp')
    const laptop = await account(t, 'kim@example.test', 'signIn')
    at(30 * 60_000)
    await phone.action(api.confirm.confirmPassword, { password: PASSWORD })
    expect(await phone.query(api.confirm.sessionIsFresh, {})).toBe(true)
    expect(await laptop.query(api.confirm.sessionIsFresh, {})).toBe(false)
  })
})

describe('a record counts only for its own session and user', () => {
  test('a record on this session that names another user does not make it fresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    await t.action(api.auth.signIn, {
      provider: 'password',
      params: {
        email: 'noor@example.test',
        password: PASSWORD,
        flow: 'signUp',
      },
    })
    at(30 * 60_000)
    await t.run(async (ctx) => {
      const users = await ctx.db.query('users').collect()
      const kimRow = users.find((u) => u.email === 'kim@example.test')!
      const noorRow = users.find((u) => u.email === 'noor@example.test')!
      const session = (await ctx.db.query('authSessions').collect()).find(
        (row) => row.userId === kimRow._id
      )!
      await ctx.db.insert('sessionConfirmations', {
        sessionId: session._id,
        userId: noorRow._id,
        at: Date.now(),
      })
    })
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
  })
})

describe('what confirming refuses', () => {
  test('a wrong password: one code, and nothing is recorded', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    at(30 * 60_000)
    expect(
      await code(kim.action(api.confirm.confirmPassword, { password: 'no' }))
    ).toBe('INVALID_CREDENTIALS')
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query('sessionConfirmations').collect()).length
      )
    ).toBe(0)
  })

  test("another person's password checks the caller's own account, so it is refused", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    await t.action(api.auth.signIn, {
      provider: 'password',
      params: {
        email: 'noor@example.test',
        password: 'a different passphrase',
        flow: 'signUp',
      },
    })
    at(30 * 60_000)
    expect(
      await code(
        kim.action(api.confirm.confirmPassword, {
          password: 'a different passphrase',
        })
      )
    ).toBe('INVALID_CREDENTIALS')
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
  })

  test("the library's limit on failed attempts holds", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    at(30 * 60_000)
    for (let i = 0; i < 10; i++)
      expect(
        await code(kim.action(api.confirm.confirmPassword, { password: 'no' }))
      ).toBe('INVALID_CREDENTIALS')
    expect(
      await code(
        kim.action(api.confirm.confirmPassword, { password: PASSWORD })
      )
    ).toBe('TOO_MANY_ATTEMPTS')
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
  })

  test('signed out, or an account without a password', async () => {
    const t = convexTest(schema, modules)
    expect(
      await code(t.action(api.confirm.confirmPassword, { password: PASSWORD }))
    ).toBe('NOT_SIGNED_IN')
    expect(await t.query(api.confirm.sessionIsFresh, {})).toBe(false)
    const subject = await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        username: 'q123',
        usernameLower: 'q123',
        createdAt: 1,
        updatedAt: 1,
      })
      const sessionId = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: Date.now() + 3_600_000,
      })
      return `${userId}|${sessionId}`
    })
    expect(
      await code(
        t
          .withIdentity({ subject })
          .action(api.confirm.confirmPassword, { password: PASSWORD })
      )
    ).toBe('NO_PASSWORD')
  })
})

/** Kim's user id and the session id her token names. */
async function idsOf(t: T, email: string) {
  return t.run(async (ctx) => {
    const user = (await ctx.db.query('users').collect()).find(
      (u) => u.email === email
    )!
    const session = (await ctx.db.query('authSessions').collect()).find(
      (row) => row.userId === user._id
    )!
    return { userId: user._id, sessionId: session._id }
  })
}
const rows = (t: T) =>
  t.run(async (ctx) => ctx.db.query('sessionConfirmations').collect())

describe('a token whose session has ended', () => {
  test('checks no password: the same answer for a right and a wrong one, and the failed-try count is untouched', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    at(30 * 60_000)
    await code(kim.action(api.confirm.confirmPassword, { password: 'no' }))
    const counted = () =>
      t.run(async (ctx) =>
        (await ctx.db.query('authRateLimits').collect()).map(
          (r) => r.attemptsLeft
        )
      )
    const before = await counted()
    expect(before).toHaveLength(1)
    const { sessionId } = await idsOf(t, 'kim@example.test')
    await t.run(async (ctx) => ctx.db.delete(sessionId))
    for (const password of ['no', PASSWORD])
      expect(
        await code(kim.action(api.confirm.confirmPassword, { password }))
      ).toBe('SESSION_RETIRED')
    expect(await counted()).toEqual(before)
    expect(await rows(t)).toEqual([])
  })

  test('the record step refuses a session that is gone or is not the caller’s', async () => {
    const t = convexTest(schema, modules)
    await account(t, 'kim@example.test', 'signUp')
    await account(t, 'noor@example.test', 'signUp')
    const kim = await idsOf(t, 'kim@example.test')
    const noor = await idsOf(t, 'noor@example.test')
    await expect(
      t.mutation(internal.confirm.recordConfirmation, {
        userId: kim.userId,
        sessionId: noor.sessionId,
      })
    ).rejects.toThrow()
    await t.run(async (ctx) => ctx.db.delete(kim.sessionId))
    await expect(
      t.mutation(internal.confirm.recordConfirmation, {
        userId: kim.userId,
        sessionId: kim.sessionId,
      })
    ).rejects.toThrow()
    expect(await rows(t)).toEqual([])
  })
})

describe('the record over time', () => {
  test('confirmed six times: one row, and the newest decides', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    let last = 0
    for (let i = 1; i <= 6; i++) {
      last = 20 * 60_000 + i * 3 * 60_000
      at(last)
      await kim.action(api.confirm.confirmPassword, { password: PASSWORD })
    }
    expect(await rows(t)).toHaveLength(1)
    at(last + FRESH_SESSION_MAX_AGE_MS)
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(true)
    at(last + FRESH_SESSION_MAX_AGE_MS + 1)
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
  })

  test('a row past its ten minutes is removed when another confirm is recorded', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    const noor = await account(t, 'noor@example.test', 'signUp')
    at(20 * 60_000)
    await kim.action(api.confirm.confirmPassword, { password: PASSWORD })
    at(20 * 60_000 + FRESH_SESSION_MAX_AGE_MS + 1)
    await noor.action(api.confirm.confirmPassword, { password: PASSWORD })
    const left = await rows(t)
    const noorIds = await idsOf(t, 'noor@example.test')
    expect(left.map((r) => r.userId)).toEqual([noorIds.userId])
  })

  test('a record dated after now does not count', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    const t = convexTest(schema, modules)
    const kim = await account(t, 'kim@example.test', 'signUp')
    at(30 * 60_000)
    const ids = await idsOf(t, 'kim@example.test')
    await t.run(async (ctx) =>
      ctx.db.insert('sessionConfirmations', {
        sessionId: ids.sessionId as Id<'authSessions'>,
        userId: ids.userId,
        at: Date.now() + 60_000,
      })
    )
    expect(await kim.query(api.confirm.sessionIsFresh, {})).toBe(false)
  })
})

test('an account with a password and a passkey confirms with the password', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  at(0)
  const t = convexTest(schema, modules)
  const kim = await account(t, 'kim@example.test', 'signUp')
  const { userId } = await idsOf(t, 'kim@example.test')
  // A second sign-in method on the same user, sorted before "password".
  await t.run(async (ctx) =>
    ctx.db.insert('authAccounts', {
      userId,
      provider: 'passkey',
      providerAccountId: 'credential-1',
    })
  )
  at(30 * 60_000)
  expect(
    await kim.action(api.confirm.confirmPassword, { password: PASSWORD })
  ).toEqual({ fresh: true })
})

test('slow password work completes before recording confirmation', async () => {
  const t = convexTest(schema, modules)
  const as = await account(t, 'slow@example.test', 'signUp')
  expect(
    await withSlowPassword('verify', () =>
      as.action(api.confirm.confirmPassword, { password: PASSWORD })
    )
  ).toEqual({ fresh: true })
})
