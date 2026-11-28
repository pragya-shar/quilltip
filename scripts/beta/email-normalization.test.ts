/// <reference types="vite/client" />
// Emails in account form (spaces dropped, lower case) in every sign-in
// flow, and the step that brings ids stored before that to the same form.
// convex-test, in memory, with synthetic accounts; nothing reaches a
// deployment.
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { accountEmail } from '../../convex/lib/email'

// Each sign-up and sign-in hashes a password (scrypt): more than the
// default 5 s on a shared runner.
vi.setConfig({ testTimeout: 30_000 })

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

// v2's rule: at least 8 characters, with upper case, lower case and a digit.
const PASSWORD = 'RightPassword1'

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

const auth = (t: T, params: Record<string, string>) =>
  t.action(api.auth.signIn, { provider: 'password', params })
const signUp = (t: T, email: string, password = PASSWORD) =>
  auth(t, { email, password, flow: 'signUp' })
const signIn = (t: T, email: string, password = PASSWORD) =>
  auth(t, { email, password, flow: 'signIn' })
const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof ConvexError ? String(e.data) : 'error')
  )

/** The user id in a session token's subject ("<userId>|<sessionId>"). */
function userOf(token: string): string {
  const payload = token.split('.')[1] ?? ''
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
  return String((JSON.parse(json) as { sub: string }).sub).split('|')[0]!
}

/** An account as one stored before account form: made, then its stored id
 * and its user's email set back to `stored`. */
async function storedAs(t: T, stored: string) {
  const made = await signUp(t, accountEmail(stored))
  const account = await t.run(async (ctx) => {
    const row = await ctx.db
      .query('authAccounts')
      .withIndex('providerAndAccountId', (q) =>
        q
          .eq('provider', 'password')
          .eq('providerAccountId', accountEmail(stored))
      )
      .unique()
    await ctx.db.patch(row!._id, { providerAccountId: stored })
    await ctx.db.patch(row!.userId, { email: stored })
    return row!
  })
  return { made, accountId: account._id, userId: account.userId }
}

const storedIds = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('authAccounts').collect())
      .map((a) => a.providerAccountId)
      .sort()
  )

describe('every flow names the account in account form', () => {
  test('sign-up stores, and sign-in finds, the email in account form', async () => {
    const t = newTest()
    const made = await signUp(t, '  Reader@Example.TEST ')
    expect(made.tokens).toBeTruthy()
    expect(await storedIds(t)).toEqual(['reader@example.test'])
    const user = await t.run(async (ctx) =>
      ctx.db.get(userOf(made.tokens!.token) as Id<'users'>)
    )
    expect(user?.email).toBe('reader@example.test')
    for (const spelling of ['reader@example.test', 'READER@example.test '])
      expect((await signIn(t, spelling)).tokens).toBeTruthy()
    expect(await code(signUp(t, 'Reader@example.test'))).toBe('EMAIL_IN_USE')
  })

  test('letters outside A to Z keep their form: no Unicode folding', async () => {
    expect(accountEmail(' Ｒeader@Example.test ')).toBe('ｒeader@example.test')
    expect(accountEmail('reader@exаmple.test')).toBe('reader@exаmple.test')
    const t = newTest()
    await signUp(t, 'reader@example.test')
    // A look-alike is another address, and another account.
    expect((await signUp(t, 'reader@exаmple.test')).tokens).toBeTruthy()
    expect((await storedIds(t)).length).toBe(2)
  })
})

