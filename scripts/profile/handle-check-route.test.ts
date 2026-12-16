// The site route in front of the link check before sign-up
// (app/api/handles/check/route.ts): same origin only, a bounded body, the
// caller's address only as a signed keyed hash, and nothing in the answer
// but the status or a code.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'

const sent = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  answer: (async () => ({ status: 'available' })) as () => Promise<unknown>,
}))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    mutation(fn: never, args: Record<string, unknown>) {
      sent.calls.push({ name: getFunctionName(fn), args })
      return sent.answer()
    }
  },
}))

import { POST } from '../../app/api/handles/check/route'
import { callerKey, openGate } from '../../convex/lib/passkey/callerGate'

const SECRET = 'test-gate-secret-0123456789abcdef'
const KEYS = ['NEXT_PUBLIC_CONVEX_URL', 'PASSKEY_GATE_SECRET', 'VERCEL']
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  process.env.NEXT_PUBLIC_CONVEX_URL = 'https://backend.example.test'
  process.env.PASSKEY_GATE_SECRET = SECRET
  process.env.VERCEL = '1'
  sent.calls = []
  sent.answer = async () => ({ status: 'available' })
})
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const request = (body: string, headers: Record<string, string> = {}) =>
  new Request('https://app.example.test/api/handles/check', {
    method: 'POST',
    body,
    headers: {
      host: 'app.example.test',
      origin: 'https://app.example.test',
      'sec-fetch-site': 'same-origin',
      'x-vercel-forwarded-for': '203.0.113.7',
      ...headers,
    },
  })
const json = async (response: Response) => [
  response.status,
  await response.json(),
]

describe('POST /api/handles/check', () => {
  it('asks the check with a signed caller key, never the address, and answers the status only', async () => {
    sent.answer = async () => ({ status: 'taken', extra: 'not passed on' })
    expect(await json(await POST(request('{"handle":"Mara"}')))).toEqual([
      200,
      { status: 'taken' },
    ])
    expect(sent.calls).toHaveLength(1)
    const { name, args } = sent.calls[0]!
    expect(name).toBe('handles:checkHandleSignedOut')
    expect(args.handle).toBe('Mara')
    const gate = args.gate as { caller: string; at: number; mac: string }
    expect(gate.caller).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(args)).not.toContain('203.0.113')
  })

  it('signs the passkey routes’ caller key for this purpose only, IPv6 by its /64', async () => {
    await POST(
      request('{"handle":"Mara"}', {
        'x-vercel-forwarded-for': '2001:db8:1:2:aaaa:bbbb:cccc:dddd',
      })
    )
    await POST(
      request('{"handle":"Mara"}', {
        'x-vercel-forwarded-for': '2001:db8:1:2::9',
      })
    )
    const [first, second] = sent.calls.map(
      (c) => c.args.gate as { caller: string; at: number; mac: string }
    )
    expect(first!.caller).toBe(await callerKey(SECRET, 'v6:2001:db8:1:2::/64'))
    expect(second!.caller).toBe(first!.caller)
    const env = { PASSKEY_GATE_SECRET: SECRET }
    expect(
      await openGate(env, first, false, first!.at, 'handle-check')
    ).toEqual({ ok: true, caller: first!.caller })
    expect(await openGate(env, first, false, first!.at, 'passkey')).toEqual({
      ok: false,
    })
  })

  it('off Vercel it signs no caller (a hosted backend then refuses)', async () => {
    delete process.env.VERCEL
    await POST(request('{"handle":"Mara"}'))
    expect(sent.calls[0]!.args).toEqual({ handle: 'Mara' })
  })

  it('refuses another origin and asks nothing', async () => {
    const others: Record<string, string>[] = [
      { origin: 'https://elsewhere.example' },
      { 'sec-fetch-site': 'cross-site' },
    ]
    for (const headers of others) {
      const response = await POST(request('{"handle":"Mara"}', headers))
      expect(response.status).toBe(403)
    }
    expect(sent.calls).toEqual([])
  })

  it('refuses a body that is not one handle, or too long, and asks nothing', async () => {
    for (const body of [
      'not json',
      '{"handle":5}',
      '{}',
      JSON.stringify({ handle: 'a'.repeat(600) }),
    ])
      expect((await POST(request(body))).status).toBe(400)
    expect(sent.calls).toEqual([])
  })

  it('refuses a declared long body before reading it, and caps a body with no length', async () => {
    let pulls = 0
    const stream = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1
          if (pulls > 20) controller.close()
          else controller.enqueue(new TextEncoder().encode('x'.repeat(100)))
        },
      })
    const declared = new Request('https://app.example.test/api/handles/check', {
      method: 'POST',
      body: stream(),
      // @ts-expect-error Node's fetch needs duplex for a stream body.
      duplex: 'half',
      headers: {
        host: 'app.example.test',
        origin: 'https://app.example.test',
        'content-length': '100000',
      },
    })
    expect((await POST(declared)).status).toBe(400)
    // Only the stream's first buffered chunk at most; never read through.
    expect(pulls).toBeLessThanOrEqual(1)
    pulls = 0
    const unbounded = new Request(
      'https://app.example.test/api/handles/check',
      {
        method: 'POST',
        body: stream(),
        // @ts-expect-error Node's fetch needs duplex for a stream body.
        duplex: 'half',
        headers: {
          host: 'app.example.test',
          origin: 'https://app.example.test',
        },
      }
    )
    expect((await POST(unbounded)).status).toBe(400)
    expect(pulls).toBeLessThan(20)
    expect(sent.calls).toEqual([])
  })

  it('no answer is cached', async () => {
    sent.answer = async () => ({ status: 'available' })
    const responses = [
      await POST(request('{"handle":"Mara"}')),
      await POST(request('not json')),
      await POST(request('{"handle":"Mara"}', { origin: 'https://x.example' })),
    ]
    sent.answer = async () => {
      throw new Error('x')
    }
    responses.push(await POST(request('{"handle":"Mara"}')))
    delete process.env.NEXT_PUBLIC_CONVEX_URL
    responses.push(await POST(request('{"handle":"Mara"}')))
    for (const response of responses)
      expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('passes on RATE_LIMITED, and any other failure is CHECK_UNAVAILABLE', async () => {
    sent.answer = async () => {
      throw Object.assign(new Error('x'), { data: { code: 'RATE_LIMITED' } })
    }
    expect(await json(await POST(request('{"handle":"Mara"}')))).toEqual([
      200,
      { code: 'RATE_LIMITED' },
    ])
    sent.answer = async () => {
      throw Object.assign(new Error('Server Error: secret detail'), {
        data: { code: 'SOMETHING', detail: 'x' },
      })
    }
    expect(await json(await POST(request('{"handle":"Mara"}')))).toEqual([
      200,
      { code: 'CHECK_UNAVAILABLE' },
    ])
  })

  it('without a secret it sends no key (the backend decides; only a local one answers)', async () => {
    delete process.env.PASSKEY_GATE_SECRET
    await POST(request('{"handle":"Mara"}'))
    expect(sent.calls[0]!.args).toEqual({ handle: 'Mara' })
  })
})
