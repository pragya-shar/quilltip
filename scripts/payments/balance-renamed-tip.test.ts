// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. A tip
 * renamed by a fresh prepare whose answer is lost: the control that pressed
 * it ends when the server answers for the new request id.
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
import {
  createOutbox,
  type OutboxEntry,
  type SignedSubmit,
} from '../../lib/payments/outbox'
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
  user: 'reader-g1',
  /** Request ids with a prepared row; anything else answers `none`. */
  prepared: new Set<string>(),
  accepted: new Map<string, unknown>(),
  checks: [] as string[][],
  sends: [] as string[],
  recent: [] as string[],
  renameFirst: false,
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
        : answers.of(getFunctionName(fn as never), fake.user, fake.recent),
    usePaginatedQuery: () => answers.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name !== 'tabs:checkTipRequests')
        return async () => {
          throw new Error('the stand-in signer never calls the server')
        }
      return async ({ requestIds }: { requestIds: string[] }) => {
        fake.checks.push(requestIds)
        return requestIds.map(
          (requestId): RequestAnswer =>
            (fake.accepted.get(requestId) as RequestAnswer | undefined) ??
            (fake.prepared.has(requestId)
              ? { requestId, state: 'open' }
              : { requestId, state: 'none' })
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
    // A send that never answers (the server is slow).
    send: async (
      entry: OutboxEntry,
      _keyId: number,
      deps: {
        renameRequest(from: string, to: string): void
        saveSubmit(id: string, submit: SignedSubmit): boolean
      }
    ) => {
      fake.sends.push(entry.requestId)
      if (!fake.renameFirst) return new Promise(() => {})
      // The first voucher was refused by the server (a stale prepare); the
      // flow prepares again under a new request id, saves that voucher,
      // submits it, and the answer is lost.
      deps.renameRequest(entry.requestId, 'renamed-1')
      fake.prepared.add('renamed-1')
      deps.saveSubmit('renamed-1', voucherOf('renamed-1'))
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

let root: Root | null = null
let detach: (() => void) | null = null
let users = 0

function start() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fake.user = `reader-g${++users}`
  fake.prepared = new Set()
  fake.accepted = new Map()
  fake.checks = []
  fake.sends = []
  fake.recent = []
  fake.renameFirst = false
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
async function nextCheck() {
  await act(async () => {
    vi.advanceTimersByTime(10_000)
    await Promise.resolve()
  })
}
const outbox = () => createOutbox().list(fake.user)

afterEach(async () => {
  forgetEngineMemory()
  freshWebLocks()
  vi.useRealTimers()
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

describe('a tip renamed by a fresh prepare, its answer lost', () => {
  it('the control that pressed it ends when the server answers for the new id', async () => {
    start()
    fake.renameFirst = true
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 3000 }
    )
    await act(async () => paymentsStore.get().tips.control!.tip())
    await vi.waitFor(
      () =>
        expect(paymentsStore.get().tips.control?.state.phase).toBe('checking'),
      { timeout: 3000 }
    )
    expect(paymentsStore.get().tips.control!.state).toHaveProperty('requestId')
    // The server accepted the voucher of the new request id.
    fake.accepted.set('renamed-1', {
      requestId: 'renamed-1',
      state: 'accepted',
      receipt: {
        receiptId: 'receipt-renamed-1',
        articleId: ARTICLE,
        amountCents: 100,
        passage: { startOffset: 4, endOffset: 10 },
        writerName: 'Mara',
        articleTitle: 'An article',
      },
    })
    await nextCheck()
    await nextCheck()
    await act(async () => {
      await Promise.resolve()
    })
    const state = paymentsStore.get().tips.control!.state
    expect(outbox()).toEqual([])
    expect(state.phase).toBe('sent')
  }, 20000)
})
