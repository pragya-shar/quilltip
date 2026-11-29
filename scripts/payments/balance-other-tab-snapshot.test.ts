// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. An
 * answer never removes an entry another tab signed while the question was
 * on its way; after a reload, a renamed tip another tab ends is asked about
 * under every id it had, and ends.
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
  onAsk: null as null | (() => void),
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

vi.mock('convex/react', () => ({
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
      fake.onAsk?.()
      return [...requestIds, ...prepareIds.map((p) => `prepare:${p}`)].map(
        (requestId): RequestAnswer =>
          (fake.answers.get(requestId) as RequestAnswer | undefined) ?? {
            requestId,
            state: 'none',
          }
      )
    }
  },
}))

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
const KEY = 'quilltip-balance-outbox'

let root: Root | null = null
let detach: (() => void) | null = null
let users = 0
let releaseOther: (() => void) | null = null

function start() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fake.user = `reader-o${++users}`
  fake.answers = new Map()
  fake.checks = []
  fake.sends = []
  fake.recent = []
  fake.mode = 'hang'
  fake.askedAt = []
  fake.onAsk = null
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
/** The other tab writes the stored outbox; this tab hears its event. */
async function otherTabWrites(
  edit: (o: ReturnType<typeof createOutbox>) => void
) {
  edit(createOutbox())
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    await Promise.resolve()
  })
}
const control = () => paymentsStore.get().tips.control!

afterEach(async () => {
  releaseOther?.()
  releaseOther = null
  forgetEngineMemory()
  freshWebLocks()
  vi.useRealTimers()
  vi.restoreAllMocks()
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

async function pressWhileOtherTabHoldsIt() {
  start()
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(
    'pressed-1' as `${string}-${string}-${string}-${string}-${string}`
  )
  otherTabHolds('pressed-1')
  paymentsStore.register('control', { target: LINE, meta })
  await mountEngine()
  await vi.waitFor(() => expect(control()?.ready).toBe(true), {
    timeout: 3000,
  })
  await act(async () => control().tip())
  await vi.waitFor(() => expect(control().state.phase).toBe('checking'), {
    timeout: 3000,
  })
}

const pair = () => `${fake.user}|session-${fake.user}`
const entryOf = (o: Partial<OutboxEntry>): OutboxEntry => ({
  requestId: 'x-1',
  userId: fake.user,
  articleId: ARTICLE,
  passage: { text: 'Line A', startOffset: 4, endOffset: 10 },
  amountCents: 100,
  estimate: '7853700',
  createdAt: Date.now(),
  meta,
  pressedFor: pair(),
  ...o,
})

describe('entries that change while a question is on its way', () => {
  it('an answer applied to the snapshot removes an entry another tab signed meanwhile', async () => {
    start()
    // An unsigned tip pressed 7 minutes ago (another tab's run of it is
    // stalled in its prepare); this tab reloads.
    createOutbox().put(entryOf({ createdAt: Date.now() - 7 * 60_000 }), true)
    // While this tab's first question is on its way, the other tab's
    // prepare lands, it signs and saves the voucher, and submits it.
    let once = false
    fake.onAsk = () => {
      if (once) return
      once = true
      createOutbox().update('x-1', { submit: voucherOf('x-1') })
    }
    paymentsStore.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(() => expect(control()?.ready).toBe(true), {
      timeout: 3000,
    })
    await tick(1_000)
    await tick(1_000)
    const stored = createOutbox()
      .list(fake.user)
      .map((e) => `${e.requestId}:${e.submit ? 'signed' : 'unsigned'}`)
    // The voucher may be accepted now: the entry must stay, not "not charged".
    expect(stored).toEqual(['x-1:signed'])
  }, 30000)

  it('after a reload, a renamed tip another tab then ends is looked up by its new id only', async () => {
    start()
    // A tip renamed by a fresh prepare (x-1 -> y-1), unsigned, 30 s old.
    createOutbox().put(
      entryOf({
        requestId: 'y-1',
        originId: 'x-1',
        createdAt: Date.now() - 30_000,
      }),
      true
    )
    otherTabHolds('x-1')
    paymentsStore.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(() => expect(control()?.ready).toBe(true), {
      timeout: 3000,
    })
    await tick(1_000)
    // The other tab: y-1's prepare is refused (no row); it removes the entry.
    fake.answers.set('x-1', { requestId: 'x-1', state: 'closed' })
    await otherTabWrites((o) => o.remove('y-1'))
    releaseOther?.()
    for (let i = 0; i < 120; i++) await tick(10_000)
    expect(control().state.phase).not.toBe('checking')
  }, 60000)
})
