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
import { deliveryEmail, emailKey } from '../../convex/lib/email'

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
    const plan = await t.query(internal.auth.planEmailKeys, {})
    expect(plan).toEqual({
      accounts: 2,
      key: [
        {
          accountId: old.accountId,
          storedId: 'Old.Reader@Example.test',
          key: 'old.reader@example.test',
        },
      ],
      decide: [],
    })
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
    ).toBe('left')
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
    const plan = await t.query(internal.auth.planEmailKeys, {})
    expect(plan.decide).toHaveLength(1)
    expect(plan.decide[0]!.key).toBe('twice@example.test')
    expect(plan.decide[0]!.accounts.map((a) => a.storedId).sort()).toEqual([
      'Twice@Example.test',
      'twice@example.test',
    ])
    for (const phase of ['before the step', 'after the step']) {
      if (phase === 'after the step')
        expect(
          await t.mutation(internal.auth.applyEmailKey, {
            accountId: upper.accountId,
          })
        ).toBe('keyed')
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
