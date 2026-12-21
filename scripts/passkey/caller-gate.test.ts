/// <reference types="vite/client" />
/**
 * The per-caller limit in front of passkey registration
 * (convex/lib/passkey/callerGate.ts, app/api/passkey/registration) and the
 * per-person window for adding a passkey.
 */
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
import {
  ACCOUNTS_PER_CALLER_DAY,
  ACCOUNTS_PER_CALLER_HOUR,
  CALLER_DAY_MS,
  CALLER_CHALLENGE_WINDOW_MS,
  CALLER_WINDOW_MS,
  CHALLENGES_PER_CALLER,
  GATE_MAX_AGE_MS,
  callerKey,
  openGate,
  signGate,
} from '../../convex/lib/passkey/callerGate'
import { ADDS_PER_USER, CHALLENGES_PER_WINDOW } from '../../convex/passkeys'
import {
  callerGroup,
  networkGroup,
  sameOrigin,
} from '../../lib/passkey/callerAddress'
import { createCredential } from './authenticator'

const modules = import.meta.glob('../../convex/**/*.ts')
const SECRET = 'test-gate-secret-0123456789abcdef'
const SITE = 'https://app.example.test'
const LOCAL = 'http://localhost:4510'
const PASSWORD = 'Correct-horse-9'

beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { extractable: true })
  process.env.JWT_PRIVATE_KEY = (await exportPKCS8(keys.privateKey))
    .trimEnd()
    .replace(/\n/g, ' ')
  process.env.JWKS = JSON.stringify({
    keys: [{ use: 'sig', ...(await exportJWK(keys.publicKey)) }],
  })
  process.env.CONVEX_SITE_URL = 'https://backend.example.test'
})

