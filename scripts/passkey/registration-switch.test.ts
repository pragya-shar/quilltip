/// <reference types="vite/client" />
/**
 * Making a passkey is closed unless the deployment sets
 * `PASSKEY_REGISTRATION=open` (convex/passkeys.ts `registrationOpen`).
 * Every entry that begins or completes a registration, or adds a passkey to
 * an account, refuses with PASSKEY_UNAVAILABLE before it writes anything.
 * Signing in with a passkey already made is not gated.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { convexTest } from 'convex-test'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { newAccountSalt } from '../../convex/lib/passkey/account'
import { createCredential, getAssertion } from './authenticator'

const modules = import.meta.glob('../../convex/**/*.ts')
const ORIGIN = 'http://localhost:4510'
const RP = 'localhost'
const PASSWORD = 'Correct-horse-9'
const SPONSOR = Keypair.random().publicKey()

beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { extractable: true })
  process.env.JWT_PRIVATE_KEY = (await exportPKCS8(keys.privateKey))
    .trimEnd()
    .replace(/\n/g, ' ')
  process.env.JWKS = JSON.stringify({
    keys: [{ use: 'sig', ...(await exportJWK(keys.publicKey)) }],
  })
  process.env.CONVEX_SITE_URL = 'https://backend.example.test'
  process.env.SITE_URL = ORIGIN
})

