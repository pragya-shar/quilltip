// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer, mounted
 * fresh (a reload, or a second tab) while one of this reader's tips is not
 * known: its voucher was saved and no answer came, and every question
 * about it is lost on the way. With no line chosen, the article's control
 * is not that tip's, so the page must still publish, within a second or
 * two: the reader's balance, and the tip as one with no outcome yet on its
 * article (`pending`), which the bar says as an earlier tip being checked.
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
import { createOutbox } from '../../lib/payments/outbox'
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
  /** Questions lost on the way: each never settles. */
  lose: 0,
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
  fake.lose = 0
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

const ARTICLE_TARGET: TipTarget = { kind: 'article', articleId: ARTICLE }

/** A tip pressed on the line by an earlier page: signed, no answer yet. */
function earlierTipOnTheLine() {
  const ok = createOutbox().put(
    {
      requestId: 'pressed-1',
      userId: fake.user,
      articleId: ARTICLE,
      passage: LINE.kind === 'passage' ? LINE.passage : null,
      amountCents: 100,
      estimate: '7853700',
      createdAt: Date.now() - 20_000,
      meta,
      pressedFor: `${fake.user}|session-${fake.user}`,
      submit: {
        prepareId: 'prep-pressed-1',
        receipt: {
          amount: '7853700',
          articleId: 'A',
          clientRef: 'ref-pressed-1',
          contentHash: 'H',
          cumulativeAfter: '7853700',
          highlightId: null,
          seq: 1,
        },
        signature: 'sig-1',
      },
    },
    true
  )
  expect(ok).toBe(true)
}

describe('a fresh view while an earlier tip is not known', () => {
  it('publishes the balance and the earlier tip within two seconds, with no line chosen', async () => {
    start()
    fake.lose = 1_000
    earlierTipOnTheLine()
    paymentsActions.register('control', { target: ARTICLE_TARGET, meta })
    await mountEngine()
    await tick(2_000)
    expect(paymentsStore.get().balance?.available?.cents ?? null).not.toBeNull()
    expect(paymentsStore.get().pending[ARTICLE]).toEqual([['pressed-1']])
    // The article's control is not that tip's: it offers a new tip.
    expect(show().phase).toBe('idle')
  }, 60000)
})
