/// <reference types="vite/client" />
// Email sign-up by a caller that is signed in already. Runs against the
// real auth functions in convex-test (in memory), with synthetic accounts;
// nothing reaches a deployment.
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

// Each sign-up and sign-in hashes a password (scrypt).
vi.setConfig({ testTimeout: 30_000 })

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>
type Caller = Pick<T, 'action'>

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

/** The `sub` claim of a session token: "<userId>|<sessionId>". */
function subjectOf(token: string): string {
  const payload = token.split('.')[1] ?? ''
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
  return String((JSON.parse(json) as { sub: string }).sub)
}

/** One password `auth:signIn` call: the session's subject, or the error. */
async function attempt(
  caller: Caller,
  params: Record<string, string>
): Promise<{ subject: string } | { error: string }> {
  try {
    const result = await caller.action(api.auth.signIn, {
      provider: 'password',
      params,
    })
    const token = result.tokens?.token
    return token ? { subject: subjectOf(token) } : { error: 'no tokens' }
  } catch (error) {
    if (error instanceof ConvexError) return { error: String(error.data) }
    return { error: `plain: ${(error as Error).message}` }
  }
}

const signUp = (caller: Caller, email: string) =>
  attempt(caller, { email, password: PASSWORD, flow: 'signUp' })
const signIn = (caller: Caller, email: string) =>
  attempt(caller, { email, password: PASSWORD, flow: 'signIn' })

const users = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('users').collect()).length)
const accounts = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('authAccounts').collect()).length)

/** A signed-up reader, and the same caller with their session's token. */
async function signedIn(t: T) {
  const made = await signUp(t, 'first@example.test')
  if (!('subject' in made)) throw new Error(made.error)
  return { subject: made.subject, as: t.withIdentity(made) }
}

describe('email sign-up makes an account for a signed-out caller only', () => {
  test('a signed-in caller is refused, and no user or account is made', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    const before = { users: await users(t), accounts: await accounts(t) }
    expect(await signUp(as, 'second@example.test')).toEqual({
      error: 'ALREADY_SIGNED_IN',
    })
    expect({ users: await users(t), accounts: await accounts(t) }).toEqual(
      before
    )
    // The address was not taken: signed out, it signs up.
    expect(await signUp(t, 'second@example.test')).toHaveProperty('subject')
    expect(await users(t)).toBe(before.users + 1)
  })

  test('a token whose session was signed out is signed out: the account is made', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    // Sign-out ends the session's row; the token itself lasts to its end.
    await as.action(api.auth.signOut, {})
    expect(await signUp(as, 'second@example.test')).toHaveProperty('subject')
    expect(await users(t)).toBe(2)
  })

  test('signed out, sign-up and sign-in work as before', async () => {
    const t = newTest()
    const made = await signUp(t, 'first@example.test')
    expect(made).toHaveProperty('subject')
    expect(await signIn(t, 'first@example.test')).toHaveProperty('subject')
    expect(await users(t)).toBe(1)
  })

  test('a signed-in caller still signs in with email: no user is made', async () => {
    const t = newTest()
    const { as, subject } = await signedIn(t)
    const again = await signIn(as, 'first@example.test')
    expect(again).toHaveProperty('subject')
    // The same user, in a new session.
    expect((again as { subject: string }).subject.split('|')[0]).toBe(
      subject.split('|')[0]
    )
    expect(await users(t)).toBe(1)
  })
})