describe('the step for ids stored before account form', () => {
  test('a dry run lists what it would rewrite and writes nothing', async () => {
    const t = newTest()
    await signUp(t, 'plain@example.test')
    const old = await storedAs(t, 'Old.Reader@Example.test')
    const before = await storedIds(t)
    const plan = await t.query(internal.auth.planEmailNormalization, {})
    expect(plan.accounts).toBe(2)
    expect(plan.rewrite).toEqual([
      {
        accountId: old.accountId,
        userId: old.userId,
        from: 'Old.Reader@Example.test',
        to: 'old.reader@example.test',
      },
    ])
    expect(plan.decide).toEqual([])
    expect(await storedIds(t)).toEqual(before)
  })

  test('a rewrite changes the stored id and the user email together, and drops open reset codes', async () => {
    const t = newTest()
    const old = await storedAs(t, 'Old.Reader@Example.test')
    await t.run((ctx) =>
      ctx.db.insert('authVerificationCodes', {
        accountId: old.accountId,
        provider: 'password-reset',
        code: 'hashed-code',
        expirationTime: Date.now() + 60_000,
      })
    )
    expect(
      await t.mutation(internal.auth.applyEmailNormalization, {
        accountId: old.accountId,
      })
    ).toBe('rewritten')
    const after = await t.run(async (ctx) => ({
      account: await ctx.db.get(old.accountId),
      user: await ctx.db.get(old.userId),
      codes: await ctx.db
        .query('authVerificationCodes')
        .withIndex('accountId', (q) => q.eq('accountId', old.accountId))
        .collect(),
    }))
    expect(after.account?.providerAccountId).toBe('old.reader@example.test')
    expect(after.user?.email).toBe('old.reader@example.test')
    expect(after.codes).toEqual([])
    // Signs in with any spelling, as the same user.
    const back = await signIn(t, 'Old.Reader@Example.test')
    expect(userOf(back.tokens!.token)).toBe(old.userId)
    // Run again: nothing left to do.
    expect(
      await t.mutation(internal.auth.applyEmailNormalization, {
        accountId: old.accountId,
      })
    ).toBe('left')
  })

  test('a signed-in person stays signed in across the rewrite', async () => {
    const t = newTest()
    const old = await storedAs(t, 'Kept.Session@Example.test')
    const refreshToken = old.made.tokens!.refreshToken
    await t.mutation(internal.auth.applyEmailNormalization, {
      accountId: old.accountId,
    })
    const refreshed = await t.action(api.auth.signIn, { refreshToken })
    expect(refreshed.tokens).toBeTruthy()
    expect(userOf(refreshed.tokens!.token)).toBe(old.userId)
  })

  test('two accounts for one address are left for a person to decide', async () => {
    const t = newTest()
    await signUp(t, 'twice@example.test')
    const other = await storedAs(t, 'other@example.test')
    // The second account was stored as "Twice@Example.test".
    await t.run((ctx) =>
      ctx.db.patch(other.accountId, { providerAccountId: 'Twice@Example.test' })
    )
    const plan = await t.query(internal.auth.planEmailNormalization, {})
    expect(plan.rewrite).toEqual([])
    expect(plan.decide).toHaveLength(1)
    expect(plan.decide[0]!.to).toBe('twice@example.test')
    expect(plan.decide[0]!.accounts.map((a) => a.from).sort()).toEqual([
      'Twice@Example.test',
      'twice@example.test',
    ])
    expect(
      await t.mutation(internal.auth.applyEmailNormalization, {
        accountId: other.accountId,
      })
    ).toBe('left')
    expect(await storedIds(t)).toEqual([
      'Twice@Example.test',
      'twice@example.test',
    ])
  })

  test('before the step, an account stored in another form is never opened by sign-up', async () => {
    const t = newTest()
    const old = await storedAs(t, 'Before.Step@Example.test')
    // Same spelling, same password: sign-up looks up the account form,
    // finds none, and makes a separate account; it never reaches the old
    // account's password.
    const made = await signUp(t, 'Before.Step@Example.test')
    expect(made.tokens).toBeTruthy()
    expect(userOf(made.tokens!.token)).not.toBe(old.userId)
    const plan = await t.query(internal.auth.planEmailNormalization, {})
    expect(plan.decide.map((d) => d.to)).toEqual(['before.step@example.test'])
  })

  test('the plan and the rewrite are internal functions', async () => {
    const { planEmailNormalization, applyEmailNormalization } =
      await import('../../convex/auth')
    for (const fn of [
      planEmailNormalization,
      applyEmailNormalization,
    ] as unknown as {
      isInternal?: boolean
      isPublic?: boolean
    }[]) {
      expect(fn.isInternal).toBe(true)
      expect(fn.isPublic).toBeFalsy()
    }
  })
})
