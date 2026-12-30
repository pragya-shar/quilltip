// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. The
 * server's price jumps to three times the one this device remembers: before
 * any press the control reads price-paused (a pause that passes, not a
 * final refusal), and the balance's dollar figure stays at the remembered
 * price, never redrawn at a price this device refuses to sign at.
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
import { readPriceMemory, signingBounds } from '../../lib/payments/signBounds'
import { baseUnitsToCents, centsToBaseUnits } from '../../lib/payments/money'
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
  /** When set, the signer's answer for a press; otherwise none comes. */
  answer: null as null | ((entry: OutboxEntry) => Promise<unknown>),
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
      return fake.answer ? fake.answer(entry) : new Promise(() => {})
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
  fake.answer = null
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

describe('a price three times the remembered one', () => {
  it('pauses tips before any press, and keeps the figure at the remembered price', async () => {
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
    await vi.waitFor(() =>
      expect(readPriceMemory('GREADER')?.usd).toBe(TRUE_PRICE)
    )
    // The server's price triples.
    answers.state.current = answers.session(fake.user, TRUE_PRICE * 3)
    await act(async () => root!.render(h(PaymentsEngine)))
    await vi.waitFor(
      () => expect(paymentsStore.get().balance?.pricePausedUntil).toBeTruthy(),
      { timeout: 3000 }
    )
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 3000 }
    )
    // A pause that passes, said before any press; nothing sent.
    expect(paymentsStore.get().tips.control!.unavailable).toBe('price-paused')
    expect(fake.sends).toHaveLength(0)
    // The figure: at the remembered price, not three times it.
    const base = BigInt(3_200_000_000)
    expect(paymentsStore.get().balance?.available?.cents).toBe(
      baseUnitsToCents(base, TRUE_PRICE)
    )
  })
})

const at = (usd: number, ms: number) =>
  window.localStorage.setItem(
    'quilltip-price-memory:GREADER',
    JSON.stringify({ usd, at: ms })
  )
const balance = () => paymentsStore.get().balance!

async function mountAt(
  usd: number,
  edit?: (session: Record<string, unknown>) => void
) {
  vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', TESTNET)
  vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
  fake.sends.length = 0
  const session = answers.session(fake.user, usd) as Record<string, unknown>
  edit?.(session)
  answers.state.current = session
  detach = paymentsStore.attachShell()
  tokenNames(`${fake.user}|session-${fake.user}`)
  paymentsStore.setAuth('signed-in')
  paymentsActions.register('control', { target, meta })
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root!.render(h(PaymentsEngine)))
  await vi.waitFor(
    () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
    { timeout: 3000 }
  )
}

