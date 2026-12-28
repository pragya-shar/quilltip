// @vitest-environment happy-dom
/**
 * A page left open reads this device again each minute by its own clock,
 * with the same answer from the server: storage that failed once answers
 * again, a sent key that never came back stops reading as on its way, and
 * an older key whose stop failed is stopped at the next read. The last
 * state stands until the new one is read. A hidden page reads nothing by
 * that clock, and once when it is seen again.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { getFunctionName } from 'convex/server'
import type { ConvexReactClient } from 'convex/react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The wallet kit reaches the browser's wallets; the test stands in for it.
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))
const answers = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/lib/convex/useSteadyQuery', () => ({
  useSteadyQuery: (query: Parameters<typeof getFunctionName>[0]) =>
    answers.get(getFunctionName(query)),
}))

import { createLiveServices, type LiveDeps } from '@/lib/addMoney/live/services'
import {
  CONFIRM_GRACE_MS,
  noteSentKey,
  sentKeyRequests,
} from '@/lib/addMoney/keyRequests'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { browser } from './stand-ins'

const NOW = Date.UTC(2026, 11, 28, 8, 0)
const MINUTE = 60_000
const TAB = StrKey.encodeContract(Buffer.alloc(32, 7))
const READER = Keypair.random().publicKey()
const SCOPE = { tabContractId: TAB, readerAddress: READER }

let root: Root
let host: HTMLElement
let store: ReturnType<typeof createSessionKeyStore>
let stop: ReturnType<typeof vi.fn>
/** Every device state the page drew, in order, repeats left out. */
let drawn: string[]

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(NOW)
  window.localStorage.clear()
  store = createSessionKeyStore({ indexedDB: new IDBFactory() })
  stop = vi.fn(async () => ({}))
  drawn = []
  answers.set('sponsorStore:passkeyTipAvailable', false)
  answers.set('balance:session', {
    userId: 'reader',
    status: 'open',
    tokens: [],
    prices: [],
    priceMaxAgeMs: 600_000,
    settlement: { enabled: true },
    wallet: { address: READER },
    ledger: { sequence: 1_000, closedAt: NOW },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  answers.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const listed = (...keys: { keyId: number; publicKey: string }[]) =>
  answers.set('tabs:getMyTab', {
    keys: keys.map((key) => ({
      ...key,
      validUntilLedger: 1_000_000,
      revoked: false,
      spendLimit: '0',
      acceptedTotal: '0',
    })),
  })

/** One turn of the real clock, with what the page draws in it. */
const turn = () =>
  act(async () => void (await new Promise((run) => setTimeout(run, 0))))
/** Until `is` holds, however slow the machine; the check itself follows. */
const until = async (is: () => boolean) => {
  for (let i = 0; i < 1_000 && !is(); i++) await turn()
}
/** Time for a read that should change nothing. */
const quiet = async () => {
  for (let i = 0; i < 40; i++) await turn()
}
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
const now = () => drawn.at(-1)
/** The page goes behind another tab, or comes back. */
const show = (seen: boolean) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(
    seen ? 'visible' : 'hidden'
  )
  return act(
    async () => void document.dispatchEvent(new Event('visibilitychange'))
  )
}
/** The requests of this reader's that are not over. */
const notes = () => sentKeyRequests(TAB, READER, window.localStorage).length

async function open() {
  const locks = browser().open().locks
  const services = createLiveServices(
    { mutation: stop } as unknown as ConvexReactClient,
    {
      config: () => ({ tabContractId: TAB }),
      keys: () => store,
      storage: () => window.localStorage,
      locks: () => locks,
      now: () => Date.now(),
    } as unknown as LiveDeps
  )
  function Page() {
    const said = String(services.useReading()?.device)
    if (drawn.at(-1) !== said) drawn.push(said)
    return null
  }
  act(() => root.render(createElement(Page)))
  await until(() => now() !== 'null')
}

describe('a page left open, with no new answer from the server', () => {
  it('finds storage that failed once at the next minute', async () => {
    const key = await store.generate(SCOPE)
    listed({ keyId: 4, publicKey: key.info.publicKey })
    vi.spyOn(store, 'bindKeyIds').mockRejectedValueOnce(new Error('refused'))
    await open()
    expect(drawn).toEqual(['null', 'storage-unavailable'])
    await pass(MINUTE - 1)
    await quiet()
    expect(drawn).toEqual(['null', 'storage-unavailable'])
    await pass(1)
    await until(() => now() !== 'storage-unavailable')
    // Straight to the state read: nothing unknown is drawn between.
    expect(drawn).toEqual(['null', 'storage-unavailable', 'ready'])
  })

  it('stops reading a sent key as on its way within a minute of its time', async () => {
    const key = await store.generate(SCOPE)
    listed()
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: key.info.publicKey,
        hash: 'aa',
        maxTime: NOW / 1000 - (CONFIRM_GRACE_MS - 90_000) / 1000,
      },
      window.localStorage
    )
    await open()
    expect(now()).toBe('pending')
    await pass(MINUTE)
    await quiet()
    expect(now()).toBe('pending')
    await pass(MINUTE)
    await until(() => now() !== 'pending')
    expect(drawn).toEqual(['null', 'pending', 'none'])
  })

  it('tries the stop of an older key again at the next minute, and no more once it is done', async () => {
    const old = await store.generate(SCOPE)
    const fresh = await store.generate(SCOPE)
    listed(
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey }
    )
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'aa',
        maxTime: NOW / 1000 + 300,
      },
      window.localStorage
    )
    stop.mockRejectedValueOnce(new Error('Connection lost'))
    await open()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(notes()).toBe(1)
    await pass(MINUTE)
    await until(() => notes() === 0)
    expect(stop).toHaveBeenCalledTimes(2)
    expect(notes()).toBe(0)
    for (let i = 0; i < 3; i++) {
      await pass(MINUTE)
      await quiet()
    }
    expect(stop).toHaveBeenCalledTimes(2)
    expect(drawn).toEqual(['null', 'ready'])
  })

  it('reads nothing while it is hidden, once when it is seen again, and then each minute', async () => {
    const key = await store.generate(SCOPE)
    listed({ keyId: 4, publicKey: key.info.publicKey })
    // Each read of the device binds the server's ids first.
    const reads = vi.spyOn(store, 'bindKeyIds')
    await open()
    expect(reads).toHaveBeenCalledTimes(1)
    await pass(MINUTE / 2)
    await show(false)
    for (let i = 0; i < 5; i++) {
      await pass(MINUTE)
      await quiet()
    }
    expect(reads).toHaveBeenCalledTimes(1)
    await show(true)
    await quiet()
    expect(reads).toHaveBeenCalledTimes(2)
    // A second word that it is seen changes nothing.
    await show(true)
    await quiet()
    expect(reads).toHaveBeenCalledTimes(2)
    await pass(MINUTE - 1)
    await quiet()
    expect(reads).toHaveBeenCalledTimes(2)
    await pass(1)
    await quiet()
    expect(reads).toHaveBeenCalledTimes(3)
    expect(drawn).toEqual(['null', 'ready'])
  })

  it('opened behind another tab, waits to be seen', async () => {
    const key = await store.generate(SCOPE)
    listed({ keyId: 4, publicKey: key.info.publicKey })
    const reads = vi.spyOn(store, 'bindKeyIds')
    await show(false)
    await open()
    await pass(3 * MINUTE)
    await quiet()
    expect(reads).toHaveBeenCalledTimes(1)
    await show(true)
    await quiet()
    expect(reads).toHaveBeenCalledTimes(2)
  })
})
