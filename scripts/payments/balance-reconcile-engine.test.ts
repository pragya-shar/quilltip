// @vitest-environment happy-dom
/**
 * The real `PaymentsEngine` with a stand-in Convex client and signer: a tip
 * whose answer is lost after the server accepted it ends as Sent, by the
 * server's answer for its own request id, with the same signed voucher and
 * request id; a duplicate reference reads as Sent only when the stored
 * receipt is the tip the reader chose, else "found"; a confirmed refusal
 * ends it as refused; and until an answer comes, the tip stays not known,
 * across a reload too.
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
import type { TipPhase, TipTarget } from '../../lib/payments/types'
import type { RequestAnswer } from '../../lib/payments/reconcile'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom has no Web Locks; the send queue needs one.
installWebLocks()

type Server = {
  /** Request ids the server accepted, with the receipt it stores. */
  accepted: Map<string, RequestAnswer & { state: 'accepted' }>
  /** Request ids the server reports for which nothing can be accepted. */
  closed: Set<string>
  /** The check is unreachable (offline): it throws. */
  unreachable: boolean
  checks: string[][]
}

const fake = vi.hoisted(() => ({
  user: 'reader-1',
  /** What the stand-in signer does with a tip. */
  mode: 'lost-reply' as 'lost-reply' | 'duplicate' | 'pending',
  /** Every voucher the signer sent: request id and its signature. */
  submits: [] as { requestId: string; signature: string }[],
  server: null as unknown as Server,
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
    comparesTips: true,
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

vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => answers.auth,
    useQuery: (fn: unknown, args: unknown) =>
      args === 'skip'
        ? undefined
        : answers.of(getFunctionName(fn as never), fake.user),
    usePaginatedQuery: () => answers.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name !== 'tabs:checkTipRequests')
        return async () => {
          throw new Error('the stand-in signer never calls the server')
        }
      // The server's answer for its request id.
      return async ({
        requestIds,
        prepareIds = [],
      }: {
        requestIds: string[]
        prepareIds?: string[]
      }) => {
        const server = fake.server
        server.checks.push(requestIds)
        if (server.unreachable) throw new Error('offline')
        const answer = (requestId: string, key = requestId): RequestAnswer => {
          const accepted = server.accepted.get(requestId)
          return accepted
            ? { ...accepted, requestId: key }
            : server.closed.has(requestId)
              ? { requestId: key, state: 'closed' }
              : { requestId: key, state: 'open' }
        }
        // A prepared row "prep-<id>" answers as its request <id>.
        return [
          ...requestIds.map((id) => answer(id)),
          ...prepareIds.map((p) =>
            answer(p.replace(/^prep-/, ''), `prepare:${p}`)
          ),
        ]
      }
    },
  })
)

const signed = (requestId: string, signature = 'sig-1'): SignedSubmit => ({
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
  signature,
})

// The signer: it saves the signed voucher, then the server accepts it and
// the answer is lost on the way back (`lost-reply`), or the server answers
// that the reference was already accepted (`duplicate`).
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    send: async (
      entry: OutboxEntry,
      _keyId: number,
      deps: { saveSubmit(id: string, submit: SignedSubmit): boolean }
    ) => {
      if (fake.mode === 'pending') return new Promise(() => {})
      const submit = entry.submit ?? signed(entry.requestId)
      if (!entry.submit && !deps.saveSubmit(entry.requestId, submit))
        return { kind: 'refused', code: 'NOT_SENT', message: null }
      fake.submits.push({
        requestId: entry.requestId,
        signature: submit.signature,
      })
      if (fake.mode === 'duplicate')
        return {
          kind: 'refused',
          code: 'TAB_DUPLICATE_REFERENCE',
          message: null,
        }
      return { kind: 'unconfirmed' }
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const OTHER = 'jh7777s11fpgcd26ntb8fzy45s8k1zzz' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const LINE: TipTarget = {
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text: 'Line A', startOffset: 4, endOffset: 10 },
}

const receipt = (
  requestId: string,
  facts: Partial<{
    articleId: string
    amountCents: number
    passage: { startOffset: number; endOffset: number } | null
  }> = {}
): RequestAnswer & { state: 'accepted' } => ({
  requestId,
  state: 'accepted',
  receipt: {
    receiptId: `receipt-${requestId}`,
    articleId: ARTICLE,
    amountCents: 100,
    passage: { startOffset: 4, endOffset: 10 },
    writerName: 'Mara',
    articleTitle: 'Twenty grams',
    ...facts,
  },
})

let root: Root | null = null
let detach: (() => void) | null = null
let users = 0

async function mountEngine() {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root!.render(h(PaymentsEngine)))
}

function start(mode: typeof fake.mode) {
  // Before the engine mounts, so its 10 s question is on the clock tests move.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fake.user = `reader-r${++users}`
  fake.mode = mode
  fake.submits.length = 0
  fake.server = {
    accepted: new Map(),
    closed: new Set(),
    unreachable: false,
    checks: [],
  }
  detach = paymentsStore.attachShell()
  tokenNames(`${fake.user}|session-${fake.user}`)
  paymentsStore.setAuth('signed-in')
}

const phase = (): TipPhase | undefined =>
  paymentsStore.get().tips.control?.state
const outbox = () => createOutbox().list(fake.user)

/** Presses the control once it can send, and waits for "checking". */
async function pressUntilChecking(): Promise<string> {
  paymentsActions.register('control', { target: LINE, meta })
  await mountEngine()
  await vi.waitFor(
    () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
    {
      timeout: 3000,
    }
  )
  await act(async () => paymentsStore.get().tips.control!.tip())
  await vi.waitFor(() => expect(phase()?.phase).toBe('checking'), {
    timeout: 3000,
  })
  const p = phase() as Extract<TipPhase, { phase: 'checking' }>
  return p.requestId
}