const KEYS = [
  'SITE_URL',
  'CONVEX_CLOUD_URL',
  'SPONSOR_PUBLIC_KEY',
  'PASSKEY_REGISTRATION',
  'PASSKEY_ADD',
  'PASSKEY_GATE_SECRET',
]
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  process.env.SPONSOR_PUBLIC_KEY = Keypair.random().publicKey()
  process.env.PASSKEY_REGISTRATION = 'open'
  process.env.PASSKEY_ADD = 'open'
})
afterEach(() => {
  vi.useRealTimers()
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

/** A hosted deployment: its site is not local. */
function hosted() {
  process.env.SITE_URL = SITE
  process.env.CONVEX_CLOUD_URL = 'https://some-name.convex.cloud'
  process.env.PASSKEY_GATE_SECRET = SECRET
}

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

async function begin(t: T, address: string) {
  const gate = await signGate(
    SECRET,
    await callerKey(SECRET, address),
    Date.now(),
    'passkey'
  )
  return t.mutation(api.passkeys.beginRegistration, { origin: SITE, gate })
}

describe('the signed caller key', () => {
  it('is a keyed hash: the same for one address, different for another, never the address', async () => {
    const a = await callerKey(SECRET, '203.0.113.7')
    expect(a).toBe(await callerKey(SECRET, '203.0.113.7'))
    expect(a).not.toBe(await callerKey(SECRET, '203.0.113.8'))
    expect(a).not.toBe(await callerKey('another-secret', '203.0.113.7'))
    expect(a).not.toContain('203')
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('opens only when signed with the secret in the last minute', async () => {
    const now = 1_800_000_000_000
    const caller = await callerKey(SECRET, '203.0.113.7')
    const env = { PASSKEY_GATE_SECRET: SECRET }
    const gate = await signGate(SECRET, caller, now, 'passkey')
    expect(await openGate(env, gate, false, now, 'passkey')).toEqual({
      ok: true,
      caller,
    })
    expect(
      await openGate(env, gate, false, now + GATE_MAX_AGE_MS + 1, 'passkey')
    ).toEqual({ ok: false })
    const flip = (x: string) => (x[0] === 'A' ? 'B' : 'A') + x.slice(1)
    expect(
      await openGate(
        env,
        { ...gate, mac: flip(gate.mac) },
        false,
        now,
        'passkey'
      )
    ).toEqual({ ok: false })
    expect(
      await openGate(
        env,
        { ...gate, caller: flip(caller) },
        false,
        now,
        'passkey'
      )
    ).toEqual({ ok: false })
    expect(
      await openGate(
        env,
        await signGate('wrong', caller, now, 'passkey'),
        false,
        now,
        'passkey'
      )
    ).toEqual({ ok: false })
    expect(await openGate(env, undefined, false, now, 'passkey')).toEqual({
      ok: false,
    })
  })

  it('opens only for the purpose it was signed for', async () => {
    const now = 1_800_000_000_000
    const caller = await callerKey(SECRET, '203.0.113.7')
    const env = { PASSKEY_GATE_SECRET: SECRET }
    const forPasskey = await signGate(SECRET, caller, now, 'passkey')
    const forCheck = await signGate(SECRET, caller, now, 'handle-check')
    expect(forPasskey.mac).not.toBe(forCheck.mac)
    expect(await openGate(env, forCheck, false, now, 'passkey')).toEqual({
      ok: false,
    })
    expect(await openGate(env, forPasskey, false, now, 'handle-check')).toEqual(
      { ok: false }
    )
    expect(await openGate(env, forCheck, false, now, 'handle-check')).toEqual({
      ok: true,
      caller,
    })
  })

  it('without a secret: a local site needs no key; any other site refuses', async () => {
    const now = Date.now()
    expect(await openGate({}, undefined, true, now, 'passkey')).toEqual({
      ok: true,
      caller: null,
    })
    expect(await openGate({}, undefined, false, now, 'passkey')).toEqual({
      ok: false,
    })
  })

  it("names a caller only on Vercel, from Vercel's own header", () => {
    const h = (o: Record<string, string>) => new Headers(o)
    const vercel = { VERCEL: '1' }
    const all = {
      'x-forwarded-for': '198.51.100.1, 10.0.0.1',
      'x-real-ip': '198.51.100.2',
      'x-vercel-forwarded-for': '198.51.100.3',
    }
    expect(callerGroup(h(all), vercel)).toBe('v4:198.51.100.3')
    // Anywhere else a client could name any address: no caller, no key.
    expect(callerGroup(h(all), {})).toBeNull()
    expect(callerGroup(h(all), { VERCEL: 'true' })).toBeNull()
    // On Vercel, the other headers alone never name a caller.
    expect(
      callerGroup(
        h({ 'x-real-ip': '198.51.100.2', 'x-forwarded-for': '198.51.100.1' }),
        vercel
      )
    ).toBeNull()
    expect(callerGroup(h({}), vercel)).toBeNull()
    expect(
      callerGroup(h({ 'x-vercel-forwarded-for': 'not an address' }), vercel)
    ).toBeNull()
  })

  it('groups an IPv6 caller by its /64, and keeps IPv4 as it is', () => {
    const a = networkGroup('2001:db8:1:2:aaaa:bbbb:cccc:dddd')
    expect(a).toBe('v6:2001:db8:1:2::/64')
    expect(networkGroup('2001:0db8:0001:0002::1')).toBe(a)
    expect(networkGroup('2001:DB8:1:2::')).toBe(a)
    expect(networkGroup('2001:db8:1:3::1')).not.toBe(a)
    expect(networkGroup('::1')).toBe('v6:0:0:0:0::/64')
    expect(networkGroup('fe80::1%en0')).toBe('v6:fe80:0:0:0::/64')
    expect(networkGroup('::ffff:203.0.113.7')).toBe('v4:203.0.113.7')
    expect(networkGroup('203.0.113.7')).toBe('v4:203.0.113.7')
    for (const bad of [
      '203.0.113.256',
      '1:2:3:4:5:6:7',
      '1:2:3:4:5:6:7:8:9',
      '1::2::3',
      // "::" must stand for at least one group.
      '1:2:3:4::5:6:7:8',
      '12345::1',
      'g::1',
      '',
      'unknown',
    ]) {
      expect(networkGroup(bad)).toBeNull()
    }
  })
})

describe('the route takes only requests from its own page', () => {
  const req = (headers: Record<string, string>) =>
    // request.url names the bound address, as `next start -H ::` does.
    new Request('http://[::]:3309/api/passkey/registration', {
      method: 'POST',
      headers,
    })
  it('answers the origin when Origin names the Host it came to', () => {
    expect(
      sameOrigin(
        req({
          origin: 'http://localhost:3309',
          host: 'localhost:3309',
          'sec-fetch-site': 'same-origin',
        })
      )
    ).toBe('http://localhost:3309')
    expect(
      sameOrigin(
        req({ origin: 'https://app.example.test', host: 'app.example.test' })
      )
    ).toBe('https://app.example.test')
  })
  it('refuses another site, a missing Origin and a cross-site fetch', () => {
    expect(
      sameOrigin(
        req({ origin: 'https://evil.example', host: 'app.example.test' })
      )
    ).toBeNull()
    expect(sameOrigin(req({ host: 'app.example.test' }))).toBeNull()
    expect(
      sameOrigin(
        req({
          origin: 'https://app.example.test',
          host: 'app.example.test',
          'sec-fetch-site': 'cross-site',
        })
      )
    ).toBeNull()
    expect(sameOrigin(req({ origin: 'not a url', host: 'x' }))).toBeNull()
  })
})

describe('beginRegistration on a hosted deployment', () => {
  it('a cloud deployment whose site is localhost is not local: no key, no challenge', async () => {
    process.env.SITE_URL = LOCAL
    process.env.CONVEX_CLOUD_URL = 'https://some-name.convex.cloud'
    delete process.env.PASSKEY_GATE_SECRET
    const t = newTest()
    expect(
      await code(t.mutation(api.passkeys.beginRegistration, { origin: LOCAL }))
    ).toBe('PASSKEY_UNAVAILABLE')
    // A value that is set but blank or unreadable is cloud, the safe side.
    for (const url of ['', '   ', 'not a url']) {
      process.env.CONVEX_CLOUD_URL = url
      expect(
        await code(
          t.mutation(api.passkeys.beginRegistration, { origin: LOCAL })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
    }
    // On this machine, the same site needs no key.
    for (const url of ['http://127.0.0.1:3210', 'http://localhost:3210']) {
      process.env.CONVEX_CLOUD_URL = url
      expect(
        await code(
          t.mutation(api.passkeys.beginRegistration, { origin: LOCAL })
        )
      ).toBeNull()
    }
  })

  it('refuses a call with no signed key: a script cannot skip the route', async () => {
    hosted()
    const t = newTest()
    expect(
      await code(t.mutation(api.passkeys.beginRegistration, { origin: SITE }))
    ).toBe('PASSKEY_UNAVAILABLE')
  })

  it('refuses a key signed for the link check before sign-up', async () => {
    hosted()
    const t = newTest()
    const gate = await signGate(
      SECRET,
      await callerKey(SECRET, '203.0.113.7'),
      Date.now(),
      'handle-check'
    )
    expect(
      await code(
        t.mutation(api.passkeys.beginRegistration, { origin: SITE, gate })
      )
    ).toBe('PASSKEY_UNAVAILABLE')
  })

  it('refuses every call when the deployment has no secret', async () => {
    hosted()
    delete process.env.PASSKEY_GATE_SECRET
    const t = newTest()
    expect(
      await code(t.mutation(api.passkeys.beginRegistration, { origin: SITE }))
    ).toBe('PASSKEY_UNAVAILABLE')
  })

  it(`issues ${CHALLENGES_PER_CALLER} challenges per caller per 10 minutes, a thirtieth of the shared window; another caller is not blocked`, async () => {
    expect(CHALLENGES_PER_CALLER).toBe(20)
    expect(CALLER_CHALLENGE_WINDOW_MS).toBe(10 * 60_000)
    expect(CHALLENGES_PER_WINDOW / CHALLENGES_PER_CALLER).toBe(30)
    expect(CALLER_WINDOW_MS).toBe(60 * 60_000)
    hosted()
    const t = newTest()
    for (let i = 0; i < CHALLENGES_PER_CALLER; i++) {
      expect(await code(begin(t, '203.0.113.7'))).toBeNull()
    }
    // Requests, not accounts: no account was made.
    expect(await code(begin(t, '203.0.113.7'))).toBe('PASSKEY_BUSY_REQUESTS')
    // Counted over 10 minutes, not the hour: once the window has passed,
    // the caller is asked again.
    const caller = await callerKey(SECRET, '203.0.113.7')
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) => q.eq('key', `passkey-register:${caller}`))
        .unique()
      await ctx.db.patch(row!._id, {
        windowStart: Date.now() - CALLER_CHALLENGE_WINDOW_MS - 1,
      })
    })
    expect(await code(begin(t, '203.0.113.7'))).toBeNull()
    expect(await code(begin(t, '203.0.113.9'))).toBeNull()
    // The rows hold the keyed hash, never the address.
    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimits').collect()).map((r) => r.key)
    )
    expect(keys.some((k) => k.includes('203.0.113'))).toBe(false)
    expect(keys.filter((k) => k.startsWith('passkey-register:'))).toHaveLength(
      2
    )
  })

  it('a refused call counts nothing for the caller', async () => {
    hosted()
    const t = newTest()
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-challenge:all',
        windowStart: Date.now(),
        count: CHALLENGES_PER_WINDOW,
      })
    )
    // Everyone's traffic, not this caller's tries.
    expect(await code(begin(t, '203.0.113.7'))).toBe('PASSKEY_BUSY')
    const mine = await t.run((ctx) =>
      ctx.db
        .query('rateLimits')
        .filter((q) => q.neq(q.field('key'), 'passkey-challenge:all'))
        .collect()
    )
    expect(mine).toHaveLength(0)
  })

  /** A registration from `address`, through the gate, to its answer. */
  async function register(t: T, address: string) {
    const begun = await begin(t, address)
    const made = await createCredential({
      challenge: begun.options.challenge,
      origin: SITE,
      rpId: new URL(SITE).hostname,
      userHandle: begun.options.user.id,
    })
    return () =>
      t.action(api.auth.signIn, {
        provider: 'passkey',
        params: {
          flow: 'register',
          challengeId: begun.challengeId,
          response: JSON.stringify(made.response),
        },
      })
  }
  const users = (t: T) =>
    t.run(async (ctx) => (await ctx.db.query('users').collect()).length)

  it(`makes ${ACCOUNTS_PER_CALLER_HOUR} accounts per caller per hour, then refuses before the sheet`, async () => {
    expect(ACCOUNTS_PER_CALLER_HOUR).toBe(20)
    hosted()
    const t = newTest()
    for (let i = 0; i < ACCOUNTS_PER_CALLER_HOUR; i++) {
      expect(await code((await register(t, '203.0.113.7'))())).toBeNull()
    }
    expect(await users(t)).toBe(ACCOUNTS_PER_CALLER_HOUR)
    // Before the sheet: no challenge, so no passkey is made for nothing.
    const challenges = await t.run(
      async (ctx) => (await ctx.db.query('passkeyChallenges').collect()).length
    )
    expect(await code(begin(t, '203.0.113.7'))).toBe('PASSKEY_BUSY_NETWORK')
    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query('passkeyChallenges').collect()).length
      )
    ).toBe(challenges)
    // Another caller is not blocked.
    expect(await code((await register(t, '203.0.113.9'))())).toBeNull()
  })

  it('counts an account when it is made: answers begun together stop at the count', async () => {
    hosted()
    const t = newTest()
    // The caller made all but two of its hour's accounts already.
    const caller = await callerKey(SECRET, '203.0.113.7')
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: `passkey-accounts-caller:hour:${caller}`,
        windowStart: Date.now(),
        count: ACCOUNTS_PER_CALLER_HOUR - 2,
      })
    )
    const sends = []
    for (let i = 0; i < 3; i++) sends.push(await register(t, '203.0.113.7'))
    for (const send of sends.slice(0, -1)) expect(await code(send())).toBeNull()
    // After the sheet: a passkey was saved, so its own code and words.
    expect(await code(sends.at(-1)!())).toBe('PASSKEY_NETWORK_FULL')
    expect(await users(t)).toBe(2)
    // The refused account counted nothing against the caps for everyone.
    const all = await t.run((ctx) =>
      ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) => q.eq('key', 'passkey-accounts:hour'))
        .unique()
    )
    expect(all?.count).toBe(2)
  })

  it(`allows ${ACCOUNTS_PER_CALLER_DAY} accounts per caller per day`, async () => {
    expect(ACCOUNTS_PER_CALLER_DAY).toBe(30)
    expect(CALLER_DAY_MS).toBe(24 * 60 * 60_000)
    hosted()
    const t = newTest()
    const caller = await callerKey(SECRET, 'v4:203.0.113.7')
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: `passkey-accounts-caller:day:${caller}`,
        windowStart: Date.now() - CALLER_DAY_MS + 60_000,
        count: ACCOUNTS_PER_CALLER_DAY,
      })
    )
    expect(await code(begin(t, 'v4:203.0.113.7'))).toBe('PASSKEY_BUSY_NETWORK')
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) =>
          q.eq('key', `passkey-accounts-caller:day:${caller}`)
        )
        .unique()
      await ctx.db.patch(row!._id, {
        count: ACCOUNTS_PER_CALLER_DAY - 1,
      })
    })
    expect(await code((await register(t, 'v4:203.0.113.7'))())).toBeNull()
    expect(await code(begin(t, 'v4:203.0.113.7'))).toBe('PASSKEY_BUSY_NETWORK')
  })

  it('stores the caller key on the challenge, never the address', async () => {
    hosted()
    const t = newTest()
    const begun = await begin(t, '203.0.113.7')
    const row = await t.run((ctx) => ctx.db.get(begun.challengeId))
    expect(row?.caller).toBe(await callerKey(SECRET, '203.0.113.7'))
    expect(JSON.stringify(row)).not.toContain('203.0.113')
  })
})

