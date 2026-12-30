import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { grantOverHttp, readerToken } from './grantHttp'
import { browser, freeze, type Page } from '../add-money/stand-ins'

/**
 * The first tip's grant against the real key setup (lib/addMoney): the
 * page's signer binds the granted key while the grant's answer is still
 * "waiting", and that ends the grant's setup. The next ask still reaches
 * the server, which answers the same grant: a landed grant is never
 * called "not sent".
 */

const { TESTNET, pages, held } = vi.hoisted(() => ({
  TESTNET: 'Test SDF Network ; September 2015',
  pages: { current: null as Page | null },
  /** The keys this browser's key store lists, and the server's devices. */
  held: {
    keys: [] as { info: { publicKey: string } }[],
    session: null as unknown,
  },
}))

vi.mock('@/lib/passkey/flow', () => ({ createPasskeyFlow: vi.fn() }))
vi.mock('@/lib/passkey/lostPasskey', () => ({ forgetLostPasskey: vi.fn() }))
vi.mock('@/lib/addMoney/keyReservation', async (original) => {
  const real = await original<typeof import('@/lib/addMoney/keyReservation')>()
  return {
    ...real,
    // This test's page: its locks and its storage.
    browserReservationDeps: () => ({
      locks: () => pages.current!.locks,
      storage: () => pages.current!.storage,
      lockWait: () => new AbortController().signal,
      now: () => Date.now(),
    }),
  }
})
vi.mock('@/lib/addMoney/deviceKey', () => ({
  deviceKeyStore: () => ({
    list: async () => held.keys,
    forget: async () => {},
    // This browser still holds the key a grant was sent with.
    getByPublicKey: async (_scope: unknown, publicKey: string) =>
      publicKey === 'ab'.repeat(32)
        ? { info: { publicKey, extractable: false } }
        : null,
  }),
  // A key no grant was sent with.
  deviceKeyFor: vi.fn(async () => ({
    publicKey: 'cd'.repeat(32),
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
const waiting = () =>
  Object.assign(new Error('PRACTICE_PENDING'), {
    data: { code: 'PRACTICE_PENDING', message: 'Waiting' },
  })

function convexWith(
  grantFirst: (args: { devicePublicKey: string }) => Promise<unknown>
) {
  let stage = 'setting-up'
  const watchers = new Set<() => void>()
  const myPasskey = () => ({
    account: { stage, keyScope: { contractId: 'CREADER', network: TESTNET } },
  })
  const convex = {
    url: 'https://example.invalid',
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name.includes('offer')) return { mode: 'grant', giftCents: 500 }
      if (name === 'balance:session') return held.session
      return myPasskey()
    }),
    action: vi.fn(async (_path: string, args: { devicePublicKey: string }) =>
      grantFirst(args)
    ),
    mutation: vi.fn(async () => ({})),
    watchQuery: vi.fn(() => ({
      onUpdate(cb: () => void) {
        watchers.add(cb)
        return () => watchers.delete(cb)
      },
      localQueryResult: () => myPasskey(),
    })),
  }
  current = convex
  return {
    convex,
    ready() {
      stage = 'ready'
      watchers.forEach((w) => w())
    },
  }
}

/** The reader signed in on this page (the session's user half). */
async function signedInAs(user: string | null) {
  const { paymentsStore } = await import('@/lib/payments/store')
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession(user ? `${user}|s1` : null)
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
  await signedInAs('reader-1')
  return {
    live: await withReaderToken(
      await import('@/components/newcomer/live/services')
    ),
    keys: await import('@/lib/addMoney/keyReservation'),
  }
}

beforeEach(() => {
  pages.current = browser().open()
})

describe('the grant, when the page binds its key first', () => {
  it('asks the server again and is granted, never left waiting', async () => {
    const { live: m, keys } = await load()
    let n = 0
    const c = convexWith(async () => {
      n += 1
      if (n === 1) throw waiting()
      return { txHash: 't' }
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const first = live.grantGift({ extractable: false, devicePublicKey: KEY })
    await new Promise((r) => setTimeout(r, 0))
    c.ready()
    expect(await first).toEqual({ ok: 'pending' })
    // The grant landed: the page's signer sees the key listed and binds
    // it, which ends this page's setup for it.
    keys.scopeKeysBound('CTAB', 'CREADER', new Set([KEY]))
    expect(
      await live.grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: true })
    expect(c.convex.action).toHaveBeenCalledTimes(2)
  })

  it('a page opened again after the send asks for the same grant', async () => {
    const { live: before } = await load()
    const c = convexWith(async () => {
      throw waiting()
    })
    before.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const first = before
      .liveServices()
      .grantGift({ extractable: false, devicePublicKey: KEY })
    await new Promise((r) => setTimeout(r, 0))
    c.ready()
    expect(await first).toEqual({ ok: 'pending' })
    // The page is opened again: its storage keeps the sent key's note.
    const storage = pages.current!.storage
    pages.current!.close()
    pages.current = { ...browser().open(), storage }
    const { live: after } = await load()
    const again = convexWith(async () => ({ txHash: 't' }))
    after.joinLiveServices({ convex: again.convex as never, signIn: vi.fn() })
    expect(
      await after
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
    ).toEqual({ ok: true })
    expect(again.convex.action).toHaveBeenCalledTimes(1)
  })

  it('Try again after no answer asks with the same key, on this page and after a reload', async () => {
    const { live: m } = await load()
    const c = convexWith(async () => {
      throw new Error('fetch failed')
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    // The grant was sent with KEY and never answered.
    await live
      .grantGift({ extractable: false, devicePublicKey: KEY })
      .catch(() => {})
    const here = await live.deviceKey()
    // The page is opened again: its storage keeps the sent key's note.
    const storage = pages.current!.storage
    pages.current!.close()
    pages.current = { ...browser().open(), storage }
    const { live: after } = await load()
    after.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const reloaded = await after.liveServices().deviceKey()
    expect({ here: here.publicKey, reloaded: reloaded.publicKey }).toEqual({
      here: KEY,
      reloaded: KEY,
    })
  })

  it('an answer held open, then the connection drops: Try again asks with the same key before and after the key is bound, and "already started" is granted here', async () => {
    const { live: m, keys } = await load()
    const { clearSentKey } = await import('@/lib/addMoney/keyRequests')
    // The grant is sent with KEY; its answer is held while the connection
    // stays up, then the connection drops (an error with no code).
    let drop: (e: Error) => void = () => {}
    let answer: () => Promise<unknown> = () =>
      new Promise((_, reject) => {
        drop = reject
      })
    const c = convexWith(() => answer())
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const first = live.grantGift({ extractable: false, devicePublicKey: KEY })
    await new Promise((r) => setTimeout(r, 0))
    drop(new Error('Connection lost while action was in flight'))
    expect(await first.catch(() => 'no answer')).not.toEqual({ ok: true })
    // Try again before the grant lands: the sent key's note gives KEY.
    const beforeBound = await live.deviceKey()
    // The grant lands; the page's signer binds KEY, and its note goes.
    keys.scopeKeysBound('CTAB', 'CREADER', new Set([KEY]))
    clearSentKey('CTAB', 'CREADER', KEY, pages.current!.storage)
    held.keys = [{ info: { publicKey: KEY } }]
    held.session = {
      devices: [
        {
          keyId: 1,
          publicKey: KEY,
          granted: true,
          revoked: false,
          validUntilLedger: 2_000,
        },
      ],
      ledger: { sequence: 1_000, closedAt: Date.now() },
    }
    answer = async () => {
      throw Object.assign(new Error('started'), {
        data: { code: 'PRACTICE_ALREADY_STARTED', message: 'started' },
      })
    }
    try {
      // Try again after the key was bound: no note left, the same key.
      const afterBound = await live.deviceKey()
      expect({
        beforeBound: beforeBound.publicKey,
        afterBound: afterBound.publicKey,
        answer: await live.grantGift({
          extractable: false,
          devicePublicKey: afterBound.publicKey,
        }),
      }).toEqual({ beforeBound: KEY, afterBound: KEY, answer: { ok: true } })
      // After a reload, the same key again.
      const storage = pages.current!.storage
      pages.current!.close()
      pages.current = { ...browser().open(), storage }
      const { live: after } = await load()
      after.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      expect((await after.liveServices().deviceKey()).publicKey).toBe(KEY)
      // Without the key here, the same answer is the other phone's.
      held.keys = []
      expect(
        await live.grantGift({
          extractable: false,
          devicePublicKey: 'cd'.repeat(32),
        })
      ).toEqual({ ok: false, reason: 'elsewhere' })
    } finally {
      held.keys = []
      held.session = null
    }
  })
})

describe('the grant, refused once its setup had no time left', () => {
  /** A definite answer of the server. */
  const refusal = (code: string) =>
    Object.assign(new Error(code), { data: { code, message: code } })
  /** The grant sent with the key and never answered, then ten quiet minutes:
   * its setup takes no other send, and its key may still land. */
  async function sentAndLost(quietMs = 601_000) {
    const b = browser()
    pages.current = b.open()
    const other = b.open()
    const { live: m, keys } = await load()
    let answer = async (): Promise<unknown> => {
      throw new Error('fetch failed')
    }
    const c = convexWith(() => answer())
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const ask = (publicKey = KEY, signal?: AbortSignal) =>
      live
        .grantGift({ extractable: false, devicePublicKey: publicKey, signal })
        .catch(() => 'no answer')
    expect(await ask()).toBe('no answer')
    vi.setSystemTime(Date.now() + quietMs)
    return {
      /** Another tab of the same browser. */
      other,
      ask,
      answers: (next: () => Promise<unknown>) => (answer = next),
      requests: () => c.convex.action.mock.calls.length,
      /** The account is open: an ask waits no longer for that. */
      ready: () => c.ready(),
      /** Whether this page still holds the reader's setup. */
      held: async () => {
        const opened = await keys.openKeySetup(keys.browserReservationDeps(), {
          tab: 'CTAB',
          reader: 'CREADER',
          maxTime: Math.floor(Date.now() / 1000) + 60,
          ledgerOffset: 0,
          bound: async () => new Set<string>(),
        })
        if (typeof opened === 'string') return opened
        opened.leave()
        return 'free'
      },
    }
  }
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => void vi.useRealTimers())

  it('"sign in again", then the same press signed in: the grant is asked for and given', async () => {
    const page = await sentAndLost()
    page.answers(async () => {
      throw refusal('SIGN_IN_AGAIN')
    })
    // The setup has no time left for a send: the next ask goes without it.
    expect(await page.ask()).toEqual({ ok: 'pending' })
    expect(await page.ask()).toEqual({ ok: false, reason: 'sign-in-again' })
    // The reader signs in: a session of now.
    page.answers(async () => ({ txHash: 't' }))
    const before = page.requests()
    expect({
      answer: await page.ask(),
      requests: page.requests() - before,
    }).toEqual({ answer: { ok: true }, requests: 1 })
  })

  it('the same after an ask in between whose run ended before its request left', async () => {
    const page = await sentAndLost(0)
    const { readerKeysLock } = await import('@/lib/addMoney/keyReservation')
    // Another tab holds the reader's key lock: the ask waits at its send.
    const thaw = freeze(page.other, readerKeysLock('CTAB', 'CREADER'))
    const run = new AbortController()
    const before = page.requests()
    const asked = page.ask(KEY, run.signal)
    await new Promise((r) => setTimeout(r, 50))
    run.abort()
    thaw()
    expect({
      answer: await asked,
      requests: page.requests() - before,
    }).toEqual({ answer: { ok: 'pending' }, requests: 0 })
    page.answers(async () => {
      throw refusal('SIGN_IN_AGAIN')
    })
    expect(await page.ask()).toEqual({ ok: false, reason: 'sign-in-again' })
    page.answers(async () => ({ txHash: 't' }))
    expect(await page.ask()).toEqual({ ok: true })
  })

  it('while the server only says to wait, the setup stays: no second key is sent', async () => {
    const page = await sentAndLost()
    page.answers(async () => {
      throw waiting()
    })
    // The setup has no time left for a send; then the server is asked.
    page.ready()
    const asked = page.requests()
    expect(await page.ask()).toEqual({ ok: 'pending' })
    expect(await page.ask()).toEqual({ ok: 'pending' })
    expect(page.requests() - asked).toBe(1)
    expect(await page.held()).toBe('this-page')
    const before = page.requests()
    // Another key while the first may still land: nothing is sent.
    expect({
      other: await page.ask('cd'.repeat(32)),
      requests: page.requests() - before,
      held: await page.held(),
    }).toEqual({ other: { ok: 'pending' }, requests: 0, held: 'this-page' })
  })
})

describe('a grant whose answer was lost, asked for again after its time', () => {
  const refused = () =>
    Object.assign(new Error('SIGN_IN_AGAIN'), {
      data: { code: 'SIGN_IN_AGAIN', message: 'Sign in again.' },
    })

  /** The reader's asks for one key on one page: the first at once, the
   * others from `wait` ms later. */
  async function asks(
    wait: number,
    answers: ('lost' | 'refused' | 'granted')[],
    presses: number,
    /** What the server does with an ask, before its answer leaves. */
    lands: (key: string, answer: string) => unknown = () => 't'
  ) {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const { live: m, keys } = await load()
      const left = [...answers]
      const c = convexWith(async (args) => {
        const next = left.shift()!
        const gift = lands(args.devicePublicKey, next)
        if (next === 'granted') return { txHash: gift }
        throw next === 'refused' ? refused() : new Error('fetch failed')
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      const said: unknown[] = []
      for (let press = 0; press < presses; press++) {
        if (press === 1) await vi.advanceTimersByTimeAsync(wait)
        said.push(
          await live
            .grantGift({ extractable: false, devicePublicKey: KEY })
            .catch(() => 'no answer')
        )
      }
      const sent = c.convex.action.mock.calls as unknown as [
        string,
        { devicePublicKey: string },
      ][]
      return {
        said,
        requests: sent.length,
        keys: sent.map(([, args]) => args.devicePublicKey),
        open: keys.openScopes(pages.current!.locks).length,
      }
    } finally {
      vi.useRealTimers()
    }
  }

  it('refused because the sign-in is too old: the ask after the new sign-in reaches the server', async () => {
    expect(
      await asks(11 * 60_000, ['lost', 'refused', 'granted'], 4)
    ).toMatchObject({
      said: [
        'no answer',
        // The first ask's own time is over: its setup is let go.
        { ok: 'pending' },
        { ok: false, reason: 'sign-in-again' },
        { ok: true },
      ],
      requests: 3,
    })
  })

  it('the first ask did land: every ask names the same key, so the last one gets that gift and no second', async () => {
    // One gift for a key, whatever became of the answer.
    const gifts = new Map<string, string>()
    const { said, keys } = await asks(
      11 * 60_000,
      ['lost', 'refused', 'granted'],
      4,
      (key, answer) => {
        if (answer !== 'refused' && !gifts.has(key))
          gifts.set(key, `gift ${gifts.size + 1}`)
        return gifts.get(key)
      }
    )
    expect(said.at(-1)).toEqual({ ok: true })
    expect(keys).toEqual([KEY, KEY, KEY])
    expect([...gifts]).toEqual([[KEY, 'gift 1']])
  })

  it('refused while another tab sets up a key of its own: that setup stays', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const both = browser()
      const here = both.open()
      const there = both.open()
      const OTHER = 'ef'.repeat(32)
      // The other tab's own copy of the page's code: its setups are its own.
      vi.resetModules()
      const other = await import('@/lib/addMoney/keyReservation')
      pages.current = here
      const { live: m } = await load()
      const left = ['lost', 'refused']
      const c = convexWith(async () => {
        throw left.shift() === 'refused' ? refused() : new Error('fetch failed')
      })
      m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
      const live = m.liveServices()
      const ask = () =>
        live
          .grantGift({ extractable: false, devicePublicKey: KEY })
          .catch(() => 'no answer')
      expect(await ask()).toBe('no answer')
      // The first ask can no longer land: its setup has ended by itself.
      await vi.advanceTimersByTimeAsync(21 * 60_000)
      there.sync()
      const setup = await other.openKeySetup(
        {
          locks: () => there.locks,
          storage: () => there.storage,
          lockWait: () => new AbortController().signal,
          now: () => Date.now(),
        },
        {
          tab: 'CTAB',
          reader: 'CREADER',
          maxTime: Math.floor(Date.now() / 1000) + 300,
          ledgerOffset: 0,
          bound: async () => new Set<string>(),
        }
      )
      if (typeof setup === 'string') throw new Error(setup)
      const request = {
        publicKey: OTHER,
        hash: 'another ask',
        maxTime: Math.floor(Date.now() / 1000) + 300,
      }
      expect(await setup.sent(request)).toBe('sent')
      here.sync()
      const holds = there.holding()
      const record = there.storage.getItem(
        `${other.SETUP_RECORD_PREFIX}CTAB|CREADER`
      )

      expect(await ask()).toEqual({ ok: false, reason: 'sign-in-again' })

      there.sync()
      expect(setup.signal.aborted).toBe(false)
      expect(there.holding()).toEqual(holds)
      expect(holds).toContain(other.setupLock('CTAB', 'CREADER'))
      expect(record).not.toBeNull()
      expect(
        there.storage.getItem(`${other.SETUP_RECORD_PREFIX}CTAB|CREADER`)
      ).toBe(record)
      expect(
        other.keysNotToReuse(
          { storage: () => there.storage },
          'CTAB',
          'CREADER'
        )
      ).toEqual(new Set([OTHER]))
      setup.end()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    // The second ask still goes through the first one's setup.
    ['a minute', 60_000, 2],
    ['eleven minutes', 11 * 60_000, 3],
  ])(
    'refused after %s: this page holds no key setup any more',
    async (_, wait, presses) => {
      expect(await asks(wait, ['lost', 'refused'], presses)).toMatchObject({
        requests: 2,
        open: 0,
      })
    }
  )

  it('still not answered: this page keeps its key setup, for the same key', async () => {
    expect(await asks(11 * 60_000, ['lost', 'lost'], 3)).toMatchObject({
      requests: 2,
      open: 1,
    })
  })

  it('within its time: refused, then granted', async () => {
    expect(await asks(60_000, ['lost', 'refused', 'granted'], 3)).toMatchObject(
      {
        said: [
          'no answer',
          { ok: false, reason: 'sign-in-again' },
          { ok: true },
        ],
        requests: 3,
      }
    )
  })
})

describe("the grant's send", () => {
  it('is told as its request leaves, once per request, before any answer', async () => {
    const { live: m } = await load()
    const order: string[] = []
    const c = convexWith(async () => {
      order.push('request')
      return { txHash: 't' }
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const answer = await m.liveServices().grantGift({
      extractable: false,
      devicePublicKey: KEY,
      sent: () => void order.push('sent'),
    })
    expect({ answer, order }).toEqual({
      answer: { ok: true },
      order: ['sent', 'request'],
    })
  })
})

describe("each guard of the run's reader", () => {
  const waitingAnswer = () =>
    Object.assign(new Error('PRACTICE_PENDING'), {
      data: { code: 'PRACTICE_PENDING', message: 'Waiting' },
    })

  it("the bearer sent is the one read at the ask's start, never a later token of the same reader", async () => {
    const { live: m } = await load()
    const tokens = [
      readerToken('reader-1', 's1'),
      readerToken('reader-1', 's2'),
    ]
    // The grant's request answered; a read over HTTP gets no answer, and
    // the page's client reads it.
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/api/query')) throw new Error('No query here.')
      return new Response(JSON.stringify({ status: 'success', value: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchImpl)
    try {
      const c = convexWith(async () => ({ txHash: 't' }))
      m.joinLiveServices({
        convex: c.convex as never,
        signIn: vi.fn(),
        token: () => tokens.shift() ?? readerToken('reader-1', 's3'),
      })
      await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
      const [, init] = (
        fetchImpl.mock.calls as unknown as [string, RequestInit][]
      ).find(([url]) => url.endsWith('/api/practice/first'))!
      expect((init.headers as Record<string, string>).Authorization).toBe(
        `Bearer ${readerToken('reader-1', 's1')}`
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("a token naming another reader than the run's (the page's token lagging behind a sign-in): nothing is sent", async () => {
    const { live: m } = await load()
    const c = convexWith(async () => ({ txHash: 't' }))
    m.joinLiveServices({
      convex: c.convex as never,
      signIn: vi.fn(),
      token: () => readerToken('reader-2'),
    })
    const sent = vi.fn()
    const answer = await m.liveServices().grantGift({
      extractable: false,
      devicePublicKey: KEY,
      sent,
      reader: 'reader-1',
    })
    expect({
      answer,
      requests: c.convex.action.mock.calls.length,
      sent: sent.mock.calls.length,
    }).toEqual({ answer: { ok: 'pending' }, requests: 0, sent: 0 })
  })

  it("two asks of one run on one setup (the second while the first is in flight): both go, one after the other on the reader's lock, with one note of the key", async () => {
    const { live: m } = await load()
    let answerFirst: () => void = () => {}
    let n = 0
    const c = convexWith(async () => {
      n += 1
      if (n === 1) await new Promise<void>((r) => (answerFirst = r))
      return { txHash: 't' }
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const live = m.liveServices()
    const first = live.grantGift({ extractable: false, devicePublicKey: KEY })
    await vi.waitFor(() => expect(c.convex.action).toHaveBeenCalledTimes(1))
    const second = live.grantGift({ extractable: false, devicePublicKey: KEY })
    await vi.waitFor(() => expect(c.convex.action).toHaveBeenCalledTimes(2))
    answerFirst()
    const { sentKeyRequests } = await import('@/lib/addMoney/keyRequests')
    expect({
      first: await first,
      second: await second,
      notes: sentKeyRequests('CTAB', 'CREADER', pages.current!.storage).filter(
        (r) => r.hash.startsWith('grant:')
      ).length,
    }).toEqual({ first: { ok: true }, second: { ok: true }, notes: 1 })
  })

  it("an ask for another reader than the one signed in, its key's note already there (a reload): nothing is sent", async () => {
    const { live: first } = await load()
    const c1 = convexWith(async () => {
      throw waitingAnswer()
    })
    first.joinLiveServices({ convex: c1.convex as never, signIn: vi.fn() })
    const sentOnce = first
      .liveServices()
      .grantGift({ extractable: false, devicePublicKey: KEY })
    await new Promise((r) => setTimeout(r, 0))
    c1.ready()
    await sentOnce
    // The page is opened again with the note kept.
    const storage = pages.current!.storage
    pages.current!.close()
    pages.current = { ...browser().open(), storage }
    const { live: after } = await load()
    const c2 = convexWith(async () => ({ txHash: 't' }))
    after.joinLiveServices({ convex: c2.convex as never, signIn: vi.fn() })
    const answer = await after.liveServices().grantGift({
      extractable: false,
      devicePublicKey: KEY,
      reader: 'reader-2',
    })
    expect({ answer, requests: c2.convex.action.mock.calls.length }).toEqual({
      answer: { ok: 'pending' },
      requests: 0,
    })
  })

  it('an ask for another reader than the one signed in, no note yet: no key setup is opened and nothing is sent', async () => {
    const { live: m } = await load()
    const c = convexWith(async () => ({ txHash: 't' }))
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const { SETUP_RECORD_PREFIX } =
      await import('@/lib/addMoney/keyReservation')
    const storage = pages.current!.storage
    const writes: string[] = []
    const setItem = storage.setItem.bind(storage)
    storage.setItem = (k: string, v: string) => {
      writes.push(k)
      setItem(k, v)
    }
    const answer = await m.liveServices().grantGift({
      extractable: false,
      devicePublicKey: KEY,
      reader: 'reader-2',
    })
    // Not even opened and given back: no setup record was written.
    const opened = writes.filter((k) => k.startsWith(SETUP_RECORD_PREFIX))
    expect({
      answer,
      requests: c.convex.action.mock.calls.length,
      opened,
    }).toEqual({ answer: { ok: 'pending' }, requests: 0, opened: [] })
  })

  it('the key step for another reader than the one signed in: no key is made', async () => {
    const { live: m } = await load()
    const c = convexWith(async () => ({ txHash: 't' }))
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const { deviceKeyFor } = await import('@/lib/addMoney/deviceKey')
    vi.mocked(deviceKeyFor).mockClear()
    const answer = await m
      .liveServices()
      .deviceKey({ reader: 'reader-2' })
      .then(
        () => 'a key',
        (error: { kind?: string }) => error.kind
      )
    expect({
      answer,
      keysMade: vi.mocked(deviceKeyFor).mock.calls.length,
    }).toEqual({ answer: 'network', keysMade: 0 })
  })

  it('the key step for another reader, its kept key held here: the kept key is not handed out', async () => {
    const { live: first } = await load()
    const c1 = convexWith(async () => {
      throw waitingAnswer()
    })
    first.joinLiveServices({ convex: c1.convex as never, signIn: vi.fn() })
    const sentOnce = first
      .liveServices()
      .grantGift({ extractable: false, devicePublicKey: KEY })
    await new Promise((r) => setTimeout(r, 0))
    c1.ready()
    await sentOnce
    const answer = await first
      .liveServices()
      .deviceKey({ reader: 'reader-2' })
      .then(
        (k) => k.publicKey,
        (error: { kind?: string }) => error.kind
      )
    expect(answer).toBe('network')
  })
})

describe('a late ask sends nothing', () => {
  /** This page and another tab of the same browser, which holds the
   * reader's key lock until it is thawed: the grant's setup waits on it. */
  async function lockedElsewhere() {
    const b = browser()
    pages.current = b.open()
    const other = b.open()
    const { readerKeysLock } = await import('@/lib/addMoney/keyReservation')
    return freeze(other, readerKeysLock('CTAB', 'CREADER'))
  }
  const noteOf = async () => {
    const { sentKeyRequests } = await import('@/lib/addMoney/keyRequests')
    return sentKeyRequests('CTAB', 'CREADER', pages.current!.storage).filter(
      (r) => r.hash.startsWith('grant:')
    )
  }

  it('the reader changes while the ask waits for its lock: no request, no send noted, no note of the key', async () => {
    const { live: m } = await load()
    const b = browser()
    pages.current = b.open()
    const other = b.open()
    const { readerKeysLock } = await import('@/lib/addMoney/keyReservation')
    const lock = readerKeysLock('CTAB', 'CREADER')
    const c = convexWith(async () => ({ txHash: 't' }))
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const sent = vi.fn()
    // The other tab holds the lock: the ask's setup waits to open.
    const thawFirst = freeze(other, lock)
    const asked = m
      .liveServices()
      .grantGift({ extractable: false, devicePublicKey: KEY, sent })
    await new Promise((r) => setTimeout(r, 0))
    c.ready()
    await new Promise((r) => setTimeout(r, 50))
    // It lets go and asks again at once: the setup opens, then its send
    // step waits behind the other tab.
    thawFirst()
    const thawSecond = freeze(other, lock)
    await new Promise((r) => setTimeout(r, 50))
    // Another reader signs in on this browser meanwhile.
    await signedInAs('reader-2')
    thawSecond()
    const answer = await asked
    expect({
      answer,
      requests: c.convex.action.mock.calls.length,
      sent: sent.mock.calls.length,
      notes: (await noteOf()).length,
    }).toEqual({ answer: { ok: 'pending' }, requests: 0, sent: 0, notes: 0 })
  })

  it('a run ended by its limit while its ask waited: nothing is sent later, the reader unchanged', async () => {
    const { live: m } = await load()
    const thaw = await lockedElsewhere()
    const c = convexWith(async () => ({ txHash: 't' }))
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const sent = vi.fn()
    const run = new AbortController()
    const asked = m.liveServices().grantGift({
      extractable: false,
      devicePublicKey: KEY,
      sent,
      signal: run.signal,
    })
    await new Promise((r) => setTimeout(r, 0))
    c.ready()
    // Held at the reader's key lock (frozen in the other tab).
    await new Promise((r) => setTimeout(r, 50))
    // The flow's limit ends the run.
    run.abort()
    thaw()
    const answer = await asked
    expect({
      answer,
      requests: c.convex.action.mock.calls.length,
      sent: sent.mock.calls.length,
      notes: (await noteOf()).length,
    }).toEqual({ answer: { ok: 'pending' }, requests: 0, sent: 0, notes: 0 })
  })

  it('the ordinary ask, its lock free and its reader unchanged: sent once', async () => {
    const { live: m } = await load()
    const c = convexWith(async () => ({ txHash: 't' }))
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const sent = vi.fn()
    const run = new AbortController()
    const answer = await m.liveServices().grantGift({
      extractable: false,
      devicePublicKey: KEY,
      sent,
      signal: run.signal,
    })
    expect({
      answer,
      requests: c.convex.action.mock.calls.length,
      sent: sent.mock.calls.length,
    }).toEqual({ answer: { ok: true }, requests: 1, sent: 1 })
  })

  it('a key registration whose wait ended while it read the account: no key written, nothing asked or sent', async () => {
    const { live: m } = await load()
    let release: () => void = () => {}
    const c = convexWith(async () => ({ txHash: 't' }))
    const query = c.convex.query.getMockImplementation()!
    c.convex.query.mockImplementation(async (fn: unknown) => {
      if (getFunctionName(fn as never) === 'balance:session')
        await new Promise<void>((r) => (release = r))
      return query(fn)
    })
    m.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const { deviceKeyFor } = await import('@/lib/addMoney/deviceKey')
    vi.mocked(deviceKeyFor).mockClear()
    const wait = new AbortController()
    const asked = m.liveServices().registerGiftKey({ signal: wait.signal })
    await new Promise((r) => setTimeout(r, 0))
    c.ready()
    await new Promise((r) => setTimeout(r, 0))
    // The press's wait for the key ends.
    wait.abort()
    release()
    const answer = await asked
    expect({
      answer,
      keysMade: vi.mocked(deviceKeyFor).mock.calls.length,
      mutations: c.convex.mutation.mock.calls.length,
      actions: c.convex.action.mock.calls.length,
    }).toEqual({
      answer: { ok: 'pending' },
      keysMade: 0,
      mutations: 0,
      actions: 0,
    })
  })
})

describe('the grant, signed in with the session token', () => {
  it('goes over plain HTTP with the token, never through the page client (no "Leave page?" on a reload)', async () => {
    const { live: m } = await load()
    // The grant's request answered; a read over HTTP gets no answer, and
    // the page's client reads it.
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/api/query')) throw new Error('No query here.')
      return new Response(JSON.stringify({ status: 'success', value: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchImpl)
    try {
      const c = convexWith(async () => ({ txHash: 't' }))
      m.joinLiveServices({
        convex: c.convex as never,
        signIn: vi.fn(),
        token: () => readerToken('reader-1'),
      })
      const answer = await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
      const [url, init] = (
        fetchImpl.mock.calls as unknown as [string, RequestInit][]
      ).find(([u]) => u.endsWith('/api/practice/first'))!
      expect({
        answer,
        pageClient: c.convex.action.mock.calls.length,
        url,
        headers: init.headers,
        redirect: init.redirect,
        credentials: init.credentials,
        body: JSON.parse(init.body as string),
      }).toEqual({
        answer: { ok: true },
        pageClient: 0,
        url: '/api/practice/first',
        // Exactly these: the token in one header, nothing else.
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readerToken('reader-1')}`,
        },
        // Never to another address, and no cookie.
        redirect: 'error',
        credentials: 'omit',
        body: {
          devicePublicKey: KEY,
          extractable: false,
          forAccount: 'reader-1',
        },
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a code the server answers over HTTP reads as through the client: waiting stays pending', async () => {
    const { live: m } = await load()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              status: 'error',
              errorMessage: 'Waiting',
              errorData: { code: 'PRACTICE_PENDING', message: 'Waiting' },
            }),
            { status: 560, headers: { 'Content-Type': 'application/json' } }
          )
      )
    )
    try {
      const c = convexWith(async () => ({ txHash: 't' }))
      m.joinLiveServices({
        convex: c.convex as never,
        signIn: vi.fn(),
        token: () => readerToken('reader-1'),
      })
      const first = m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY })
      await new Promise((r) => setTimeout(r, 0))
      c.ready()
      expect(await first).toEqual({ ok: 'pending' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('with no token of the reader (signed out, or no bridge mounted): nothing is sent, neither over HTTP nor through the page client', async () => {
    const { live: m } = await load()
    const fetchImpl = vi.fn()
    vi.stubGlobal('fetch', fetchImpl)
    try {
      const c = convexWith(async () => ({ txHash: 't' }))
      m.joinLiveServices({
        convex: c.convex as never,
        signIn: vi.fn(),
        token: () => null,
      })
      const sent = vi.fn()
      const answer = await m
        .liveServices()
        .grantGift({ extractable: false, devicePublicKey: KEY, sent })
      expect({
        answer,
        posted: fetchImpl.mock.calls.length,
        pageClient: c.convex.action.mock.calls.length,
        sent: sent.mock.calls.length,
      }).toEqual({
        answer: { ok: 'pending' },
        posted: 0,
        pageClient: 0,
        sent: 0,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
