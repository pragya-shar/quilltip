/// <reference types="vite/client" />
// One account per address whatever its case: the lookup key (ends trimmed,
// ASCII letters in lower case) finds it in every flow; the stored id and the
// user's email stay the address as entered, and mail goes only there. The
// data step sets keys on accounts stored before them, and nothing else.
// convex-test, in memory, with synthetic accounts; nothing reaches a
// deployment.
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  EMAIL_MAX_LENGTH,
  deliveryEmail,
  emailKey,
  signUpAddress,
} from '../../convex/lib/email'
import {
  EMAIL_KEY_PLAN_PAGE,
  INVALID_EMAIL,
  UNKEYED_SCAN_CAP,
} from '../../convex/auth'
import { authTables } from '@convex-dev/auth/server'
import { Scrypt } from 'lucia'

// Each sign-up and sign-in hashes a password (scrypt): more than the
// default 5 s on a shared runner.
vi.setConfig({ testTimeout: 30_000 })

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

const PASSWORD = 'the right passphrase'
const OTHER_PASSWORD = 'another fine passphrase'
const NEW_PASSWORD = 'a brand new passphrase'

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

let sent: { to: string[]; text: string }[] = []
beforeEach(() => {
  sent = []
  process.env.AUTH_RESEND_KEY = 'test-key'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === 'https://api.resend.com/emails') {
        sent.push(JSON.parse(String(init.body)))
        return new Response('{}', { status: 200 })
      }
      throw new Error(`Unexpected fetch ${url}`)
    })
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.AUTH_RESEND_KEY
})

const auth = async (t: T, params: Record<string, string>) => {
  const result = await t.action(api.auth.signIn, {
    provider: 'password',
    params,
  })
  // Lets a scheduled reset email go out.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await t.finishInProgressScheduledFunctions()
  return result
}
const signUp = (t: T, email: string, password = PASSWORD) =>
  auth(t, { email, password, flow: 'signUp' })
const signIn = (t: T, email: string, password = PASSWORD) =>
  auth(t, { email, password, flow: 'signIn' })
const askReset = (t: T, email: string) => auth(t, { email, flow: 'reset' })
const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof ConvexError ? String(e.data) : 'error')
  )
const lastCode = () =>
  /reset code is (\d{8})/.exec(sent.at(-1)?.text ?? '')?.[1]

/** The user id in a session token's subject ("<userId>|<sessionId>"). */
function userOf(token: string): string {
  const payload = token.split('.')[1] ?? ''
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
  return String((JSON.parse(json) as { sub: string }).sub).split('|')[0]!
}
const userOfAnswer = (answer: { tokens?: { token: string } | null }) =>
  answer.tokens ? userOf(answer.tokens.token) : null

/** The stored id, key and user email of every password account. */
const stored = (t: T) =>
  t.run(async (ctx) => {
    const rows = await ctx.db.query('authAccounts').collect()
    return Promise.all(
      rows.map(async (a) => ({
        id: a.providerAccountId,
        key: a.emailKey ?? null,
        email: (await ctx.db.get(a.userId))?.email ?? null,
      }))
    ).then((list) => list.sort((x, y) => x.id.localeCompare(y.id)))
  })

/** The whole dry run, read a page at a time. */
async function planRows(t: T, numItems = 1) {
  const rows = []
  let cursor: string | null = null
  for (;;) {
    const page: {
      rows: {
        accountId: string
        storedId: string
        key: string
        keyed: boolean
        sharesKey: boolean
      }[]
      isDone: boolean
      continueCursor: string
    } = await t.query(internal.auth.planEmailKeys, {
      paginationOpts: { numItems, cursor },
    })
    rows.push(...page.rows)
    if (page.isDone) return rows
    cursor = page.continueCursor
  }
}

/** An account as one stored before lookup keys: made, then its key removed. */
async function storedBeforeKeys(t: T, email: string, password = PASSWORD) {
  const made = await signUp(t, email, password)
  const account = await t.run(async (ctx) => {
    const row = (await ctx.db.query('authAccounts').collect()).find(
      (a) => a.providerAccountId === deliveryEmail(email)
    )!
    await ctx.db.patch(row._id, { emailKey: undefined })
    return row
  })
  return { made, accountId: account._id, userId: account.userId as string }
}

