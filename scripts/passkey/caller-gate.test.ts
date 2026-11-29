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
  CALLER_WINDOW_MS,
  GATE_MAX_AGE_MS,
  REGISTRATIONS_PER_CALLER,
  callerKey,
  openGate,
  signGate,
} from '../../convex/lib/passkey/callerGate'
import { ADDS_PER_USER, CHALLENGES_PER_WINDOW } from '../../convex/passkeys'
import { callerAddress, sameOrigin } from '../../lib/passkey/callerAddress'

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
  'PASSKEY_GATE_SECRET',
]
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  process.env.SPONSOR_PUBLIC_KEY = Keypair.random().publicKey()
  process.env.PASSKEY_REGISTRATION = 'open'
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
    Date.now()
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
    const gate = await signGate(SECRET, caller, now)
    expect(await openGate(env, gate, false, now)).toEqual({ ok: true, caller })
    expect(await openGate(env, gate, false, now + GATE_MAX_AGE_MS + 1)).toEqual(
      { ok: false }
    )
    const flip = (x: string) => (x[0] === 'A' ? 'B' : 'A') + x.slice(1)
    expect(
      await openGate(env, { ...gate, mac: flip(gate.mac) }, false, now)
    ).toEqual({ ok: false })
    expect(
      await openGate(env, { ...gate, caller: flip(caller) }, false, now)
    ).toEqual({ ok: false })
    expect(
      await openGate(env, await signGate('wrong', caller, now), false, now)
    ).toEqual({ ok: false })
    expect(await openGate(env, undefined, false, now)).toEqual({ ok: false })
  })

  it('without a secret: a local site needs no key; any other site refuses', async () => {
    const now = Date.now()
    expect(await openGate({}, undefined, true, now)).toEqual({
      ok: true,
      caller: null,
    })
    expect(await openGate({}, undefined, false, now)).toEqual({ ok: false })
  })

  it('reads the platform header first, then the others', () => {
    const h = (o: Record<string, string>) => new Headers(o)
    expect(
      callerAddress(
        h({
          'x-forwarded-for': '198.51.100.1, 10.0.0.1',
          'x-real-ip': '198.51.100.2',
          'x-vercel-forwarded-for': '198.51.100.3',
        })
      )
    ).toBe('198.51.100.3')
    expect(callerAddress(h({ 'x-real-ip': '198.51.100.2' }))).toBe(
      '198.51.100.2'
    )
    expect(callerAddress(h({ 'x-forwarded-for': '198.51.100.1, x' }))).toBe(
      '198.51.100.1'
    )
    expect(callerAddress(h({}))).toBe('unknown')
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
  it('refuses a call with no signed key: a script cannot skip the route', async () => {
    hosted()
    const t = newTest()
    expect(
      await code(t.mutation(api.passkeys.beginRegistration, { origin: SITE }))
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

  it(`counts ${REGISTRATIONS_PER_CALLER} per caller per hour; another caller is not blocked`, async () => {
    hosted()
    const t = newTest()
    for (let i = 0; i < REGISTRATIONS_PER_CALLER; i++) {
      expect(await code(begin(t, '203.0.113.7'))).toBeNull()
    }
    expect(await code(begin(t, '203.0.113.7'))).toBe('PASSKEY_BUSY_NETWORK')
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
    expect(await code(begin(t, '203.0.113.7'))).toBe('RATE_LIMITED')
    const mine = await t.run((ctx) =>
      ctx.db
        .query('rateLimits')
        .filter((q) => q.neq(q.field('key'), 'passkey-challenge:all'))
        .collect()
    )
    expect(mine).toHaveLength(0)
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
    expect(await t.mutation(internal.passkeys.pruneLimits, {})).toBe(2)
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