/** Lets the engine ask the server again (it asks every 10 s). */
async function nextCheck() {
  await act(async () => {
    vi.advanceTimersByTime(10_000)
    await Promise.resolve()
  })
}

afterEach(async () => {
  forgetEngineMemory()
  // A new browser for the next test: no lock left held by a send that
  // never ends.
  freshWebLocks()
  vi.useRealTimers()
  await act(async () => root?.unmount())
  root = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
  paymentsStore.setSession(null)
  answers.auth.isAuthenticated = true
  detach?.()
  detach = null
  document.body.innerHTML = ''
})

describe('a tip whose answer was lost after the server accepted it', () => {
  it('ends as Sent, with its receipt, by the same request id and the one signed voucher', async () => {
    start('lost-reply')
    const requestId = await pressUntilChecking()
    // Not known: the entry and its signed voucher stay, nothing is refused.
    expect(outbox()).toHaveLength(1)
    expect(outbox()[0]!.submit?.signature).toBe('sig-1')
    // The server had accepted it; its answer for the request id says so.
    fake.server.accepted.set(requestId, receipt(requestId))
    await nextCheck()
    await vi.waitFor(() => expect(phase()?.phase).toBe('sent'), {
      timeout: 3000,
    })
    expect(phase()).toMatchObject({ phase: 'sent', requestId })
    expect(outbox()).toHaveLength(0)
    // One tip: every voucher sent was the same request and signature.
    expect(
      new Set(fake.submits.map((s) => `${s.requestId}:${s.signature}`))
    ).toEqual(new Set([`${requestId}:sig-1`]))
    expect(fake.server.checks.every((ids) => ids.includes(requestId))).toBe(
      true
    )
  })

  it('stays "checking" while the server cannot be asked, and never reads as refused', async () => {
    start('lost-reply')
    fake.server.unreachable = true
    await pressUntilChecking()
    await nextCheck()
    await nextCheck()
    expect(phase()?.phase).toBe('checking')
    expect(outbox()).toHaveLength(1)
  })

  it('ends as a confirmed refusal only when the server says its window closed unaccepted', async () => {
    start('lost-reply')
    const requestId = await pressUntilChecking()
    fake.server.closed.add(requestId)
    await nextCheck()
    await vi.waitFor(() => expect(phase()?.phase).toBe('failed'), {
      timeout: 3000,
    })
    expect(phase()).toMatchObject({
      phase: 'failed',
      code: 'EXPIRED_CONFIRMED',
    })
    expect(outbox()).toHaveLength(0)
  })
})

describe('a duplicate reference', () => {
  it('reads as Sent when the stored receipt is the tip the reader chose', async () => {
    start('duplicate')
    const requestId = await pressUntilChecking()
    fake.server.accepted.set(requestId, receipt(requestId))
    await nextCheck()
    await vi.waitFor(() => expect(phase()?.phase).toBe('sent'), {
      timeout: 3000,
    })
  })

  it('reads "Previous tip found" with the receipt’s own facts when it differs', async () => {
    start('duplicate')
    const requestId = await pressUntilChecking()
    fake.server.accepted.set(
      requestId,
      receipt(requestId, { articleId: OTHER, amountCents: 200, passage: null })
    )
    await nextCheck()
    await vi.waitFor(() => expect(phase()?.phase).toBe('found'), {
      timeout: 3000,
    })
    expect(phase()).toMatchObject({
      phase: 'found',
      receipt: {
        amount: { cents: 200 },
        writerName: 'Mara',
        targetLabel: '“Twenty grams”',
      },
    })
    expect(outbox()).toHaveLength(0)
  })
})

describe('an outbox entry kept by an earlier page', () => {
  it('stays not known across a reload until the server answers, even past its window', async () => {
    start('pending')
    // A signed entry an earlier page left, its answer lost, older than this
    // browser's window.
    const requestId = 'old-request-1'
    const old: OutboxEntry = {
      requestId,
      userId: fake.user,
      articleId: ARTICLE,
      passage: LINE.kind === 'passage' ? LINE.passage : null,
      amountCents: 100,
      estimate: '7853700',
      createdAt: Date.now() - 20 * 60_000,
      meta,
      submit: signed(requestId),
      pressedFor: `${fake.user}|session-${fake.user}`,
    }
    createOutbox().put(old, true)
    fake.server.unreachable = true
    await mountEngine()
    await vi.waitFor(() => expect(fake.server.checks.length).toBeGreaterThan(0))
    // Unanswered: kept, so the tip is never shown as returned or refused.
    expect(outbox().map((e) => e.requestId)).toEqual([requestId])
    // A reload: the same.
    await act(async () => root!.unmount())
    await mountEngine()
    expect(outbox().map((e) => e.requestId)).toEqual([requestId])
    // The server answers: accepted, and it is this tip.
    fake.server.unreachable = false
    fake.server.accepted.set(requestId, receipt(requestId))
    await nextCheck()
    // The entry outlasts the look that finds the tip accepted, and goes at the
    // next one. That one comes 10 or 20 seconds later, by whether the offline
    // question had ended before the server answered. The session here is the
    // same throughout and never lists the tip, so this says nothing of a
    // newer balance.
    for (let looks = 0; looks < 5 && outbox().length > 0; looks++)
      await nextCheck()
    await vi.waitFor(() => expect(outbox()).toHaveLength(0), { timeout: 3000 })
    // No voucher was signed again for it, and the old one was not sent.
    expect(fake.submits).toHaveLength(0)
  })
})