describe('the lookup key and the delivery address', () => {
  test('sign-up keeps the address as entered and keys it; every spelling is that account', async () => {
    const t = newTest()
    const made = await signUp(t, '  Reader@Example.TEST ')
    expect(await stored(t)).toEqual([
      {
        id: 'Reader@Example.TEST',
        key: 'reader@example.test',
        email: 'Reader@Example.TEST',
      },
    ])
    for (const spelling of ['reader@example.test', 'READER@EXAMPLE.TEST '])
      expect(userOfAnswer(await signIn(t, spelling))).toBe(userOfAnswer(made))
    expect(await code(signUp(t, 'reader@example.test'))).toBe('EMAIL_IN_USE')
    expect(await stored(t)).toHaveLength(1)
  })

  test('sign-up bounds the source first and derives the lookup key from its stored spelling', async () => {
    const t = newTest()
    const domain = '@example.test'
    const size = EMAIL_MAX_LENGTH - domain.length
    const accepted =
      'Ab'.repeat(Math.floor(size / 2)) + (size % 2 ? 'C' : '') + domain
    expect(accepted).toHaveLength(EMAIL_MAX_LENGTH)
    expect(await code(signUp(t, 'X' + accepted))).toBe('SIGN_UP_EMAIL_TOO_LONG')
    const expanding = 'İ' + accepted.slice(1)
    expect(expanding).toHaveLength(EMAIL_MAX_LENGTH)
    expect(await code(signUp(t, expanding))).toBe('INVALID_EMAIL')
    expect(await stored(t)).toHaveLength(0)
    const result = await signUp(t, ' ' + accepted + ' ')
    expect(result.tokens).toBeTruthy()
    const [row] = await stored(t)
    expect(row?.id === accepted && row?.email === accepted).toBe(true)
    expect(row?.key === accepted.toLowerCase()).toBe(true)
    expect(row?.key).toHaveLength(EMAIL_MAX_LENGTH)
  })

  test.each([
    ['backfill', EMAIL_MAX_LENGTH],
    ['backfill', EMAIL_MAX_LENGTH + 1],
    ['finish signup', EMAIL_MAX_LENGTH],
    ['finish signup', EMAIL_MAX_LENGTH + 1],
  ] as const)(
    '%s derives the full key from a stored %i-unit identity',
    async (path, size) => {
      const t = newTest()
      const old = await storedBeforeKeys(t, 'LegacyAccount@example.test')
      const domain = '@example.test'
      const legacy = 'Keep' + 'X'.repeat(size - 4 - domain.length) + domain
      const key = legacy.toLowerCase()
      const missing = 'Nope' + legacy.slice(4)
      await t.mutation(internal.auth.endSignUp, { email: missing })
      const input = { accountId: old.accountId, emailKey: missing }
      await expect(
        t.mutation(internal.auth.applyEmailKey, input)
      ).rejects.toThrow()
      expect((await stored(t))[0]?.key).toBeNull()
      await t.run((ctx) =>
        ctx.db.patch(old.accountId, { providerAccountId: legacy })
      )
      if (path === 'backfill') {
        expect(
          await t.mutation(internal.auth.applyEmailKey, {
            accountId: old.accountId,
          })
        ).toBe('keyed')
      } else {
        await t.mutation(internal.auth.endSignUp, { email: legacy })
      }
      const [row] = await stored(t)
      expect(row?.id === legacy && row?.key === key).toBe(true)
      expect(row?.email === 'LegacyAccount@example.test').toBe(true)
      expect(userOfAnswer(await signIn(t, key))).toBe(old.userId)
      const audit = await t.action(
        internal.userFieldLimits.countUserCopiesOverLimit,
        {}
      )
      const count = Number(size > EMAIL_MAX_LENGTH)
      expect(audit.tables.authAccounts?.over).toMatchObject({
        providerAccountId: count,
        emailKey: count,
      })
    }
  )

  test('the key folds A to Z only: no Unicode folding, the address keeps its case', () => {
    expect(emailKey(' Old.Reader@Example.TEST ')).toBe(
      'old.reader@example.test'
    )
    // Full-width, accented and Cyrillic letters keep their form.
    expect(emailKey('Ｒeader@Example.test')).toBe('Ｒeader@example.test')
    expect(emailKey('ÉLAN@Example.test')).toBe('Élan@example.test')
    expect(emailKey('reader@exаmple.test')).toBe('reader@exаmple.test')
    // A Unicode domain and its punycode form are two keys.
    expect(emailKey('a@bücher.example')).not.toBe(
      emailKey('a@xn--bcher-kva.example')
    )
    // U+212A, the Kelvin sign, is not "K": toLowerCase would make it "k".
    expect(emailKey('\u212Aim@example.test')).toBe('\u212Aim@example.test')
    expect(emailKey('\u212Aim@example.test')).not.toBe(
      emailKey('Kim@example.test')
    )
    // Dots and plus tags are part of the address.
    expect(emailKey('Ada.Reader+Tips@Example.test')).toBe(
      'ada.reader+tips@example.test'
    )
    expect(emailKey('Ada.Reader+Tips@Example.test')).not.toBe(
      emailKey('adareader@example.test')
    )
    expect(deliveryEmail('  Old.Reader@Example.TEST ')).toBe(
      'Old.Reader@Example.TEST'
    )
  })

  test('a look-alike address is another account', async () => {
    const t = newTest()
    await signUp(t, 'reader@example.test')
    expect((await signUp(t, 'reader@exаmple.test')).tokens).toBeTruthy()
    expect(await stored(t)).toHaveLength(2)
  })

  test('a reset asked under any spelling mails the address as entered, and resets that account', async () => {
    const t = newTest()
    const made = await signUp(t, 'Mail.Box@Example.test')
    await askReset(t, 'mail.box@EXAMPLE.test')
    expect(sent.map((m) => m.to)).toEqual([['Mail.Box@Example.test']])
    const reset = await auth(t, {
      email: 'MAIL.BOX@example.test',
      code: lastCode()!,
      newPassword: NEW_PASSWORD,
      flow: 'reset-verification',
    })
    expect(userOfAnswer(reset)).toBe(userOfAnswer(made))
    expect(await code(signIn(t, 'mail.box@example.test'))).toBe(
      'INVALID_CREDENTIALS'
    )
    expect(
      userOfAnswer(await signIn(t, 'Mail.Box@Example.test', NEW_PASSWORD))
    ).toBe(userOfAnswer(made))
  })

  test('a reset for an account stored with spaces around its address mails the trimmed address', async () => {
    const t = newTest()
    const { made, accountId, userId } = await storedBeforeKeys(
      t,
      'Old.Box@Example.test'
    )
    // Stored as the code before trimmed ids stored it: spaces kept.
    await t.run(async (ctx) => {
      await ctx.db.patch(accountId, {
        providerAccountId: ' Old.Box@Example.test ',
      })
      await ctx.db.patch(userId as Id<'users'>, {
        email: ' Old.Box@Example.test ',
      })
    })
    await askReset(t, 'old.box@example.test')
    expect(sent.map((m) => m.to)).toEqual([['Old.Box@Example.test']])
    const reset = await auth(t, {
      email: 'OLD.BOX@example.test',
      code: lastCode()!,
      newPassword: NEW_PASSWORD,
      flow: 'reset-verification',
    })
    expect(userOfAnswer(reset)).toBe(userOfAnswer(made))
    // Nothing stored changes: only the mail address is trimmed.
    expect(await stored(t)).toEqual([
      {
        id: ' Old.Box@Example.test ',
        key: null,
        email: ' Old.Box@Example.test ',
      },
    ])
  })

  test('reset mail trims an older stored address and keeps its original case', async () => {
    const t = newTest()
    const email = '  Old.Reader@Example.test '
    const { accountId } = await storedBeforeKeys(t, email)
    await t.run(async (ctx) => {
      const account = (await ctx.db.get(accountId))!
      await ctx.db.patch(accountId, { providerAccountId: email })
      await ctx.db.patch(account.userId, { email })
    })

    await askReset(t, 'old.reader@example.test')
    expect(sent.map((message) => message.to)).toEqual([
      ['Old.Reader@Example.test'],
    ])
    expect(await stored(t)).toEqual([{ id: email, email, key: null }])
  })

  test('a reset under another spelling never writes what was typed', async () => {
    const t = newTest()
    await signUp(t, 'Typed.Not@Example.test')
    const read = () =>
      t.run(async (ctx) => {
        const account = (await ctx.db.query('authAccounts').collect())[0]!
        const user = await ctx.db.get(account.userId)
        return {
          id: account.providerAccountId,
          verified: account.emailVerified ?? null,
          email: user?.email,
        }
      })
    await askReset(t, 'typed.not@EXAMPLE.TEST')
    expect(await read()).toEqual({
      id: 'Typed.Not@Example.test',
      verified: null,
      email: 'Typed.Not@Example.test',
    })
    await auth(t, {
      email: 'TYPED.NOT@example.test',
      code: lastCode()!,
      newPassword: NEW_PASSWORD,
      flow: 'reset-verification',
    })
    // A verified code marks the account's own address, never the typed one.
    const after = await read()
    expect(after.id).toBe('Typed.Not@Example.test')
    expect(after.email).toBe('Typed.Not@Example.test')
    expect([null, 'Typed.Not@Example.test']).toContain(after.verified)
  })

  test('a reset uses the password account address and preserves a different profile email', async () => {
    const t = newTest()
    const { made, userId } = await storedBeforeKeys(t, 'Kim.Box@Example.test')
    // The user's email no longer matches the account (a hand edit, an old
    // record): the account id is the address that signs in.
    await t.run(async (ctx) => {
      await ctx.db.patch(userId as Id<'users'>, {
        email: 'kim.elsewhere@example.test',
      })
    })
    await askReset(t, 'KIM.BOX@example.test')
    // Mail goes to the account's own address only: never to the typed
    // spelling, never to the address the user row held before.
    expect(sent.map((m) => m.to)).toEqual([['Kim.Box@Example.test']])
    const expected = [
      {
        id: 'Kim.Box@Example.test',
        key: null,
        email: 'kim.elsewhere@example.test',
      },
    ]
    expect(await stored(t)).toEqual(expected)
    const reset = await auth(t, {
      email: 'kim.box@example.test',
      code: lastCode()!,
      newPassword: NEW_PASSWORD,
      flow: 'reset-verification',
    })
    expect(userOfAnswer(reset)).toBe(userOfAnswer(made))
    expect(await stored(t)).toEqual(expected)
  })

  test('a reset for an address with no account sends nothing', async () => {
    const t = newTest()
    await signUp(t, 'someone@example.test')
    expect(await askReset(t, 'nobody@example.test')).toEqual({
      tokens: null,
    })
    expect(sent).toEqual([])
  })
})

