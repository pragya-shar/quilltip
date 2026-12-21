/// <reference types="vite/client" />
import { convexAuth } from '@convex-dev/auth/server'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import { Scrypt } from 'lucia'
import { beforeAll, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { hashNewPassword } from '../../convex/lib/passwordWork'
import { api, internal } from '../../convex/_generated/api'
import {
  SIGN_UP_PER_EMAIL_LIMIT,
  SIGN_UP_PER_EMAIL_WINDOW_MS,
} from '../../convex/auth'
import {
  PASSWORD_MAX_LENGTH,
  passwordMeetsRule,
  passwordRuleMessage,
} from '../../lib/validations/password-rules'

// The password rule on the server (convex/auth.ts): at least 8 characters,
// any characters, no rule about letter kinds; the other checks stand.

// Each sign-up and sign-in here hashes a password (scrypt), and a test may
// make thirty of them: give these tests more than the default 5 s on a
// shared runner.
vi.setConfig({ testTimeout: 30_000 })

// Observe the actual SDK configuration without replacing its implementation.
// Omitting the explicit limit otherwise passes while the SDK defaults to ten.
vi.mock(import('@convex-dev/auth/server'), async (importOriginal) => {
  const sdk = await importOriginal()
  return { ...sdk, convexAuth: vi.fn(sdk.convexAuth) }
})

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

test('signup stores the cleaned 50-character name and rejects overflow before looking up an account', async () => {
  const t = newTest()
  const address = (prefix: string) =>
    `${prefix}${String.fromCharCode(64)}example.test`
  const signedUp = (email: string, name: string) =>
    signIn(t, {
      email,
      name,
      password: 'abcdefgh',
      flow: 'signUp',
    })
  const name = 'n'.repeat(50)
  const known = address('known-fixture')
  expect((await signedUp(known, ` ${name}\u202e `)).tokens).toBeTruthy()
  const state = () =>
    t.run(async (ctx) => ({
      names: (await ctx.db.query('users').collect()).map((row) => row.name),
      holds: (await ctx.db.query('rateLimits').collect()).length,
    }))
  const before = await state()
  expect(before.names).toEqual([name])

  for (const email of [known, address('new-fixture')]) {
    expect(await refusal(signedUp(email, name + 'n'))).toBe(
      'SIGN_UP_NAME_TOO_LONG'
    )
  }
  const longEmail = address('e'.repeat(242))
  expect(longEmail).toHaveLength(255)
  expect(await refusal(signedUp(longEmail, name))).toBe(
    'SIGN_UP_EMAIL_TOO_LONG'
  )
  expect(await state()).toEqual(before)
})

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

test('a stored oversized email and name survive sign-in, failure counters and renewal', async () => {
  const t = newTest()
  const old = 'stored-fixture@example.test'
  const oversized = 'x'.repeat(244) + '@example.test'
  const ordinary = 'ordinary-fixture@example.test'
  const password = 'the right passphrase'
  await signUp(t, old, password)
  await signUp(t, ordinary, password)
  await t.run(async (ctx) => {
    const account = (await ctx.db.query('authAccounts').first())!
    await ctx.db.patch(account._id, {
      providerAccountId: oversized,
      emailKey: undefined,
    })
    await ctx.db.patch(account.userId, {
      email: oversized,
      name: 'x'.repeat(51),
    })
  })
  for (const email of [
    oversized,
    ordinary,
    'unknown@example.test',
    'y'.repeat(244) + '@example.test',
  ]) {
    expect(
      await refusal(
        signIn(t, { email, password: 'wrong secret', flow: 'signIn' })
      )
    ).toBe('INVALID_CREDENTIALS')
  }
  await t.run(async (ctx) => {
    const accounts = await ctx.db.query('authAccounts').collect()
    const limits = await ctx.db.query('authRateLimits').collect()
    expect(limits.map((row) => row.identifier).sort()).toEqual(
      accounts.map((account) => account._id).sort()
    )
    expect(new Set(limits.map((row) => row.attemptsLeft))).toEqual(new Set([9]))
  })
  const result = await signIn(t, { email: oversized, password, flow: 'signIn' })
  expect(result.tokens).toBeTruthy()
  const refreshed = await t.action(api.auth.signIn, {
    refreshToken: result.tokens!.refreshToken,
  })
  expect(refreshed.tokens).toBeTruthy()
  await t.run(async (ctx) => {
    const user = (await ctx.db.query('users').first())!
    expect(user).toMatchObject({ email: oversized, name: 'x'.repeat(51) })
    expect(await ctx.db.query('authRateLimits').collect()).toHaveLength(1)
  })
})

test('privileged credential creation checks every stored profile field', async () => {
  const t = newTest()
  const email = 'fixture@example.test'
  const create = (profile: Record<string, string>, id = email) =>
    t.mutation(internal.auth.store, {
      args: {
        type: 'createAccountFromCredentials',
        provider: 'password',
        account: { id },
        profile: {
          username: 'fixture_writer',
          email,
          createdAt: 1,
          updatedAt: 1,
          ...profile,
        },
      },
    })
  const tooLong = 'x'.repeat(244) + '@example.test'
  for (const [fields, code] of [
    [{ name: '😀'.repeat(26) }, 'SIGN_UP_NAME_TOO_LONG'],
    [{ bio: 'x'.repeat(501) }, 'PROFILE_BIO_TOO_LONG'],
    [{ avatar: 'x'.repeat(513) }, 'PROFILE_AVATAR_TOO_LONG'],
    [{ username: 'x'.repeat(31) }, 'PROFILE_HANDLE_INVALID'],
    [{ usernameLower: 'İ'.repeat(30).toLowerCase() }, 'PROFILE_HANDLE_INVALID'],
    [{ email: tooLong }, 'SIGN_UP_EMAIL_TOO_LONG'],
  ] as const) {
    expect(await refusal(create(fields))).toBe(code)
  }
  expect(await refusal(create({}, tooLong))).toBe('SIGN_UP_EMAIL_TOO_LONG')
  await t.run(async (ctx) => {
    expect(await ctx.db.query('users').collect()).toEqual([])
    expect(await ctx.db.query('authAccounts').collect()).toEqual([])
  })
  await create({ name: '😀'.repeat(25) + '\u202e' })
  await t.run(async (ctx) => {
    expect((await ctx.db.query('users').first())?.name).toBe('😀'.repeat(25))
  })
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

// Sign-up makes new accounts. For an email that has a password account it
// answers EMAIL_IN_USE, then SIGN_UP_RATE_LIMITED, whatever the password,
// and the sheet's create form then signs in with sign-in. In-use answers
// are counted per email (case and spaces folded); a new-account answer is
// never counted. The full set: scripts/beta/signup-existing-email.test.ts.
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof ConvexError ? (e.data as string) : 'error')
  )

test('sign-up answers EMAIL_IN_USE, then SIGN_UP_RATE_LIMITED, for an email that has an account, whatever the password', async () => {
  const t = newTest()
  const email = 'taken@example.test'
  const password = 'the right passphrase'
  await signUp(t, email, password)
  const answers: (string | null)[] = []
  for (let attempt = 0; attempt < 30; attempt++)
    answers.push(await failure(signUp(t, email, `other passphrase ${attempt}`)))
  answers.push(await failure(signUp(t, email, password)))
  expect(answers.slice(0, 5)).toEqual(Array(5).fill('EMAIL_IN_USE'))
  expect(new Set(answers.slice(5))).toEqual(new Set(['SIGN_UP_RATE_LIMITED']))
  expect(await t.run((ctx) => ctx.db.query('users').collect())).toHaveLength(1)
})

test('sign-up answers EMAIL_IN_USE while sign-in is resting for the account', async () => {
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
    'INVALID_CREDENTIALS'
  )
  expect(await failure(signUp(t, email, password))).toBe('EMAIL_IN_USE')
})

