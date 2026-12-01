import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { browser, type Page } from '../add-money/stand-ins'

/**
 * The first tip's grant against the real key setup (lib/addMoney): the
 * page's signer binds the granted key while the grant's answer is still
 * "waiting", and that ends the grant's setup. The next ask still reaches
 * the server, which answers the same grant: a landed grant is never
 * called "not sent".
 */

const { TESTNET, pages } = vi.hoisted(() => ({
  TESTNET: 'Test SDF Network ; September 2015',
  pages: { current: null as Page | null },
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
    list: async () => [],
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

function convexWith(grantFirst: () => Promise<unknown>) {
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
      return myPasskey()
    }),
    action: vi.fn(async () => grantFirst()),
    mutation: vi.fn(async () => ({})),
    watchQuery: vi.fn(() => ({
      onUpdate(cb: () => void) {
        watchers.add(cb)
        return () => watchers.delete(cb)
      },
      localQueryResult: () => myPasskey(),
    })),
  }
  return {
    convex,
    ready() {
      stage = 'ready'
      watchers.forEach((w) => w())
    },
  }
}

async function load() {
  vi.resetModules()
  return {
    live: await import('@/components/newcomer/live/services'),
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
    const first = live.grantGift({ devicePublicKey: KEY })
    await new Promise((r) => setTimeout(r, 0))
    c.ready()
    expect(await first).toEqual({ ok: 'pending' })
    // The grant landed: the page's signer sees the key listed and binds
    // it, which ends this page's setup for it.
    keys.scopeKeysBound('CTAB', 'CREADER', new Set([KEY]))
    expect(await live.grantGift({ devicePublicKey: KEY })).toEqual({ ok: true })
    expect(c.convex.action).toHaveBeenCalledTimes(2)
  })

  it('a page opened again after the send asks for the same grant', async () => {
    const { live: before } = await load()
    const c = convexWith(async () => {
      throw waiting()
    })
    before.joinLiveServices({ convex: c.convex as never, signIn: vi.fn() })
    const first = before.liveServices().grantGift({ devicePublicKey: KEY })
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
      await after.liveServices().grantGift({ devicePublicKey: KEY })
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
    await live.grantGift({ devicePublicKey: KEY }).catch(() => {})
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
})
