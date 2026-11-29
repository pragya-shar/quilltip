// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer: how it
 * asks the server about tips it does not know yet (in groups the server
 * takes whole), reads a device again that it could not read, keeps the job
 * reports of a remount, and ages a tip it never saw from its first question.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PaymentsEngine,
  engineMemoryForTest,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import type { RequestAnswer } from '../../lib/payments/reconcile'
import { paymentsStore } from '../../lib/payments/store'
import type { TipTarget } from '../../lib/payments/types'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { tokenNames } from './sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const fake = vi.hoisted(() => ({
  user: 'reader-k1',
  /** Each question: its request ids and prepared rows together. */
  questions: [] as string[][],
  answers: new Map<string, unknown>(),
  /** The device readings the signer gives, in order; the last repeats. */
  readings: [] as { state: string; keyId: number | null; view: string }[],
  reads: 0,
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const cache = new Map<string, unknown>()
  const session = (user: string) => ({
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
    recentRequestIds: [],
    onChain: true,
  })
  return {
    of(name: string, user: string): unknown {
      const key = name === 'balance:session' ? `${name}:${user}` : name
      if (!cache.has(key))
        cache.set(
          key,
          name === 'balance:session'
            ? session(user)
            : name === 'balance:acceptedRequests'
              ? []
              : name === 'balance:tipContext'
                ? { tippable: true, reason: null, ownArticle: false }
                : undefined
        )
      return cache.get(key)
    },
    page: { results: [], status: 'Exhausted', loadMore: () => {} },
    auth: { isAuthenticated: true, isLoading: false },
  }
})

vi.mock('convex/react', () => ({
  useConvexAuth: () => answers.auth,
  useQuery: (fn: unknown, args: unknown) =>
    args === 'skip'
      ? undefined
      : answers.of(getFunctionName(fn as never), fake.user),
  usePaginatedQuery: () => answers.page,
  useMutation: (fn: unknown) => {
    if (getFunctionName(fn as never) !== 'tabs:checkTipRequests')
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
      const keys = [...requestIds, ...prepareIds.map((p) => `prepare:${p}`)]
      fake.questions.push(keys)
      return keys.map(
        (key): RequestAnswer =>
          (fake.answers.get(key) as RequestAnswer | undefined) ?? {
            requestId: key,
            state: 'open',
          }
      )
    }
  },
}))

vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => {
      const r =
        fake.readings[Math.min(fake.reads, fake.readings.length - 1)] ??
        ({ state: 'ready', keyId: 1, view: 'ready' } as const)
      fake.reads++
      return r
    },
    retireAfterBind: async () => [],
    send: () => new Promise(() => {}),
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

function start() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fake.user = `reader-k${++users}`
  fake.questions = []
  fake.answers = new Map()
  fake.readings = []
  fake.reads = 0
  detach = paymentsStore.attachShell()
  tokenNames(`${fake.user}|session-${fake.user}`)
  paymentsStore.setAuth('signed-in')
}
const pair = () => `${fake.user}|session-${fake.user}`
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
const signed = (requestId: string): OutboxEntry => ({
  requestId,
  userId: fake.user,
  articleId: ARTICLE,
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: Date.now() - 30_000,
  meta,
  pressedFor: pair(),
  submit: {
    prepareId: `prep-${requestId}`,
    receipt: {
      amount: '1',
      articleId: 'A',
      clientRef: `ref-${requestId}`,
      contentHash: 'H',
      cumulativeAfter: '1',
      highlightId: null,
      seq: 1,
    },
    signature: 's',
  },
})

afterEach(async () => {
  forgetEngineMemory()
  freshWebLocks()
  vi.useRealTimers()
  await act(async () => root?.unmount())
  root = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsStore.unregister(id)
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
  paymentsStore.setSession(null)
  detach?.()
  detach = null
  document.body.innerHTML = ''
})

describe('the engine asks about tips not known yet', () => {
  it('in groups the server takes whole: at most fifty keys a question', async () => {
    start()
    const outbox = createOutbox()
    for (let i = 0; i < 30; i++) outbox.put(signed(`many-${i}`), true)
    await mountEngine()
    await vi.waitFor(() => expect(fake.questions.length).toBeGreaterThan(1), {
      timeout: 3000,
    })
    // 30 tips, each by its request id and its prepared row: 60 keys.
    const first = fake.questions.slice(0, 2)
    expect(first.every((q) => q.length <= 50)).toBe(true)
    expect(new Set(first.flat()).size).toBe(60)
  })
})

describe('a device the engine could not read', () => {
  it('is read again after a while, and tipping comes back', async () => {
    start()
    fake.readings = [
      { state: 'checking', keyId: null, view: 'unchecked' },
      { state: 'ready', keyId: 1, view: 'ready' },
    ]
    paymentsStore.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.device).toBe('checking')
    )
    await tick(6_000)
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 3000 }
    )
    expect(fake.reads).toBeGreaterThan(1)
  })
})

describe('what a remount keeps', () => {
  it('a render with no reader yet never wipes the job reports kept for the reader', async () => {
    start()
    // An earlier mount: this reader's control sends request r-kept, and its
    // job reported it accepted before the engine went away.
    const memory = engineMemoryForTest()
    const key = `${fake.user}|GREADER`
    memory.jobs = { key, jobs: { 'r-kept': { status: 'sent' } } }
    memory.tips = {
      pair: pair(),
      all: {
        control: {
          phase: {
            phase: 'sending',
            requestId: 'r-kept',
            amount: { cents: 100, display: '$1.00', short: '$1' },
          },
          chosen: null,
        },
      },
    }
    paymentsStore.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.state.phase).toBe('sent'),
      { timeout: 3000 }
    )
  })
})

describe('a tip this page never saw', () => {
  it('counts its age from the first question, and ends only after the window', async () => {
    start()
    const memory = engineMemoryForTest()
    memory.tips = {
      pair: pair(),
      all: {
        control: {
          phase: {
            phase: 'checking',
            requestId: 'never-seen',
            amount: { cents: 100, display: '$1.00', short: '$1' },
          },
          chosen: null,
        },
      },
    }
    fake.answers.set('never-seen', { requestId: 'never-seen', state: 'none' })
    paymentsStore.register('control', { target: LINE, meta })
    await mountEngine()
    await tick(2_000)
    expect(fake.questions.flat()).toContain('never-seen')
    // Five minutes after the first question: still not known.
    for (let i = 0; i < 10; i++) await tick(30_000)
    expect(paymentsStore.get().tips.control?.state.phase).toBe('checking')
    // Past the server's window and its margin: a confirmed refusal.
    for (let i = 0; i < 4; i++) await tick(30_000)
    expect(paymentsStore.get().tips.control?.state).toMatchObject({
      phase: 'failed',
      code: 'EXPIRED_CONFIRMED',
    })
  }, 30000)
})
