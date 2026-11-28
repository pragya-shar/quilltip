/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import { beforeAll, expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import {
  PASSWORD_MAX_LENGTH,
  passwordMeetsRule,
  passwordRuleMessage,
} from '../../lib/validations/password-rules'

// The password rule on the server (convex/auth.ts): at least 8 characters,
// any characters, no rule about letter kinds; the other checks stand.

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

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

const signIn = (t: T, params: Record<string, string>) =>
  t.action(api.auth.signIn, { provider: 'password', params })

const signUp = (t: T, email: string, password: string) =>
  signIn(t, { email, password, flow: 'signUp' })

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(ConvexError)
  return (error as ConvexError<string>).data
}

test('7 characters are refused, and no account is made', async () => {
  const t = newTest()
  expect(await refusal(signUp(t, 'seven@example.test', 'abcdefg'))).toBe(
    'INVALID_PASSWORD'
  )
  const users = await t.run((ctx) => ctx.db.query('users').collect())
  expect(users).toEqual([])
})

test('8 characters of one kind are enough', async () => {
  const t = newTest()
  const result = await signUp(t, 'eight@example.test', 'abcdefgh')
  expect(result.tokens).toBeTruthy()
  const again = await signIn(t, {
    email: 'eight@example.test',
    password: 'abcdefgh',
    flow: 'signIn',
  })
  expect(again.tokens).toBeTruthy()
})

test('a long passphrase with spaces is accepted', async () => {
  const t = newTest()
  const phrase = 'correct horse battery staple on a quiet train'
  expect((await signUp(t, 'phrase@example.test', phrase)).tokens).toBeTruthy()
  expect(
    (
      await signIn(t, {
        email: 'phrase@example.test',
        password: phrase,
        flow: 'signIn',
      })
    ).tokens
  ).toBeTruthy()
})

test('a password longer than the bound is refused', async () => {
  const t = newTest()
  const long = 'a'.repeat(PASSWORD_MAX_LENGTH + 1)
  expect(await refusal(signUp(t, 'long@example.test', long))).toBe(
    'INVALID_PASSWORD'
  )
})

test('an account made under the old rule signs in unchanged', async () => {
  const t = newTest()
  // Uppercase, lowercase and a number, as the old rule asked.
  const old = 'OldRule1pass'
  await signUp(t, 'older@example.test', old)
  const result = await signIn(t, {
    email: 'older@example.test',
    password: old,
    flow: 'signIn',
  })
  expect(result.tokens).toBeTruthy()
  // A wrong password is still refused.
  const wrong = await signIn(t, {
    email: 'older@example.test',
    password: 'oldrule1pass',
    flow: 'signIn',
  }).then(
    () => null,
    (e: unknown) => e
  )
  expect(wrong).toBeInstanceOf(Error)
})

test('the forms say the same rule the server holds', () => {
  expect(passwordMeetsRule('abcdefg')).toBe(false)
  expect(passwordMeetsRule('abcdefgh')).toBe(true)
  expect(passwordMeetsRule('a b c d ')).toBe(true)
  expect(passwordRuleMessage('abcdefg')).toBe('Use at least 8 characters.')
  expect(passwordRuleMessage('a'.repeat(PASSWORD_MAX_LENGTH + 1))).toBe(
    `Use at most ${PASSWORD_MAX_LENGTH} characters.`
  )
  expect(passwordRuleMessage('abcdefgh')).toBeNull()
})

// Sign-up only ever makes a new account: for an email that has a password
// account it answers EMAIL_IN_USE before any password is read, whatever
// password was typed. Signing in to that account is sign-in's work, with
// sign-in's own per-account count of failed attempts.
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof ConvexError ? (e.data as string) : 'error')
  )

test('sign-up for an email that has an account is refused before the password is read', async () => {
  const t = newTest()
  const email = 'taken@example.test'
  const password = 'the right passphrase'
  await signUp(t, email, password)
  const answers: (string | null)[] = []
  for (let attempt = 0; attempt < 30; attempt++)
    answers.push(await failure(signUp(t, email, `other passphrase ${attempt}`)))
  // Refused every time: first as an email in use, then by the count of
  // sign-up attempts for this email. Never an account, never tokens.
  expect(answers.slice(0, 4)).toEqual(Array(4).fill('EMAIL_IN_USE'))
  expect(new Set(answers.slice(4))).toEqual(new Set(['SIGN_UP_RATE_LIMITED']))
  // The account's own password is refused too, and gets no tokens.
  expect(await failure(signUp(t, email, password))).not.toBeNull()
  expect(await t.run((ctx) => ctx.db.query('users').collect())).toHaveLength(1)
  // A fresh window: the account's own password is refused as in use.
  const fresh = newTest()
  await signUp(fresh, email, password)
  expect(await failure(signUp(fresh, email, password))).toBe('EMAIL_IN_USE')
})

