import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName, makeFunctionReference } from 'convex/server'
import { grantOverHttp, readerToken } from './grantHttp'
import { PROMPT_SEEN_MS } from '@/lib/passkey/promptWait'

/**
 * The live services against stand-ins of the passkey flow, the key store,
 * its reservation and the page's Convex client: what each server answer
 * becomes for the sheet, and that a late answer never makes a second
 * account, grant or tip.
 */

// The server stores the network passphrase (convex/passkeys.ts myPasskey).
const { TESTNET, held } = vi.hoisted(() => ({
  TESTNET: 'Test SDF Network ; September 2015',
  /** This browser's practice keys, as its key store lists them. */
  held: { keys: [] as { info: { publicKey: string } }[] },
}))

const flows: {
  kind: string
  deps: { credentialId?: string }
  run: ReturnType<typeof vi.fn>
  prepare: ReturnType<typeof vi.fn>
  hasFresh: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  lostCredential: ReturnType<typeof vi.fn>
  lostPasskey: ReturnType<typeof vi.fn>
  forgetLost: ReturnType<typeof vi.fn>
  checkLost: ReturnType<typeof vi.fn>
}[] = []
const forgotten: string[] = []
vi.mock('@/lib/passkey/flow', () => ({
  createPasskeyFlow: vi.fn((kind: string, deps: { credentialId?: string }) => {
    const flow = {
      kind,
      deps,
      run: vi.fn(),
      prepare: vi.fn(async () => ({ challengeId: 'c', expiresAt: 0 })),
      hasFresh: vi.fn(() => true),
      dispose: vi.fn(),
      lostCredential: vi.fn(() => null),
      lostPasskey: vi.fn(() => null),
      forgetLost: vi.fn(() => true),
      checkLost: vi.fn(async () => null),
    }
    flows.push(flow)
    return flow
  }),
}))
vi.mock('@/lib/passkey/lostPasskey', () => ({ forgetLostPasskey: vi.fn() }))
/** A fake of the reader's key setup: what each grant did with it. */
const reservation = {
  opened: 0,
  sent: [] as string[],
  left: 0,
  notSent: 0,
  ended: 0,
  /** What the next open answers, when not a setup. */
  refuseNext: null as string | null,
  /** What the next `sent()` answers. */
  sendAnswer: 'sent' as string,
  controller: new AbortController(),
  reset() {
    this.opened = 0
    this.sent = []
    this.left = 0
    this.notSent = 0
    this.ended = 0
    this.refuseNext = null
    this.sendAnswer = 'sent'
    this.controller = new AbortController()
  },
}
vi.mock('@/lib/addMoney/keyReservation', () => ({
  browserReservationDeps: () => ({ locks: () => ({}), storage: () => ({}) }),
  keysNotToReuse: () => new Set<string>(),
  openKeySetup: async () => {
    if (reservation.refuseNext) {
      const answer = reservation.refuseNext
      reservation.refuseNext = null
      return answer
    }
    reservation.opened += 1
    return {
      signal: reservation.controller.signal,
      joined: false,
      sent: async (request: { publicKey: string }) => {
        reservation.sent.push(request.publicKey)
        const answer = reservation.sendAnswer
        reservation.sendAnswer = 'sent'
        return answer
      },
      notSent: () => (reservation.notSent += 1),
      leave: () => (reservation.left += 1),
      end: () => (reservation.ended += 1),
    }
  },
}))
vi.mock('@/lib/addMoney/deviceKey', () => ({
  deviceKeyStore: () => ({
    list: async () => held.keys,
    // Each key forgotten, with the account address it was kept under.
    forget: async (scope: { readerAddress: string }, publicKey: string) =>
      void forgotten.push(`${scope.readerAddress}:${publicKey}`),
    // A key held here can sign (a renewal's proof).
    getByPublicKey: async (_scope: unknown, publicKey: string) =>
      held.keys.some((k) => k.info.publicKey === publicKey)
        ? { info: { publicKey }, sign: async () => new Uint8Array(64) }
        : null,
  }),
  deviceKeyFor: vi.fn(async () => ({
    publicKey: 'ab'.repeat(32),
    extractable: false,
  })),
}))
vi.mock('@/lib/stellar/v2/tab/config', () => ({
  tabConfig: () => ({ tabContractId: 'CTAB', networkPassphrase: TESTNET }),
}))
vi.mock('@/components/newcomer/keySupport', () => ({
  keySupport: async () => 'yes',
}))

const KEY = 'ab'.repeat(32)
/** The balance session's answer (its devices and its latest ledger). */
let balanceSession: unknown = null
/** The server's cached XLM price, USD. */
let cachedUsd = 0.123271
/** When a prepare came with the gift's answer, by both clocks of the page. */
const CAME = {
  receivedAt: { steady: expect.any(Number), wall: expect.any(Number) },
}
const refusal = (code: string) =>
  Object.assign(new Error(code), { data: { code, message: code } })

type Stage = 'setting-up' | 'ready' | 'failed'
function convexWith(answers: {
  grantFirst: (args?: Record<string, unknown>) => Promise<unknown>
  retryAccount?: boolean
}) {
  let stage: Stage = 'setting-up'
  const watchers = new Set<() => void>()
  const myPasskey = () => ({
    account: { stage, keyScope: { contractId: 'CREADER', network: TESTNET } },
  })
  const convex = {
    url: 'https://example.invalid',
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name.includes('offer')) return { mode: 'grant', giftCents: 500 }
      if (name.includes('publicTipTerms')) return { perTipCents: 500 }
      if (name === 'balance:session') return balanceSession
      if (name.includes('getCachedXlmPrice'))
        return { priceUsd: cachedUsd, source: 'test', fetchedAt: 0 }
      return myPasskey()
    }),
    action: vi.fn(async (_path: unknown, args?: Record<string, unknown>) =>
      answers.grantFirst(args)
    ),
    mutation: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name === 'passkeyAccountStore:retryMyAccount')
        return answers.retryAccount ?? false
      return name === 'practiceStore:renewalChallenge' ? { nonce: 'n1' } : {}
    }),
    watchQuery: vi.fn((fn: unknown) => ({
      onUpdate(cb: () => void) {
        watchers.add(cb)
        return () => watchers.delete(cb)
      },
      localQueryResult: () =>
        getFunctionName(fn as never) === 'balance:session'
          ? balanceSession
          : myPasskey(),
    })),
  }
  current = convex
  return {
    convex,
    watchers,
    /** The server pushes the reader's balance. */
    setSession(next: unknown) {
      balanceSession = next
      watchers.forEach((w) => w())
    },
    setStage(next: Stage) {
      stage = next
      watchers.forEach((w) => w())
    },
  }
}

/** The stand-in deployment the grant's HTTP request reaches. */
let current: { action: (...args: never[]) => Promise<unknown> } | null = null
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      grantOverHttp(() =>
        current
          ? (path, args) =>
              (current!.action as (p: string, a: unknown) => Promise<unknown>)(
                path,
                args
              )
          : null
      )
    )
  )
})

/** The live services, joined (as LiveBridge joins them) with the session's
 * token of whoever is signed in on this page. */
async function withReaderToken<
  M extends { joinLiveServices: (d: never) => void },
>(m: M): Promise<M> {
  const { paymentsStore } = await import('@/lib/payments/store')
  const tokenNow = () => {
    const user = paymentsStore.get().session?.split('|')[0]
    return user ? readerToken(user) : null
  }
  return {
    ...m,
    joinLiveServices: (d: Record<string, unknown>) =>
      (m.joinLiveServices as (x: unknown) => void)({ token: tokenNow, ...d }),
  }
}

async function load() {
  vi.resetModules()
  flows.length = 0
  // A reader signed in on this page: the services act only for one.
  const { paymentsStore } = await import('@/lib/payments/store')
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession('reader-1|s1')
  return withReaderToken(await import('@/components/newcomer/live/services'))
}

beforeEach(() => reservation.reset())
afterEach(() => vi.useRealTimers())

it.each([false, true])(
  'returns the account retry decision (%s) to the sheet',
  async (scheduled) => {
    const m = await load()
    const c = convexWith({ grantFirst: vi.fn(), retryAccount: scheduled })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(await m.liveServices().retryAccount!()).toBe(scheduled)
    expect(getFunctionName(c.convex.mutation.mock.calls[0]![0] as never)).toBe(
      'passkeyAccountStore:retryMyAccount'
    )
  }
)

describe('a first tip that is saved', () => {
  /** The stand-in deployment and site: each path's answer, every request. */
  function site(answers: Record<string, unknown>) {
    const asked: {
      url: string
      path: string
      bearer: string
      args: unknown
    }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string)
        const path = body.path ?? 'page'
        asked.push({
          url: String(url),
          path,
          bearer: new Headers(init.headers).get('authorization') ?? '',
          args: body.path ? body.args[0] : body,
        })
        const value = answers[path]
        if (value instanceof Error) throw value
        return new Response(JSON.stringify({ status: 'success', value }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      })
    )
    return asked
  }
  const live = async () => {
    const m = await load()
    const c = convexWith({ grantFirst: vi.fn() })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    return { services: m.liveServices(), convex: c.convex }
  }
  const dollars = (cents: number) =>
    expect.objectContaining({ cents }) as unknown

  describe('the offer', () => {
    it.each([
      [
        { mode: 'grant', giftCents: 500 },
        { perTipCents: 300 },
        { mode: 'grant', gift: dollars(500), perTip: dollars(300) },
      ],
      [
        { mode: 'save', giftCents: 500, maxCents: 100, days: 7 },
        { perTipCents: 500 },
        { mode: 'save', gift: dollars(500), perTip: dollars(100), days: 7 },
      ],
      [
        { mode: 'save', giftCents: 500, maxCents: 100, days: 7 },
        { perTipCents: 50 },
        { mode: 'save', gift: dollars(500), perTip: dollars(50), days: 7 },
      ],
      [{ mode: 'none', giftCents: null }, { perTipCents: 500 }, null],
      [{ mode: 'grant', giftCents: 500 }, null, null],
    ])(
      '%j with %j, as read now for this reader',
      async (offer, terms, expected) => {
        const asked = site({
          'practiceOffer:offer': offer,
          'balance:publicTipTerms': terms,
        })
        const { services, convex } = await live()
        expect(await services.offerNow!('reader-1')).toEqual(expected)
        expect(asked.map(({ path }) => path).sort()).toEqual([
          'balance:publicTipTerms',
          'practiceOffer:offer',
        ])
        expect(new Set(asked.map(({ bearer }) => bearer))).toEqual(
          new Set([`Bearer ${readerToken('reader-1')}`])
        )
        expect(convex.query).not.toHaveBeenCalled()
      }
    )

    it('is read for no one but the reader signed in here', async () => {
      const asked = site({})
      const { services } = await live()
      expect(await services.offerNow!('reader-2')).toBeNull()
      expect(await services.offerNow!(null)).toBeNull()
      expect(asked).toEqual([])
    })

    it('to save: prepared with its challenge, and named before it', async () => {
      const m = await load()
      const c = convexWith({ grantFirst: vi.fn() })
      const read = c.convex.query.getMockImplementation()!
      c.convex.query.mockImplementation(async (fn: unknown) =>
        getFunctionName(fn as never).includes('offer')
          ? { mode: 'save', giftCents: 500, maxCents: 100, days: 7 }
          : read(fn)
      )
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const early = vi.fn()
      const offer = {
        mode: 'save',
        gift: dollars(500),
        perTip: dollars(100),
        days: 7,
      }
      expect(await m.liveServices().prepare(early)).toMatchObject(offer)
      expect(early.mock.calls).toEqual([[offer]])
    })
  })

  describe('the ask', () => {
    const save = vi.fn()
    beforeEach(() => {
      save.mockReset()
      vi.doMock('@/components/newcomer/live/savedTip', () => ({
        saveFirstTip: save,
      }))
    })
    afterEach(() => vi.doUnmock('@/components/newcomer/live/savedTip'))
    const press = {
      tip: {
        requestId: 'req-1',
        articleId: 'a1',
        amountCents: 100,
        highlight: null,
      },
      devicePublicKey: KEY,
      extractable: false,
      priceUsd: Promise.resolve(0.12),
      pressedAt: 1_234,
      payTo: 'GWRITER',
    }

    it('goes by the site’s own route for the save, and to the deployment for the rest, as this reader', async () => {
      const asked = site({ page: 1, 'savedTips:sign': 2, 'savedTips:drop': 3 })
      const { services } = await live()
      save.mockImplementation(async (deps, input) => {
        expect(input).toMatchObject({
          tip: press.tip,
          devicePublicKey: KEY,
          extractable: false,
          priceUsd: 0.12,
          // The press's own time, not the time of this ask.
          pressedAt: 1_234,
          payTo: 'GWRITER',
        })
        expect(input.mine()).toBe(true)
        expect([
          await deps.save({ devicePublicKey: KEY }),
          await deps.sign({ requestId: 'req-1', signature: 'sig' }),
          await deps.drop({ requestId: 'req-1' }),
        ]).toEqual([1, 2, 3])
        return { ok: true, endsAt: 5 }
      })
      expect(
        await services.saveFirstTip!({ ...press, reader: 'reader-1' })
      ).toEqual({ ok: true, endsAt: 5 })
      const own = asked.filter(({ path }) => path !== 'passkeys:myPasskey')
      expect(own.map(({ url, path }) => [url, path])).toEqual([
        ['/api/practice/save', 'page'],
        ['https://example.invalid/api/mutation', 'savedTips:sign'],
        ['https://example.invalid/api/mutation', 'savedTips:drop'],
      ])
      for (const { bearer } of own)
        expect(bearer).toBe(`Bearer ${readerToken('reader-1')}`)
    })

    it('for another reader than the one signed in, or a run that is over: nothing is asked', async () => {
      const asked = site({})
      const { services } = await live()
      const over = new AbortController()
      over.abort()
      for (const more of [
        { reader: 'reader-2' },
        { reader: null },
        { reader: 'reader-1', signal: over.signal },
      ])
        expect(await services.saveFirstTip!({ ...press, ...more })).toEqual({
          ok: 'unknown',
        })
      expect(save).not.toHaveBeenCalled()
      expect(asked).toEqual([])
    })

    it('no price at the press is no price here', async () => {
      site({})
      const { services } = await live()
      save.mockResolvedValue({ ok: false, reason: 'price' })
      await services.saveFirstTip!({
        ...press,
        priceUsd: Promise.reject(new Error('offline')),
        reader: 'reader-1',
      })
      expect(save.mock.calls[0]![1].priceUsd).toBeNull()
    })
  })

  it('a gift refused because a tip of this account is saved: said as that', async () => {
    const m = await load()
    const c = convexWith({
      grantFirst: async () => {
        throw refusal('PRACTICE_TIP_SAVED')
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(
      await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: false, reason: 'already-saved' })
  })
})

