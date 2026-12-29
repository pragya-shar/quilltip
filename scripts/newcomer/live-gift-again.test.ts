import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readerToken } from './grantHttp'
import { browser, type Page } from '../add-money/stand-ins'

/**
 * The live ask for practice money again with a new key of this phone
 * (`giftAgain`, components/newcomer/live/services.ts): what leaves the
 * browser, with which key, and for whom.
 */

const { TESTNET, NoLocks, pages, keys, flows } = vi.hoisted(() => ({
  TESTNET: 'Test SDF Network ; September 2015',
  NoLocks: class extends Error {},
  pages: { current: null as Page | null },
  keys: {
    /** What the browser's key store gives next, and what it was told to
     * avoid each time. */
    next: [] as (string | Error)[],
    avoided: [] as string[][],
    /** The keys it holds; `broken`: it cannot be read now. */
    held: new Set<string>(),
    broken: false,
  },
  flows: [] as {
    options: { credentialId?: string }
    prepare: ReturnType<typeof vi.fn>
    hasFresh: ReturnType<typeof vi.fn>
    atDevice: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
  }[],
}))

vi.mock('@/lib/passkey/flow', () => ({
  createPasskeyFlow: (_: string, options: { credentialId?: string }) => {
    const flow = {
      options,
      prepare: vi.fn(async () => ({})),
      hasFresh: vi.fn(() => true),
      atDevice: vi.fn(() => false),
      lostPasskey: () => null,
      dispose: vi.fn(),
    }
    flows.push(flow)
    return flow
  },
}))
vi.mock('@/lib/passkey/lostPasskey', () => ({ forgetLostPasskey: vi.fn() }))
vi.mock('@/lib/addMoney/keyReservation', async (original) => ({
  ...(await original<typeof import('@/lib/addMoney/keyReservation')>()),
  browserReservationDeps: () => ({
    locks: () => pages.current!.locks,
    storage: () => pages.current!.storage,
    lockWait: () => new AbortController().signal,
    now: () => Date.now(),
  }),
}))
vi.mock('@/lib/addMoney/deviceKey', () => ({
  NoCrossTabLocksError: NoLocks,
  deviceKeyStore: () => ({
    list: async () => [],
    forget: async () => {},
    getByPublicKey: async (_: unknown, publicKey: string) => {
      if (keys.broken) throw new Error('storage is busy')
      return keys.held.has(publicKey) ? { info: { publicKey } } : null
    },
  }),
  deviceKeyFor: async (_: unknown, __: unknown, avoid: Set<string>) => {
    keys.avoided.push([...avoid].sort())
    const next = keys.next.shift()
    if (next === undefined) throw new Error('No key here.')
    if (typeof next !== 'string') throw next
    keys.held.add(next)
    return { publicKey: next, extractable: false }
  },
}))
vi.mock('@/lib/stellar/v2/tab/config', () => ({
  tabConfig: () => ({ tabContractId: 'CTAB', networkPassphrase: TESTNET }),
}))
vi.mock('@/components/newcomer/keySupport', () => ({
  keySupport: async () => 'yes',
}))

const K1 = 'aa'.repeat(32)
const K2 = 'bb'.repeat(32)
const K3 = 'cc'.repeat(32)

type Sent = { bearer: string | undefined; args: Record<string, unknown> }
let sent: Sent[]
/** The server's answers to the asks, in order. */
let answers: (() => Promise<Response>)[]
let devices: { publicKey: string | null }[]
let bearer: string | null

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
const given =
  (ready = true) =>
  async () =>
    json({ status: 'success', value: { ready } })
const refused = (code: string) => async () =>
  json({ status: 'error', errorMessage: code, errorData: { code } }, 560)
const lost = async () => {
  throw new Error('fetch failed')
}

async function live() {
  vi.resetModules()
  const { paymentsStore } = await import('@/lib/payments/store')
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession('reader-1|s1')
  const m = await import('@/components/newcomer/live/services')
  m.joinLiveServices({
    convex: { url: 'https://example.invalid', query: vi.fn() } as never,
    signIn: vi.fn(),
    token: () => bearer,
  })
  return { store: paymentsStore, services: m.liveServices() }
}