describe('accounts stored before lookup keys', () => {
  test('before the step, every spelling signs in, and sign-up under any spelling is refused', async () => {
    const t = newTest()
    const old = await storedBeforeKeys(t, 'Old.Reader@Example.test')
    for (const spelling of [
      'Old.Reader@Example.test',
      'old.reader@example.test',
      ' OLD.READER@example.test',
    ])
      expect(userOfAnswer(await signIn(t, spelling))).toBe(old.userId)
    for (const spelling of [
      'old.reader@example.test',
      'Old.Reader@Example.test',
    ])
      expect(await code(signUp(t, spelling, OTHER_PASSWORD))).toBe(
        'EMAIL_IN_USE'
      )
    expect(await stored(t)).toEqual([
      {
        id: 'Old.Reader@Example.test',
        key: null,
        email: 'Old.Reader@Example.test',
      },
    ])
    await askReset(t, 'old.reader@example.test')
    expect(sent.map((m) => m.to)).toEqual([['Old.Reader@Example.test']])
  })

  test('the dry run lists the accounts to key and writes nothing', async () => {
    const t = newTest()
    await signUp(t, 'plain@example.test')
    const old = await storedBeforeKeys(t, 'Old.Reader@Example.test')
    const before = await stored(t)
    // One row a page: the dry run pages, and accounts with no key come first.
    expect(await planRows(t, 1)).toEqual([
      {
        accountId: old.accountId,
        storedId: 'Old.Reader@Example.test',
        key: 'old.reader@example.test',
        keyed: false,
        sharesKey: false,
      },
      {
        accountId: expect.any(String),
        storedId: 'plain@example.test',
        key: 'plain@example.test',
        keyed: true,
        sharesKey: false,
      },
    ])
    expect(await stored(t)).toEqual(before)
  })

  test('the step sets the key only: the stored id, the email and the session stay', async () => {
    const t = newTest()
    const old = await storedBeforeKeys(t, 'Kept.Session@Example.test')
    const refreshToken = old.made.tokens!.refreshToken
    expect(
      await t.mutation(internal.auth.applyEmailKey, {
        accountId: old.accountId,
      })
    ).toBe('keyed')
    expect(await stored(t)).toEqual([
      {
        id: 'Kept.Session@Example.test',
        key: 'kept.session@example.test',
        email: 'Kept.Session@Example.test',
      },
    ])
    const refreshed = await t.action(api.auth.signIn, { refreshToken })
    expect(userOfAnswer(refreshed)).toBe(old.userId)
    expect(userOfAnswer(await signIn(t, 'kept.session@example.test'))).toBe(
      old.userId
    )
    expect(
      await t.mutation(internal.auth.applyEmailKey, {
        accountId: old.accountId,
      })
    ).toBe('already-keyed')
  })

  test('two accounts that differ only by case: each opens only its own, before and after the step', async () => {
    const t = newTest()
    const lower = await signUp(t, 'twice@example.test', PASSWORD)
    const upper = await storedBeforeKeys(
      t,
      'other@example.test',
      OTHER_PASSWORD
    )
    // The second account was stored, before keys, as "Twice@Example.test".
    await t.run(async (ctx) => {
      await ctx.db.patch(upper.accountId, {
        providerAccountId: 'Twice@Example.test',
      })
      await ctx.db.patch(upper.userId as Id<'users'>, {
        email: 'Twice@Example.test',
      })
    })
    // Before the step the dry run shows the account with no key sharing
    // the key of the other.
    expect(
      (await planRows(t, 10)).map((r) => [r.storedId, r.keyed, r.sharesKey])
    ).toEqual([
      ['Twice@Example.test', false, true],
      ['twice@example.test', true, false],
    ])
    for (const phase of ['before the step', 'after the step']) {
      if (phase === 'after the step')
        expect(
          await t.mutation(internal.auth.applyEmailKey, {
            accountId: upper.accountId,
          })
        ).toBe('shared')
      // Each with its exact address and its own password.
      expect(userOfAnswer(await signIn(t, 'twice@example.test')), phase).toBe(
        userOfAnswer(lower)
      )
      expect(
        userOfAnswer(await signIn(t, 'Twice@Example.test', OTHER_PASSWORD)),
        phase
      ).toBe(upper.userId)
      // Never the other's account: not with its own password on the other's
      // address, and not under a third spelling.
      for (const [email, password] of [
        ['Twice@Example.test', PASSWORD],
        ['twice@example.test', OTHER_PASSWORD],
        ['TWICE@EXAMPLE.TEST', PASSWORD],
        ['TWICE@EXAMPLE.TEST', OTHER_PASSWORD],
      ] as const)
        expect(await code(signIn(t, email, password)), phase).toBe(
          'INVALID_CREDENTIALS'
        )
      expect(await code(signUp(t, 'TWICE@EXAMPLE.TEST')), phase).toBe(
        'EMAIL_IN_USE'
      )
    }
    // A reset under a third spelling sends nothing; under an exact address,
    // only to that account's own address.
    sent = []
    await askReset(t, 'TWICE@EXAMPLE.TEST')
    expect(sent).toEqual([])
    await askReset(t, 'Twice@Example.test')
    expect(sent.map((m) => m.to)).toEqual([['Twice@Example.test']])
    expect(
      await t.run((ctx) => ctx.db.query('authAccounts').collect())
    ).toHaveLength(2)
  })

  test('the dry run and the step are internal functions', async () => {
    const {
      planEmailKeys,
      applyEmailKey,
      passwordAccountId,
      resetDeliveryAddress,
    } = await import('../../convex/auth')
    for (const fn of [
      planEmailKeys,
      applyEmailKey,
      passwordAccountId,
      resetDeliveryAddress,
    ] as unknown as {
      isInternal?: boolean
      isPublic?: boolean
    }[]) {
      expect(fn.isInternal).toBe(true)
      expect(fn.isPublic).toBeFalsy()
    }
  })
})