test('an account stored with capitals is matched as stored: sign-up answers EMAIL_IN_USE', async () => {
  const t = newTest()
  const email = 'Old.Reader@Example.test'
  const password = 'the right passphrase'
  await signUp(t, email, password)
  for (let attempt = 0; attempt < 10; attempt++)
    await signIn(t, {
      email,
      password: `wrong passphrase ${attempt}`,
      flow: 'signIn',
    }).catch(() => null)
  expect(await failure(signIn(t, { email, password, flow: 'signIn' }))).toBe(
    'INVALID_CREDENTIALS'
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

test('after EMAIL_IN_USE, the form signs in with the same password', async () => {
  const t = newTest()
  const email = 'returning@example.test'
  const password = 'the right passphrase'
  await signUp(t, email, password)
  expect(await failure(signUp(t, email, password))).toBe('EMAIL_IN_USE')
  expect(
    (await signIn(t, { email, password, flow: 'signIn' })).tokens
  ).toBeTruthy()
})

test('a new-account answer is never counted: a free address can always sign up', async () => {
  const t = newTest()
  for (let attempt = 0; attempt < 12; attempt++)
    await signUp(t, `someone${attempt}@example.test`, `passphrase ${attempt}`)
  expect(
    (await signUp(t, 'fresh@example.test', 'a fine passphrase')).tokens
  ).toBeTruthy()
  const rows = await t.run((ctx) => ctx.db.query('rateLimits').collect())
  expect(rows.filter((row) => row.key.startsWith('sign-up:'))).toEqual([])
})

test('the count is 5 in-use answers an hour per email, case and spaces folded', async () => {
  expect(SIGN_UP_PER_EMAIL_LIMIT).toBe(5)
  expect(SIGN_UP_PER_EMAIL_WINDOW_MS).toBe(60 * 60 * 1000)
  const t = newTest()
  await signUp(t, 'fold@example.test', 'the right passphrase')
  for (const spelling of [
    ' FOLD@example.test',
    'Fold@Example.test ',
    'fold@example.test',
  ])
    for (let attempt = 0; attempt < 2; attempt++)
      await signUp(t, spelling, `passphrase ${attempt}`).catch(() => null)
  const rows = await t.run((ctx) => ctx.db.query('rateLimits').collect())
  expect(
    rows
      .filter((row) => row.key.startsWith('sign-up:'))
      .map((row) => [row.key, row.count])
  ).toEqual([['sign-up:fold@example.test', 5]])
})
test('each sign-up refusal costs one hash, as a new account does', async () => {
  const t = newTest()
  const hash = vi.spyOn(Scrypt.prototype, 'hash')
  try {
    await signUp(t, 'cost@example.test', 'the right passphrase')
    expect(hash).toHaveBeenCalledTimes(1)
    const answers: (string | null)[] = []
    for (let attempt = 0; attempt < SIGN_UP_PER_EMAIL_LIMIT + 2; attempt++) {
      hash.mockClear()
      answers.push(
        await failure(signUp(t, 'cost@example.test', `passphrase ${attempt}`))
      )
      expect(hash).toHaveBeenCalledTimes(1)
    }
    expect(new Set(answers)).toEqual(
      new Set(['EMAIL_IN_USE', 'SIGN_UP_RATE_LIMITED'])
    )
  } finally {
    hash.mockRestore()
  }
})

test('a password that breaks the rule gets INVALID_PASSWORD, for a new email and one in use', async () => {
  const t = newTest()
  await signUp(t, 'inuse@example.test', 'the right passphrase')
  expect(await failure(signUp(t, 'inuse@example.test', 'short'))).toBe(
    'INVALID_PASSWORD'
  )
  expect(await failure(signUp(t, 'new@example.test', 'short'))).toBe(
    'INVALID_PASSWORD'
  )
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

test('password precheck and SDK agree on the exact refill boundary', async () => {
  const t = newTest()
  const email = 'refill@example.test'
  const password = 'a long passphrase'
  await signUp(t, email, password)
  const now = Date.now() + 1000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const verify = vi.spyOn(Scrypt.prototype, 'verify')
  try {
    const id = await t.run(async (ctx) => {
      const account = (await ctx.db.query('authAccounts').first())!
      return ctx.db.insert('authRateLimits', {
        identifier: account._id,
        attemptsLeft: 0,
        lastAttemptTime: now,
      })
    })
    const login = () => signIn(t, { email, password, flow: 'signIn' })
    const calls = vi.mocked(convexAuth).mock.calls
    const limit = calls[0]?.[0].signIn?.maxFailedAttempsPerHour
    expect(limit).toBe(10)
    const refill = now + Math.ceil(3_600_000 / limit!)
    vi.setSystemTime(refill - 1)
    // Ask the pinned SDK independently, without the action precheck.
    const probe = () =>
      t.mutation(internal.auth.preparedStore, {
        args: {
          type: 'retrieveAccountWithCredentials',
          provider: 'password',
          account: { id: email, secret: '' },
        },
      })
    const beforeProbe = calls.length
    expect(await probe()).toBe('TooManyFailedAttempts')
    // The prepared store creates a separate SDK instance for this operation.
    expect(calls[beforeProbe]?.[0].signIn?.maxFailedAttempsPerHour).toBe(limit)
    expect(await refusal(login())).toBe('INVALID_CREDENTIALS')
    expect(verify).not.toHaveBeenCalled()
    // Action time is explicit even if a previous query result is cached.
    expect(
      (await t.query(internal.auth.passwordForCheck, {
        id: email,
        now: refill - 1,
      })) === false
    ).toBe(true)
    expect(
      typeof (await t.query(internal.auth.passwordForCheck, {
        id: email,
        now: refill,
      }))
    ).toBe('string')
    vi.setSystemTime(refill)
    expect(await login().then((r) => !!r.tokens)).toBe(true)
    expect(verify).toHaveBeenCalledTimes(1)
    expect(await t.run((ctx) => ctx.db.get(id))).toBeNull()
  } finally {
    verify.mockRestore()
    vi.useRealTimers()
  }
})

test('password timing records only kind and whole milliseconds for both verification outcomes', async () => {
  const t = newTest()
  const email = 'timing@example.test'
  const password = 'Synthetic test password'
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    await signUp(t, email, password)
    await refusal(
      signIn(t, {
        flow: 'signIn',
        email,
        password: 'Another synthetic password',
      })
    )
    await signIn(t, { flow: 'signIn', email, password })
    const lines = log.mock.calls.filter(([line]) =>
      String(line).startsWith('password-work ')
    )
    expect(lines.length).toBe(3)
    for (const [index, args] of lines.entries()) {
      const kind = index === 0 ? 'hash' : 'verify'
      expect(
        args.length === 1 &&
          new RegExp('^password-work ' + kind + ' [0-9]+ms$').test(
            String(args[0])
          )
      ).toBe(true)
    }
  } finally {
    log.mockRestore()
  }
})

test('a timing failure leaves password preparation intact and receives no credential', async () => {
  const runMutation = vi.fn(async () => {
    throw new Error('measurement unavailable')
  })
  const password = 'Synthetic timing fixture'
  const hash = await hashNewPassword({ runMutation }, password)
  expect(await new Scrypt().verify(hash, password)).toBe(true)
  expect(runMutation.mock.calls.length).toBe(1)
  const args: unknown[] = runMutation.mock.calls[0]!
  expect(args.length).toBe(2)
  expect(Object.keys(args[1] as object).sort()).toEqual(['kind', 'ms'])
  const timing = args[1] as { kind: unknown; ms: unknown }
  expect(timing.kind === 'hash' && Number.isInteger(timing.ms)).toBe(true)
})

test('password timing omits invalid timing samples and accepts both boundaries', async () => {
  const t = newTest()
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    for (const ms of [-1, 0.5, 60001, NaN, Infinity, 0, 60000]) {
      await t.mutation(internal.auth.passwordTiming, { kind: 'verify', ms })
    }
    expect(log.mock.calls).toEqual([
      ['password-work verify 0ms'],
      ['password-work verify 60000ms'],
    ])
  } finally {
    log.mockRestore()
  }
})