beforeEach(() => {
  pages.current = browser().open()
  sent = []
  answers = []
  devices = []
  bearer = readerToken('reader-1')
  keys.next = [K1, K2, K3]
  keys.avoided = []
  keys.held.clear()
  keys.broken = false
  flows.length = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { path, args } = JSON.parse(init.body as string) as {
      path: string
      args: Record<string, unknown>[]
    }
    if (url.endsWith('/api/query'))
      return json({
        status: 'success',
        value: path.includes('myPasskey')
          ? {
              account: {
                stage: 'ready',
                keyScope: { contractId: 'CREADER', network: TESTNET },
              },
            }
          : { devices },
      })
    expect(path).toBe('practice:grantDaily')
    sent.push({
      bearer: (init.headers as Record<string, string>).Authorization,
      args: args[0]!,
    })
    return answers.shift()!()
  })
})

const ask = (refillFor = 'one') => ({ refillFor, reader: 'reader-1' })
const keysSent = () => sent.map((s) => s.args.devicePublicKey)

describe('what is sent', () => {
  it("the offer, a new key of this browser and the reader's own token, once", async () => {
    const { services } = await live()
    answers = [given()]
    expect(await services.giftAgain!(ask())).toEqual({ ok: true, ready: true })
    expect(sent).toEqual([
      {
        bearer: `Bearer ${readerToken('reader-1')}`,
        args: {
          refillFor: 'one',
          devicePublicKey: K1,
          extractable: false,
          forAccount: 'reader-1',
        },
      },
    ])
  })

  it('never a key the server lists for the account', async () => {
    const { services } = await live()
    devices = [{ publicKey: K3.toUpperCase() }, { publicKey: null }]
    answers = [given(false)]
    expect(await services.giftAgain!(ask())).toEqual({ ok: true, ready: false })
    expect(keys.avoided).toEqual([[K3]])
  })

  it("nothing with no token, with another reader's, or once another reader is signed in here", async () => {
    const { services, store } = await live()
    const none = { ok: false, asked: false }
    bearer = null
    expect(await services.giftAgain!(ask())).toEqual(none)
    bearer = readerToken('reader-2')
    expect(await services.giftAgain!(ask())).toEqual(none)
    bearer = readerToken('reader-1')
    const asked = services.giftAgain!(ask())
    store.setSession('reader-2|s2')
    expect(await asked).toEqual(none)
    expect(sent).toEqual([])
  })
})