describe('adding a passkey on a hosted deployment counts the caller', () => {
  async function signedUp(t: T, email: string) {
    const result = (await t.action(api.auth.signIn, {
      provider: 'password',
      params: { email, password: PASSWORD, flow: 'signUp' },
    })) as { tokens: { token: string } }
    const payload = JSON.parse(
      Buffer.from(result.tokens.token.split('.')[1]!, 'base64url').toString()
    ) as { sub: string }
    return t.withIdentity({ subject: payload.sub })
  }
  async function beginAdd(
    as: Awaited<ReturnType<typeof signedUp>>,
    address?: string
  ) {
    const gate = address
      ? await signGate(
          SECRET,
          await callerKey(SECRET, address),
          Date.now(),
          'passkey'
        )
      : undefined
    return as.mutation(
      api.passkeys.beginAddPasskey,
      gate ? { origin: SITE, gate } : { origin: SITE }
    )
  }

  it('refuses an add with no signed key, and stores the caller key with one', async () => {
    hosted()
    const t = newTest()
    const as = await signedUp(t, 'gate1@example.test')
    expect(await code(beginAdd(as))).toBe('PASSKEY_UNAVAILABLE')
    const begun = await beginAdd(as, '203.0.113.7')
    const row = await t.run((ctx) => ctx.db.get(begun.challengeId))
    expect(row?.caller).toBe(await callerKey(SECRET, '203.0.113.7'))
  })

  it('a caller past its accounts is refused an add that would make one, before the sheet', async () => {
    hosted()
    const t = newTest()
    const caller = await callerKey(SECRET, '203.0.113.7')
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: `passkey-accounts-caller:hour:${caller}`,
        windowStart: Date.now(),
        count: ACCOUNTS_PER_CALLER_HOUR,
      })
    )
    const as = await signedUp(t, 'gate2@example.test')
    expect(await code(beginAdd(as, '203.0.113.7'))).toBe('PASSKEY_BUSY_NETWORK')
    expect(await code(beginAdd(as, '203.0.113.9'))).toBeNull()
  })

  it('a whole add through the gate counts its account against that caller', async () => {
    hosted()
    const t = newTest()
    const as = await signedUp(t, 'gate3@example.test')
    const begun = await beginAdd(as, '203.0.113.7')
    const made = await createCredential({
      challenge: begun.options.challenge,
      origin: SITE,
      rpId: new URL(SITE).hostname,
      userHandle: begun.options.user.id,
    })
    expect(
      await as.action(api.passkeys.addPasskey, {
        challengeId: begun.challengeId,
        response: JSON.stringify(made.response),
        password: PASSWORD,
      })
    ).toEqual({ withAccount: true })
    const caller = await callerKey(SECRET, '203.0.113.7')
    const row = await t.run((ctx) =>
      ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) =>
          q.eq('key', `passkey-accounts-caller:hour:${caller}`)
        )
        .unique()
    )
    expect(row?.count).toBe(1)
  })

  it('counts the account an add makes against its caller', async () => {
    hosted()
    const t = newTest()
    const caller = await callerKey(SECRET, '203.0.113.7')
    const userId = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'writer_one',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    const verified = {
      credentialId: 'EEEEEEEEEEEEEEEEEEEEEE',
      publicKey: 'x',
      publicKeyRaw: '04' + 'ab'.repeat(64),
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '0',
    }
    expect(
      await t.mutation(internal.passkeys.attachPasskey, {
        userId,
        sessionId: await t.run((ctx) =>
          ctx.db.insert('authSessions', {
            userId,
            expirationTime: Date.now() + 600000,
          })
        ),
        verified,
        userHandle: 'h',
        caller,
        rpId: new URL(SITE).hostname,
        salt: 'ab'.repeat(32),
      })
    ).toEqual({ withAccount: true })
    const row = await t.run((ctx) =>
      ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) =>
          q.eq('key', `passkey-accounts-caller:hour:${caller}`)
        )
        .unique()
    )
    expect(row?.count).toBe(1)
  })
})