describe('the grant, when its answer is late', () => {
  it('the deploy succeeds but its reply is lost: waiting, then the same grant, one key', async () => {
    const m = await load()
    let n = 0
    const c = convexWith({
      grantFirst: async () => {
        n += 1
        if (n === 1) throw refusal('PRACTICE_ACCOUNT_WAITING')
        return { txHash: 't' }
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const first = live.grantGift({ extractable: false, devicePublicKey: KEY })
    // The account's stage reaches the page later than the deploy.
    await new Promise((r) => setTimeout(r, 0))
    c.setStage('ready')
    expect(await first).toEqual({ ok: 'pending' })
    expect(
      await live.grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: true })
    expect({
      keys: c.convex.action.mock.calls.map(
        (call) =>
          ((call as unknown[])[1] as { devicePublicKey: string })
            .devicePublicKey
      ),
      // One setup for both asks: the same key sent through it again, then
      // left once granted (it ends when the key is bound).
      opened: reservation.opened,
      sent: reservation.sent,
      left: reservation.left,
      ended: reservation.ended,
    }).toEqual({
      keys: [KEY, KEY],
      opened: 1,
      sent: [KEY, KEY],
      left: 1,
      ended: 0,
    })
  })

  describe('while the account is setting up, the server pushes the grant', () => {
    afterEach(() => {
      balanceSession = null
    })
    const device = (over: Record<string, unknown> = {}) => ({
      keyId: 0,
      publicKey: KEY.toUpperCase(),
      granted: true,
      revoked: false,
      ...over,
    })
    const waiting = async () => {
      const m = await load()
      const c = convexWith({
        grantFirst: async () => {
          throw refusal('PRACTICE_PENDING')
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      vi.useFakeTimers()
      let answer: unknown = null
      void m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
        .then((a) => (answer = a))
      await vi.advanceTimersByTimeAsync(0)
      expect(c.watchers.size).toBeGreaterThan(0)
      return { c, answered: () => answer }
    }

    it.each([
      ['PRACTICE_PENDING', 1],
      ['PRACTICE_ACCOUNT_WAITING', 1],
      ['PRACTICE_BUDGET', 0],
      [null, 0],
    ])(
      'the server answers %s: the run is told that it waits %d time(s)',
      async (code, told) => {
        const m = await load()
        const c = convexWith({
          grantFirst: async () => {
            throw code ? refusal(code) : new Error('fetch failed')
          },
        })
        m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
        vi.useFakeTimers()
        const order: string[] = []
        void m
          .liveServices()
          .grantGift({
            extractable: false,
            devicePublicKey: KEY,
            sent: () => order.push('sent'),
            waiting: () => order.push('waiting'),
          })
          .catch(() => {})
        await vi.advanceTimersByTimeAsync(0)
        expect(order).toEqual(['sent', ...Array(told).fill('waiting')])
        await vi.advanceTimersByTimeAsync(60_000)
      }
    )

    it('granted and indexed: the answer is yes at once, with no second ask', async () => {
      const { c, answered } = await waiting()
      // The account opens a moment before its grant shows.
      c.setStage('ready')
      await vi.advanceTimersByTimeAsync(400)
      expect(answered()).toBeNull()
      c.setSession({ devices: [device()], practice: { grantWaiting: false } })
      await vi.advanceTimersByTimeAsync(0)
      expect(answered()).toEqual({ ok: true })
      expect(c.convex.action).toHaveBeenCalledTimes(1)
      // Its setup is left (it ends when the key is bound), and nothing of
      // the wait stays.
      expect({ left: reservation.left, ended: reservation.ended }).toEqual({
        left: 1,
        ended: 0,
      })
      expect(c.watchers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it.each([
      ['still waiting for its event', [device()], true],
      ['another key', [device({ publicKey: 'cd'.repeat(32) })], false],
      ['a key no grant made', [device({ granted: false })], false],
      ['a revoked key', [device({ revoked: true })], false],
      ['no key yet', [], false],
    ])(
      '%s is not the grant: still waiting, then asked again',
      async (_name, devices, grantWaiting) => {
        const { c, answered } = await waiting()
        c.setSession({ devices, practice: { grantWaiting } })
        await vi.advanceTimersByTimeAsync(29_000)
        expect(answered()).toBeNull()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(answered()).toEqual({ ok: 'pending', account: 'not-open' })
        expect(reservation.left).toBe(0)
      }
    )

    it('the account does not open: said at once', async () => {
      const { c, answered } = await waiting()
      c.setStage('failed')
      await vi.advanceTimersByTimeAsync(0)
      expect(answered()).toEqual({ ok: 'pending', account: 'not-open' })
      expect(c.watchers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the account opens and the grant does not show: asked again after a moment', async () => {
      const { c, answered } = await waiting()
      c.setStage('ready')
      await vi.advanceTimersByTimeAsync(2_499)
      expect(answered()).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(answered()).toEqual({ ok: 'pending' })
    })
  })

  it('the grant lands after the sheet gave up waiting: no answer is not a refusal', async () => {
    const m = await load()
    let n = 0
    const c = convexWith({
      grantFirst: async () => {
        n += 1
        if (n === 1) throw new Error('fetch failed')
        return { txHash: 't' }
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    // Thrown as no answer: the flow counts it as pending and asks again.
    await expect(
      live.grantGift({ extractable: false, devicePublicKey: KEY })
    ).rejects.toThrow('fetch failed')
    // The grant may still land: its setup is kept, its note stays.
    expect({
      left: reservation.left,
      notSent: reservation.notSent,
      ended: reservation.ended,
    }).toEqual({ left: 0, notSent: 0, ended: 0 })
    expect(
      await live.grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: true })
    expect(reservation.opened).toBe(1)
  })

  it('keeps the first gift connection reset separate from a global limit and releases its setup', async () => {
    const m = await load()
    const resetAt = Date.UTC(2026, 11, 22)
    const c = convexWith({
      grantFirst: async () => {
        throw Object.assign(new Error('limit'), {
          data: { code: 'PRACTICE_CONNECTION_LIMIT', resetAt },
        })
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(
      await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: false, reason: 'connection-limit', resetAt })
    expect([reservation.notSent, reservation.ended]).toEqual([1, 1])
  })

  it('maps each confirmed refusal, and gives the reservation back', async () => {
    const m = await load()
    const seen: Record<string, unknown> = {}
    for (const code of [
      'PRACTICE_EMPTY',
      'PRACTICE_ACCOUNT_FAILED',
      'PRACTICE_ACCOUNT_FEE',
      'PRACTICE_NOT_PASSKEY',
      'SIGN_IN_AGAIN',
      'PRACTICE_BUSY',
      'PRACTICE_PAUSED',
      'PRACTICE_ACCOUNT_IN_USE',
      'PRACTICE_RETRY_LATER',
      'PRACTICE_ALREADY_STARTED',
      'WRONG_ACCOUNT',
    ]) {
      const c = convexWith({
        grantFirst: async () => {
          throw refusal(code)
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      seen[code] = await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
    }
    expect(seen).toEqual({
      PRACTICE_EMPTY: { ok: false, reason: 'empty' },
      PRACTICE_ACCOUNT_FAILED: { ok: false, reason: 'account-failed' },
      PRACTICE_ACCOUNT_FEE: { ok: false, reason: 'account-fee' },
      PRACTICE_NOT_PASSKEY: { ok: false, reason: 'not-passkey' },
      SIGN_IN_AGAIN: { ok: false, reason: 'sign-in-again' },
      // Given out for now: no day is promised.
      PRACTICE_BUSY: { ok: false, reason: 'empty' },
      PRACTICE_PAUSED: { ok: false, reason: 'paused' },
      PRACTICE_ACCOUNT_IN_USE: { ok: false, reason: 'account-in-use' },
      PRACTICE_RETRY_LATER: { ok: false, reason: 'retry-later' },
      PRACTICE_ALREADY_STARTED: { ok: false, reason: 'elsewhere' },
      WRONG_ACCOUNT: { ok: false, reason: 'reader-changed' },
    })
    // Each refusal registered no key: its note goes and its setup ends.
    expect({ notSent: reservation.notSent, ended: reservation.ended }).toEqual({
      notSent: 11,
      ended: 11,
    })
  })

  it.each([
    ['SPONSOR_FEE_OVER_CAP', 'fee'],
    ['PRACTICE_ACCOUNT_FEE', 'account-fee'],
  ])(
    '%s says that first tips are saved for later only when the server does',
    async (code, reason) => {
      const m = await load()
      for (const [said, told] of [
        [{}, {}],
        [{ savesTips: true }, { savesTips: true }],
        [{ savesTips: 'yes' }, {}],
      ]) {
        const c = convexWith({
          grantFirst: async () => {
            throw Object.assign(new Error(code), { data: { code, ...said } })
          },
        })
        m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
        expect(
          await m
            .liveServices()
            .grantGift({ extractable: false, devicePublicKey: KEY })
        ).toEqual({ ok: false, reason, ...told })
      }
    }
  )

  it('a definite answer with no case of its own ends at once, asked once, never as no answer', async () => {
    const m = await load()
    const seen: Record<string, unknown> = {}
    // The server's own refusals of a sponsored call, and its "did not go
    // through": each says nothing was sent.
    for (const code of [
      'SPONSOR_FEE_OVER_CAP',
      'PRACTICE_FAILED',
      'SPONSOR_TX_FAILED',
      'PRACTICE_NOT_READY_SOMETHING_NEW',
    ]) {
      const c = convexWith({
        grantFirst: async () => {
          throw refusal(code)
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      seen[code] = {
        answer: await m
          .liveServices()
          .grantGift({ extractable: false, devicePublicKey: KEY }),
        asked: c.convex.action.mock.calls.length,
      }
    }
    const once = { answer: { ok: false, reason: 'refused' }, asked: 1 }
    expect(seen).toEqual({
      // Its own reason: the fee is why.
      SPONSOR_FEE_OVER_CAP: { answer: { ok: false, reason: 'fee' }, asked: 1 },
      PRACTICE_FAILED: once,
      SPONSOR_TX_FAILED: once,
      PRACTICE_NOT_READY_SOMETHING_NEW: once,
    })
    expect({ notSent: reservation.notSent, ended: reservation.ended }).toEqual({
      notSent: 4,
      ended: 4,
    })
  })

  it('an account whose deploy failed, with a retry to come: pending, and said not open', async () => {
    const m = await load()
    const c = convexWith({
      grantFirst: async () => {
        throw refusal('PRACTICE_ACCOUNT_WAITING')
      },
    })
    c.setStage('failed')
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(
      await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: 'pending', account: 'not-open' })
  })

  describe('a ready account still waiting for its grant', () => {
    afterEach(() => {
      balanceSession = null
    })
    const askReady = async () => {
      const m = await load()
      const c = convexWith({
        grantFirst: async () => {
          throw refusal('PRACTICE_PENDING')
        },
      })
      c.setStage('ready')
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      vi.useFakeTimers()
      let answer: unknown = null
      void m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
        .then((a) => (answer = a))
      await vi.advanceTimersByTimeAsync(0)
      return { c, answered: () => answer }
    }

    it('the grant shows a moment later: the answer is yes at once, with no second ask', async () => {
      const { c, answered } = await askReady()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(answered()).toBeNull()
      c.setSession({
        devices: [{ keyId: 0, publicKey: KEY, granted: true, revoked: false }],
        practice: { grantWaiting: false },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(answered()).toEqual({ ok: true })
      expect(c.convex.action).toHaveBeenCalledTimes(1)
      // Its setup is left (it ends when the key is bound), and nothing of
      // the wait stays.
      expect({ left: reservation.left, ended: reservation.ended }).toEqual({
        left: 1,
        ended: 0,
      })
      expect(c.watchers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the grant does not show: still waiting after a moment, and the flow paces the asks', async () => {
      const { c, answered } = await askReady()
      // Indexed but for another key: not this grant.
      c.setSession({
        devices: [
          {
            keyId: 0,
            publicKey: 'cd'.repeat(32),
            granted: true,
            revoked: false,
          },
        ],
        practice: { grantWaiting: false },
      })
      await vi.advanceTimersByTimeAsync(2_499)
      expect(answered()).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(answered()).toEqual({ ok: 'pending' })
      expect(c.convex.action).toHaveBeenCalledTimes(1)
      expect(reservation.left).toBe(0)
      expect(c.watchers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('the signed-in key: a definite answer with no case of its own ends at once, asked once', async () => {
    const m = await load()
    const seen: Record<string, unknown> = {}
    for (const code of ['SPONSOR_FEE_OVER_CAP', 'PRACTICE_FAILED']) {
      const c = convexWith({ grantFirst: async () => ({}) })
      c.convex.action.mockImplementation(async () => {
        throw refusal(code)
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      seen[code] = {
        answer: await m.liveServices().registerGiftKey(),
        asked: c.convex.action.mock.calls.length,
      }
    }
    const once = { answer: { ok: false, reason: 'refused' }, asked: 1 }
    expect(seen).toEqual({ SPONSOR_FEE_OVER_CAP: once, PRACTICE_FAILED: once })
    // No answer is still not a refusal.
    const c = convexWith({ grantFirst: async () => ({}) })
    c.convex.action.mockImplementation(async () => {
      throw new Error('fetch failed')
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    await expect(m.liveServices().registerGiftKey()).rejects.toThrow(
      'fetch failed'
    )
  })

  it.each(['first gift', 'existing gift key'] as const)(
    'preserves the protected-key refusal for the %s',
    async (step) => {
      const m = await load()
      const c = convexWith({
        grantFirst: async () => {
          throw refusal('TAB_KEY_UNPROTECTED')
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      const result =
        step === 'first gift'
          ? await live.grantGift({ extractable: false, devicePublicKey: KEY })
          : await live.registerGiftKey()
      expect(result).toEqual({ ok: false, reason: 'key-unprotected' })
      expect(c.convex.action).toHaveBeenCalledTimes(1)
    }
  )

  it('not signed in while an earlier request may land is not known, never a refusal', async () => {
    const m = await load()
    const c = convexWith({
      grantFirst: async () => {
        throw refusal('NOT_SIGNED_IN')
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await expect(
      live.grantGift({ extractable: false, devicePublicKey: KEY })
    ).rejects.toMatchObject({ data: { code: 'NOT_SIGNED_IN' } })
    // A key request sent with the reader's own token that the server does
    // not take: the token is read afresh at the next try, within the ask.
    expect(await live.registerGiftKey()).toEqual({ ok: 'pending' })
    expect(reservation.notSent).toBe(0)
  })

  it("sends the first tip's request with the grant, and returns the server's prepare only when it has a prepare's shape", async () => {
    const m = await load()
    const made = {
      prepareId: 'p1',
      keyId: 0,
      seq: 1,
      amount: '100',
      receipt: { seq: 1 },
      leafHashes: [],
    }
    let answer: unknown = { txHash: 'h', ready: true, prepared: made }
    const c = convexWith({ grantFirst: async () => answer })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const fields = {
      requestId: 'first-tip-1',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
    }
    const tip = { ...fields, madeAt: { steady: 1, wall: 1 } }
    const live = m.liveServices()
    expect(
      await live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
    ).toEqual({ ok: true, prepared: { ...made, ...CAME } })
    // The tip's fields alone: its page clock is never sent.
    expect(c.convex.action.mock.calls[0]![1]).toEqual({
      devicePublicKey: KEY,
      extractable: false,
      forAccount: 'reader-1',
      tip: fields,
    })
    // No prepare, or one that is not a prepare: the grant alone.
    for (const next of [
      { txHash: 'h', ready: false },
      { txHash: 'h', ready: true, prepared: { prepareId: 1 } },
      { txHash: 'h', ready: true, prepared: { ...made, prepareId: 1 } },
      { txHash: 'h', ready: true, prepared: { ...made, keyId: '0' } },
      { txHash: 'h', ready: true, prepared: { ...made, receipt: null } },
      { txHash: 'h', ready: true, prepared: { ...made, leafHashes: 'x' } },
    ]) {
      answer = next
      expect(
        await live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
      ).toEqual({ ok: true })
    }
  })

  describe('the press that the gift ask names', () => {
    const FIELDS = {
      requestId: 'first-tip-2',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
    }
    const MADE_AT = { madeAt: { steady: 1, wall: 1 } }
    /** What the server is asked, and what the run hears. */
    const asked = async (more: object, answer: unknown) => {
      const m = await load()
      const c = convexWith({ grantFirst: async () => answer })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const heard = await m.liveServices().grantGift({
        extractable: false,
        devicePublicKey: KEY,
        tip: { ...FIELDS, ...MADE_AT, ...more },
      })
      const [call] = c.convex.action.mock.calls
      return { heard, tip: (call![1] as { tip: unknown }).tip }
    }
    const GRANTED = { txHash: 'h', ready: true }

    it('is sent with no number, for it waited, and with both ids of its tip', async () => {
      const press = { id: 'press-2', names: ['press-1'], first: 'press-1' }
      const { tip } = await asked({ press, replaces: 'first-tip-1' }, GRANTED)
      // The names it could take over are for the bar's own ask: this one may
      // take over no other press's tip.
      expect(tip).toEqual({
        ...FIELDS,
        seenRevision: null,
        pressId: 'press-2',
        firstPressId: 'press-1',
        replacesRequestId: 'first-tip-1',
      })
    })

    it('the first of its tip names itself alone, and a request of an earlier release nothing', async () => {
      const first = await asked(
        { press: { id: 'press-1', names: [] } },
        GRANTED
      )
      expect(first.tip).toEqual({
        ...FIELDS,
        seenRevision: null,
        pressId: 'press-1',
      })
      expect((await asked({}, GRANTED)).tip).toEqual(FIELDS)
    })

    it('hears that its tip was sent before, only with the receipt of it', async () => {
      const accepted = {
        accepted: true,
        requestId: 'first-tip-1',
        receipt: { receiptId: 'r1' },
        revision: null,
      }
      const heard = async (more: unknown) =>
        (await asked({}, { ...GRANTED, accepted: more })).heard
      expect(await heard(accepted)).toEqual({ ok: true, accepted })
      for (const none of [
        null,
        { ...accepted, accepted: 'yes' },
        { ...accepted, requestId: 1 },
        { ...accepted, receipt: {} },
      ])
        expect(await heard(none)).toEqual({ ok: true })
    })
  })

  it('asked again beside an ask with no answer: the same key and the same tip, and each has its answer', async () => {
    const m = await load()
    const made = {
      prepareId: 'p1',
      keyId: 0,
      seq: 1,
      amount: '100',
      receipt: { seq: 1 },
      leafHashes: [],
    }
    const open: ((answer: unknown) => void)[] = []
    const c = convexWith({
      grantFirst: () => new Promise((resolve) => open.push(resolve)),
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const tip = {
      requestId: 'first-tip-1',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
      madeAt: { steady: 1, wall: 1 },
    }
    const live = m.liveServices()
    const left = [vi.fn(), vi.fn()]
    const ask = (n: number) =>
      live.grantGift({
        extractable: false,
        devicePublicKey: KEY,
        tip,
        sent: left[n],
      })
    const first = ask(0)
    await vi.waitFor(() => expect(open.length).toBe(1))
    const second = ask(1)
    await vi.waitFor(() => expect(open.length).toBe(2))
    open[1]!({ txHash: 'h', ready: true, prepared: made })
    open[0]!({ txHash: 'h', ready: true, prepared: made })
    expect({
      answers: await Promise.all([first, second]),
      sameAsk:
        JSON.stringify(c.convex.action.mock.calls[0]![1]) ===
        JSON.stringify(c.convex.action.mock.calls[1]![1]),
      left: left.map((l) => l.mock.calls.length),
      setups: reservation.opened,
      forgotten: reservation.notSent,
    }).toEqual({
      answers: [
        { ok: true, prepared: { ...made, ...CAME } },
        { ok: true, prepared: { ...made, ...CAME } },
      ],
      sameAsk: true,
      left: [1, 1],
      setups: 1,
      forgotten: 0,
    })
  })

  it('passes on what the server did with the press’s held tip, only in its own words', async () => {
    const m = await load()
    const made = {
      prepareId: 'p1',
      keyId: 0,
      seq: 1,
      amount: '100',
      receipt: { seq: 1 },
      leafHashes: [],
    }
    let answer: unknown = null
    const c = convexWith({ grantFirst: async () => answer })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const tip = {
      requestId: 'first-tip-1',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
      madeAt: { steady: 1, wall: 1 },
    }
    const live = m.liveServices()
    const cases: [unknown, unknown][] = [
      [
        { txHash: 'h', ready: true, hold: 'waiting' },
        { ok: true, hold: 'waiting' },
      ],
      [
        { txHash: 'h', ready: true, hold: 'accepted', prepared: made },
        { ok: true, hold: 'accepted', prepared: { ...made, ...CAME } },
      ],
      [
        { txHash: 'h', ready: true, hold: 'failed', prepared: made },
        { ok: true, hold: 'failed', prepared: { ...made, ...CAME } },
      ],
      [{ txHash: 'h', ready: true, hold: 'held' }, { ok: true }],
      [{ txHash: 'h', ready: true, hold: 1 }, { ok: true }],
    ]
    for (const [next, result] of cases) {
      answer = next
      expect(
        await live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
      ).toEqual(result)
    }
  })

  describe("a server from before the first tip's fields", () => {
    const tip = {
      requestId: 'first-tip-1',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
      madeAt: { steady: 1, wall: 1 },
    }
    /** Its arguments' check refuses the field, with no code. */
    const argumentsRefused = () =>
      Object.assign(
        new Error(
          'ArgumentValidationError: Object contains extra field `tip` that is not in the validator.'
        ),
        { functionFailed: true }
      )
    const sentTip = (c: ReturnType<typeof convexWith>) =>
      c.convex.action.mock.calls.map(
        (call) => (call[1] as Record<string, unknown>).tip !== undefined
      )

    it('refuses the ask for it: asked once more at once without it, granted, and never sent with it again', async () => {
      const m = await load()
      const c = convexWith({
        grantFirst: async (args) => {
          if (args?.tip !== undefined) throw argumentsRefused()
          return { txHash: 'h', ready: true }
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      expect(
        await live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
      ).toEqual({ ok: true })
      expect(sentTip(c)).toEqual([true, false])
      expect(
        await live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
      ).toEqual({ ok: true })
      expect(sentTip(c)).toEqual([true, false, false])
    })

    it('a refusal with a code, or no answer: never asked again without it here', async () => {
      const m = await load()
      let fail: () => Error = () => refusal('PRACTICE_PAUSED')
      const c = convexWith({
        grantFirst: async () => {
          throw fail()
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      await live
        .grantGift({ extractable: false, devicePublicKey: KEY, tip })
        .catch(() => null)
      expect(sentTip(c)).toEqual([true])
      fail = () => new Error('fetch failed')
      await expect(
        live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
      ).rejects.toThrow('fetch failed')
      expect(sentTip(c)).toEqual([true, true])
    })

    it('fails again without it: the failure stands, and the next ask sends it again', async () => {
      const m = await load()
      const c = convexWith({
        grantFirst: async () => {
          throw argumentsRefused()
        },
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      await expect(
        live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
      ).rejects.toThrow('ArgumentValidationError')
      expect(sentTip(c)).toEqual([true, false])
      await expect(
        live.grantGift({ extractable: false, devicePublicKey: KEY, tip })
      ).rejects.toThrow('ArgumentValidationError')
      expect(sentTip(c)).toEqual([true, false, true, false])
    })
  })

  it('waiting for the index is waiting, not a refusal', async () => {
    const m = await load()
    const c = convexWith({
      grantFirst: async () => {
        throw refusal('PRACTICE_INDEX_WAITING')
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const answer = m
      .liveServices()
      .grantGift({ extractable: false, devicePublicKey: KEY })
    await new Promise((r) => setTimeout(r, 0))
    c.setStage('ready')
    expect(await answer).toEqual({ ok: 'pending' })
    expect(reservation.notSent).toBe(0)
  })

  it('another tab holds the setup: waits for that same grant, sends nothing', async () => {
    const m = await load()
    reservation.refuseNext = 'in-progress'
    const c = convexWith({ grantFirst: async () => ({ txHash: 't' }) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(
      await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({
      ok: 'pending',
    })
    expect(c.convex.action).not.toHaveBeenCalled()
  })

  it('the key went with another request: waits, sends nothing, and leaves the setup', async () => {
    const m = await load()
    reservation.sendAnswer = 'sent-elsewhere'
    const c = convexWith({ grantFirst: async () => ({ txHash: 't' }) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(
      await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({
      ok: 'pending',
    })
    expect({
      action: c.convex.action.mock.calls.length,
      left: reservation.left,
    }).toEqual({ action: 0, left: 1 })
  })

  it('a kept setup that has ended: the next ask opens a new one', async () => {
    const m = await load()
    let n = 0
    const c = convexWith({
      grantFirst: async () => {
        n += 1
        if (n === 1) throw new Error('fetch failed')
        return { txHash: 't' }
      },
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await expect(
      live.grantGift({ extractable: false, devicePublicKey: KEY })
    ).rejects.toThrow()
    // Its deadline passed (or its lock was lost).
    reservation.controller.abort()
    reservation.controller = new AbortController()
    expect(
      await live.grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: true })
    expect(reservation.opened).toBe(2)
  })

  it('a browser that cannot keep the key is refused before any grant', async () => {
    const m = await load()
    reservation.refuseNext = 'cannot-keep'
    const c = convexWith({ grantFirst: async () => ({ txHash: 't' }) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    await expect(
      m.liveServices().grantGift({ extractable: false, devicePublicKey: KEY })
    ).rejects.toMatchObject({ kind: 'failed' })
    expect(c.convex.action).not.toHaveBeenCalled()
  })
})

describe('a line chosen before the press (warm)', () => {
  it('makes the two offer queries only: no challenge, no mutation, no request; the open reuses them', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    flows.length = 0
    const fetched = vi.mocked(fetch).mock.calls.length
    live.warm!()
    live.warm!()
    await new Promise((r) => setTimeout(r, 0))
    const names = () =>
      c.convex.query.mock.calls.map(([fn]) => getFunctionName(fn as never))
    expect({
      queries: names(),
      challenges: flows.reduce((n, f) => n + f.prepare.mock.calls.length, 0),
      mutations: c.convex.mutation.mock.calls.length,
      actions: c.convex.action.mock.calls.length,
      requests: vi.mocked(fetch).mock.calls.length - fetched,
    }).toEqual({
      queries: ['practiceOffer:offer', 'balance:publicTipTerms'],
      challenges: 0,
      mutations: 0,
      actions: 0,
      requests: 0,
    })
    // The press's open: its challenge, and the offer as read at the choice.
    const prepared = await live.prepare()
    expect(prepared.mode).toBe('grant')
    expect(names()).toHaveLength(2)
    expect(
      flows
        .filter((f) => f.kind === 'register')
        .reduce((n, f) => n + f.prepare.mock.calls.length, 0)
    ).toBe(1)
    // Used once: a later open reads the offer again.
    live.dispose?.(prepared.create)
    await live.prepare()
    expect(names()).toHaveLength(4)
  })
})

describe('a warmed read, when it is not used', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0))
  /** A stored session token naming `user`, valid for an hour. */
  const tokenOf = (user: string) =>
    `x.${Buffer.from(
      JSON.stringify({
        sub: `${user}|s1`,
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).toString('base64url')}.y`
  const offerReads = (c: { convex: { query: ReturnType<typeof vi.fn> } }) =>
    c.convex.query.mock.calls.filter(([fn]) =>
      getFunctionName(fn as never).includes('practiceOffer')
    ).length

  it('a failed read: the open reads the offer again and starts', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    const query = c.convex.query.getMockImplementation()!
    c.convex.query.mockImplementationOnce(async () => {
      throw new Error('offline')
    })
    c.convex.query.mockImplementation(query)
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    live.warm!()
    await tick()
    const prepared = await live.prepare()
    expect({ mode: prepared.mode, offerReads: offerReads(c) }).toEqual({
      mode: 'grant',
      offerReads: 2,
    })
  })

  it('older than 60 s: the open reads the offer again', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    live.warm!()
    await tick()
    const later = Date.now() + 60_001
    vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      await live.prepare()
    } finally {
      vi.mocked(Date.now).mockRestore()
    }
    expect(offerReads(c)).toBe(2)
  })

  it('read in another session than the open’s: read again (the session is the one the reads went out in)', async () => {
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://deployment.invalid')
    const items = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => void items.set(k, v),
        removeItem: (k: string) => void items.delete(k),
      },
    })
    try {
      const m = await load()
      const { tokenKey } = await import('@/lib/payments/store')
      window.localStorage.removeItem(tokenKey()!)
      const c = convexWith({ grantFirst: async () => ({}) })
      const live = m.liveServices()
      // Chosen signed out, before the services joined: the reads wait.
      live.warm!()
      // Signed in as A, then joined: the reads go out in A's session.
      window.localStorage.setItem(tokenKey()!, tokenOf('user-a'))
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      await tick()
      expect(offerReads(c)).toBe(1)
      // Signed out again, then a press: A's reads are not used.
      window.localStorage.removeItem(tokenKey()!)
      await live.prepare()
      expect(offerReads(c)).toBe(2)
    } finally {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  })
})

describe('the start, after a sheet closed', () => {
  it('a closed sheet gives its passkey flow back: the next sheet gets a new one, never a refusal', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const first = await live.prepare()
    live.dispose?.(first.create)
    const second = await live.prepare()
    const made = flows.filter((f) => f.kind === 'register')
    expect(made).toHaveLength(2)
    expect(second.create).toBe(made[1])
    expect(made[0]!.dispose).toHaveBeenCalledTimes(1)
  })

  it('with no practice money offered, no registration is started: the sheet gets the "none" start, even with passkey sign-up closed', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    const query = c.convex.query.getMockImplementation()!
    c.convex.query.mockImplementation(async (fn: unknown) =>
      getFunctionName(fn as never).includes('offer')
        ? { mode: 'none' }
        : query(fn)
    )
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    flows.length = 0
    const prepared = await m.liveServices().prepare()
    expect({
      mode: prepared.mode,
      registrations: flows
        .filter((f) => f.kind === 'register')
        .reduce((n, f) => n + f.prepare.mock.calls.length, 0),
    }).toEqual({ mode: 'none', registrations: 0 })
  })

  it('a reader signed in here: the offer is the whole start, and no registration is asked for', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    flows.length = 0
    const live = m.liveServices()
    const early = vi.fn()
    const prepared = await live.prepare(early, true)
    const register = flows.find((f) => f.kind === 'register')!
    expect(register.prepare).not.toHaveBeenCalled()
    expect(early).toHaveBeenCalledTimes(1)
    expect(prepared).toMatchObject({ mode: 'grant', keys: 'yes' })
    // Should this start become a passkey's after all (its session has gone),
    // the press asks for the challenge.
    expect(prepared.create).toBe(register)
    register.hasFresh.mockReturnValueOnce(false)
    await live.nextChallenge!(prepared.create)
    expect(register.prepare).toHaveBeenCalledTimes(1)
  })

  it('a reader signed in here, on a page whose session was retired: said, as before', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({
      convex: { ...c.convex, retired: true } as never,
      signIn: vi.fn(),
    })
    await expect(
      m.liveServices().prepare(undefined, true)
    ).rejects.toMatchObject({ kind: 'page-retired' })
  })

  it('with no practice money offered, a passkey whose answer was lost still gets its own sign-in', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    const query = c.convex.query.getMockImplementation()!
    c.convex.query.mockImplementation(async (fn: unknown) =>
      getFunctionName(fn as never).includes('offer')
        ? { mode: 'none' }
        : query(fn)
    )
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const { createPasskeyFlow } = await import('@/lib/passkey/flow')
    const real = vi.mocked(createPasskeyFlow).getMockImplementation()!
    vi.mocked(createPasskeyFlow).mockImplementation(((
      kind: string,
      deps: never
    ) => {
      const flow = real(
        kind as never,
        deps
      ) as unknown as (typeof flows)[number]
      if (kind === 'register') flow.lostCredential.mockReturnValue('cred-lost')
      return flow
    }) as never)
    try {
      const prepared = await m.liveServices().prepare()
      expect({ mode: prepared.mode, lost: prepared.lost }).toEqual({
        mode: 'none',
        lost: { passkey: { lost: 'cred-lost' } },
      })
    } finally {
      vi.mocked(createPasskeyFlow).mockImplementation(real)
    }
  })

  it('passkey sign-up closed after the offer was read: the same start as no gift, never "could not be started"', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const { createPasskeyFlow } = await import('@/lib/passkey/flow')
    const real = vi.mocked(createPasskeyFlow).getMockImplementation()!
    vi.mocked(createPasskeyFlow).mockImplementation(((
      kind: string,
      deps: never
    ) => {
      const flow = real(
        kind as never,
        deps
      ) as unknown as (typeof flows)[number]
      if (kind === 'register')
        flow.prepare.mockRejectedValue(
          Object.assign(new Error('closed'), {
            data: { code: 'PASSKEY_UNAVAILABLE' },
          })
        )
      return flow
    }) as never)
    try {
      expect((await m.liveServices().prepare()).mode).toBe('none')
    } finally {
      vi.mocked(createPasskeyFlow).mockImplementation(real)
    }
  })

  it('a start on the page whose passkey made the account: no challenge is needed, and the offer is given as before', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.prepare.mockRejectedValueOnce(refusal('ALREADY_SIGNED_IN'))
    const prepared = await live.prepare()
    expect(prepared.mode).toBe('grant')
    expect(prepared.create).toBe(register)
  })

  it('a start that fails is "offline" only when this browser is offline', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    const kinds: string[] = []
    for (const onLine of [true, false]) {
      vi.stubGlobal('navigator', { onLine })
      register.prepare.mockRejectedValueOnce(
        new Error('passkey ceremony closed')
      )
      kinds.push(
        await live.prepare().then(
          () => 'ok',
          (error: { kind?: string }) => error.kind ?? 'none'
        )
      )
    }
    vi.unstubAllGlobals()
    expect(kinds).toEqual(['failed', 'network'])
  })
})

describe('the challenge after a prompt used its own', () => {
  const started = async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const { create } = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.prepare.mockClear()
    return { register, next: () => live.nextChallenge!(create!) }
  }

  it('here already: nothing to wait for, and nothing asked', async () => {
    const { register, next } = await started()
    expect(next()).toBeNull()
    expect(register.prepare).not.toHaveBeenCalled()
  })

  it('on its way: waits for the passkey flow’s own', async () => {
    const { register, next } = await started()
    register.hasFresh.mockReturnValueOnce(false)
    await expect(next()).resolves.toBeUndefined()
    expect(register.prepare).toHaveBeenCalledTimes(1)
  })

  it('refused, or past its use on arrival: says why, and never waits for ever', async () => {
    const { register, next } = await started()
    register.hasFresh.mockReturnValue(false)
    await expect(next()).rejects.toMatchObject({ kind: 'failed' })
    register.prepare.mockRejectedValueOnce(refusal('PAGE_RETIRED'))
    await expect(next()).rejects.toMatchObject({ kind: 'page-retired' })
  })

  it('its account made: the flow asks the route for nothing, and nothing is waited for', async () => {
    const { register, next } = await started()
    register.hasFresh.mockReturnValue(false)
    // What the ceremony answers once its answer made the account.
    register.prepare.mockRejectedValueOnce(refusal('ALREADY_SIGNED_IN'))
    await expect(next()).resolves.toBeUndefined()
    expect(register.prepare).toHaveBeenCalledTimes(1)
  })
})

describe('a page another account signed out (retired)', () => {
  it("the registration flow reads the page client's retired field, as last joined", async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    await m.liveServices().prepare()
    const register = flows.find((f) => f.kind === 'register')!
    const retired = (register.deps as { retired?: () => boolean }).retired!
    expect(retired()).toBe(false)
    // The provider swaps in a retired client; the bridge joins it.
    m.joinLiveServices({
      convex: { ...c.convex, retired: true } as never,
      signIn: vi.fn(),
    })
    expect(retired()).toBe(true)
  })

  it('a refused challenge is the page-retired start, never "could not be started"', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.prepare.mockRejectedValueOnce(refusal('PAGE_RETIRED'))
    await expect(live.prepare()).rejects.toMatchObject({
      name: 'NewcomerError',
      kind: 'page-retired',
    })
  })

  it('a press the ceremony refuses is the page-retired failure', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockReturnValueOnce(
      Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: 'PAGE_RETIRED' },
      })
    )
    await expect(live.createPasskey(prepared.create!)).rejects.toMatchObject({
      kind: 'page-retired',
    })
  })

  it('a press refused as signed in, here or by the server, is the signed-in failure', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockReturnValueOnce(
      Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: 'ALREADY_SIGNED_IN' },
      })
    )
    await expect(live.createPasskey(prepared.create!)).rejects.toMatchObject({
      kind: 'signed-in',
    })
  })
  it("a press let go before its answer was sent: the check reaches the run, and the end is 'stopped', never a failure", async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockReturnValueOnce(
      Promise.resolve({ ok: false, failure: { kind: 'stopped' } })
    )
    const stopped = () => true
    await expect(
      live.createPasskey(prepared.create!, stopped)
    ).rejects.toMatchObject({ kind: 'stopped' })
    expect(register.run).toHaveBeenLastCalledWith({ stopped })
  })

  it.each([
    [
      'the browser refuses at once',
      { ok: false, failure: { kind: 'cancelled' } },
    ],
    ['no challenge to use', null],
  ])(
    'no passkey, with no prompt to see (%s): said once the press was seen, and a later end at once',
    async (_name, answer) => {
      const m = await load()
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      const prepared = await live.prepare()
      const register = flows.find((f) => f.kind === 'register')!
      vi.useFakeTimers()
      try {
        const press = (run: unknown) => {
          register.run.mockReturnValueOnce(run)
          const said = vi.fn()
          live.createPasskey(prepared.create!).catch(said)
          return said
        }
        const said = press(answer && Promise.resolve(answer))
        await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS - 1)
        expect(said).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(said).toHaveBeenCalledOnce()
        // Closed by a person, later than that: nothing waits.
        let close = (_: unknown) => {}
        const closed = press(new Promise((done) => (close = done)))
        await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
        close({ ok: false, failure: { kind: 'cancelled' } })
        await vi.advanceTimersByTimeAsync(0)
        expect(closed).toHaveBeenCalledOnce()
        // Made at once: never held.
        register.run.mockReturnValueOnce(Promise.resolve({ ok: true }))
        const made = vi.fn()
        void live.createPasskey(prepared.create!).then(made)
        await vi.advanceTimersByTimeAsync(0)
        expect(made).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('a press with no check runs as it always did', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockReturnValueOnce(Promise.resolve({ ok: true }))
    await live.createPasskey(prepared.create!)
    expect(register.run).toHaveBeenLastCalledWith(undefined)
  })
})

describe('the watch beside a pending grant', () => {
  const setup = async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    const box = {
      value: { onChain: false, devices: [] } as unknown,
      throws: false,
    }
    const listeners = new Set<() => void>()
    c.convex.watchQuery.mockImplementation((() => ({
      localQueryResult: () => {
        if (box.throws) throw new Error('query failed')
        return box.value
      },
      onUpdate(cb: () => void) {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    })) as never)
    m.joinLiveServices({ convex: c.convex as never })
    const update = (next: unknown) => {
      box.value = next
      for (const cb of [...listeners]) cb()
    }
    const settle = () => new Promise((r) => setTimeout(r, 0))
    const watch = m.liveServices().grantWatch!()
    await settle()
    return { watch, update, settle, listeners, box }
  }
  const answered = (p: Promise<void>) => {
    const box = { done: false }
    void p.then(() => (box.done = true))
    return box
  }

  it('the same value again says nothing; a different one answers', async () => {
    const { watch, update, settle } = await setup()
    watch.mark()
    const wait = answered(watch.changed(new AbortController().signal))
    update({ onChain: false, devices: [] })
    await settle()
    const same = wait.done
    update({ onChain: true, devices: [] })
    await settle()
    expect({ same, changed: wait.done }).toEqual({
      same: false,
      changed: true,
    })
  })

  it('a change while the ask is out counts: the next wait answers at once', async () => {
    const { watch, update, settle } = await setup()
    // The ask leaves; the value changes before the next wait begins.
    watch.mark()
    update({ onChain: true, devices: [] })
    await settle()
    const wait = answered(watch.changed(new AbortController().signal))
    await settle()
    expect(wait.done).toBe(true)
  })

  it('a query that errors gives no value: nothing answers, and nothing throws', async () => {
    const { watch, update, settle, box } = await setup()
    watch.mark()
    const wait = answered(watch.changed(new AbortController().signal))
    box.throws = true
    update(undefined)
    await settle()
    expect(wait.done).toBe(false)
  })

  /** The reader's balance as `balance.session` answers it. */
  const session = (over: object = {}, practice: object = {}) => ({
    status: 'open',
    practice: { started: true, grantWaiting: false, ...practice },
    ...over,
  })

  it.each([
    ['no answer yet', undefined],
    ['no session', null],
    ['no balance', { status: 'none' }],
    [
      'a balance made by the grant, its gift not recorded yet',
      session({}, { grantWaiting: true }),
    ],
    [
      'an open balance no gift was started for',
      session({}, { started: false }),
    ],
    ['a balance that is closed', session({ status: 'none' })],
  ])('%s: the gift is not said to be here', async (_name, value) => {
    const { watch, update, settle } = await setup()
    const wait = answered(watch.funded(new AbortController().signal))
    update(value)
    await settle()
    const before = wait.done
    update(session())
    await settle()
    expect({ before, after: wait.done }).toEqual({ before: false, after: true })
  })

  it('the gift was here before the wait began: said at once, and again to the next wait', async () => {
    const { watch, update, settle } = await setup()
    update(session())
    const waits = [
      answered(watch.funded(new AbortController().signal)),
      answered(watch.funded(new AbortController().signal)),
    ]
    await settle()
    expect(waits.map((w) => w.done)).toEqual([true, true])
  })

  it('a wait given up, or a watch let go, hears nothing of the gift', async () => {
    const one = await setup()
    const over = new AbortController()
    const gone = answered(one.watch.funded(over.signal))
    await one.settle()
    over.abort()
    // The next wait of the same watch still hears it.
    const next = answered(one.watch.funded(new AbortController().signal))
    await one.settle()
    one.update(session())
    await one.settle()
    const two = await setup()
    const closed = answered(two.watch.funded(new AbortController().signal))
    await two.settle()
    two.watch.close()
    two.update(session())
    await two.settle()
    expect({ gone: gone.done, next: next.done, closed: closed.done }).toEqual({
      gone: false,
      next: true,
      closed: false,
    })
  })

  it('a wait given up after the next one began does not take it along', async () => {
    const { watch, update, settle } = await setup()
    const over = new AbortController()
    void watch.funded(over.signal)
    await settle()
    const next = answered(watch.funded(new AbortController().signal))
    await settle()
    over.abort()
    update(session())
    await settle()
    expect(next.done).toBe(true)
  })

  it('a wait given up with none after it hears nothing', async () => {
    const { watch, update, settle } = await setup()
    const over = new AbortController()
    const gone = answered(watch.funded(over.signal))
    await settle()
    over.abort()
    update(session())
    await settle()
    expect(gone.done).toBe(false)
  })

  it('a query that errors says nothing of the gift', async () => {
    const { watch, update, settle, box } = await setup()
    const wait = answered(watch.funded(new AbortController().signal))
    box.throws = true
    update(session())
    await settle()
    expect(wait.done).toBe(false)
  })

  it('closed: its subscription goes', async () => {
    const { watch, listeners } = await setup()
    const before = listeners.size
    watch.close()
    expect({ before, after: listeners.size }).toEqual({ before: 1, after: 0 })
  })
})

describe("XLM's price at a press", () => {
  it('is read at the press, as the server caches it', async () => {
    const m = await load()
    cachedUsd = 0.2
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const pressed = m.liveServices().notePress()
    try {
      expect(await pressed).toBe(0.2)
    } finally {
      cachedUsd = 0.123271
    }
  })

  it('is null when it cannot be read: no tip is handed without it', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    c.convex.query.mockImplementation(async (fn: unknown) => {
      if (getFunctionName(fn as never).includes('getCachedXlmPrice'))
        throw new Error('fetch failed')
      return null
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    expect(await m.liveServices().notePress()).toBeNull()
  })
})

describe('the signed-in account, on every load', () => {
  const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
  }
  beforeEach(() => {
    const items = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => void items.set(k, v),
        removeItem: (k: string) => void items.delete(k),
      },
    })
  })
  /** The renewal a case sent. */
  let renewal: Promise<unknown> | null = null
  afterEach(async () => {
    // A case that ran out of time failed with its renewal on its way. It
    // ends here, in its own stand-ins, never in the next case's.
    await renewal?.catch(() => {})
    renewal = null
    held.keys = []
    balanceSession = null
    vi.unstubAllGlobals()
  })

  it("a fresh load renews the key quietly: the account is the session's, before any key scope is read", async ({
    signal,
  }) => {
    const m = await load()
    const { paymentsStore } = await import('@/lib/payments/store')
    const { giftMark } = await import('@/components/newcomer/giftMark')
    const { renewQuietly } = await import('@/components/newcomer/practiceHere')
    // The first import of these can outlast the case on a busy machine. The
    // next case runs by then: nothing is written or sent any more.
    signal.throwIfAborted()
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-a|s1')
    // An earlier load of this browser held the key, which ends in 5 min.
    giftMark.set('user-a')
    held.keys = [{ info: { publicKey: KEY } }]
    balanceSession = {
      devices: [
        {
          keyId: 1,
          publicKey: KEY,
          granted: true,
          revoked: false,
          validUntilLedger: 1060,
        },
      ],
      ledger: { sequence: 1000, closedAt: Date.now() },
    }
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never })
    const live = m.liveServices()
    try {
      expect(live.account()).toBe('user-a')
      renewal = renewQuietly(live)
      expect(await renewal).toBe('renewed')
      expect(c.convex.action).toHaveBeenCalledTimes(1)
    } finally {
      paymentsStore.setSession(null)
    }
  })

  describe("a reader's clean-up and key requests", () => {
    async function signedInA() {
      const m = await load()
      const { paymentsStore } = await import('@/lib/payments/store')
      paymentsStore.setSession('user-a|s1')
      held.keys = [{ info: { publicKey: KEY } }]
      forgotten.length = 0
      const c = convexWith({ grantFirst: async () => ({}) })
      return { m, c, paymentsStore }
    }
    afterEach(() => {
      held.keys = []
      balanceSession = null
      forgotten.length = 0
    })

    it("forgets only the keys of the account a call of that reader read, never another's", async () => {
      const { m, c } = await signedInA()
      m.joinLiveServices({ convex: c.convex as never })
      const live = m.liveServices()
      // A call of reader A reads A's account here.
      await live.deviceKey({ reader: 'user-a' })
      await live.forgetGiftKey({ reader: 'user-b' })
      const forB = [...forgotten]
      await live.forgetGiftKey({ reader: 'user-a' })
      expect({ forB, forA: forgotten }).toEqual({
        forB: [],
        forA: [`CREADER:${KEY}`],
      })
    })

    it("an account read that answered under another reader's session is not counted as the first reader's", async () => {
      const { m, c, paymentsStore } = await signedInA()
      const query = c.convex.query.getMockImplementation()!
      c.convex.query.mockImplementation(async (fn: unknown) => {
        // Reader B signs in while A's call reads the account.
        if (getFunctionName(fn as never) === 'passkeys:myPasskey')
          paymentsStore.setSession('user-b|s2')
        return query(fn)
      })
      m.joinLiveServices({ convex: c.convex as never })
      const live = m.liveServices()
      await live.deviceKey({ reader: 'user-a' }).catch(() => {})
      await live.forgetGiftKey({ reader: 'user-a' })
      expect(forgotten).toEqual([])
    })

    it('an account read made while another reader was signed in is not counted, even if the first reader is back when it answers', async () => {
      const { m, c, paymentsStore } = await signedInA()
      // Reader B is signed in when A's call starts its read; A is back by
      // the time the read answers.
      paymentsStore.setSession('user-b|s2')
      const query = c.convex.query.getMockImplementation()!
      c.convex.query.mockImplementation(async (fn: unknown) => {
        if (getFunctionName(fn as never) === 'passkeys:myPasskey')
          paymentsStore.setSession('user-a|s1')
        return query(fn)
      })
      m.joinLiveServices({ convex: c.convex as never })
      const live = m.liveServices()
      await live.deviceKey({ reader: 'user-a' }).catch(() => {})
      await live.forgetGiftKey({ reader: 'user-a' })
      expect(forgotten).toEqual([])
    })

    it('the step after a sign-in, with no bridge mounted, sends with the token Convex Auth stores for its reader', async () => {
      const { m, c } = await signedInA()
      // A new phone: no key here, none listed.
      held.keys = []
      balanceSession = { devices: [], ledger: null }
      const { tokenKey } = await import('@/lib/payments/store')
      const { bridgeToken } =
        await import('@/components/newcomer/live/LiveBridge')
      const { practiceHereAfterSignIn } =
        await import('@/components/newcomer/practiceHere')
      vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://deployment.invalid')
      // As the product joins: the real getter, and no bridge mounted (the
      // first-tip sheet has closed by now).
      m.joinLiveServices({ convex: c.convex as never, token: bridgeToken })
      const posted = vi.mocked(fetch)
      const sent = async (stored: string | null) => {
        if (stored) window.localStorage.setItem(tokenKey()!, stored)
        else window.localStorage.removeItem(tokenKey()!)
        posted.mockClear()
        // Time moves only between tries, so a pending answer ends at the
        // step's bound.
        let t = 0
        const step = practiceHereAfterSignIn(m.liveServices(), {
          now: () => t,
          wait: async (ms: number) => void (t += ms),
          after: () => new Promise<void>(() => {}),
        })
        await step.run()
        return posted.mock.calls.map(
          (call) =>
            ((call[1] as RequestInit).headers as Record<string, string>)
              .Authorization ?? null
        )
      }
      try {
        const stored = readerToken('user-a')
        const forReader = await sent(stored)
        // Another reader's stored token is never sent for this one.
        const forAnother = await sent(readerToken('user-b'))
        expect({ bridge: bridgeToken(), forReader, forAnother }).toEqual({
          bridge: null,
          forReader: [`Bearer ${stored}`],
          forAnother: [],
        })
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it("the first grant, with no bridge mounted, sends with the reader's stored token, and never with another reader's", async () => {
      const { m, c } = await signedInA()
      const { tokenKey } = await import('@/lib/payments/store')
      const { bridgeToken } =
        await import('@/components/newcomer/live/LiveBridge')
      vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://deployment.invalid')
      m.joinLiveServices({ convex: c.convex as never, token: bridgeToken })
      const posted = vi.mocked(fetch)
      const sent = async (stored: string) => {
        window.localStorage.setItem(tokenKey()!, stored)
        posted.mockClear()
        await m
          .liveServices()
          .grantGift({
            extractable: false,
            devicePublicKey: KEY,
            reader: 'user-a',
          })
          .catch(() => null)
        // The grant's requests, not the reads over HTTP beside them.
        return posted.mock.calls
          .filter((call) => String(call[0]).endsWith('/api/practice/first'))
          .map(
            (call) =>
              ((call[1] as RequestInit).headers as Record<string, string>)
                .Authorization ?? null
          )
      }
      try {
        const own = readerToken('user-a')
        expect({
          own: await sent(own),
          another: await sent(readerToken('user-b')),
        }).toEqual({ own: [`Bearer ${own}`], another: [] })
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('a malformed or an expired stored token: the key request sends nothing', async () => {
      const { m, c } = await signedInA()
      held.keys = []
      balanceSession = { devices: [], ledger: null }
      const { tokenKey } = await import('@/lib/payments/store')
      const { CLOCK_MARGIN_MS } =
        await import('@/components/newcomer/live/storedToken')
      vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://deployment.invalid')
      m.joinLiveServices({ convex: c.convex as never, token: () => null })
      const posted = vi.mocked(fetch)
      const expired = `x.${Buffer.from(
        JSON.stringify({
          sub: 'user-a|s1',
          exp: Math.floor((Date.now() - CLOCK_MARGIN_MS) / 1000) - 60,
        })
      ).toString('base64url')}.y`
      const answers: unknown[] = []
      try {
        for (const stored of ['not-a-token', 'x.%%%.y', expired]) {
          window.localStorage.setItem(tokenKey()!, stored)
          posted.mockClear()
          answers.push(
            await m.liveServices().registerGiftKey({ reader: 'user-a' })
          )
          answers.push(posted.mock.calls.length)
        }
        expect(answers).toEqual([
          { ok: 'pending' },
          0,
          { ok: 'pending' },
          0,
          { ok: 'pending' },
          0,
        ])
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it("a bridge token that lags a new sign-in: the key request carries the new session's stored token", async () => {
      const { m, c } = await signedInA()
      held.keys = []
      balanceSession = { devices: [], ledger: null }
      const { tokenKey } = await import('@/lib/payments/store')
      vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://deployment.invalid')
      // The same reader signed in again: storage has the new session's
      // token; the mounted bridge still holds the old one.
      const fresh = readerToken('user-a', 's-new')
      window.localStorage.setItem(tokenKey()!, fresh)
      m.joinLiveServices({
        convex: c.convex as never,
        token: () => readerToken('user-a', 's-old'),
      })
      const posted = vi.mocked(fetch)
      posted.mockClear()
      try {
        await m.liveServices().registerGiftKey({ reader: 'user-a' })
        expect(
          posted.mock.calls.map(
            (call) =>
              ((call[1] as RequestInit).headers as Record<string, string>)
                .Authorization
          )
        ).toEqual([`Bearer ${fresh}`])
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('a stored token that has expired is never sent', async () => {
      vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://deployment.invalid')
      const { tokenKey } = await import('@/lib/payments/store')
      const { CLOCK_MARGIN_MS, sessionToken } =
        await import('@/components/newcomer/live/storedToken')
      const token = (exp: number) =>
        `x.${Buffer.from(JSON.stringify({ sub: 'user-a|s1', exp })).toString('base64url')}.y`
      try {
        window.localStorage.setItem(tokenKey()!, token(100))
        // Out of date only past its end and the clock margin.
        const late = sessionToken(undefined, 100_000 + CLOCK_MARGIN_MS)
        const live = sessionToken(undefined, 100_000 + CLOCK_MARGIN_MS - 1_000)
        expect({ late, live }).toEqual({ late: null, live: token(100) })
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it("a key request with no renewal proof goes over HTTP with the reader's own token, and with none it sends nothing", async () => {
      const { m, c } = await signedInA()
      // No key held: no renewal, a new phone's request.
      held.keys = []
      balanceSession = { devices: [], ledger: null }
      m.joinLiveServices({ convex: c.convex as never })
      const posted = vi.mocked(fetch)
      posted.mockClear()
      const withToken = await m
        .liveServices()
        .registerGiftKey({ reader: 'user-a' })
      const paths = posted.mock.calls.map(
        (call) =>
          (
            JSON.parse((call[1] as RequestInit).body as string) as {
              path: string
            }
          ).path
      )
      // Joined again with no token: nothing is sent.
      m.joinLiveServices({ convex: c.convex as never, token: () => null })
      posted.mockClear()
      const actionsBefore = c.convex.action.mock.calls.length
      const withoutToken = await m
        .liveServices()
        .registerGiftKey({ reader: 'user-a' })
      expect({
        withToken,
        paths,
        withoutToken,
        postedWithout: posted.mock.calls.length,
        pageClientWithout: c.convex.action.mock.calls.length - actionsBefore,
      }).toEqual({
        withToken: { ok: true },
        paths: ['practice:grantKey'],
        withoutToken: { ok: 'pending' },
        postedWithout: 0,
        pageClientWithout: 0,
      })
    })
  })

  describe('the key registration acts only for its own reader', () => {
    async function keyed() {
      const m = await load()
      const { paymentsStore } = await import('@/lib/payments/store')
      paymentsStore.setSession('user-a|s1')
      held.keys = [{ info: { publicKey: KEY } }]
      balanceSession = {
        devices: [
          {
            keyId: 1,
            publicKey: KEY,
            granted: true,
            revoked: false,
            validUntilLedger: 1060,
          },
        ],
        ledger: { sequence: 1000, closedAt: Date.now() },
      }
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({ convex: c.convex as never })
      const { deviceKeyFor } = await import('@/lib/addMoney/deviceKey')
      return { live: m.liveServices(), c, paymentsStore, deviceKeyFor }
    }
    afterEach(() => {
      held.keys = []
      balanceSession = null
    })

    it('another reader signs in while its new key is made (after the one-time value): nothing is signed or sent', async () => {
      const { live, c, paymentsStore, deviceKeyFor } = await keyed()
      vi.mocked(deviceKeyFor).mockImplementationOnce(async () => {
        paymentsStore.setSession('user-b|s2')
        return { publicKey: 'ab'.repeat(32), extractable: false }
      })
      const answer = await live.registerGiftKey({ reader: 'user-a' })
      expect({
        answer,
        mutations: c.convex.mutation.mock.calls.length,
        actions: c.convex.action.mock.calls.length,
      }).toEqual({ answer: { ok: 'pending' }, mutations: 1, actions: 0 })
    })

    it('another reader signs in while the renewal asks for its one-time value: no key registration is sent', async () => {
      const { live, c, paymentsStore } = await keyed()
      c.convex.mutation.mockImplementationOnce(async () => {
        paymentsStore.setSession('user-b|s2')
        return { nonce: 'n1' }
      })
      const answer = await live.registerGiftKey({ reader: 'user-a' })
      expect({
        answer,
        actions: c.convex.action.mock.calls.length,
      }).toEqual({ answer: { ok: 'pending' }, actions: 0 })
    })
  })

  describe('a page that belongs to one reader, with another one signed in by another tab', () => {
    /** The page's own account, and whose session the browser stores now. */
    async function page(bound: string | null, stored: string) {
      const m = await load()
      const { paymentsStore } = await import('@/lib/payments/store')
      paymentsStore.setSession(`${stored}|s1`)
      held.keys = []
      balanceSession = { devices: [], ledger: null }
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({
        convex: Object.assign(c.convex, { bound }) as never,
        signIn: vi.fn(),
      })
      const posted = vi.mocked(fetch)
      posted.mockClear()
      return { live: m.liveServices(), c, posted }
    }
    const tip = {
      requestId: 'req-1',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
      madeAt: { steady: 1, wall: 1 },
    }
    const press = (reader: string) => ({
      extractable: false,
      devicePublicKey: KEY,
      reader,
      tip,
    })
    /** Each way a press asks for money or a key, for one reader. */
    const asks = async (
      live: Awaited<ReturnType<typeof page>>['live'],
      reader: string
    ) => ({
      gift: await live.grantGift(press(reader)),
      key: await live.registerGiftKey({ reader }),
      quietly: await live.registerGiftKey({ renewOnly: true }),
      save: await live.saveFirstTip!({
        ...press(reader),
        priceUsd: Promise.resolve(0.12),
        pressedAt: Date.now(),
        payTo: 'GWRITER',
      }),
    })

    it('names the account the page is bound to, never the stored one', async () => {
      for (const bound of ['user-a', null, ''])
        expect((await page(bound, 'user-b')).live.pageReader!()).toBe(
          bound || null
        )
    })

    it('for the stored one: the key says the reader changed, and no money, key or tip is asked for', async () => {
      const { live, c, posted } = await page('user-a', 'user-b')
      expect(await asks(live, 'user-b')).toEqual({
        gift: { ok: 'pending' },
        key: { ok: false, reason: 'reader-changed' },
        quietly: { ok: false, reason: 'reader-changed' },
        save: { ok: 'unknown' },
      })
      expect({
        posted: posted.mock.calls.map(
          ([, init]) =>
            (
              JSON.parse(String((init as RequestInit).body)) as {
                path?: string
              }
            ).path
        ),
        actions: c.convex.action.mock.calls.length,
        mutations: c.convex.mutation.mock.calls.length,
        // The gift's own read of that reader's address, which changes nothing.
      }).toEqual({ posted: ['passkeys:myPasskey'], actions: 0, mutations: 0 })
    })

    it('for the page’s own one, whose session is not the stored one: nothing is asked', async () => {
      const { live, c, posted } = await page('user-a', 'user-b')
      expect(await live.grantGift(press('user-a'))).toEqual({ ok: 'pending' })
      expect(await live.registerGiftKey({ reader: 'user-a' })).toEqual({
        ok: 'pending',
      })
      expect({
        posted: posted.mock.calls.length,
        actions: c.convex.action.mock.calls.length,
      }).toEqual({ posted: 0, actions: 0 })
    })

    it('the same reader on both: the key and the gift are asked for, each by name', async () => {
      const { live, c } = await page('user-a', 'user-a')
      expect(await live.registerGiftKey({ reader: 'user-a' })).toEqual({
        ok: true,
      })
      await live.grantGift(press('user-a'))
      const named = c.convex.action.mock.calls.map(
        ([path, args]) => [path, args?.forAccount] as const
      )
      expect(named).toEqual([
        ['practice:grantKey', 'user-a'],
        ['practice:grantFirst', 'user-a'],
      ])
    })
  })

  describe("the practice key's renewal", () => {
    const OLD = 'aa'.repeat(32)
    const NEWEST = 'bb'.repeat(32)
    /** The latest ledger's close: a key ends five seconds a ledger later. */
    const CLOSED_AT = Date.now()
    /** Reader A signed in, this browser holding `keys`, the account
     * listing them as granted with these ids. */
    async function renewalSetup(keys: [string, number, number?][]) {
      const m = await load()
      const { paymentsStore } = await import('@/lib/payments/store')
      paymentsStore.setSession('user-a|s1')
      held.keys = keys.map(([publicKey]) => ({ info: { publicKey } }))
      balanceSession = {
        devices: keys.map(([publicKey, keyId, until]) => ({
          keyId,
          publicKey,
          granted: true,
          revoked: false,
          validUntilLedger: until ?? 1060,
        })),
        ledger: { sequence: 1000, closedAt: CLOSED_AT },
      }
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({ convex: c.convex as never })
      const { deviceKeyFor } = await import('@/lib/addMoney/deviceKey')
      vi.mocked(deviceKeyFor).mockClear()
      return { m, c, live: m.liveServices(), paymentsStore, deviceKeyFor }
    }
    const grantKeyCalls = (c: ReturnType<typeof convexWith>) =>
      c.convex.action.mock.calls.filter(
        (call) =>
          getFunctionName((call as unknown[])[0] as never) ===
          'practice:grantKey'
      )
    afterEach(() => {
      held.keys = []
      balanceSession = null
    })

    it('renews the newest key held here, never the older one a renewal already replaced', async () => {
      // The older key ends later, so only the key id tells them apart.
      const { c, live } = await renewalSetup([
        [OLD, 1, 1090],
        [NEWEST, 2, 1030],
      ])
      const answer = await live.registerGiftKey({ renewOnly: true })
      const [call] = grantKeyCalls(c)
      expect({
        answer,
        replaces: (
          (call as unknown[] | undefined)?.[1] as
            | { renewal?: { replaces: number } }
            | undefined
        )?.renewal?.replaces,
        held: await live.giftKey(),
      }).toEqual({
        answer: { ok: true },
        replaces: 2,
        held: {
          held: true,
          endsAt: CLOSED_AT + 30 * 5_000,
          leftMs: 30 * 5_000,
        },
      })
    })

    it('the new key is never one the account already lists: a renewal never signs a key as its own replacement', async () => {
      const { live, deviceKeyFor } = await renewalSetup([
        [OLD, 1],
        [NEWEST, 2],
      ])
      await live.registerGiftKey({ renewOnly: true })
      const avoid = vi.mocked(deviceKeyFor).mock.calls[0]?.[2]
      expect({
        old: avoid?.has(OLD),
        newest: avoid?.has(NEWEST),
      }).toEqual({ old: true, newest: true })
    })

    it('names the reader whose key it renews, for the one-time value and for the key', async () => {
      const { live, c } = await renewalSetup([[OLD, 1]])
      expect(await live.registerGiftKey({ renewOnly: true })).toEqual({
        ok: true,
      })
      const named = [
        ...(c.convex.mutation.mock.calls as unknown[][]),
        ...(grantKeyCalls(c) as unknown[][]),
      ].map(([fn, args]) => [
        getFunctionName(fn as never),
        (args as { forAccount?: string }).forAccount,
      ])
      expect(named).toEqual([
        ['practiceStore:renewalChallenge', 'user-a'],
        ['practice:grantKey', 'user-a'],
      ])
    })

    it('its one-time value refused as another account’s: no new key is made, and none is asked for', async () => {
      const { live, c, deviceKeyFor } = await renewalSetup([[OLD, 1]])
      c.convex.mutation.mockRejectedValueOnce(refusal('WRONG_ACCOUNT'))
      expect(
        await live.registerGiftKey({ renewOnly: true }).then(
          (answer) => answer,
          (error: { data?: unknown }) => error.data
        )
      ).toMatchObject({ code: 'WRONG_ACCOUNT' })
      expect(vi.mocked(deviceKeyFor)).not.toHaveBeenCalled()
      expect(grantKeyCalls(c)).toEqual([])
    })

    it('only the quiet renewal asks the server for a renewal only: a press renewing a key here does not', async () => {
      const quiet = await renewalSetup([[OLD, 1]])
      await quiet.live.registerGiftKey({ renewOnly: true })
      const press = await renewalSetup([[OLD, 1]])
      await press.live.registerGiftKey({})
      const sent = (c: ReturnType<typeof convexWith>) =>
        (grantKeyCalls(c)[0] as unknown[] | undefined)?.[1] as
          | { renewOnly?: boolean; renewal?: unknown }
          | undefined
      expect({
        quiet: sent(quiet.c)?.renewOnly,
        press: sent(press.c)?.renewOnly,
        pressRenews: sent(press.c)?.renewal !== undefined,
      }).toEqual({ quiet: true, press: undefined, pressRenews: true })
    })

    it('a key the server can no longer renew: the quiet renewal ends with nothing said and nothing asked again', async () => {
      const { c, live } = await renewalSetup([[OLD, 1]])
      const { giftMark } = await import('@/components/newcomer/giftMark')
      const { renewQuietly } =
        await import('@/components/newcomer/practiceHere')
      const { firstTip } = await import('@/shell/firstTip')
      giftMark.set('user-a')
      c.convex.action.mockImplementation(async () => {
        throw refusal('PRACTICE_NOT_RENEWABLE')
      })
      const before = firstTip.get()
      expect({
        quiet: await renewQuietly(live),
        asks: grantKeyCalls(c).length,
        renewOnly: (
          (grantKeyCalls(c)[0] as unknown[] | undefined)?.[1] as
            | { renewOnly?: boolean }
            | undefined
        )?.renewOnly,
        bar: firstTip.get(),
      }).toEqual({
        quiet: 'not-renewed',
        asks: 1,
        renewOnly: true,
        bar: before,
      })
    })

    it('the quiet renewal with no token here goes through the page client, renew-only', async () => {
      const { c, m } = await renewalSetup([[OLD, 1]])
      // No bridge, and no token stored for this deployment.
      m.joinLiveServices({ convex: c.convex as never, token: () => null })
      const posted = vi.mocked(fetch)
      posted.mockClear()
      const answer = await m.liveServices().registerGiftKey({ renewOnly: true })
      const [call] = grantKeyCalls(c)
      expect({
        answer,
        overHttp: posted.mock.calls.length,
        renewOnly: (
          (call as unknown[] | undefined)?.[1] as
            | { renewOnly?: boolean }
            | undefined
        )?.renewOnly,
      }).toEqual({ answer: { ok: true }, overHttp: 0, renewOnly: true })
    })

    it('the newest key held here is fresh: the answer is yes, with no challenge and no request', async () => {
      // Valid for two more days, by the server's latest ledger.
      const { c, live, deviceKeyFor } = await renewalSetup([
        [OLD, 1, 1000 + (2 * 24 * 60 * 60) / 5],
      ])
      const answer = await live.registerGiftKey({})
      expect({
        answer,
        challenges: c.convex.mutation.mock.calls.length,
        grantKey: grantKeyCalls(c).length,
        keysMade: vi.mocked(deviceKeyFor).mock.calls.length,
      }).toEqual({
        answer: { ok: true },
        challenges: 0,
        grantKey: 0,
        keysMade: 0,
      })
    })

    it("a key that has ended by the server's ledgers is not fresh, though this device's clock is days behind", async () => {
      // Ten ledgers left: due. The latest ledger closed three days ahead of
      // this device's clock.
      const { c, live } = await renewalSetup([[OLD, 1, 1010]])
      ;(balanceSession as { ledger: { closedAt: number } }).ledger.closedAt =
        Date.now() + 3 * 24 * 60 * 60_000
      await live.registerGiftKey({ renewOnly: true })
      expect(grantKeyCalls(c).length).toBe(1)
    })

    it('a token the deployment refuses (401): the request is asked again, never taken as no answer', async () => {
      const { live } = await renewalSetup([[OLD, 1]])
      const posted = vi.mocked(fetch)
      posted.mockImplementationOnce(
        async () => new Response('Unauthenticated', { status: 401 })
      )
      expect(await live.registerGiftKey({ renewOnly: true })).toEqual({
        ok: 'pending',
      })
    })

    it('a key request over HTTP carries its own time limit', async () => {
      const { live } = await renewalSetup([[OLD, 1]])
      const posted = vi.mocked(fetch)
      posted.mockClear()
      await live.registerGiftKey({ renewOnly: true })
      const init = posted.mock.calls[0]?.[1] as RequestInit | undefined
      expect(init?.signal).toBeInstanceOf(AbortSignal)
    })

    it('a renewal only, with no key here that can prove it: nothing is asked or sent, and no key is made', async () => {
      // The account lists the key, but this browser no longer holds it.
      const { c, live, deviceKeyFor } = await renewalSetup([[OLD, 1]])
      held.keys = []
      const answer = await live.registerGiftKey({ renewOnly: true })
      expect({
        answer,
        mutations: c.convex.mutation.mock.calls.length,
        grantKey: grantKeyCalls(c).length,
        keysMade: vi.mocked(deviceKeyFor).mock.calls.length,
      }).toEqual({
        answer: { ok: false, reason: 'refused' },
        mutations: 0,
        grantKey: 0,
        keysMade: 0,
      })
    })

    it('a renewal only whose proof cannot be made (no one-time value came): no key request is sent', async () => {
      const { c, live } = await renewalSetup([[OLD, 1]])
      c.convex.mutation.mockImplementation(async () => ({}))
      const answer = await live.registerGiftKey({ renewOnly: true })
      expect({ answer, grantKey: grantKeyCalls(c).length }).toEqual({
        answer: { ok: false, reason: 'refused' },
        grantKey: 0,
      })
    })

    it('a renewal the server cannot take now (its one-time value refused): no new key is made', async () => {
      const { c, live, deviceKeyFor } = await renewalSetup([[OLD, 1]])
      c.convex.mutation.mockImplementation(async () => {
        throw Object.assign(new Error('paused'), {
          data: { code: 'PRACTICE_PAUSED', message: 'paused' },
        })
      })
      await live.registerGiftKey({ renewOnly: true }).catch(() => {})
      expect({
        keysMade: vi.mocked(deviceKeyFor).mock.calls.length,
        grantKey: grantKeyCalls(c).length,
      }).toEqual({ keysMade: 0, grantKey: 0 })
    })
  })

  it("reader B after reader A on this page asks for their own key, never A's ask", async () => {
    const m = await load()
    const { paymentsStore } = await import('@/lib/payments/store')
    const { practiceHereAfterSignIn } =
      await import('@/components/newcomer/practiceHere')
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    balanceSession = { devices: [], ledger: null }
    const c = convexWith({ grantFirst: async () => ({}) })
    // A's ask stays open: no answer comes.
    c.convex.action.mockImplementation(() => new Promise(() => {}))
    m.joinLiveServices({ convex: c.convex as never })
    const live = m.liveServices()
    try {
      paymentsStore.setSession('user-a|s1')
      // This page already read the account's key scope.
      await live.giftKey()
      void practiceHereAfterSignIn(live).run()
      await settle()
      paymentsStore.setSession('user-b|s2')
      void practiceHereAfterSignIn(live).run()
      await settle()
      expect(c.convex.action).toHaveBeenCalledTimes(2)
    } finally {
      paymentsStore.setSession(null)
    }
  })
})

describe('a closed prompt or an error after the answer was sent', () => {
  // The flow's answers as the ceremony gives them (scripts/passkey/
  // after-send.test.ts): an abort or a "not allowed" after the send is
  // unknown when creating and a lost answer when signing in; only before the
  // send is it cancelled.
  const afterSendCreate = {
    ok: false,
    failure: { kind: 'unknown' },
    credentialId: 'cred-1',
  }
  const afterSendSignIn = {
    ok: false,
    failure: { kind: 'refused', code: 'PASSKEY_FAILED' },
    credentialId: 'cred-1',
  }
  const cancelled = { ok: false, failure: { kind: 'cancelled' } }

  it('creating: after the send the passkey is kept to find its account, never the cancelled note', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockResolvedValueOnce(afterSendCreate)
    const made = await live.createPasskey(prepared.create)
    expect((made.passkey as { result: unknown }).result).toEqual(
      afterSendCreate
    )
    register.run.mockResolvedValueOnce(cancelled)
    await expect(live.createPasskey(prepared.create)).rejects.toMatchObject({
      kind: 'cancelled',
    })
  })

  it('the bound sign-in: after the send a network failure, with no lost-outcome check; before it, the check', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    live.readySignIn?.('cred-1')
    const bound = flows.find((f) => f.kind === 'signIn')!
    bound.run.mockResolvedValueOnce(afterSendSignIn)
    await expect(
      live.signInWithPasskey!({ passkey: { lost: 'cred-1' } })
    ).rejects.toMatchObject({ kind: 'network' })
    expect(register.checkLost).not.toHaveBeenCalled()
    bound.run.mockResolvedValueOnce(cancelled)
    await expect(
      live.signInWithPasskey!({ passkey: { lost: 'cred-1' } })
    ).rejects.toMatchObject({ kind: 'cancelled' })
    expect(register.checkLost).toHaveBeenCalledTimes(1)
  })
})

describe('the passkey, when its answer is late', () => {
  it('an unknown outcome: no second passkey; the one resend, then the bound sign-in is ready', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    const unknown = {
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-1',
    }
    register.run.mockResolvedValueOnce(unknown).mockResolvedValueOnce(unknown)
    const made = await live.createPasskey(prepared.create)
    await expect(live.openAccount(made)).rejects.toMatchObject({
      kind: 'network',
    })
    await expect(live.openAccount(made)).rejects.toMatchObject({
      kind: 'network',
    })
    const signIns = flows.filter((f) => f.kind === 'signIn')
    expect({
      creates: register.run.mock.calls.length,
      bound: signIns.map((f) => f.deps.credentialId),
      boundPrepared: signIns[0]?.prepare.mock.calls.length,
    }).toEqual({ creates: 2, bound: ['cred-1'], boundPrepared: 1 })
  })

  it('the resend refused on a retired page: page-retired, and the saved passkey is kept for the load', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    const unknown = {
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-1',
    }
    register.run.mockResolvedValueOnce(unknown).mockResolvedValueOnce({
      ok: false,
      failure: { kind: 'refused', code: 'PAGE_RETIRED' },
    })
    const made = await live.createPasskey(prepared.create)
    await expect(live.openAccount(made)).rejects.toMatchObject({
      kind: 'network',
    })
    await expect(live.openAccount(made)).rejects.toMatchObject({
      kind: 'page-retired',
    })
    // The press's own answer stays: unknown, with its passkey.
    expect((made.passkey as { result: unknown }).result).toEqual(unknown)
  })

  it('an opened account names the user its sign-in made, so the bar can send the tip', async () => {
    const m = await load()
    const { paymentsStore } = await import('@/lib/payments/store')
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockImplementationOnce(async () => {
      // The passkey's sign-in stores the new session before it answers.
      paymentsStore.setSession('user-new|session-1')
      return {
        ok: true,
        credentialId: 'cred-1',
        signedInAccount: 'user-new',
      }
    })
    const made = await live.createPasskey(prepared.create)
    expect(await live.openAccount(made)).toEqual({
      account: 'cred-1',
      user: 'user-new',
    })
    paymentsStore.setSession(null)
  })

  it.each([
    ['names its user', 'user-new', { user: 'user-new' }],
    ['names nobody', undefined, {}],
  ])(
    'another tab stores its own sign-in before the answer, and the answer %s: never the stored one',
    async (_what, signedInAccount, named) => {
      const m = await load()
      const { paymentsStore } = await import('@/lib/payments/store')
      vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      const prepared = await live.prepare()
      const register = flows.find((f) => f.kind === 'register')!
      register.run.mockImplementationOnce(async () => {
        paymentsStore.setSession('user-elsewhere|session-2')
        return { ok: true, credentialId: 'cred-1', signedInAccount }
      })
      const made = await live.createPasskey(prepared.create)
      expect(await live.openAccount(made)).toEqual({
        account: 'cred-1',
        ...named,
      })
      paymentsStore.setSession(null)
    }
  )

  it("a bound sign-in before its challenge arrived: no prompt, 'not-ready', and its challenge is asked for", async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await expect(
      live.signInWithPasskey?.({ passkey: { lost: 'cred-1' } })
    ).rejects.toMatchObject({ kind: 'not-ready' })
    const bound = flows.find((f) => f.kind === 'signIn')!
    expect(bound.prepare).toHaveBeenCalled()
  })

  it("'not-ready' tells as the challenge is here, and nothing when none comes", async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const tell = async (sign: () => Promise<unknown>) => {
      const early = (await sign().catch((e: unknown) => e)) as {
        detail: { ready?: Promise<unknown> }
      }
      return early.detail.ready?.then(
        () => 'here',
        () => 'none'
      )
    }
    const named = () => live.signInWithPasskey!({ passkey: { lost: 'cred-1' } })
    const told = [await tell(named), await tell(() => live.signInAnyPasskey!())]
    // The ask fails, or ends with no challenge.
    const [bound, any] = flows.filter((f) => f.kind === 'signIn')
    bound!.prepare.mockRejectedValue(new Error('no answer'))
    any!.hasFresh.mockReturnValue(false)
    told.push(await tell(named), await tell(() => live.signInAnyPasskey!()))
    expect(told).toEqual(['here', 'here', 'none', 'none'])
  })

  describe('the page was hidden for longer than a challenge lives', () => {
    // A hidden page renews none (lib/passkey/ceremony.ts).
    const shown = { visibilityState: 'visible', on: new Set<() => void>() }
    const show = (state: string) => {
      shown.visibilityState = state
      for (const heard of shown.on) heard()
    }
    beforeEach(() => {
      shown.on.clear()
      shown.visibilityState = 'visible'
      vi.stubGlobal('document', {
        get visibilityState() {
          return shown.visibilityState
        },
        addEventListener: (type: string, heard: () => void) =>
          void (type === 'visibilitychange' && shown.on.add(heard)),
        removeEventListener: (_: string, heard: () => void) =>
          void shown.on.delete(heard),
      })
    })
    afterEach(() => vi.unstubAllGlobals())

    it('the sign-ins a tap may open next ask for theirs as it is shown', async () => {
      const m = await load()
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      await live.readySignIn!('cred-1')
      await live.signInAnyPasskey!().catch(() => {})
      const signIns = flows.filter((f) => f.kind === 'signIn')
      const asks = () => signIns.map((f) => f.prepare.mock.calls.length)
      const start = asks()
      show('hidden')
      const hidden = asks()
      show('visible')
      expect({
        hidden: hidden.map((n, i) => n - start[i]!),
        shown: asks().map((n, i) => n - start[i]!),
      }).toEqual({ hidden: [0, 0], shown: [1, 1] })
    })

    it('so does the sign-in with any passkey alone', async () => {
      const m = await load()
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      await m.liveServices().signInAnyPasskey!().catch(() => {})
      const any = flows.find((f) => f.kind === 'signIn')!
      const start = any.prepare.mock.calls.length
      show('visible')
      expect(any.prepare.mock.calls.length - start).toBe(1)
    })

    it('a sign-in that was used is let go: it asks for no more, and the next one is new', async () => {
      const m = await load()
      const c = convexWith({ grantFirst: async () => ({}) })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      await live.readySignIn!('cred-1')
      const bound = flows.find((f) => f.kind === 'signIn')!
      bound.run.mockResolvedValueOnce({ ok: true, credentialId: 'cred-1' })
      await live.signInWithPasskey!({ passkey: { lost: 'cred-1' } })
      const used = bound.prepare.mock.calls.length
      show('hidden')
      show('visible')
      expect({
        asks: bound.prepare.mock.calls.length - used,
        letGo: bound.dispose.mock.calls.length,
      }).toEqual({ asks: 0, letGo: 1 })
      await live.readySignIn!('cred-1')
      const next = flows.filter((f) => f.kind === 'signIn')[1]!
      const wanted = next.prepare.mock.calls.length
      show('visible')
      expect({
        asks: next.prepare.mock.calls.length - wanted,
        old: bound.prepare.mock.calls.length - used,
      }).toEqual({ asks: 1, old: 0 })
    })
  })

  it('the bound sign-in: not yet, no account, and a passkey on another device', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockResolvedValue({
      ok: false,
      failure: { kind: 'unknown' },
      credentialId: 'cred-2',
    })
    const made = await live.createPasskey(prepared.create)
    await live.openAccount(made).catch(() => {})
    const bound = flows.find((f) => f.kind === 'signIn')!
    const noAccount = {
      ok: false,
      failure: { kind: 'refused', code: 'PASSKEY_NO_ACCOUNT' },
      credentialId: 'cred-2',
    }
    bound.run
      .mockResolvedValueOnce({ ...noAccount, notYet: true, retryAt: 123 })
      .mockResolvedValueOnce({ ...noAccount, noAccount: true })
      .mockResolvedValueOnce({ ok: false, failure: { kind: 'cancelled' } })
    register.checkLost.mockResolvedValueOnce({
      credentialId: 'cred-2',
      outcome: 'account',
    })
    const kinds: unknown[] = []
    for (let i = 0; i < 3; i++)
      kinds.push(
        await live.signInWithPasskey!(made).catch(
          (e: { kind: string; detail: unknown }) => [e.kind, e.detail]
        )
      )
    expect(kinds).toEqual([
      ['not-yet', { retryAt: 123 }],
      ['not-recognized', {}],
      ['account-elsewhere', {}],
    ])
    // The lost passkey is forgotten only on the no-account answer.
    expect(register.forgetLost).toHaveBeenCalledTimes(1)
    expect(flows.filter((f) => f.kind === 'signIn')).toHaveLength(1)
  })

  it('a limit before the prompt is "busy", with its cause', async () => {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    const tries: unknown[] = []
    for (const code of [
      'PASSKEY_BUSY_NETWORK',
      'PASSKEY_BUSY_REQUESTS',
      'PASSKEY_BUSY',
    ]) {
      register.prepare.mockRejectedValueOnce(refusal(code))
      tries.push(
        await live.prepare().then(
          () => 'prepared',
          (e: { kind: string; detail: unknown }) => [e.kind, e.detail]
        )
      )
    }
    expect(tries).toEqual([
      ['busy', { busy: 'network' }],
      ['busy', { busy: 'requests' }],
      ['busy', { busy: 'shared' }],
    ])
  })
})

describe('what the first tip loads', () => {
  /** Every local module reachable from `file` by static or dynamic import. */
  const reach = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen
    seen.add(file)
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(
      /(?:from|import\()\s*'(@\/[^']+|\.{1,2}\/[^']+)'/g
    )) {
      const spec = m[1]!
      const base = spec.startsWith('@/')
        ? path.resolve(spec.slice(2))
        : path.resolve(path.dirname(file), spec)
      for (const ext of ['.ts', '.tsx', '/index.ts', '/index.tsx'])
        if (existsSync(base + ext)) {
          reach(base + ext, seen)
          break
        }
    }
    return seen
  }

  it('the passkey signer for balance calls is never on the first tip path', () => {
    const files = [
      'components/newcomer/live/services.ts',
      'components/newcomer/flow.ts',
      'components/newcomer/sheets/FirstTipBody.tsx',
      'components/read/FirstTipHandoff.tsx',
      'shell/firstTipBar.ts',
    ].flatMap((f) => [...reach(path.resolve(f))])
    expect(files.filter((f) => /lib\/balance\/passkeySigner/.test(f))).toEqual(
      []
    )
  })
})

describe('right after the sign-in, the key step and the first ask', () => {
  /** The stand-in answers reads over HTTP as its own queries, and counts
   * the ones it answered. */
  async function signedInNow(httpReads: 'answered' | 'no answer') {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({ txHash: 't' }) })
    const overHttp: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        grantOverHttp(
          () => (path, args) =>
            (c.convex.action as (p: string, a: unknown) => Promise<unknown>)(
              path,
              args
            ),
          () => async (path) => {
            if (httpReads === 'no answer') throw new Error('socket hang up')
            overHttp.push(path)
            // Answered as the page's client would, without counting as one
            // of its reads.
            return c.convex.query.getMockImplementation()!(
              makeFunctionReference<'query'>(path) as never
            )
          }
        )
      )
    )
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    c.convex.query.mockClear()
    const onSocket = () =>
      c.convex.query.mock.calls.map(([fn]) => getFunctionName(fn as never))
    return { live: m.liveServices(), c, overHttp, onSocket }
  }

  it("reads the account's address once, over HTTP with the reader's token, and its balance beside it", async () => {
    const { live, c, overHttp, onSocket } = await signedInNow('answered')
    const run = new AbortController()
    const key = await live.deviceKey({ signal: run.signal, reader: 'reader-1' })
    const answer = await live.grantGift({
      signal: run.signal,
      reader: 'reader-1',
      extractable: key.extractable,
      devicePublicKey: key.publicKey,
    })
    expect(answer).toEqual({ ok: true })
    expect({
      overHttp: [...overHttp].sort(),
      // The page's client, which answers only once its connection has
      // confirmed the new session, is not asked.
      onSocket: onSocket(),
      grants: c.convex.action.mock.calls.length,
    }).toEqual({
      overHttp: ['balance:session', 'passkeys:myPasskey'],
      onSocket: [],
      grants: 1,
    })
  })

  it('a later ask of the same run reads the address again', async () => {
    const { live, overHttp } = await signedInNow('answered')
    const run = new AbortController()
    const key = await live.deviceKey({ signal: run.signal, reader: 'reader-1' })
    const ask = () =>
      live.grantGift({
        signal: run.signal,
        reader: 'reader-1',
        extractable: key.extractable,
        devicePublicKey: key.publicKey,
      })
    await ask()
    await ask()
    expect(overHttp.filter((p) => p === 'passkeys:myPasskey')).toHaveLength(2)
  })

  it("no answer over HTTP: the page's client reads them, and the grant goes on", async () => {
    const { live, onSocket } = await signedInNow('no answer')
    const run = new AbortController()
    const key = await live.deviceKey({ signal: run.signal, reader: 'reader-1' })
    expect(
      await live.grantGift({
        signal: run.signal,
        reader: 'reader-1',
        extractable: key.extractable,
        devicePublicKey: key.publicKey,
      })
    ).toEqual({ ok: true })
    expect(onSocket().sort()).toEqual(['balance:session', 'passkeys:myPasskey'])
  })

  it("another reader's token is never sent for the read: the page's client reads it", async () => {
    const { live, overHttp, onSocket } = await signedInNow('answered')
    // The run is for a reader this page's token does not name.
    await live.deviceKey({ reader: 'reader-2' }).catch(() => {})
    expect(overHttp).toEqual([])
    expect(onSocket()).toContain('passkeys:myPasskey')
  })
})

describe('the key step right after this page made the account', () => {
  const made = (network = TESTNET) => ({
    ok: true,
    credentialId: 'cred-1',
    signedInAccount: 'reader-1',
    account: { contractId: 'CNEW', network },
  })
  /** The reads the key step made, by name, over the page's client or HTTP
   * (an HTTP read with no answer is read again over the client). */
  const readsOf = (c: ReturnType<typeof convexWith>) =>
    [
      ...c.convex.query.mock.calls.map((call) =>
        getFunctionName(call[0] as never)
      ),
      ...vi
        .mocked(fetch)
        .mock.calls.filter((call) => String(call[0]).endsWith('/api/query'))
        .map((call) => String(JSON.parse(String(call[1]?.body)).path)),
    ].filter((name, k, all) => all.indexOf(name) === k)
  async function opened(answer: unknown) {
    const m = await load()
    const c = convexWith({ grantFirst: async () => ({}) })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const prepared = await live.prepare()
    const register = flows.find((f) => f.kind === 'register')!
    register.run.mockResolvedValueOnce(answer)
    const passkey = await live.createPasskey(prepared.create)
    // The run that opens the account (its end).
    const run = new AbortController()
    const account = await live.openAccount(passkey, run.signal)
    c.convex.query.mockClear()
    vi.mocked(fetch).mockClear()
    const { deviceKeyFor } = await import('@/lib/addMoney/deviceKey')
    vi.mocked(deviceKeyFor).mockClear()
    return { live, c, run, account, deviceKeyFor: vi.mocked(deviceKeyFor) }
  }
  afterEach(() => {
    held.keys = []
    balanceSession = null
  })

  it("reads nothing: the key is made for the address the account's challenge named", async () => {
    const { live, c, run, account, deviceKeyFor } = await opened(made())
    expect(account).toMatchObject({ account: 'cred-1', user: 'reader-1' })
    expect(
      await live.deviceKey({ signal: run.signal, reader: 'reader-1' })
    ).toEqual({
      publicKey: KEY,
      extractable: false,
    })
    expect(readsOf(c)).toEqual([])
    expect(deviceKeyFor.mock.calls[0]![0]).toEqual({
      tabContractId: 'CTAB',
      readerAddress: 'CNEW',
    })
  })

  it('only once: the next key step reads the account and the balance, as any other', async () => {
    const { live, c, run } = await opened(made())
    await live.deviceKey({ signal: run.signal, reader: 'reader-1' })
    await live.deviceKey({ signal: run.signal, reader: 'reader-1' })
    expect(readsOf(c).sort()).toEqual(['balance:session', 'passkeys:myPasskey'])
  })

  it("another run's key step reads, as any other: only the run that opened the account skips", async () => {
    const { live, c } = await opened(made())
    await live.deviceKey({ reader: 'reader-1' })
    expect(readsOf(c).sort()).toEqual(['balance:session', 'passkeys:myPasskey'])
    const second = await opened(made())
    await second.live.deviceKey({
      signal: new AbortController().signal,
      reader: 'reader-1',
    })
    expect(readsOf(second.c).sort()).toEqual([
      'balance:session',
      'passkeys:myPasskey',
    ])
  })

  it('the run let go before its key step: a later press, after another tab of this browser bound the granted key, uses that key', async () => {
    const OTHER = 'cd'.repeat(32)
    const { live, run, deviceKeyFor } = await opened(made())
    run.abort()
    held.keys = [{ info: { publicKey: OTHER } }]
    balanceSession = {
      devices: [
        {
          keyId: 0,
          publicKey: OTHER,
          granted: true,
          revoked: false,
          validUntilLedger: 2000,
        },
      ],
      ledger: { sequence: 1000, closedAt: Date.now() },
    }
    const later = new AbortController()
    const key = await live.deviceKey({
      signal: later.signal,
      reader: 'reader-1',
    })
    expect(key.publicKey).toBe(OTHER)
    expect(deviceKeyFor).not.toHaveBeenCalled()
  })

  it("the run let go before its key step: a later press, after the account's address was replaced, keys the server's address", async () => {
    const { live, run, deviceKeyFor } = await opened(made())
    run.abort()
    await live.deviceKey({
      signal: new AbortController().signal,
      reader: 'reader-1',
    })
    expect(deviceKeyFor.mock.calls[0]![0]).toEqual({
      tabContractId: 'CTAB',
      readerAddress: 'CREADER',
    })
  })

  it('a run that ended reads, even with its own signal', async () => {
    const { live, c, run } = await opened(made())
    run.abort()
    await live
      .deviceKey({ signal: run.signal, reader: 'reader-1' })
      .catch(() => {})
    expect(readsOf(c)).toContain('passkeys:myPasskey')
  })

  it('another reader, or another network: reads, as any other', async () => {
    const other = await opened(made())
    await other.live
      .deviceKey({ signal: other.run.signal, reader: 'reader-2' })
      .catch(() => {})
    expect(readsOf(other.c)).toContain('passkeys:myPasskey')
    const net = await opened(
      made('Public Global Stellar Network ; September 2015')
    )
    await net.live.deviceKey({ signal: net.run.signal, reader: 'reader-1' })
    expect(readsOf(net.c).sort()).toEqual([
      'balance:session',
      'passkeys:myPasskey',
    ])
  })

  it('an account made from a challenge with no address: reads, as before', async () => {
    const { live, c, run } = await opened({ ok: true, credentialId: 'cred-1' })
    await live.deviceKey({ signal: run.signal, reader: 'reader-1' })
    expect(readsOf(c).sort()).toEqual(['balance:session', 'passkeys:myPasskey'])
  })
})

describe('a held first tip', () => {
  afterEach(() => {
    vi.doUnmock('@/components/newcomer/live/heldTip')
    vi.doUnmock('@/lib/stellar/v2/tab/local-ledger')
  })

  it("the hold's answer reaches the flow as soon as it comes, before the held tip's own answer", async () => {
    const seen: unknown[] = []
    vi.doMock('@/components/newcomer/live/heldTip', () => ({
      holdFirstTip: async (
        _deps: unknown,
        input: {
          onHold?: (held: { requestId: string; endsAt: number }) => void
        }
      ) => {
        input.onHold?.({ requestId: 'req-1', endsAt: 5_000 })
        seen.push('answered')
        return null
      },
      heldEnd: vi.fn(),
      releaseHeld: vi.fn(),
    }))
    vi.doMock('@/lib/stellar/v2/tab/local-ledger', () => ({
      createLocalLedger: () => ({}),
    }))
    const m = await load()
    const c = convexWith({ grantFirst: async () => null })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const held = await m.liveServices().holdFirstTip!({
      tip: {
        requestId: 'req-1',
        articleId: 'a1',
        amountCents: 100,
        highlight: null,
      } as never,
      devicePublicKey: KEY,
      extractable: false,
      priceUsd: Promise.resolve(0.12),
      payTo: 'GWRITER',
      reader: 'reader-1',
      onHold: (h) => seen.push(h),
    })
    expect({ held, seen }).toEqual({
      held: null,
      seen: [{ requestId: 'req-1', endsAt: 5_000 }, 'answered'],
    })
  })
})