describe('after an answer', () => {
  it('that was lost: the same offer goes with the same key, also once the server lists it', async () => {
    const { services } = await live()
    answers = [lost, given()]
    expect(await services.giftAgain!(ask())).toEqual({ ok: false, code: null })
    devices = [{ publicKey: K1 }]
    expect(await services.giftAgain!(ask())).toEqual({ ok: true, ready: true })
    expect(keysSent()).toEqual([K1, K1])
  })

  it('that was lost, its key gone from this browser since: the same offer goes with a new key', async () => {
    const { services } = await live()
    answers = [lost, refused('PRACTICE_REFILL_CHANGED')]
    await services.giftAgain!(ask())
    // A sign-out in another tab took it.
    keys.held.delete(K1)
    expect(await services.giftAgain!(ask())).toEqual({
      ok: false,
      code: 'PRACTICE_REFILL_CHANGED',
    })
    expect(sent.map((s) => s.args.refillFor)).toEqual(['one', 'one'])
    expect(keysSent()).toEqual([K1, K2])
    expect(keys.avoided).toEqual([[], [K1]])
  })

  it('that was lost, its key not readable now: nothing is sent, and the next press sends that key', async () => {
    const { services } = await live()
    answers = [lost, given()]
    await services.giftAgain!(ask())
    keys.broken = true
    expect(await services.giftAgain!(ask())).toEqual({
      ok: false,
      code: 'NO_KEY_NOW',
    })
    expect(sent).toHaveLength(1)
    keys.broken = false
    expect(await services.giftAgain!(ask())).toEqual({ ok: true, ready: true })
    expect(keysSent()).toEqual([K1, K1])
  })

  it('another offer takes a key from the store again', async () => {
    const { services } = await live()
    answers = [lost, given()]
    await services.giftAgain!(ask('one'))
    await services.giftAgain!(ask('two'))
    expect(sent.map((s) => [s.args.refillFor, s.args.devicePublicKey])).toEqual(
      [
        ['one', K1],
        ['two', K2],
      ]
    )
  })

  it("that was lost: another reader's offer of the same name takes a key of its own", async () => {
    const { services, store } = await live()
    answers = [lost, given()]
    await services.giftAgain!(ask())
    store.setSession('reader-2|s2')
    bearer = readerToken('reader-2')
    await services.giftAgain!({ refillFor: 'one', reader: 'reader-2' })
    expect(keysSent()).toEqual([K1, K2])
  })

  it('that this key was used before: the same offer goes once more with a new key, and no third time', async () => {
    const { services } = await live()
    answers = [refused('PRACTICE_KEY_USED'), given()]
    expect(await services.giftAgain!(ask())).toEqual({ ok: true, ready: true })
    expect(sent.map((s) => s.args.refillFor)).toEqual(['one', 'one'])
    expect(keysSent()).toEqual([K1, K2])
    expect(keys.avoided).toEqual([[], [K1]])
    answers = [refused('PRACTICE_KEY_USED'), refused('PRACTICE_KEY_USED')]
    keys.next = [K3, K1]
    expect(await services.giftAgain!(ask('two'))).toEqual({
      ok: false,
      code: 'PRACTICE_KEY_USED',
    })
    expect(sent).toHaveLength(4)
  })

  it('that refused: its code, with no other request', async () => {
    const { services } = await live()
    answers = [refused('SIGN_IN_AGAIN')]
    expect(await services.giftAgain!(ask())).toEqual({
      ok: false,
      code: 'SIGN_IN_AGAIN',
    })
    answers = [async () => json({}, 401)]
    expect(await services.giftAgain!(ask())).toEqual({
      ok: false,
      code: 'NOT_SIGNED_IN',
    })
    expect(sent).toHaveLength(2)
  })
})

describe('with no key to send', () => {
  it('a browser that can keep none says so, and a passing failure does not', async () => {
    const { services } = await live()
    keys.next = [new NoLocks(), new Error('storage is busy')]
    expect(await services.giftAgain!(ask())).toEqual({
      ok: false,
      code: 'TAB_KEY_UNPROTECTED',
    })
    expect(await services.giftAgain!(ask())).toEqual({
      ok: false,
      code: 'NO_KEY_NOW',
    })
    expect(sent).toEqual([])
  })
})

describe("the prompt's challenge", () => {
  const bound = () => flows.filter((f) => f.options.credentialId === 'cred')

  it('says whether a tap opens the prompt now, and is let go when no press is drawn', async () => {
    const { services } = await live()
    expect(await services.readySignIn!('cred')).toBe('here')
    bound()[0]!.hasFresh.mockReturnValue(false)
    expect(await services.readySignIn!('cred')).toBe('refused')
    bound()[0]!.prepare.mockRejectedValue(new Error('offline'))
    expect(await services.readySignIn!('cred')).toBe('no-answer')
    bound()[0]!.prepare.mockRejectedValue(
      Object.assign(new Error('busy'), { data: { code: 'BUSY' } })
    )
    expect(await services.readySignIn!('cred')).toBe('refused')
    expect(bound()).toHaveLength(1)
    // Never another passkey's, and never while its prompt is up.
    services.restSignIn!('other')
    bound()[0]!.atDevice.mockReturnValue(true)
    services.restSignIn!('cred')
    expect(bound()[0]!.dispose).not.toHaveBeenCalled()
    bound()[0]!.atDevice.mockReturnValue(false)
    services.restSignIn!('cred')
    expect(bound()[0]!.dispose).toHaveBeenCalledTimes(1)
    // The next one is made anew.
    expect(await services.readySignIn!('cred')).toBe('here')
    expect(bound()).toHaveLength(2)
  })
})