describe('adding a passkey has its own window per person', () => {
  async function passwordAccount(t: T, email: string) {
    const result = (await t.action(api.auth.signIn, {
      provider: 'password',
      params: { email, password: PASSWORD, flow: 'signUp' },
    })) as { tokens: { token: string } }
    const payload = JSON.parse(
      Buffer.from(result.tokens.token.split('.')[1]!, 'base64url').toString()
    ) as { sub: string }
    return t.withIdentity({ subject: payload.sub })
  }

  it('a full registration window blocks no add', async () => {
    process.env.SITE_URL = LOCAL
    const t = newTest()
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-challenge:all',
        windowStart: Date.now(),
        count: CHALLENGES_PER_WINDOW,
      })
    )
    const as = await passwordAccount(t, 'adds1@example.test')
    expect(
      await code(as.mutation(api.passkeys.beginAddPasskey, { origin: LOCAL }))
    ).toBeNull()
  })

  it(`allows ${ADDS_PER_USER} add challenges per person per window`, async () => {
    process.env.SITE_URL = LOCAL
    const t = newTest()
    const one = await passwordAccount(t, 'adds2@example.test')
    const two = await passwordAccount(t, 'adds3@example.test')
    for (let i = 0; i < ADDS_PER_USER; i++) {
      expect(
        await code(
          one.mutation(api.passkeys.beginAddPasskey, { origin: LOCAL })
        )
      ).toBeNull()
    }
    expect(
      await code(one.mutation(api.passkeys.beginAddPasskey, { origin: LOCAL }))
    ).toBe('RATE_LIMITED')
    expect(
      await code(two.mutation(api.passkeys.beginAddPasskey, { origin: LOCAL }))
    ).toBeNull()
  })
})

