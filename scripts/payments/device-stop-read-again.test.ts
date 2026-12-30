// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. A tip
 * the signer stops because this device's key cannot sign (a `device`
 * stop) makes the engine read the device again, so the control offers
 * set-up instead of a retry. No other stop reads it again. Without a stop
 * it is read each minute while the page is seen.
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
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { TipTarget } from '../../lib/payments/types'
import type { RequestAnswer } from '../../lib/payments/reconcile'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const fake = vi.hoisted(() => ({
  user: 'reader-o1',
  answers: new Map<string, unknown>(),
  checks: [] as string[][],
  sends: [] as string[],
  recent: [] as string[],
  mode: 'hang' as 'hang' | 'lost',
  askedAt: [] as number[],
  /** The signer's stop for every press. */
  stop: 'key_missing',
  /** Device readings made so far. */
  readings: 0,
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const session = (user: string, recent: string[]) => ({
    userId: user,
    sessionId: `session-${user}`,
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: 0.127328, at }],
    ledger: { sequence: 100, closedAt: at },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'open',
    tokens: [
      {
        token: 'xlm',
        contractId: 'C',
        confirmed: '200000000',
        outstanding: '0',
        available: '200000000',
        availableCents: 254,
      },
    ],
    availableCents: 254,
    pendingCents: 0,
    limits: {
      perTipCents: 500,
      dailyCents: 500,
      acceptedDay: new Date().toISOString().slice(0, 10),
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
    recentRequestIds: recent,
    onChain: true,
  })
  const cache = new Map<string, unknown>()
  return {
    of(name: string, user: string, recent: string[]): unknown {
      const key = `${name}:${user}:${recent.join(',')}`
      if (!cache.has(key))
        cache.set(
          key,
          name === 'balance:session'
            ? session(user, recent)
            : name === 'balance:acceptedRequests'
              ? []
              : name === 'balance:tipContext'
                ? { tippable: true, reason: null, ownArticle: false }
                : undefined
        )
      return cache.get(key)
    },
    page: {
      results: [] as unknown[],
      status: 'Exhausted',
      loadMore: () => {},
    },
    auth: { isAuthenticated: true, isLoading: false },
  }
})

vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => answers.auth,
    useQuery: (fn: unknown, args: unknown) =>
      args === 'skip'
        ? undefined
        : answers.of(getFunctionName(fn as never), fake.user, fake.recent),
    usePaginatedQuery: () => answers.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name !== 'tabs:checkTipRequests')
        return async () => {
          throw new Error('the stand-in signer never calls the server')
        }
      return async ({
        requestIds,
        prepareIds = [],
      }: {
        requestIds: string[]
        prepareIds?: string[]
      }) => {
        fake.checks.push([
          ...requestIds,
          ...prepareIds.map((p) => `prepare:${p}`),
        ])
        fake.askedAt.push(Date.now())
        return [...requestIds, ...prepareIds.map((p) => `prepare:${p}`)].map(
          (requestId): RequestAnswer =>
            (fake.answers.get(requestId) as RequestAnswer | undefined) ?? {
              requestId,
              state: 'none',
            }
        )
      }
    },
  })
)

vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => {
      fake.readings++
      return { state: 'ready', keyId: 1, view: 'ready' }
    },
    retireAfterBind: async () => [],
    // Nothing is signed: the signer stops before the prepare's answer is
    // signed, for the reason the test names.
    send: async (entry: { requestId: string }) => {
      fake.sends.push(entry.requestId)
      return { kind: 'stopped', reason: fake.stop }
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const LINE: TipTarget = {
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text: 'Line A', startOffset: 4, endOffset: 10 },
}
let root: Root | null = null
let detach: (() => void) | null = null
let users = 0

/** Every test starts at the same time: a clock moved a day ahead by one
 * test never carries into the next. */
const START = Date.now()
function start() {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: START })
  fake.user = `reader-o${++users}`
  fake.answers = new Map()
  fake.checks = []
  fake.sends = []
  fake.recent = []
  fake.mode = 'hang'
  fake.askedAt = []
  fake.readings = 0
  detach = paymentsStore.attachShell()
  tokenNames(`${fake.user}|session-${fake.user}`)
  paymentsStore.setAuth('signed-in')
}
async function mountEngine() {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root!.render(h(PaymentsEngine)))
}
async function tick(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms)
    await Promise.resolve()
    await Promise.resolve()
  })
}
const control = () => paymentsStore.get().tips.control!

afterEach(async () => {
  answers.page.results = []
  forgetEngineMemory()
  freshWebLocks()
  vi.useRealTimers()
  vi.restoreAllMocks()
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
})

const show = () => control().state as { phase: string; final?: string }

async function pressAndStop(stop: string) {
  start()
  fake.stop = stop
  paymentsActions.register('control', { target: LINE, meta })
  await mountEngine()
  await vi.waitFor(() => expect(control()?.ready).toBe(true), {
    timeout: 3000,
  })
  await tick(1_000)
  const before = fake.readings
  await act(async () => control().tip())
  await vi.waitFor(() => expect(show().phase).toBe('failed'), {
    timeout: 3000,
  })
  await tick(1_000)
  return fake.readings - before
}

describe('the device after a stop', () => {
  for (const stop of ['key_missing', 'key_unusable', 'ledger_mismatch'])
    it(`is read again after a ${stop} stop`, async () => {
      expect(await pressAndStop(stop)).toBeGreaterThan(0)
    }, 60000)

  for (const stop of ['pair_full', 'above_limit', 'wrong_writer'])
    it(`is not read again after a ${stop} stop`, async () => {
      expect(await pressAndStop(stop)).toBe(0)
    }, 60000)
})

describe('the device while nothing changes', () => {
  // The server's ledger moves about every ten minutes on an open page.
  // Storage a browser refused once must not wait for that.
  it('is read again once a minute, with the same answer from the server', async () => {
    start()
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(() => expect(control()?.ready).toBe(true), {
      timeout: 3000,
    })
    const before = fake.readings
    for (let i = 0; i < 6; i++) await tick(30_000)
    expect(fake.readings - before).toBe(3)
  }, 60000)

  it('is not read while the page is hidden, and once when it is seen again', async () => {
    start()
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(() => expect(control()?.ready).toBe(true), {
      timeout: 3000,
    })
    const seen = vi.spyOn(document, 'visibilityState', 'get')
    const turn = (to: DocumentVisibilityState) =>
      act(async () => {
        seen.mockReturnValue(to)
        document.dispatchEvent(new Event('visibilitychange'))
      })
    await turn('hidden')
    const before = fake.readings
    for (let i = 0; i < 6; i++) await tick(30_000)
    expect(fake.readings - before).toBe(0)
    await turn('visible')
    await tick(1_000)
    expect(fake.readings - before).toBe(1)
    await tick(60_000)
    expect(fake.readings - before).toBe(2)
    seen.mockRestore()
  }, 60000)
})