describe('the moment between an account and its key', () => {
  test('a new account has its key once sign-up returns', async () => {
    const t = newTest()
    await signUp(t, 'New.Reader@Example.test')
    expect((await stored(t))[0]!.key).toBe('new.reader@example.test')
  })

  test('between creation and key, sign-in and reset find the account, and the hold refuses other spellings', async () => {
    const t = newTest()
    // The state between the library's insert and `endSignUp`: the account
    // without its key, and the sign-up's hold still taken.
    const made = await storedBeforeKeys(t, 'Gap.Reader@Example.test')
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'sign-up-claim:gap.reader@example.test',
        windowStart: Date.now(),
        count: 1,
      })
    )
    expect(userOfAnswer(await signIn(t, 'gap.reader@example.test'))).toBe(
      made.userId
    )
    await askReset(t, 'GAP.READER@example.test')
    expect(sent.map((m) => m.to)).toEqual([['Gap.Reader@Example.test']])
    expect(
      await code(signUp(t, 'gap.reader@EXAMPLE.test', OTHER_PASSWORD))
    ).toBe('EMAIL_IN_USE')
    expect(await stored(t)).toHaveLength(1)
  })
})

describe('two sign-ups at once for two spellings of one address', () => {
  for (const [first, second] of [
    ['Race@Example.test', 'race@example.test'],
    ['race@example.test', 'Race@Example.test'],
  ] as const)
    test(`one account when ${first} and ${second} sign up together`, async () => {
      const t = newTest()
      const answers = await Promise.all([
        code(signUp(t, first, PASSWORD)),
        code(signUp(t, second, OTHER_PASSWORD)),
      ])
      expect(answers.filter((a) => a === null)).toHaveLength(1)
      expect(answers.filter((a) => a === 'EMAIL_IN_USE')).toHaveLength(1)
      const accounts = await stored(t)
      expect(accounts).toHaveLength(1)
      expect(accounts[0]!.key).toBe('race@example.test')
    })
})