describe('the pause before a press, wherever the signer refuses the price', () => {
  it('an implausible price: paused, and the figure stays at the remembered price', async () => {
    at(TRUE_PRICE, Date.now() - 1000)
    await mountAt(20)
    expect(balance().pricePausedUntil).toBeTruthy()
    expect(paymentsStore.get().tips.control!.unavailable).toBe('price-paused')
    expect(balance().available?.cents).toBe(
      baseUnitsToCents(BigInt(3_200_000_000), TRUE_PRICE)
    )
    expect(fake.sends).toHaveLength(0)
  })

  it('an implausible price with nothing remembered: paused, and no dollar figure at it', async () => {
    await mountAt(20)
    expect(balance().pricePausedUntil).toBeTruthy()
    expect(paymentsStore.get().tips.control!.unavailable).toBe('price-paused')
    expect(balance().available?.converted).not.toBe(true)
    expect(balance().price).toBeNull()
  })

  it('a memory whose day ends during the visit is noted again, and the pause follows it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const start = Date.now()
      at(TRUE_PRICE, start - DAY + 10_000)
      await mountAt(TRUE_PRICE * 3)
      expect(balance().pricePausedUntil).toBe(start + 10_000)
      await act(async () => {
        vi.advanceTimersByTime(11_000)
      })
      // Noted again at the day's end: moved 1.5 times, dated now; three
      // times the old price is still too far, for a new day.
      await vi.waitFor(() =>
        expect(readPriceMemory('GREADER')?.usd).toBeCloseTo(TRUE_PRICE * 1.5)
      )
      await vi.waitFor(() =>
        expect(balance().pricePausedUntil).toBeGreaterThan(start + DAY)
      )
      expect(balance().pricePausedUntil).toBeLessThan(Infinity)
      expect(paymentsStore.get().tips.control!.unavailable).toBe('price-paused')
      expect(fake.sends).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('an implausible price against a memory past its day: paused, and the engine settles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      at(TRUE_PRICE, Date.now() - 2 * DAY)
      const read = window.localStorage.getItem.bind(window.localStorage)
      let reads = 0
      vi.spyOn(window.localStorage, 'getItem').mockImplementation((key) => {
        if (key === 'quilltip-price-memory:GREADER') reads++
        return read(key)
      })
      await mountAt(20)
      expect(balance().pricePausedUntil).toBe(Number.POSITIVE_INFINITY)
      expect(paymentsStore.get().tips.control!.unavailable).toBe('price-paused')
      // The note cannot move the memory; the engine notes again only on a
      // new price or a new mount, never round after round.
      const from = reads
      for (let i = 0; i < 10; i++)
        await act(async () => {
          vi.advanceTimersByTime(100)
        })
      expect(reads - from).toBeLessThanOrEqual(6)
      expect(fake.sends).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

/**
 * The frames of a press whose prepare comes back at a higher price than the
 * press's. The session and the prepare read the same cached price, and
 * Convex gives the session its new price before the prepare's answer. The
 * stand-in signer decides as the real one does (signBounds.ts): it signs
 * only a prepare inside both bounds of the press.
 */
describe('a prepare priced past the floor', () => {
  const signed: string[] = []
  const control = () => paymentsStore.get().tips.control!
  /** The signer's answer once `open` is called, for a prepare at `usd`. */
  function prepareAt(usd: () => number) {
    let open!: () => void
    const gate = new Promise<void>((resolve) => (open = resolve))
    fake.answer = async (entry) => {
      await gate
      const bounds = signingBounds(
        entry,
        { tokenContractId: TOKEN },
        readPriceMemory('GREADER'),
        Date.now()
      )
      const named = centsToBaseUnits(entry.amountCents, usd())
      if ('refused' in bounds)
        return {
          kind: 'stopped',
          reason: 'price_out_of_bounds',
          message: 'The price to sign at failed this browser’s check.',
        }
      if (named < bounds.minAmount)
        return {
          kind: 'stopped',
          reason: 'below_limit',
          message: 'The tip is below the least this press allows.',
        }
      if (named > bounds.maxAmount)
        return {
          kind: 'stopped',
          reason: 'above_limit',
          message: 'The tip is above the allowed amount.',
        }
      signed.push(entry.requestId)
      return new Promise(() => {})
    }
    return () => open()
  }
  /** The server's price moves; the session gets it first. */
  async function serverPrice(usd: number) {
    answers.state.current = answers.session(fake.user, usd)
    await act(async () => root!.render(h(PaymentsEngine)))
  }

  it('at three times the press’s price: refused before signing, and the pause is already on', async () => {
    signed.length = 0
    const remembered = Date.now() - 1000
    at(TRUE_PRICE, remembered)
    await mountAt(TRUE_PRICE)
    let server = TRUE_PRICE
    const answer = prepareAt(() => server)
    await act(async () => control().tip())
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1))
    expect(fake.sends[0]!.priceUsd).toBe(TRUE_PRICE)
    expect(balance().pricePausedUntil).toBeNull()

    server = TRUE_PRICE * 3
    await serverPrice(server)
    // Before the prepare's answer, the engine holds its price and pauses.
    expect(balance().pricePausedUntil).toBe(remembered + DAY)
    await act(async () => answer())
    // The signer's refusal (the price rose) ends the press as the pause
    // met at it: the bar says the pause, and the button stays off.
    await vi.waitFor(() =>
      expect(control().state).toMatchObject({
        phase: 'failed',
        code: 'STOPPED_price_out_of_bounds',
      })
    )
    expect(signed).toHaveLength(0)
    expect(control().unavailable).toBe('price-paused')
    expect(fake.sends).toHaveLength(1)
  })

  it('at 1.2 times the press’s price: refused before signing as a price that rose, no pause, and the next press at the new price is signed', async () => {
    signed.length = 0
    at(TRUE_PRICE, Date.now() - 1000)
    await mountAt(TRUE_PRICE)
    let server = TRUE_PRICE
    const answer = prepareAt(() => server)
    await act(async () => control().tip())
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1))

    server = TRUE_PRICE * 1.2
    await serverPrice(server)
    expect(balance().pricePausedUntil).toBeNull()
    await act(async () => answer())
    // Not the pause: a refusal the next press can pass, with Try again.
    await vi.waitFor(() =>
      expect(control().state).toMatchObject({
        phase: 'failed',
        code: 'STOPPED_below_limit',
      })
    )
    const refused = control().state
    expect(refused.phase === 'failed' && refused.final).toBeFalsy()
    expect(signed).toHaveLength(0)
    // Within 1.5 times the remembered price: no pause, so the next press
    // is made at the new price, inside both of its own bounds.
    expect(control().unavailable).toBeNull()
    await act(async () => control().tip())
    await vi.waitFor(() => expect(fake.sends).toHaveLength(2))
    expect(fake.sends[1]!.priceUsd).toBe(server)
    await vi.waitFor(() => expect(signed).toEqual([fake.sends[1]!.requestId]))
  })
})
