// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. A server
 * that sends many session answers, each 1.5× below the last, cannot walk this
 * browser's price memory: it holds its value for a day. The press is then
 * refused before anything is sent, and the balance says tips are paused on
 * this device until the memory's day ends.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import type { OutboxEntry } from '../../lib/payments/outbox'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { TipController, TipTarget } from '../../lib/payments/types'
import { PRICE_MIN_USD, readPriceMemory } from '../../lib/payments/signBounds'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const TESTNET = 'Test SDF Network ; September 2015'
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const TRUE_PRICE = 0.127328
const WRITER = 'GAJ3FMWXZYAD2CVD5MQSQNDRR6DQS3VBYXTCNKSLJVBX6NFE2KYAZMRH'

const fake = vi.hoisted(() => ({
  user: 'walk-reader',
  sends: [] as OutboxEntry[],
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const session = (user: string, usd: number) => ({
    userId: user,
    sessionId: `session-${user}`,
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd, at }],
    ledger: { sequence: 100, closedAt: at },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'open',
    tokens: [
      {
        token: 'xlm',
        contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
        confirmed: '3200000000',
        outstanding: '0',
        available: '3200000000',
        availableCents: 4000,
      },
    ],
    availableCents: 4000,
    pendingCents: 0,
    limits: {
      perTipCents: 500,
      dailyCents: 5000,
      acceptedDay: '2026-11-30',
      acceptedTodayCents: 0,
      minTipCents: 10,
      quickTipMaxCents: 500,
      defaultTipCents: 100,
    },
    devices: [
      {
        keyId: 1,
        publicKey: 'PUBLIC',
        validUntilLedger: 1_000_000,
        revoked: false,
      },
    ],
    comparesTips: true,
    recentRequestIds: [],
    onChain: true,
  })
  const state = { usd: 0.127328, current: null as unknown }
  // Stable answers, as Convex gives: the same object until the data changes.
  const accepted: string[] = []
  const context = { tippable: true, reason: null, ownArticle: false }
  return {
    state,
    session,
    of(name: string, user: string): unknown {
      if (name === 'balance:session') {
        if (!state.current) state.current = session(user, state.usd)
        return state.current
      }
      if (name === 'balance:acceptedRequests') return accepted
      if (name === 'balance:tipContext') return context
      return undefined
    },
    page: { results: [], status: 'Exhausted', loadMore: () => {} },
    auth: { isAuthenticated: true, isLoading: false },
  }
})

vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => answers.auth,
    useQuery: (fn: unknown, args: unknown) =>
      args === 'skip'
        ? undefined
        : answers.of(getFunctionName(fn as never), fake.user),
    usePaginatedQuery: () => answers.page,
    useMutation: () => async () => {
      throw new Error('unused')
    },
  })
)

vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    send: (entry: OutboxEntry) => {
      fake.sends.push(entry)
      return new Promise(() => {})
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const target: TipTarget = {
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text: 'Line A', startOffset: 0, endOffset: 6 },
}
const meta = {
  articleTitle: 'An article',
  writerName: 'A writer',
  href: null,
  payTo: WRITER,
}
// The `answers.page` object is shared and stable; `meta` and `target` are
// module constants, so no render makes a new registration.

let root: Root | null = null
let detach: (() => void) | null = null

afterEach(async () => {
  forgetEngineMemory()
  freshWebLocks()
  await act(async () => root?.unmount())
  root = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
  paymentsStore.setSession(null)
  detach?.()
  detach = null
  document.body.innerHTML = ''
  vi.unstubAllEnvs()
})

const DAY = 24 * 60 * 60 * 1000

describe('the price memory, as the engine loads prices', () => {
  it('holds through seven falling answers; a press then sends nothing, and the balance says tips are paused', async () => {
    vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', TESTNET)
    vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
    fake.sends.length = 0
    detach = paymentsStore.attachShell()
    tokenNames(`${fake.user}|session-${fake.user}`)
    paymentsStore.setAuth('signed-in')
    paymentsActions.register('control', { target, meta })
    const el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    await act(async () => root!.render(h(PaymentsEngine)))
    // Keyed by the reader's address, as the signer reads it.
    await vi.waitFor(() =>
      expect(readPriceMemory('GREADER')?.usd).toBe(TRUE_PRICE)
    )
    const first = readPriceMemory('GREADER')!
    let usd = TRUE_PRICE
    for (let k = 1; k <= 7; k++) {
      usd = Math.max(PRICE_MIN_USD, usd / 1.5)
      answers.state.current = answers.session(fake.user, usd)
      await act(async () => root!.render(h(PaymentsEngine)))
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20))
      })
    }
    expect(readPriceMemory('GREADER')).toEqual(first)
    await vi.waitFor(
      () =>
        expect(paymentsStore.get().balance?.pricePausedUntil).toBe(
          first.at + DAY
        ),
      { timeout: 3000 }
    )
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 3000 }
    )
    const tip: TipController = paymentsStore.get().tips.control!
    expect(tip.unavailable).toBe('price-paused')
    await act(async () => void tip.tip())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(fake.sends).toHaveLength(0)
  })
})
