import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { openGate, type CallerGate } from '../../convex/lib/passkey/callerGate'

const { mutation } = vi.hoisted(() => ({ mutation: vi.fn() }))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    token: string | null = null
    setAuth(token: string) {
      this.token = token
    }
    mutation(fn: never, args: unknown) {
      return mutation(this.token, getFunctionName(fn), args)
    }
  },
}))
const route = await import('../../app/api/practice/save/route')

const secret = 'test saved tip routing'
const origin = 'https://app.example.test'
const ip = '2001:db8:1:2::42'
const tip = {
  requestId: 'press-1',
  articleId: 'article-1',
  amountCents: 100,
  highlight: { text: 'a passage', startOffset: 3, endOffset: 12 },
}
const fields = {
  devicePublicKey: 'ab'.repeat(32),
  extractable: false,
  tip,
  forAccount: 'reader-1',
}
/** A press that goes on with a tip that is offered again under two ids. */
const press = {
  pressId: 'press-2',
  firstPressId: 'press-1',
  replacesRequestId: 'request-1',
  seenRevision: null,
}
const post = (body: unknown = fields, override: Record<string, string> = {}) =>
  route.POST(
    new Request(origin + '/api/practice/save', {
      method: 'POST',
      headers: {
        origin,
        host: 'app.example.test',
        'sec-fetch-site': 'same-origin',
        authorization: 'Bearer own.session.token',
        'x-vercel-forwarded-for': ip,
        ...override,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  )

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://example.convex.cloud')
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('PASSKEY_GATE_SECRET', secret)
  mutation.mockReset().mockResolvedValue({ status: 'unsigned' })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the route that saves a first tip', () => {
  it('answers a POST only', () => {
    expect(Object.keys(route)).toEqual(['POST'])
  })

  it('requires same origin, a bearer, and only the tip and its key', async () => {
    const status = async (...args: Parameters<typeof post>) =>
      (await post(...args)).status
    expect(await status(fields, { origin: 'https://other.test' })).toBe(403)
    expect(await status(fields, { 'sec-fetch-site': 'cross-site' })).toBe(403)
    expect(await status(fields, { authorization: '' })).toBe(401)
    for (const bad of [
      'not json',
      null,
      {},
      { ...fields, tip: undefined },
      { ...fields, tip: { ...tip, amountCents: '100' } },
      { ...fields, devicePublicKey: 7 },
      { ...fields, extractable: undefined },
      { ...fields, gate: { caller: 'made up' } },
      { ...fields, caller: ip },
      { ...fields, forAccount: 7 },
      { ...fields, forAccount: null },
      { ...fields, forAccount: ['reader-1'] },
    ])
      expect([bad, await status(bad)]).toEqual([bad, 400])
    expect(mutation).not.toHaveBeenCalled()
  })

  it('saves as this session, with the site’s own proof of the connection', async () => {
    const saved = { status: 'unsigned', requestId: tip.requestId }
    mutation.mockResolvedValueOnce(saved)
    const answer = await post()
    expect(await answer.json()).toEqual({ status: 'success', value: saved })
    const [token, path, args] = mutation.mock.calls[0]!
    expect([token, path]).toEqual(['own.session.token', 'savedTips:save'])
    expect(args).toEqual({
      ...tip,
      devicePublicKey: fields.devicePublicKey,
      extractable: false,
      forAccount: 'reader-1',
      gate: expect.any(Object),
    })
    const gate = args.gate as CallerGate
    expect(
      await openGate(
        { PASSKEY_GATE_SECRET: secret },
        gate,
        false,
        Date.now(),
        'practice-first'
      )
    ).toEqual({ ok: true, caller: gate.caller })
    expect(JSON.stringify(args)).not.toContain(ip)
  })

  it('names the press in full to the backend', async () => {
    const { seenRevision: _, ...named } = press
    await post({ ...fields, tip: { ...tip, ...named } })
    expect(mutation.mock.lastCall![2]).toMatchObject({ ...tip, ...named })
  })

  it('a tip that names no account, as from a page opened before the rule, is refused at once: a coded refusal, and nothing saved', async () => {
    const { forAccount: _named, ...old } = fields
    const refused = await post(old)
    expect([refused.status, await refused.json()]).toEqual([
      200,
      { status: 'error', errorData: { code: 'WRONG_ACCOUNT' } },
    ])
    expect(mutation).not.toHaveBeenCalled()
  })

  it('never makes a proof up when the trusted header is absent', async () => {
    await post(fields, {
      'x-vercel-forwarded-for': '',
      'x-forwarded-for': '192.0.2.20',
    })
    expect(mutation.mock.calls[0]![2]).not.toHaveProperty('gate')
  })

  it('passes a refusal’s code and nothing else of it', async () => {
    mutation.mockRejectedValueOnce({
      data: { code: 'SAVED_TIP_LIMIT', message: ip, requestId: 'other' },
    })
    const refused = await post()
    expect(refused.status).toBe(200)
    expect(await refused.json()).toEqual({
      status: 'error',
      errorData: { code: 'SAVED_TIP_LIMIT' },
    })
  })

  it('brings the number that the next id begins with, and only a number', async () => {
    const code = 'TAB_OLD_ID'
    for (const [said, told] of [
      ['k3v9q0c7x2m8b1zt:0', { tipRevision: 'k3v9q0c7x2m8b1zt:0' }],
      [ip, {}],
      [7, {}],
    ]) {
      mutation.mockRejectedValueOnce({ data: { code, tipRevision: said } })
      expect(await (await post()).json()).toEqual({
        status: 'error',
        errorData: { code, ...(told as object) },
      })
    }
  })

  it('an error without a code is no answer: whether it is saved is not known', async () => {
    for (const error of [
      new Error(ip),
      { data: { code: `no code ${ip}` } },
      { data: 'text' },
      null,
    ]) {
      mutation.mockRejectedValueOnce(error)
      const lost = await post()
      expect(lost.status).toBe(502)
      expect(await lost.text()).toBe('')
    }
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', '')
    expect((await post()).status).toBe(503)
  })
})
