/**
 * The site's route for a registration challenge
 * (app/api/passkey/registration/route.ts): same origin only, and a signed
 * caller key only when the site runs on Vercel and Vercel named the caller.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  callerKey,
  openGate,
  type CallerGate,
} from '../../convex/lib/passkey/callerGate'

const sent: {
  args: { origin: string; gate?: CallerGate }
  token: string | null
}[] = []
let answer: () => Promise<unknown> = async () => ({ challengeId: 'c1' })

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    token: string | null = null
    setAuth(token: string) {
      this.token = token
    }
    mutation(_fn: unknown, args: { origin: string; gate?: CallerGate }) {
      sent.push({ args, token: this.token })
      return answer()
    }
  },
}))

const { POST } = await import('../../app/api/passkey/registration/route')
const add = (await import('../../app/api/passkey/add/route')).POST

const SECRET = 'route-gate-secret-0123456789abcdef'
const KEYS = ['VERCEL', 'PASSKEY_GATE_SECRET', 'NEXT_PUBLIC_CONVEX_URL']
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  sent.length = 0
  answer = async () => ({ challengeId: 'c1' })
  process.env.NEXT_PUBLIC_CONVEX_URL = 'https://some-name.convex.cloud'
  process.env.PASSKEY_GATE_SECRET = SECRET
  process.env.VERCEL = '1'
})
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

function post(headers: Record<string, string>) {
  return POST(
    new Request('https://app.example.test/api/passkey/registration', {
      method: 'POST',
      headers: {
        origin: 'https://app.example.test',
        host: 'app.example.test',
        'sec-fetch-site': 'same-origin',
        ...headers,
      },
    })
  )
}

describe('the registration route', () => {
  it("on Vercel, signs the caller's /64 or address, never the address itself", async () => {
    const res = await post({
      'x-vercel-forwarded-for': '2001:db8:1:2:aaaa:bbbb:cccc:dddd',
    })
    expect(await res.json()).toEqual({ ok: true, begun: { challengeId: 'c1' } })
    const gate = sent[0]!.args.gate!
    expect(gate.caller).toBe(await callerKey(SECRET, 'v6:2001:db8:1:2::/64'))
    expect(JSON.stringify(sent)).not.toContain('2001')
    const opened = await openGate(
      { PASSKEY_GATE_SECRET: SECRET },
      gate,
      false,
      Date.now(),
      'passkey'
    )
    expect(opened).toEqual({ ok: true, caller: gate.caller })
    // Another address in the same /64 is the same caller.
    await post({ 'x-vercel-forwarded-for': '2001:db8:1:2::9' })
    expect(sent[1]!.args.gate!.caller).toBe(gate.caller)
  })

  it('signs no caller off Vercel, or when Vercel named none', async () => {
    delete process.env.VERCEL
    await post({ 'x-vercel-forwarded-for': '203.0.113.7' })
    process.env.VERCEL = '1'
    await post({
      'x-forwarded-for': '203.0.113.7',
      'x-real-ip': '203.0.113.7',
    })
    expect(sent.map((s) => s.args)).toEqual([
      { origin: 'https://app.example.test' },
      { origin: 'https://app.example.test' },
    ])
  })

  it('signs nothing without a secret', async () => {
    delete process.env.PASSKEY_GATE_SECRET
    await post({ 'x-vercel-forwarded-for': '203.0.113.7' })
    expect(sent[0]!.args.gate).toBeUndefined()
  })

  it('refuses another origin before it asks the backend', async () => {
    const res = await post({ origin: 'https://evil.example' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
    expect(sent).toHaveLength(0)
  })

  it("passes the backend's refusal code on, and nothing else", async () => {
    answer = async () => {
      throw Object.assign(new Error('private detail'), {
        data: { code: 'PASSKEY_BUSY_NETWORK', message: 'x' },
      })
    }
    const busy = await post({ 'x-vercel-forwarded-for': '203.0.113.7' })
    expect(await busy.json()).toEqual({
      ok: false,
      code: 'PASSKEY_BUSY_NETWORK',
    })
    answer = async () => {
      throw new Error('private detail')
    }
    const other = await post({ 'x-vercel-forwarded-for': '203.0.113.7' })
    expect(await other.json()).toEqual({ ok: false, code: 'PASSKEY_FAILED' })
  })

  it('retries beginRegistration on a Convex write conflict and succeeds', async () => {
    let tries = 0
    answer = async () => {
      tries += 1
      if (tries <= 2) {
        throw new Error(
          'Documents read from or written to the "rateLimits" table changed while this mutation was being run and on every subsequent retry.'
        )
      }
      return { challengeId: 'c-after-occ' }
    }
    const res = await post({ 'x-vercel-forwarded-for': '203.0.113.7' })
    expect(await res.json()).toEqual({
      ok: true,
      begun: { challengeId: 'c-after-occ' },
    })
    expect(tries).toBe(3)
  })
})

describe('a sign-in challenge bound to one passkey', () => {
  it('fits the longest credential id WebAuthn allows', async () => {
    const { issueSignInChallenge, openSignInChallenge } =
      await import('../../convex/lib/passkey/signInChallenge')
    const { generateKeyPair, exportPKCS8 } = await import('jose')
    const keys = await generateKeyPair('RS256', { extractable: true })
    const env = { JWT_PRIVATE_KEY: await exportPKCS8(keys.privateKey) }
    // 1023 bytes, base64url: 1364 characters.
    const longest = 'A'.repeat(1364)
    const now = 1_800_000_000_000
    const issued = await issueSignInChallenge(
      env,
      'https://app.example.test',
      'app.example.test',
      now,
      longest
    )
    expect(issued.token.length).toBeGreaterThan(1364)
    const opened = await openSignInChallenge(env, issued.token, now)
    expect(opened.credentialId).toBe(longest)
  })
})

describe('the add route', () => {
  function postAdd(headers: Record<string, string>) {
    return add(
      new Request('https://app.example.test/api/passkey/add', {
        method: 'POST',
        headers: {
          origin: 'https://app.example.test',
          host: 'app.example.test',
          'sec-fetch-site': 'same-origin',
          ...headers,
        },
      })
    )
  }

  it("signs the caller as registration does, and passes the page's own session token", async () => {
    const res = await postAdd({
      authorization: 'Bearer aaa.bbb.ccc',
      'x-vercel-forwarded-for': '203.0.113.7',
    })
    expect(await res.json()).toEqual({ ok: true, begun: { challengeId: 'c1' } })
    expect(sent[0]!.token).toBe('aaa.bbb.ccc')
    expect(sent[0]!.args.gate!.caller).toBe(
      await callerKey(SECRET, 'v4:203.0.113.7')
    )
  })

  it('asks nothing of the backend signed out, or from another origin', async () => {
    for (const authorization of ['', 'Basic x', 'Bearer ', 'Bearer a b']) {
      const res = await postAdd(authorization ? { authorization } : {})
      expect(await res.json()).toEqual({ ok: false, code: 'NOT_SIGNED_IN' })
    }
    const other = await postAdd({
      authorization: 'Bearer aaa.bbb.ccc',
      origin: 'https://evil.example',
    })
    expect(other.status).toBe(403)
    expect(sent).toHaveLength(0)
  })
})
