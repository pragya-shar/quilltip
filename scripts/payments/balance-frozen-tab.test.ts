// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. A tab
 * frozen while another tab renamed and ended its tip: with the running
 * tab's live record of every id it ends as Sent; once the record has
 * expired, or when none could be written, it never says "not charged": it
 * cannot confirm the tip. A tab that wakes with no storage event reads the
 * outbox again. Records older than a day are swept.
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
import { TIP_IDS_MAX_AGE_MS, writeTipIds } from '../../lib/payments/tipEnds'
import { createOutbox, type SignedSubmit } from '../../lib/payments/outbox'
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
      if (!entry.submit)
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
const voucherOf = (requestId: string): SignedSubmit => ({
  prepareId: `prep-${requestId}`,
  receipt: {
    amount: '7853700',
    articleId: 'A',
    clientRef: `ref-${requestId}`,
    contentHash: 'H',
    cumulativeAfter: '7853700',
    highlightId: null,
    seq: 1,
  },
  signature: 'sig-1',
})
const KEY = 'quilltip-balance-tips'

let root: Root | null = null
let detach: (() => void) | null = null
let users = 0
let releaseOther: (() => void) | null = null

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
/** The other tab holds this tip's lock until released. */
function otherTabHolds(requestId: string) {
  const locks = (
    navigator as unknown as {
      locks: {
        request(
          name: string,
          options: object,
          fn: () => Promise<void>
        ): Promise<void>
      }
    }
  ).locks
  void locks.request(
    `quilltip:tip:${requestId}`,
    {},
    () => new Promise<void>((resolve) => (releaseOther = resolve))
  )
}
const control = () => paymentsStore.get().tips.control!

afterEach(async () => {
  answers.page.results = []
  releaseOther?.()
  releaseOther = null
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

async function pressWhileOtherTabHoldsIt() {
  start()
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(
    'pressed-1' as `${string}-${string}-${string}-${string}-${string}`
  )
  otherTabHolds('none-pressed-1')
  paymentsActions.register('control', { target: LINE, meta })
  await mountEngine()
  await vi.waitFor(() => expect(control()?.ready).toBe(true), {
    timeout: 3000,
  })
  await act(async () => control().tip())
  await vi.waitFor(() => expect(control().state.phase).toBe('checking'), {
    timeout: 3000,
  })
}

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

const DAY = TIP_IDS_MAX_AGE_MS
/** The other tab, while this tab is frozen: its queue writes the tip's ids
 * before the prepare and on the rename, signs, is accepted, and its own
 * check removes the entry. With `writeRecords` false the writes failed. */
function otherTabRunsWhileFrozen(writeRecords = true) {
  if (writeRecords) writeTipIds(fake.user, ['none-pressed-1'])
  const o = createOutbox()
  o.update('none-pressed-1', {
    requestId: 'renamed-1',
    originId: 'none-pressed-1',
    submit: undefined,
  })
  if (writeRecords) writeTipIds(fake.user, ['none-pressed-1', 'renamed-1'])
  o.update('renamed-1', { submit: voucherOf('renamed-1') })
  fake.answers.set('renamed-1', accepted('renamed-1'))
  fake.answers.set('prepare:prep-renamed-1', accepted('prepare:prep-renamed-1'))
  fake.answers.set('none-pressed-1', {
    requestId: 'none-pressed-1',
    state: 'closed',
  })
  fake.recent = ['renamed-1']
  o.remove('renamed-1')
}
/** This tab wakes: its clock moved on, one storage event, the page shown. */
async function wake(after: number) {
  vi.setSystemTime(Date.now() + after)
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
  })
  await tick(1_500)
  for (let i = 0; i < 40; i++) await tick(10_000)
}
const show = () => control().state as { phase: string; code?: string }

describe('a tab frozen while another tab ran its tip', () => {
  for (const [name, after, end] of [
    [
      'frozen a day and 1 s: the record has expired',
      DAY + 1_000,
      'unconfirmed',
    ],
    ['frozen exactly a day: the record is live', DAY, 'sent'],
    ['frozen an hour: the record is live', 3_600_000, 'sent'],
  ] as const) {
    it(`${name}: never "not charged" for an accepted tip`, async () => {
      await pressWhileOtherTabHoldsIt()
      otherTabRunsWhileFrozen()
      releaseOther?.()
      await wake(after)
      expect(show().phase).toBe(end)
    }, 60000)
  }

  it('no record could be written (storage full): never "not charged"', async () => {
    await pressWhileOtherTabHoldsIt()
    otherTabRunsWhileFrozen(false)
    releaseOther?.()
    await wake(1_000)
    expect(show().phase).not.toBe('failed')
  }, 60000)

  it('records older than a day are swept when the engine starts', async () => {
    start()
    // Written three days ago (the clock itself is not moved).
    writeTipIds(fake.user, ['old-1', 'old-2'], undefined, Date.now() - 3 * DAY)
    const records = () =>
      Object.keys(window.localStorage).filter((k) =>
        k.startsWith('quilltip-tip-')
      ).length
    expect(records()).toBe(2)
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await tick(1_000)
    expect(records()).toBe(0)
  }, 60000)
})

describe('a tab that wakes', () => {
  it('frozen an hour, with no storage event when it wakes, reads the outbox again and ends as Sent', async () => {
    await pressWhileOtherTabHoldsIt()
    otherTabRunsWhileFrozen()
    releaseOther?.()
    vi.setSystemTime(Date.now() + 3_600_000)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    await tick(1_500)
    for (let i = 0; i < 40; i++) await tick(10_000)
    const s = control().state as { phase: string; code?: string }
    expect(s.phase).toBe('sent')
  }, 60000)
  it('frozen a day and 1 s: writes nothing for the other tabs and refuses nothing', async () => {
    await pressWhileOtherTabHoldsIt()
    otherTabRunsWhileFrozen()
    releaseOther?.()
    await wake(DAY + 1_000)
    const s = control().state as { phase: string; code?: string }
    expect(s.phase).not.toBe('failed')
  }, 60000)
})