describe('no new signal: every kind of address gets the base answer and work', () => {
  // exact: the stored address; by key: another spelling of one account;
  // group: a spelling shared by two accounts; none: no account.
  const KINDS = {
    exact: 'exact@example.test',
    byKey: 'bykey@example.test',
    group: 'TWICE@EXAMPLE.TEST',
    none: 'nobody@example.test',
  } as const
  async function world() {
    const t = newTest()
    await signUp(t, 'exact@example.test')
    await signUp(t, 'ByKey@Example.test')
    await signUp(t, 'twice@example.test')
    const upper = await storedBeforeKeys(t, 'other@example.test')
    await t.run((ctx) =>
      ctx.db.patch(upper.accountId, { providerAccountId: 'Twice@Example.test' })
    )
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('rateLimits').collect())
        await ctx.db.delete(row._id)
    })
    sent = []
    return t
  }

  test('sign-in with a wrong password: one code for all four; a hash only where the base checks a stored one', async () => {
    const t = await world()
    const verify = vi.spyOn(Scrypt.prototype, 'verify')
    const seen: Record<string, [string | null, number]> = {}
    for (const [kind, email] of Object.entries(KINDS)) {
      verify.mockClear()
      seen[kind] = [
        await code(signIn(t, email, 'not the passphrase')),
        verify.mock.calls.length,
      ]
    }
    verify.mockRestore()
    expect(seen).toEqual({
      exact: ['INVALID_CREDENTIALS', 1],
      byKey: ['INVALID_CREDENTIALS', 1],
      group: ['INVALID_CREDENTIALS', 0],
      none: ['INVALID_CREDENTIALS', 0],
    })
  })

  test('sign-up: an address that names any account is in use, with one hash, like a new account', async () => {
    const t = await world()
    const hash = vi.spyOn(Scrypt.prototype, 'hash')
    const seen: Record<string, [string | null, number]> = {}
    for (const [kind, email] of Object.entries(KINDS)) {
      hash.mockClear()
      seen[kind] = [
        await code(signUp(t, email, OTHER_PASSWORD)),
        hash.mock.calls.length,
      ]
    }
    hash.mockRestore()
    expect(seen).toEqual({
      exact: ['EMAIL_IN_USE', 1],
      byKey: ['EMAIL_IN_USE', 1],
      group: ['EMAIL_IN_USE', 1],
      none: [null, 1],
    })
  })

  test('reset: the same answer for all four; mail only to the one account named, at its own address', async () => {
    const t = await world()
    const seen: Record<string, [unknown, string[][]]> = {}
    for (const [kind, email] of Object.entries(KINDS)) {
      sent = []
      seen[kind] = [await askReset(t, email), sent.map((m) => m.to)]
    }
    expect(seen).toEqual({
      exact: [{ tokens: null }, [['exact@example.test']]],
      byKey: [{ tokens: null }, [['ByKey@Example.test']]],
      group: [{ tokens: null }, []],
      none: [{ tokens: null }, []],
    })
  })
})

describe("the key on the auth library's table", () => {
  test('the table keeps every field and index the library defines', () => {
    // convex/schema.ts copies the library's authAccounts and adds the key.
    // A library upgrade that adds or changes a field or an index must reach
    // the copy too, or the library's own reads and writes fail.
    type Table = {
      ' indexes'(): { indexDescriptor: string; fields: string[] }[]
      validator: { fields: object }
    }
    const ours: Table = schema.tables.authAccounts
    const library: Table = authTables.authAccounts
    const indexes = (table: Table) =>
      table[' indexes']().map(
        (i) => `${i.indexDescriptor}(${i.fields.join(',')})`
      )
    expect(indexes(ours)).toEqual(expect.arrayContaining(indexes(library)))
    const fields = (table: Table) =>
      table.validator.fields as Record<string, unknown>
    for (const [name, validator] of Object.entries(fields(library)))
      expect(JSON.stringify(fields(ours)[name])).toBe(JSON.stringify(validator))
    expect(indexes(ours)).toContain('providerAndEmailKey(provider,emailKey)')
  })

  const keyed = (t: T, key: string) =>
    t.run(async (ctx) =>
      (
        await ctx.db
          .query('authAccounts')
          .withIndex('providerAndEmailKey', (q) =>
            q.eq('provider', 'password').eq('emailKey', key)
          )
          .collect()
      ).map((a) => a.providerAccountId)
    )

  test('sign-in, a session refresh, a reset and a password change leave the key in place', async () => {
    const t = newTest()
    const made = await signUp(t, 'Kept.Key@Example.test')
    const check = async () => {
      expect(await keyed(t, 'kept.key@example.test')).toEqual([
        'Kept.Key@Example.test',
      ])
    }
    await signIn(t, 'kept.key@example.test')
    await check()
    await t.action(api.auth.signIn, {
      refreshToken: made.tokens!.refreshToken,
    })
    await check()
    await askReset(t, 'Kept.Key@Example.test')
    await check()
    await auth(t, {
      email: 'KEPT.KEY@example.test',
      code: lastCode()!,
      newPassword: NEW_PASSWORD,
      flow: 'reset-verification',
    })
    await check()
    expect(
      userOfAnswer(await signIn(t, 'kept.key@example.test', NEW_PASSWORD))
    ).toBe(userOfAnswer(made))
    await check()
  })
})