test('sign-up never signs in to an account that sign-in refuses for now', async () => {
  const t = newTest()
  const email = 'resting@example.test'
  const password = 'the right passphrase'
  await signUp(t, email, password)
  for (let attempt = 0; attempt < 10; attempt++)
    await signIn(t, {
      email,
      password: `wrong passphrase ${attempt}`,
      flow: 'signIn',
    }).catch(() => null)
  expect(await failure(signIn(t, { email, password, flow: 'signIn' }))).toBe(
    'TOO_MANY_ATTEMPTS'
  )
  expect(await failure(signUp(t, email, password))).toBe('EMAIL_IN_USE')
})

test('sign-in failures answer with one code for an unknown email and a wrong password', async () => {
  const t = newTest()
  await signUp(t, 'known@example.test', 'the right passphrase')
  expect(
    await failure(
      signIn(t, {
        email: 'known@example.test',
        password: 'not this one',
        flow: 'signIn',
      })
    )
  ).toBe('INVALID_CREDENTIALS')
  expect(
    await failure(
      signIn(t, {
        email: 'nobody@example.test',
        password: 'not this one',
        flow: 'signIn',
      })
    )
  ).toBe('INVALID_CREDENTIALS')
})

test('after EMAIL_IN_USE, the form signs in through sign-in, which counts failed attempts', async () => {
  const t = newTest()
  const email = 'returning@example.test'
  const password = 'the right passphrase'
  await signUp(t, email, password)
  // A returning reader on the create form: refused, then signed in.
  expect(await failure(signUp(t, email, password))).toBe('EMAIL_IN_USE')
  expect(
    (await signIn(t, { email, password, flow: 'signIn' })).tokens
  ).toBeTruthy()
  // With another password, each follow-up sign-in is a failed attempt.
  for (let attempt = 0; attempt < 10; attempt++)
    await signIn(t, {
      email,
      password: `wrong passphrase ${attempt}`,
      flow: 'signIn',
    }).catch(() => null)
  expect(await failure(signIn(t, { email, password, flow: 'signIn' }))).toBe(
    'TOO_MANY_ATTEMPTS'
  )
})

test('sign-up attempts are counted per email, with or without an account', async () => {
  const t = newTest()
  for (let attempt = 0; attempt < 5; attempt++)
    await signUp(t, 'counted@example.test', `passphrase ${attempt}`).catch(
      () => null
    )
  expect(
    await failure(signUp(t, 'counted@example.test', 'a fine passphrase'))
  ).toBe('SIGN_UP_RATE_LIMITED')
  // The same count in another case of the address.
  expect(
    await failure(signUp(t, 'COUNTED@example.test', 'a fine passphrase'))
  ).toBe('SIGN_UP_RATE_LIMITED')
  // A password that breaks the rule does not spend the count.
  for (let attempt = 0; attempt < 8; attempt++)
    expect(await failure(signUp(t, 'rule@example.test', 'short'))).toBe(
      'INVALID_PASSWORD'
    )
  expect(
    (await signUp(t, 'rule@example.test', 'a fine passphrase')).tokens
  ).toBeTruthy()
  // Another email is not affected.
  expect(
    (await signUp(t, 'other@example.test', 'a fine passphrase')).tokens
  ).toBeTruthy()
})

test('the bound is 256 characters, counted as the reader sees them', async () => {
  const t = newTest()
  expect(PASSWORD_MAX_LENGTH).toBe(256)
  expect(
    (await signUp(t, 'at-bound@example.test', 'a'.repeat(256))).tokens
  ).toBeTruthy()
  expect(await failure(signUp(t, 'over@example.test', 'a'.repeat(257)))).toBe(
    'INVALID_PASSWORD'
  )
  // Four emoji are four characters, not eight.
  expect(await failure(signUp(t, 'four@example.test', '🙂🙂🙂🙂'))).toBe(
    'INVALID_PASSWORD'
  )
  expect(
    (await signUp(t, 'eight@emoji.test', '🙂🙂🙂🙂🙂🙂🙂🙂')).tokens
  ).toBeTruthy()
})