describe('pruneLimits', () => {
  it('removes per-caller and per-person rows a day after their window, and nothing else', async () => {
    const t = newTest()
    const day = 24 * 60 * 60_000
    const old = Date.now() - day - CALLER_WINDOW_MS
    await t.run(async (ctx) => {
      for (const key of [
        'passkey-register:old',
        'passkey-add:old',
        'passkey-accounts-caller:day:old',
        'passkey-challenge:all',
        'passkey-accounts:day',
      ]) {
        await ctx.db.insert('rateLimits', { key, windowStart: old, count: 1 })
      }
      await ctx.db.insert('rateLimits', {
        key: 'passkey-register:new',
        windowStart: Date.now(),
        count: 1,
      })
    })
    expect(await t.mutation(internal.passkeys.pruneLimits, {})).toBe(3)
    const left = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimits').collect()).map((r) => r.key).sort()
    )
    expect(left).toEqual([
      'passkey-accounts:day',
      'passkey-challenge:all',
      'passkey-register:new',
    ])
  })

  it('runs again when a page is full, so current rows never hide old ones for ever', async () => {
    const t = newTest()
    const day = 24 * 60 * 60_000
    const old = Date.now() - day - CALLER_WINDOW_MS
    await t.run(async (ctx) => {
      // Current rows first in key order, then old ones behind them.
      for (let i = 0; i < 250; i++) {
        await ctx.db.insert('rateLimits', {
          key: `passkey-register:a${String(i).padStart(3, '0')}`,
          windowStart: Date.now(),
          count: 1,
        })
      }
      for (let i = 0; i < 250; i++) {
        await ctx.db.insert('rateLimits', {
          key: `passkey-register:b${String(i).padStart(3, '0')}`,
          windowStart: old,
          count: 1,
        })
      }
    })
    expect(await t.mutation(internal.passkeys.pruneLimits, {})).toBe(200)
    const next = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('pruneLimits') && f.state.kind === 'pending'
      )
    )
    expect(next).toHaveLength(1)
    expect(await t.mutation(internal.passkeys.pruneLimits, {})).toBe(50)
    const left = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimits').collect()).filter(
        (r) => r.windowStart === old
      )
    )
    expect(left).toHaveLength(0)
  })
})