describe('the step', () => {
  test('running it twice changes nothing the second time', async () => {
    const t = newTest()
    await storedBeforeKeys(t, 'One@Example.test')
    await storedBeforeKeys(t, 'Two@Example.test')
    const toKey = (await planRows(t)).filter((r) => !r.keyed)
    expect(toKey).toHaveLength(2)
    for (const row of toKey)
      expect(
        await t.mutation(internal.auth.applyEmailKey, {
          accountId: row.accountId as Id<'authAccounts'>,
        })
      ).toBe('keyed')
    const after = await stored(t)
    for (const row of toKey)
      expect(
        await t.mutation(internal.auth.applyEmailKey, {
          accountId: row.accountId as Id<'authAccounts'>,
        })
      ).toBe('already-keyed')
    expect(await stored(t)).toEqual(after)
    expect((await planRows(t)).every((r) => r.keyed)).toBe(true)
  })

  test('each answer says what happened: missing, not a password account, already keyed', async () => {
    const t = newTest()
    const old = await storedBeforeKeys(t, 'Answers@Example.test')
    const other = await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        email: 'passkey@example.test',
        username: 'passkey_user',
        createdAt: 1,
        updatedAt: 1,
      })
      const passkey = await ctx.db.insert('authAccounts', {
        userId,
        provider: 'passkey',
        providerAccountId: 'Passkey@Example.test',
      })
      const gone = await ctx.db.insert('authAccounts', {
        userId,
        provider: 'password',
        providerAccountId: 'gone@example.test',
      })
      await ctx.db.delete(gone)
      return { passkey, gone }
    })
    const apply = (accountId: Id<'authAccounts'>) =>
      t.mutation(internal.auth.applyEmailKey, { accountId })
    expect(await apply(other.gone)).toBe('missing')
    expect(await apply(other.passkey)).toBe('not-password')
    expect(await apply(old.accountId)).toBe('keyed')
    expect(await apply(old.accountId)).toBe('already-keyed')
    const passkey = await t.run((ctx) => ctx.db.get(other.passkey))
    expect(passkey?.emailKey).toBeUndefined()
  })

  test('a key another account already has: the answer is shared, the addresses stay, and nobody gains access', async () => {
    const t = newTest()
    const lower = await signUp(t, 'shared@example.test', PASSWORD)
    const old = await storedBeforeKeys(t, 'other@example.test', OTHER_PASSWORD)
    await t.run(async (ctx) => {
      await ctx.db.patch(old.accountId, {
        providerAccountId: 'Shared@Example.test',
      })
      await ctx.db.patch(old.userId as Id<'users'>, {
        email: 'Shared@Example.test',
      })
    })
    expect(
      await t.mutation(internal.auth.applyEmailKey, {
        accountId: old.accountId,
      })
    ).toBe('shared')
    expect(await stored(t)).toEqual([
      {
        id: 'shared@example.test',
        key: 'shared@example.test',
        email: 'shared@example.test',
      },
      {
        id: 'Shared@Example.test',
        key: 'shared@example.test',
        email: 'Shared@Example.test',
      },
    ])
    expect(
      (await planRows(t)).map((r) => [r.storedId, r.sharesKey]).sort()
    ).toEqual([
      ['Shared@Example.test', true],
      ['shared@example.test', true],
    ])
    expect(userOfAnswer(await signIn(t, 'shared@example.test'))).toBe(
      userOfAnswer(lower)
    )
    expect(
      userOfAnswer(await signIn(t, 'Shared@Example.test', OTHER_PASSWORD))
    ).toBe(old.userId)
    for (const password of [PASSWORD, OTHER_PASSWORD])
      expect(await code(signIn(t, 'SHARED@EXAMPLE.TEST', password))).toBe(
        'INVALID_CREDENTIALS'
      )
  })

  test('a sign-in racing the step enters the right account', async () => {
    const t = newTest()
    const old = await storedBeforeKeys(t, 'Racing.Step@Example.test')
    const [answer, step] = await Promise.all([
      signIn(t, 'racing.step@example.test'),
      t.mutation(internal.auth.applyEmailKey, { accountId: old.accountId }),
    ])
    expect(step).toBe('keyed')
    expect(userOfAnswer(answer)).toBe(old.userId)
    expect(userOfAnswer(await signIn(t, 'RACING.STEP@example.test'))).toBe(
      old.userId
    )
  })
})

describe('the scan of accounts not yet keyed is capped', () => {
  test(`beyond ${UNKEYED_SCAN_CAP} unkeyed accounts: no guess, the base answers, and an alert`, async () => {
    const t = newTest()
    const made = await signUp(t, 'Exact.Reader@Example.test')
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('authAccounts').collect())
        await ctx.db.patch(row._id, { emailKey: undefined })
      for (let i = 0; i < UNKEYED_SCAN_CAP; i++) {
        const userId = await ctx.db.insert('users', {
          email: `filler${i}@example.test`,
          username: `filler_${i}`,
          createdAt: 1,
          updatedAt: 1,
        })
        await ctx.db.insert('authAccounts', {
          userId,
          provider: 'password',
          providerAccountId: `filler${i}@example.test`,
        })
      }
    })
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    // The exact address still opens its account: no scan is needed.
    expect(userOfAnswer(await signIn(t, 'Exact.Reader@Example.test'))).toBe(
      userOfAnswer(made)
    )
    expect(alert).not.toHaveBeenCalled()
    // Another spelling cannot be resolved without reading past the cap.
    expect(await code(signIn(t, 'exact.reader@example.test'))).toBe(
      'INVALID_CREDENTIALS'
    )
    await askReset(t, 'exact.reader@example.test')
    expect(sent).toEqual([])
    expect(
      await code(signUp(t, 'exact.reader@example.test', OTHER_PASSWORD))
    ).toBe('ACCOUNT_LOOKUP_UNAVAILABLE')
    expect(alert).toHaveBeenCalled()
    for (const call of alert.mock.calls)
      expect(JSON.stringify(call)).not.toMatch(/exact\.reader/i)
    alert.mockRestore()
    expect(
      (await stored(t)).filter((a) => /exact\.reader/i.test(a.id))
    ).toHaveLength(1)
  }, 120_000)
})