const KEYS = [
  'SPONSOR_PUBLIC_KEY',
  'SPONSOR_ENABLED',
  'PASSKEY_REGISTRATION',
  'PASSKEY_ADD',
]
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  // Scheduled deploys wait: nothing here deploys.
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  // The sponsor's key is set, as it may be for another purpose; the sponsor
  // itself is not on. Only the switch decides.
  process.env.SPONSOR_PUBLIC_KEY = SPONSOR
  delete process.env.SPONSOR_ENABLED
  delete process.env.PASSKEY_REGISTRATION
  // Adds open here, so this file's add tests see the registration switch
  // alone; the add switch has its own tests (passkeys.test.ts).
  process.env.PASSKEY_ADD = 'open'
})
afterEach(() => {
  vi.useRealTimers()
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const open = () => (process.env.PASSKEY_REGISTRATION = 'open')
const close = () => delete process.env.PASSKEY_REGISTRATION

const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

async function code(p: Promise<unknown>): Promise<string | null> {
  return p.then(
    () => null,
    (e: unknown) => {
      const data = (e as { data?: unknown }).data
      if (data && typeof data === 'object' && 'code' in data) {
        return String((data as { code: unknown }).code)
      }
      return `UNEXPECTED: ${(e as Error).message}`
    }
  )
}

async function counts(t: T) {
  return t.run(async (ctx) => ({
    users: (await ctx.db.query('users').collect()).length,
    credentials: (await ctx.db.query('passkeyCredentials').collect()).length,
    challenges: (await ctx.db.query('passkeyChallenges').collect()).length,
    limits: (await ctx.db.query('rateLimits').collect()).length,
  }))
}

/** A caller with no browser: the public functions and a software key. */
async function scriptRegister(t: T) {
  const begun = await t.mutation(api.passkeys.beginRegistration, {
    origin: ORIGIN,
  })
  const made = await createCredential({
    challenge: begun.options.challenge,
    origin: ORIGIN,
    rpId: RP,
    userHandle: begun.options.user.id,
  })
  const send = () =>
    t.action(api.auth.signIn, {
      provider: 'passkey',
      params: {
        flow: 'register',
        challengeId: begun.challengeId,
        response: JSON.stringify(made.response),
      },
    })
  return { begun, made, send }
}

async function passwordAccount(t: T, email: string) {
  const result = (await t.action(api.auth.signIn, {
    provider: 'password',
    params: { email, password: PASSWORD, flow: 'signUp' },
  })) as { tokens: { token: string } }
  const payload = JSON.parse(
    Buffer.from(result.tokens.token.split('.')[1]!, 'base64url').toString()
  ) as { sub: string }
  const [userId, sessionId] = payload.sub.split('|')
  return {
    userId: userId as Id<'users'>,
    as: t.withIdentity({ subject: payload.sub }),
    sessionId: sessionId as Id<'authSessions'>,
  }
}

const verified = (credentialId: string) => ({
  credentialId,
  publicKey: 'x',
  publicKeyRaw: '04' + 'ab'.repeat(64),
  counter: 0,
  backupEligible: true,
  backedUp: true,
  aaguid: '0',
})

describe('the registration switch', () => {
  it('is told to the sign-in screen as it is: open only for "open"', async () => {
    const t = newTest()
    for (const value of [undefined, '', 'true', 'OPEN', ' open']) {
      if (value === undefined) delete process.env.PASSKEY_REGISTRATION
      else process.env.PASSKEY_REGISTRATION = value
      expect(await t.query(api.passkeys.registrationIsOpen, {})).toBe(false)
    }
    open()
    expect(await t.query(api.passkeys.registrationIsOpen, {})).toBe(true)
  })

  for (const value of [undefined, '', 'true', '1', 'OPEN', ' open', 'yes']) {
    it(`is closed for ${JSON.stringify(value)}: beginRegistration writes nothing`, async () => {
      const t = newTest()
      if (value !== undefined) process.env.PASSKEY_REGISTRATION = value
      expect(
        await code(
          t.mutation(api.passkeys.beginRegistration, { origin: ORIGIN })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect(await counts(t)).toEqual({
        users: 0,
        credentials: 0,
        challenges: 0,
        limits: 0,
      })
    })
  }

  it('open, with no sponsor key, still refuses at begin; sign-in begins', async () => {
    const t = newTest()
    open()
    delete process.env.SPONSOR_PUBLIC_KEY
    expect(
      await code(t.mutation(api.passkeys.beginRegistration, { origin: ORIGIN }))
    ).toBe('PASSKEY_UNAVAILABLE')
    expect(
      await code(t.mutation(api.passkeys.beginSignIn, { origin: ORIGIN }))
    ).toBeNull()
  })

  it('a script with the sponsor key set makes no account while closed, and does once open', async () => {
    const t = newTest()
    for (let i = 0; i < 3; i++) {
      expect(await code(scriptRegister(t))).toBe('PASSKEY_UNAVAILABLE')
    }
    expect((await counts(t)).users).toBe(0)
    open()
    const r = await scriptRegister(t)
    const out = (await r.send()) as { tokens?: { token?: string } }
    expect(out.tokens?.token).toBeTruthy()
    expect((await counts(t)).users).toBe(1)
  })

  it('closed between begin and the answer, the answer writes nothing and leaves the challenge unused', async () => {
    const t = newTest()
    open()
    const r = await scriptRegister(t)
    close()
    expect(await code(r.send())).toBe('PASSKEY_UNAVAILABLE')
    const row = await t.run((ctx) => ctx.db.get(r.begun.challengeId))
    expect(row?.usedAt).toBeUndefined()
    expect(await counts(t)).toMatchObject({ users: 0, credentials: 0 })
    // Nothing was spent: opened again, the same answer goes through.
    open()
    await r.send()
    expect((await counts(t)).users).toBe(1)
  })

  it('createAccount refuses while closed, before the caps are counted', async () => {
    const t = newTest()
    expect(
      await code(
        t.mutation(internal.passkeys.createAccount, {
          verified: verified('AAAAAAAAAAAAAAAAAAAAAA'),
          userHandle: 'h',
          username: null,
          caller: null,
          challengeId: 'unknown-challenge',
          rpId: RP,
          salt: newAccountSalt(),
        })
      )
    ).toBe('PASSKEY_UNAVAILABLE')
    expect(await counts(t)).toMatchObject({ users: 0, credentials: 0 })
  })

  it('closed, nothing counts against the account caps and a passkey already made signs in', async () => {
    const t = newTest()
    open()
    const first = await scriptRegister(t)
    await first.send()
    close()
    const before = await t.run((ctx) => ctx.db.query('rateLimits').collect())
    expect(await code(scriptRegister(t))).toBe('PASSKEY_UNAVAILABLE')
    expect(await t.run((ctx) => ctx.db.query('rateLimits').collect())).toEqual(
      before
    )
    const begun = await t.mutation(api.passkeys.beginSignIn, { origin: ORIGIN })
    const assertion = await getAssertion(first.made.credential, {
      challenge: begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
      counter: 1,
    })
    expect(
      await code(
        t.action(api.auth.signIn, {
          provider: 'passkey',
          params: {
            flow: 'signIn',
            challengeId: begun.challengeId,
            response: JSON.stringify(assertion),
          },
        })
      )
    ).toBeNull()
  })

  describe('adding a passkey to an account is registration too', () => {
    it('beginAddPasskey refuses while closed and writes no challenge', async () => {
      const t = newTest()
      const who = await passwordAccount(t, 'add1@example.test')
      expect(
        await code(
          who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect((await counts(t)).challenges).toBe(0)
    })

    it('addPasskey refuses while closed, before its challenge is used', async () => {
      const t = newTest()
      const who = await passwordAccount(t, 'add2@example.test')
      open()
      const begun = await who.as.mutation(api.passkeys.beginAddPasskey, {
        origin: ORIGIN,
      })
      const made = await createCredential({
        challenge: begun.options.challenge,
        origin: ORIGIN,
        rpId: RP,
        userHandle: begun.options.user.id,
      })
      close()
      const add = () =>
        who.as.action(api.passkeys.addPasskey, {
          challengeId: begun.challengeId,
          response: JSON.stringify(made.response),
          password: PASSWORD,
        })
      expect(await code(add())).toBe('PASSKEY_UNAVAILABLE')
      const row = await t.run((ctx) => ctx.db.get(begun.challengeId))
      expect(row?.usedAt).toBeUndefined()
      expect((await counts(t)).credentials).toBe(0)
      open()
      expect(await code(add())).toBeNull()
      expect((await counts(t)).credentials).toBe(1)
    })

    it('addPasskey refuses while closed before it checks the password: a wrong one gets the same answer', async () => {
      const t = newTest()
      const who = await passwordAccount(t, 'add4@example.test')
      open()
      const begun = await who.as.mutation(api.passkeys.beginAddPasskey, {
        origin: ORIGIN,
      })
      const made = await createCredential({
        challenge: begun.options.challenge,
        origin: ORIGIN,
        rpId: RP,
        userHandle: begun.options.user.id,
      })
      close()
      expect(
        await code(
          who.as.action(api.passkeys.addPasskey, {
            challengeId: begun.challengeId,
            response: JSON.stringify(made.response),
            password: 'Not-the-password-1',
          })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      const row = await t.run((ctx) => ctx.db.get(begun.challengeId))
      expect(row?.usedAt).toBeUndefined()
    })

    it('attachPasskey refuses while closed, also for a sign-in-only passkey (no salt check reached)', async () => {
      const t = newTest()
      const who = await passwordAccount(t, 'add3@example.test')
      // A verified wallet: the passkey would be sign-in only, with no account.
      await t.run((ctx) =>
        ctx.db.patch(who.userId, {
          stellarAddress: Keypair.random().publicKey(),
          stellarAddressVerifiedAt: Date.now(),
          stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
        })
      )
      delete process.env.SPONSOR_PUBLIC_KEY
      expect(
        await code(
          t.mutation(internal.passkeys.attachPasskey, {
            userId: who.userId,
            sessionId: who.sessionId,
            verified: verified('BBBBBBBBBBBBBBBBBBBBBB'),
            userHandle: 'h',
            caller: null,
            rpId: RP,
            salt: newAccountSalt(),
          })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect((await counts(t)).credentials).toBe(0)
    })
  })
})

describe('the switch for adding a passkey (PASSKEY_ADD)', () => {
  /** An add's challenge and its answer, begun while adds are open. */
  async function begunAdd(t: T, email: string) {
    const who = await passwordAccount(t, email)
    const begun = await who.as.mutation(api.passkeys.beginAddPasskey, {
      origin: ORIGIN,
    })
    const made = await createCredential({
      challenge: begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
      userHandle: begun.options.user.id,
    })
    const add = (password = PASSWORD) =>
      who.as.action(api.passkeys.addPasskey, {
        challengeId: begun.challengeId,
        response: JSON.stringify(made.response),
        password,
      })
    return { who, begun, add }
  }
  const scheduledDeploys = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('passkeyDeploy')
      )
    )

  it('refuses every add while it is unset or not exactly "open", with registration open', async () => {
    const values = [undefined, 'true', 'Open', ' open', '1']
    for (const [i, value] of values.entries()) {
      const t = newTest()
      open()
      const who = await passwordAccount(t, `switch${i}@example.test`)
      if (value === undefined) delete process.env.PASSKEY_ADD
      else process.env.PASSKEY_ADD = value
      expect(
        await code(
          who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect(
        await code(
          t.mutation(internal.passkeys.attachPasskey, {
            userId: who.userId,
            sessionId: who.sessionId,
            verified: verified('CCCCCCCCCCCCCCCCCCCCCC'),
            userHandle: 'h',
            caller: null,
            rpId: RP,
            salt: newAccountSalt(),
          })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect(await counts(t)).toMatchObject({ credentials: 0, challenges: 0 })
      // Registration itself is not closed by it.
      expect(await code(scriptRegister(t))).toBeNull()
    }
  })

  it('closed after an add began: refused before the password and the challenge', async () => {
    const t = newTest()
    open()
    const { begun, add } = await begunAdd(t, 'sw-late@example.test')
    delete process.env.PASSKEY_ADD
    expect(await code(add('Not-the-password-1'))).toBe('PASSKEY_UNAVAILABLE')
    expect(await code(add())).toBe('PASSKEY_UNAVAILABLE')
    const row = await t.run((ctx) => ctx.db.get(begun.challengeId))
    expect(row?.usedAt).toBeUndefined()
    expect((await counts(t)).credentials).toBe(0)
    process.env.PASSKEY_ADD = 'open'
    expect(await code(add())).toBeNull()
    expect((await counts(t)).credentials).toBe(1)
  })

  it('an add that makes an account counts against the caps for everyone', async () => {
    const t = newTest()
    open()
    const { add } = await begunAdd(t, 'caps1@example.test')
    expect(await code(add())).toBeNull()
    const hour = await t.run((ctx) =>
      ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) => q.eq('key', 'passkey-accounts:hour'))
        .unique()
    )
    expect(hour?.count).toBe(1)
  })

  it('at the cap: refused at the start, and at the end with no account and no deploy', async () => {
    const t = newTest()
    open()
    const late = await begunAdd(t, 'caps2@example.test')
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:hour',
        windowStart: Date.now(),
        count: 120,
      })
    )
    const who = await passwordAccount(t, 'caps3@example.test')
    expect(
      await code(
        who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
      )
    ).toBe('ACCOUNTS_PAUSED')
    const deploys = (await scheduledDeploys(t)).length
    expect(await code(late.add())).toBe('ACCOUNTS_PAUSED')
    expect((await counts(t)).credentials).toBe(0)
    expect((await scheduledDeploys(t)).length).toBe(deploys)
  })

  it('a sign-in-only passkey (a wallet already verified) is not an account and is not counted', async () => {
    const t = newTest()
    open()
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:hour',
        windowStart: Date.now(),
        count: 120,
      })
    )
    const who = await passwordAccount(t, 'caps4@example.test')
    await t.run((ctx) =>
      ctx.db.patch(who.userId, {
        stellarAddress: Keypair.random().publicKey(),
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      })
    )
    expect(
      await t.mutation(internal.passkeys.attachPasskey, {
        userId: who.userId,
        sessionId: who.sessionId,
        verified: verified('DDDDDDDDDDDDDDDDDDDDDD'),
        userHandle: 'h',
        caller: null,
        rpId: RP,
        salt: newAccountSalt(),
      })
    ).toEqual({ withAccount: false })
  })

  it('is named only where it is read and documented, as a comment', () => {
    const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .filter(
        (file) =>
          !/^scripts\/passkey\/[^/]+\.test\.ts$/.test(file) &&
          /\bPASSKEY_ADD\b/.test(readFileSync(file, 'utf8'))
      )
    expect(files.sort()).toEqual(['.env.example', 'convex/passkeys.ts'])
    for (const line of readFileSync('.env.example', 'utf8')
      .split('\n')
      .filter((l) => /\bPASSKEY_ADD\b/.test(l)))
      expect(line.trimStart().startsWith('#')).toBe(true)
  })
})

describe('no tracked setting opens it', () => {
  const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
  /** Files that may name the switch, and why. */
  const allowed = new Map<string, string>([
    ['convex/passkeys.ts', 'reads it'],
    ['.env.example', 'documents it, commented out'],
    ['scripts/auth-e2e/run.ts', 'opens it on its own local backend only'],
    [
      'scripts/chain/sponsor-registration.test.ts',
      'sets it inside convex-test only, for the availability query',
    ],
    [
      'scripts/chain/first-deploy-orders.test.ts',
      'sets it inside convex-test only, for a first tip that starts again',
    ],
    [
      'scripts/chain/practice-actions.test.ts',
      'sets it inside convex-test only, for a first tip offered again after a failed gift',
    ],
  ])
  /** Every tracked file is read; one that cannot be read fails the test. */
  const mentions = () =>
    files.filter(
      (file) =>
        !/^scripts\/passkey\/[^/]+\.test\.ts$/.test(file) &&
        readFileSync(file, 'utf8').includes('PASSKEY_REGISTRATION')
    )

  it('is named only where it is read, documented or opened locally', () => {
    expect(mentions().filter((file) => !allowed.has(file))).toEqual([])
  })

  it('is documented in .env.example only as a comment', () => {
    const lines = readFileSync('.env.example', 'utf8')
      .split('\n')
      .filter((line) => line.includes('PASSKEY_REGISTRATION'))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines)
      expect(line.trimStart().startsWith('#')).toBe(true)
  })

  it('is opened by the local test runner only for a local site', () => {
    const run = readFileSync('scripts/auth-e2e/run.ts', 'utf8')
    expect(run).toMatch(/\['PASSKEY_REGISTRATION', 'open'\]/)
    // The site is the app the runner starts, at 127.0.0.1 only.
    expect(run).toMatch(/const baseURL = app\.baseUrl\n/)
    const helper = readFileSync('scripts/perf/production-app.ts', 'utf8')
    expect(helper.match(/const baseUrl = .*/g)).toEqual([
      'const baseUrl = `http://127.0.0.1:${port ?? 0}`',
    ])
  })
})
