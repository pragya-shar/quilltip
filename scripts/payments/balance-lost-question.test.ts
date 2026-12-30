// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. A tip
 * is not known here: its submit went and no answer came. The first
 * question about it is lost on the way (the call never settles). Another
 * view then sends the same voucher and it is accepted: the server lists it,
 * and answers for it. This view must show Sent within seconds, never
 * Checking for a tip the server lists as accepted.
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
  /** Vouchers this view saved (each one a new signature). */
  saves: 0,
  recent: [] as string[],
  mode: 'hang' as 'hang' | 'lost',
  askedAt: [] as number[],
  /** Questions lost on the way: each never settles. */
  lose: 0,
  /** While set, each question waits until its answer is let go. */
  hold: false,
  held: [] as (() => void)[],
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
        if (fake.lose > 0) {
          fake.lose--
          return new Promise(() => {})
        }
        const answer = () =>
          [...requestIds, ...prepareIds.map((p) => `prepare:${p}`)].map(
            (requestId): RequestAnswer =>
              (fake.answers.get(requestId) as RequestAnswer | undefined) ?? {
                requestId,
                state: 'none',
              }
          )
        if (fake.hold)
          return new Promise((resolve) =>
            fake.held.push(() => resolve(answer()))
          )
        return answer()
      }
    },
  })
)

vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    // This tab never gets to run the tip: the other tab holds its lock.
    send: async (
      entry: { requestId: string; submit?: unknown },
      _k: number,
      deps: { saveSubmit(id: string, s: unknown): boolean }
    ) => {
      fake.sends.push(entry.requestId)
      if (fake.mode !== 'lost') return new Promise(() => {})
      if (!entry.submit) {
        fake.saves++
        deps.saveSubmit(entry.requestId, {
          prepareId: `prep-${entry.requestId}`,
          receipt: {
            amount: '7853700',
            articleId: 'A',
            clientRef: 'c',
            contentHash: 'H',
            cumulativeAfter: '7853700',
            highlightId: null,
            seq: 1,
          },
          signature: 'sig-1',
        })
      }
      return { kind: 'unconfirmed' }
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
  fake.saves = 0
  fake.recent = []
  fake.mode = 'hang'
  fake.askedAt = []
  fake.lose = 0
  fake.hold = false
  fake.held = []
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

const accepted = (requestId: string) => ({
  requestId,
  state: 'accepted',
  receipt: {
    receiptId: `receipt-${requestId}`,
    articleId: ARTICLE,
    amountCents: 100,
    passage: { startOffset: 4, endOffset: 10 },
    writerName: 'A writer',
    articleTitle: 'An article',
  },
})

const show = () => control().state as { phase: string; code?: string }

async function pressAndLoseTheAnswer(lose = 1) {
  start()
  fake.mode = 'lost'
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(
    'pressed-1' as `${string}-${string}-${string}-${string}-${string}`
  )
  // The first question about the tip is lost on the way.
  fake.lose = lose
  paymentsActions.register('control', { target: LINE, meta })
  await mountEngine()
  await vi.waitFor(() => expect(control()?.ready).toBe(true), {
    timeout: 3000,
  })
  await act(async () => control().tip())
  await vi.waitFor(() => expect(show().phase).toBe('checking'), {
    timeout: 3000,
  })
  await vi.waitFor(() => expect(fake.checks.length).toBeGreaterThan(0), {
    timeout: 3000,
  })
}

/** Another view sends the same voucher and it is accepted: the server
 * lists it, and answers for its id and its prepared row. */
function acceptedElsewhere() {
  fake.answers.set('none-pressed-1', accepted('none-pressed-1'))
  fake.answers.set('prepare:prep-pressed-1', accepted('prepare:prep-pressed-1'))
  fake.recent = ['none-pressed-1']
}

function setShown(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

const storedIds = () =>
  (
    JSON.parse(
      window.localStorage.getItem('quilltip-balance-tips') ?? '[]'
    ) as { requestId: string }[]
  ).map((e) => e.requestId)

describe('a view whose question about its tip was lost', () => {
  it('shows Sent within seconds once the send of another view is accepted', async () => {
    await pressAndLoseTheAnswer()
    await tick(20_000)
    acceptedElsewhere()
    // A new session answer arrives (the listing changed).
    await act(async () => root!.render(h(PaymentsEngine)))
    for (let i = 0; i < 10; i++) await tick(1_000)
    expect(show().phase).toBe('sent')
  }, 60000)

  it('with no question lost, shows Sent the same way', async () => {
    await pressAndLoseTheAnswer(0)
    await tick(20_000)
    acceptedElsewhere()
    await act(async () => root!.render(h(PaymentsEngine)))
    for (let i = 0; i < 10; i++) await tick(1_000)
    expect(show().phase).toBe('sent')
  }, 60000)

  it('learns it within seconds even while the lost question is still inside its time limit', async () => {
    await pressAndLoseTheAnswer()
    await tick(3_000)
    acceptedElsewhere()
    await act(async () => root!.render(h(PaymentsEngine)))
    for (let i = 0; i < 3; i++) await tick(1_000)
    expect(show().phase).toBe('sent')
  }, 60000)

  it('asks again after the time limit of the lost question, with no new listing', async () => {
    await pressAndLoseTheAnswer()
    // The server answers for the id, and its listing does not change.
    fake.answers.set('none-pressed-1', accepted('none-pressed-1'))
    fake.answers.set(
      'prepare:prep-pressed-1',
      accepted('prepare:prep-pressed-1')
    )
    for (let i = 0; i < 40; i++) await tick(1_000)
    expect(show().phase).toBe('sent')
  }, 60000)

  for (const order of ['newer first', 'older first'] as const) {
    it(`two questions out at once, answered ${order}: one Sent, one removal`, async () => {
      await pressAndLoseTheAnswer(0)
      // Every question now waits; the press's first answers came already.
      await tick(1_000)
      fake.hold = true
      fake.held = []
      await tick(10_000)
      expect(fake.held.length).toBe(1)
      acceptedElsewhere()
      // The new listing asks at once, while the older question is out.
      await act(async () => root!.render(h(PaymentsEngine)))
      await tick(100)
      expect(fake.held.length).toBe(2)
      const [older, newer] = fake.held
      // Count each Sent the control shows, and each removal of the entry.
      let sents = 0
      let last = show().phase
      const off = paymentsStore.subscribe(() => {
        const now = show().phase
        if (now === 'sent' && last !== 'sent') sents++
        last = now
      })
      const outboxIds = () =>
        (
          JSON.parse(
            window.localStorage.getItem('quilltip-balance-tips') ?? '[]'
          ) as { requestId: string }[]
        ).map((e) => e.requestId)
      let removals = 0
      let had = outboxIds().includes('none-pressed-1')
      const write = window.localStorage.setItem.bind(window.localStorage)
      vi.spyOn(window.localStorage, 'setItem').mockImplementation(
        (key: string, value: string) => {
          write(key, value)
          if (key !== 'quilltip-balance-tips') return
          const has = outboxIds().includes('none-pressed-1')
          if (had && !has) removals++
          had = has
        }
      )
      expect(had).toBe(true)
      for (const answer of order === 'newer first'
        ? [newer!, older!]
        : [older!, newer!]) {
        await act(async () => answer())
        await tick(1_000)
      }
      fake.hold = false
      for (let i = 0; i < 40; i++) await tick(1_000)
      off()
      expect(show().phase).toBe('sent')
      expect(sents).toBe(1)
      expect(removals).toBe(1)
      expect(outboxIds()).not.toContain('none-pressed-1')
    }, 60000)
  }

  it('a given-up question is asked again by the timer, never in a tight loop', async () => {
    await pressAndLoseTheAnswer(1_000)
    const from = fake.askedAt.length
    for (let i = 0; i < 300; i++) await tick(1_000)
    const asked = fake.askedAt.slice(from)
    // Five minutes with every question lost: asked again, at least 10 s
    // apart.
    expect(asked.length).toBeGreaterThan(2)
    for (let i = 1; i < asked.length; i++)
      expect(asked[i]! - asked[i - 1]!).toBeGreaterThanOrEqual(10_000)
  }, 60000)

  it('a page shown again asks at once, while the lost question is still out', async () => {
    await pressAndLoseTheAnswer()
    // The server answers for the id; its listing does not change.
    fake.answers.set('none-pressed-1', accepted('none-pressed-1'))
    fake.answers.set(
      'prepare:prep-pressed-1',
      accepted('prepare:prep-pressed-1')
    )
    await act(async () => setShown('hidden'))
    await tick(2_000)
    const before = fake.checks.length
    await act(async () => setShown('visible'))
    await tick(100)
    expect(fake.checks.length).toBe(before + 1)
    await tick(500)
    expect(show().phase).toBe('sent')
    expect(storedIds()).not.toContain('none-pressed-1')
    await act(async () => setShown('visible'))
  }, 60000)

  it('keeps the tip and its Checking when storage refuses the removal, and signs nothing new', async () => {
    await pressAndLoseTheAnswer(0)
    expect(fake.saves).toBe(1)
    // Storage refuses any write that removes the entry.
    const write = window.localStorage.setItem.bind(window.localStorage)
    let refused = 0
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(
      (key: string, value: string) => {
        if (
          key === 'quilltip-balance-tips' &&
          storedIds().includes('none-pressed-1') &&
          !value.includes('"none-pressed-1"')
        ) {
          refused++
          throw new Error('storage refuses the write')
        }
        write(key, value)
      }
    )
    fake.answers.set('none-pressed-1', accepted('none-pressed-1'))
    fake.answers.set(
      'prepare:prep-pressed-1',
      accepted('prepare:prep-pressed-1')
    )
    for (let i = 0; i < 40; i++) await tick(1_000)
    // The answer came, the removal was refused: no end is shown for a tip
    // still kept, and it is not sent again as a new tip.
    expect(refused).toBeGreaterThan(0)
    expect(show().phase).toBe('checking')
    expect(storedIds()).toContain('none-pressed-1')
    expect(fake.saves).toBe(1)
    // Storage takes the removal again: the next question ends it.
    vi.mocked(window.localStorage.setItem).mockRestore()
    for (let i = 0; i < 40; i++) await tick(1_000)
    expect(show().phase).toBe('sent')
    expect(storedIds()).not.toContain('none-pressed-1')
    expect(fake.saves).toBe(1)
  }, 60000)
})