describe('one key for the count and the lookup', () => {
  test('refusals are counted under the lookup key; a non-ASCII letter keeps its case in both', async () => {
    const t = newTest()
    await signUp(t, 'ÉLAN@Example.test')
    for (const spelling of ['Élan@example.test', 'ÉLAN@EXAMPLE.TEST'])
      expect(await code(signUp(t, spelling, OTHER_PASSWORD))).toBe(
        'EMAIL_IN_USE'
      )
    // Lower-case "é" is another address for both the lookup and the count.
    expect(await code(signUp(t, 'élan@example.test', OTHER_PASSWORD))).toBe(
      null
    )
    const counts = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimits').collect()).map((r) => [r.key, r.count])
    )
    expect(counts).toEqual([['sign-up:Élan@example.test', 2]])
  })
})

describe('finding a user by email for the test-account flag', () => {
  test('a mixed-case address as entered is found under any spelling', async () => {
    const t = newTest()
    const made = await signUp(t, 'Mixed.Case@Example.test')
    const flagged = await t.mutation(internal.testAccounts.setTestAccount, {
      email: 'mixed.case@example.test',
      isTestAccount: true,
    })
    expect(flagged.userId).toBe(userOfAnswer(made))
  })

  test('a spelling that names two accounts chooses neither; each exact address finds its own', async () => {
    const t = newTest()
    const lower = await signUp(t, 'pair@example.test')
    const upper = await storedBeforeKeys(t, 'other@example.test')
    await t.run(async (ctx) => {
      await ctx.db.patch(upper.accountId, {
        providerAccountId: 'Pair@Example.test',
      })
      await ctx.db.patch(upper.userId as Id<'users'>, {
        email: 'Pair@Example.test',
      })
    })
    const flag = (email: string) =>
      t.mutation(internal.testAccounts.setTestAccount, {
        email,
        isTestAccount: true,
      })
    await expect(flag('PAIR@EXAMPLE.TEST')).rejects.toThrow(
      'more than one account'
    )
    const flagged = await t.run(async (ctx) =>
      (await ctx.db.query('users').collect()).filter((u) => u.isTestAccount)
    )
    expect(flagged).toEqual([])
    expect((await flag('pair@example.test')).userId).toBe(userOfAnswer(lower))
    expect((await flag('Pair@Example.test')).userId).toBe(upper.userId)
  })

  test(`beyond ${UNKEYED_SCAN_CAP} unkeyed accounts, a spelling that needs the scan is refused for that reason`, async () => {
    const t = newTest()
    const made = await storedBeforeKeys(t, 'Flag.Reader@Example.test')
    await t.run(async (ctx) => {
      for (let i = 0; i < UNKEYED_SCAN_CAP; i++) {
        const userId = await ctx.db.insert('users', {
          email: `flagfiller${i}@example.test`,
          username: `flagfiller_${i}`,
          createdAt: 1,
          updatedAt: 1,
        })
        await ctx.db.insert('authAccounts', {
          userId,
          provider: 'password',
          providerAccountId: `flagfiller${i}@example.test`,
        })
      }
    })
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    const flag = (email: string) =>
      t.mutation(internal.testAccounts.setTestAccount, {
        email,
        isTestAccount: true,
      })
    await expect(flag('flag.reader@example.test')).rejects.toThrow(
      'Too many accounts have no lookup key'
    )
    alert.mockRestore()
    // The exact address needs no scan.
    expect((await flag('Flag.Reader@Example.test')).userId).toBe(made.userId)
  }, 120_000)
})

describe('one key for every count', () => {
  test('reset requests are counted under the lookup key: the Kelvin sign does not spend the count of "k"', async () => {
    const t = newTest()
    await signUp(t, 'kim@example.test')
    for (let i = 0; i < 3; i++) await askReset(t, '\u212Aim@example.test')
    expect(sent).toEqual([])
    await askReset(t, 'kim@example.test')
    expect(sent.map((m) => m.to)).toEqual([['kim@example.test']])
    const counts = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimits').collect())
        .filter(
          (r) =>
            r.key.startsWith('password-reset:') &&
            r.key !== 'password-reset:global' &&
            r.key !== 'password-reset:intake'
        )
        .map((r) => [r.key, r.count])
        .sort()
    )
    expect(counts).toEqual([
      ['password-reset:kim@example.test', 1],
      ['password-reset:\u212Aim@example.test', 3],
    ])
  })
})

describe('reset requests that are not addresses', () => {
  test('share one count, whatever their length', async () => {
    const t = newTest()
    for (const typed of ['not an address', 'x'.repeat(5000), 'a@b'])
      await askReset(t, typed)
    await askReset(t, 'Real.Reader@Example.test')
    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimits').collect())
        .filter((r) => r.key.startsWith('password-reset:'))
        .map((r) => [r.key, r.count])
        .sort()
    )
    expect(keys).toEqual([
      ['password-reset:intake', 4],
      ['password-reset:invalid', 3],
      ['password-reset:real.reader@example.test', 1],
    ])
  })
})

describe('the dry run pages', () => {
  test(`a page holds at most ${EMAIL_KEY_PLAN_PAGE} rows, however many are asked for`, async () => {
    const t = newTest()
    await t.run(async (ctx) => {
      for (let i = 0; i <= EMAIL_KEY_PLAN_PAGE; i++) {
        const userId = await ctx.db.insert('users', {
          email: `page${i}@example.test`,
          username: `page_${i}`,
          createdAt: 1,
          updatedAt: 1,
        })
        await ctx.db.insert('authAccounts', {
          userId,
          provider: 'password',
          providerAccountId: `page${i}@example.test`,
        })
      }
    })
    const first = await t.query(internal.auth.planEmailKeys, {
      paginationOpts: { numItems: 10 * EMAIL_KEY_PLAN_PAGE, cursor: null },
    })
    expect(first.rows).toHaveLength(EMAIL_KEY_PLAN_PAGE)
    expect(first.isDone).toBe(false)
    expect(await planRows(t, 10 * EMAIL_KEY_PLAN_PAGE)).toHaveLength(
      EMAIL_KEY_PLAN_PAGE + 1
    )
  })

  test('each page names the cursor it was read from, so the helper can check the chain', async () => {
    const t = newTest()
    for (const email of ['one@example.test', 'two@example.test'])
      await signUp(t, email)
    const page = (cursor: string | null) =>
      t.query(internal.auth.planEmailKeys, {
        paginationOpts: { numItems: 1, cursor },
      })
    const first = await page(null)
    expect(first.startCursor).toBeNull()
    const second = await page(first.continueCursor)
    expect(second.startCursor).toBe(first.continueCursor)
  })
})

