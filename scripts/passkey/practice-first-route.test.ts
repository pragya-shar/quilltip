import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { openGate, type CallerGate } from '../../convex/lib/passkey/callerGate'
import { firstGrant } from '../../components/newcomer/live/passkeyHttp'

const { action, query } = vi.hoisted(() => ({
  action: vi.fn(),
  query: vi.fn(),
}))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    token: string | null = null
    setAuth(token: string) {
      this.token = token
    }
    query(fn: never, args: unknown) {
      return query(this.token, getFunctionName(fn), args)
    }
    action(fn: never, args: unknown) {
      return action(this.token, getFunctionName(fn), args)
    }
  },
}))
const { POST, GET, maxDuration } =
  await import('../../app/api/practice/first/route')

const secret = 'test first gift routing'
const origin = 'https://app.example.test'
const ip = '2001:db8:1:2::42'
const fields = {
  devicePublicKey: 'ab'.repeat(32),
  extractable: false,
  tip: { requestId: 'r', articleId: 'a', amountCents: 50 },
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
  POST(
    new Request(origin + '/api/practice/first', {
      method: 'POST',
      headers: {
        origin,
        host: 'app.example.test',
        'sec-fetch-site': 'same-origin',
        authorization: 'Bearer own.session.token',
        'x-vercel-forwarded-for': ip,
        ...override,
      },
      body: JSON.stringify(body),
    })
  )

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://example.convex.cloud')
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('PASSKEY_GATE_SECRET', secret)
  query.mockReset()
  action.mockReset().mockResolvedValue({})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
describe('the first practice gift route', () => {
  it('checks only the server’s own proof, and returns a bare no-store boolean', async () => {
    expect(maxDuration).toBe(120)
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    try {
      query.mockResolvedValue(true)
      for (const address of [ip, '192.0.2.1']) {
        const result = await GET(
          new Request(origin + '/api/practice/first?gate=' + address, {
            headers: {
              'x-vercel-forwarded-for': address,
              authorization: 'Bearer ignored',
              'x-gate': address,
            },
          })
        )
        expect(result.headers.get('cache-control')).toBe('no-store')
        expect(await result.text()).toBe('true')
      }
      expect(query.mock.calls).toHaveLength(2)
      expect(query.mock.calls[1]).toEqual(query.mock.calls[0])
      const [token, path, args] = query.mock.calls[0]!
      expect([token, path, Object.keys(args)]).toEqual([
        null,
        'practiceStore:firstGateAgrees',
        ['gate'],
      ])
      expect(
        (
          await openGate(
            process.env,
            args.gate,
            false,
            Date.now(),
            'practice-check'
          )
        ).ok
      ).toBe(true)
      expect(
        (
          await openGate(
            process.env,
            args.gate,
            false,
            Date.now(),
            'practice-first'
          )
        ).ok
      ).toBe(false)
      expect(action).not.toHaveBeenCalled()
    } finally {
      now.mockRestore()
    }
  })

  it('reports false on a missing header, missing site configuration, mismatch, bad answer or outage', async () => {
    const get = async (address = ip) =>
      (
        await GET(
          new Request(origin + '/api/practice/first', {
            headers: {
              'x-vercel-forwarded-for': address,
              'x-forwarded-for': ip,
            },
          })
        )
      ).text()
    expect(await get('')).toBe('false')
    vi.stubEnv('VERCEL', '')
    expect(await get()).toBe('false')
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('PASSKEY_GATE_SECRET', '')
    expect(await get()).toBe('false')
    expect(query).not.toHaveBeenCalled()
    vi.stubEnv('PASSKEY_GATE_SECRET', secret)
    query
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce({ agrees: true, extra: ip })
      .mockRejectedValueOnce(new Error(ip))
    for (let i = 0; i < 3; i++) expect(await get()).toBe('false')
    expect(query).toHaveBeenCalledTimes(3)
    expect(action).not.toHaveBeenCalled()
  })
  it('requires same origin, a bearer, and only the grant fields, never a caller proof from a browser', async () => {
    expect((await post(fields, { origin: 'https://other.test' })).status).toBe(
      403
    )
    expect(
      (await post(fields, { 'sec-fetch-site': 'cross-site' })).status
    ).toBe(403)
    expect((await post(fields, { authorization: '' })).status).toBe(401)
    expect((await post({ ...fields, gate: { caller: 'fake' } })).status).toBe(
      400
    )
    expect((await post({ ...fields, caller: ip })).status).toBe(400)
    expect(action).not.toHaveBeenCalled()
  })
  it('an ask that names no account, as from a page opened before the rule, is refused at once: a coded refusal, and nothing asked', async () => {
    const { forAccount: _named, ...old } = fields
    for (const ask of [old, { ...old, tip: undefined }]) {
      const refused = await post(ask)
      expect([refused.status, await refused.json()]).toEqual([
        200,
        { status: 'error', errorData: { code: 'WRONG_ACCOUNT' } },
      ])
    }
    expect(action).not.toHaveBeenCalled()
  })
  it('an account that is not text is a broken request', async () => {
    for (const forAccount of [7, null, true, { id: 'reader-1' }, ['reader-1']])
      expect([
        forAccount,
        (await post({ ...fields, forAccount })).status,
      ]).toEqual([forAccount, 400])
    expect(action).not.toHaveBeenCalled()
  })
  it("the account is the reader's own word: it goes on as sent, and the backend's refusal of it comes back", async () => {
    action.mockRejectedValueOnce({ data: { code: 'WRONG_ACCOUNT' } })
    const refused = await post({ ...fields, forAccount: 'reader-2' })
    expect(action.mock.calls[0]![2]).toMatchObject({ forAccount: 'reader-2' })
    expect(await refused.json()).toEqual({
      status: 'error',
      errorData: { code: 'WRONG_ACCOUNT' },
    })
  })
  it('forwards this session and a signed purpose-specific caller only to Convex', async () => {
    action.mockImplementationOnce(async (_token, _fn, args) => ({
      ...args,
      prepared: { prepareId: 'ok' },
    }))
    const result = await post()
    const [token, path, args] = action.mock.calls[0]!
    expect([token, path]).toEqual(['own.session.token', 'practice:grantFirst'])
    expect(args).toEqual({ ...fields, gate: expect.any(Object) })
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
    expect(await result.json()).toEqual({
      status: 'success',
      value: { prepared: { prepareId: 'ok' } },
    })
  })
  it.each(['accepted', 'waiting', 'failed'])(
    'preserves the server’s %s hold after the device lost its signing reply',
    async (hold) => {
      action.mockResolvedValueOnce({ hold })
      expect(await (await post()).json()).toEqual({
        status: 'success',
        value: { hold },
      })
    }
  )

  it('names the press in full to the backend, also one that knew a number', async () => {
    for (const seenRevision of [null, 'k3v9q0c7x2m8b1zt:0']) {
      const tip = { ...fields.tip, ...press, seenRevision }
      await post({ ...fields, tip })
      expect(action.mock.lastCall![2].tip).toEqual(tip)
    }
  })

  it('says what became of the tip of such a press', async () => {
    const accepted = {
      accepted: true,
      requestId: 'request-1',
      receipt: { receiptId: 'receipt-1' },
      revision: null,
    }
    const tipRefused = {
      code: 'TAB_TIP_CROSSED',
      tipRevision: 'k3v9q0c7x2m8b1zt:0',
    }
    for (const told of [{ accepted }, { tipRefused }]) {
      action.mockResolvedValueOnce({ ready: true, ...told })
      expect(await (await post()).json()).toEqual({
        status: 'success',
        value: told,
      })
    }
  })

  it('never invents a caller when the trusted header is absent, leaving only replay on hosted', async () => {
    await post(fields, {
      'x-vercel-forwarded-for': '',
      'x-forwarded-for': '192.0.2.20',
    })
    expect(action.mock.calls[0]![2]).toEqual(fields)
  })
  it('passes on that first tips are saved for later, and only the server’s own yes', async () => {
    const code = 'SPONSOR_FEE_OVER_CAP'
    for (const [said, told] of [
      [{}, {}],
      [{ savesTips: true }, { savesTips: true }],
      [{ savesTips: ip }, {}],
    ]) {
      action.mockRejectedValueOnce({ data: { code, message: ip, ...said } })
      expect(await (await post()).json()).toEqual({
        status: 'error',
        errorData: { code, ...told },
      })
    }
  })
  it('passes only the refusal code and the UTC reset, and treats a lost reply as uncertain', async () => {
    const resetAt = Date.UTC(2026, 11, 21)
    const refusal = { code: 'PRACTICE_CONNECTION_LIMIT', resetAt }
    action.mockRejectedValueOnce({
      data: { ...refusal, message: ip, caller: 'private' },
    })
    action.mockRejectedValueOnce(new Error(ip))
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      expect(url).toBe('/api/practice/first')
      return post(JSON.parse(String(init.body)))
    })
    await expect(firstGrant(fields, 'own.session.token')).rejects.toMatchObject(
      { data: refusal }
    )
    const lost = await firstGrant(fields, 'own.session.token').catch(
      (e: Error) => e
    )
    expect(lost).toMatchObject({ status: 502 })
    expect(lost).not.toHaveProperty('data')
    expect(lost).not.toHaveProperty('functionFailed')
    expect(String(lost)).not.toContain(ip)
    expect(action.mock.calls.map((c) => c[2].devicePublicKey)).toEqual([
      fields.devicePublicKey,
      fields.devicePublicKey,
    ])
  })
})