describe('a reset mail queued across a deploy or a rollback', () => {
  // Earlier code queued and accepted `{ to: v.string(), code: v.string() }`,
  // with `to` the exact stored id. A job whose arguments fail validation
  // prints them, the code among them, to the deployment's log; so both sides
  // queue and accept one shape. Dummy addresses and codes only.
  test('a reset queues { to, code } with the stored id: the shape earlier code accepts', async () => {
    const t = newTest()
    await signUp(t, 'Queued.Reader@Example.test')
    await t.action(api.auth.signIn, {
      provider: 'password',
      params: { email: 'queued.reader@EXAMPLE.test', flow: 'reset' },
    })
    const jobs = await t.run((ctx) =>
      ctx.db.system.query('_scheduled_functions').collect()
    )
    const queued = jobs.filter((job) => job.name.includes('sendResetEmail'))
    expect(queued).toHaveLength(1)
    const args = queued[0]!.args[0] as Record<string, unknown>
    expect(Object.keys(args).sort()).toEqual(['code', 'to'])
    expect(args.to).toBe('Queued.Reader@Example.test')
    expect(typeof args.code).toBe('string')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await t.finishInProgressScheduledFunctions()
    expect(sent.map((m) => m.to)).toEqual([['Queued.Reader@Example.test']])
  })

  test('a job queued by earlier code, or by the previous release, mails only the stored address; no code or address in a log line', async () => {
    const t = newTest()
    const old = await storedBeforeKeys(t, 'Queue.Old@Example.test')
    // An older account whose email was stored with spaces at either end.
    await t.run((ctx) =>
      ctx.db.patch(old.userId as Id<'users'>, {
        email: ' Queue.Old@Example.test ',
      })
    )
    const CODE = '24681357'
    const lines: string[] = []
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) =>
        vi
          .spyOn(console, method)
          .mockImplementation((...parts: unknown[]) =>
            lines.push(JSON.stringify(parts))
          )
    )
    const run = (args: { to?: string; accountId?: string; code: string }) =>
      t.action(internal.passwordReset.sendResetEmail, args)
    try {
      // Queued by earlier code (the stored id as `to`).
      await run({ to: 'Queue.Old@Example.test', code: CODE })
      // Queued by the previous release of this line.
      await run({ accountId: 'Queue.Old@Example.test', code: CODE })
      // Not an exact stored id, or no id: nothing is sent.
      await run({ to: 'queue.old@example.test', code: CODE })
      await run({ code: CODE })
      // The mail provider refuses: logged without the code or the address.
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status: 500 }))
      )
      await run({ to: 'Queue.Old@Example.test', code: CODE })
    } finally {
      spies.forEach((spy) => spy.mockRestore())
    }
    expect(sent.map((m) => m.to)).toEqual([
      ['Queue.Old@Example.test'],
      ['Queue.Old@Example.test'],
    ])
    expect(sent.every((m) => m.text.includes(CODE))).toBe(true)
    expect(lines.some((line) => line.includes('email not sent'))).toBe(true)
    expect(lines.filter((line) => line.includes(CODE))).toEqual([])
    expect(lines.filter((line) => /queue\.old/i.test(line))).toEqual([])
  })
})

describe('sign-up takes one plain address', () => {
  test('the rule: a comma, angle brackets or a control character anywhere refuses it', () => {
    for (const bad of [
      'a@example.test,b@example.test',
      'Kim <kim@example.test>',
      '<kim@example.test>',
      'kim@example.test>',
      'kim\u0000@example.test',
      'kim@exa\nmple.test',
      'kim\u0007@example.test',
      'kim@example.test\u007f',
      'kim @example.test',
      'kim@example',
      'not an address',
      '',
    ])
      expect(signUpAddress(bad), JSON.stringify(bad)).toBeNull()
    expect(signUpAddress(42)).toBeNull()
    // Ends are trimmed, case and the rest are kept.
    expect(signUpAddress('  Kim.Box+news@Example.test ')).toBe(
      'Kim.Box+news@Example.test'
    )
    expect(signUpAddress("o'neil@example.test")).toBe("o'neil@example.test")
  })

  test('the server refuses them with one code, makes no account, counts nothing and sends nothing', async () => {
    const t = newTest()
    for (const bad of [
      'a@example.test,b@example.test',
      'Kim <kim@example.test>',
      'kim@exa\nmple.test',
      'kim\u0001@example.test',
    ])
      expect(await code(signUp(t, bad)), JSON.stringify(bad)).toBe(
        INVALID_EMAIL
      )
    const counts = await t.run(async (ctx) => ({
      accounts: (await ctx.db.query('authAccounts').collect()).length,
      users: (await ctx.db.query('users').collect()).length,
    }))
    expect(counts).toEqual({ accounts: 0, users: 0 })
    expect(sent).toEqual([])
    // A plain address still makes its account.
    expect(userOfAnswer(await signUp(t, 'kim@example.test'))).not.toBeNull()
  })

  test('an address already in use with a comma added is refused for its shape, not as in use', async () => {
    const t = newTest()
    await signUp(t, 'kim@example.test')
    expect(await code(signUp(t, 'kim@example.test,'))).toBe(INVALID_EMAIL)
  })
})
