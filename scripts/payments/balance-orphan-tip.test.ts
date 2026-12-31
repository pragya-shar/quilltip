// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. This tab
 * presses; another tab holds the tip's lock and runs it, ends it and removes
 * the entry before this tab hears an answer. The pressing tab's control
 * ends by the same rules as an entry of its own: Sent on an acceptance
 * under any id the tip had; refused only with proof for every id.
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
import { createOutbox, type SignedSubmit } from '../../lib/payments/outbox'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { TipTarget } from '../../lib/payments/types'
import type { RequestAnswer } from '../../lib/payments/reconcile'
import { tokenNames } from './sessionToken'
import { writeTipIds } from '../../lib/payments/tipEnds'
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
    send: async (entry: { requestId: string }) => {
      fake.sends.push(entry.requestId)
      return new Promise(() => {})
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

function start() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fake.user = `reader-o${++users}`
  fake.answers = new Map()
  fake.checks = []
  fake.sends = []
  fake.recent = []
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

describe('a tip another tab ran and ended', () => {
  it('renamed and accepted under the new id: the pressing tab must not say "not charged"', async () => {
    await pressWhileOtherTabHoldsIt()
    // The other tab: prepare under none-pressed-1, a fresh prepare renames it to
    // renamed-1, the voucher is saved and submitted.
    fake.answers.set('none-pressed-1', {
      requestId: 'none-pressed-1',
      state: 'open',
    })
    fake.answers.set('renamed-1', { requestId: 'renamed-1', state: 'open' })
    await otherTabWrites((o) => {
      o.update('none-pressed-1', {
        requestId: 'renamed-1',
        originId: 'none-pressed-1',
        submit: undefined,
      })
      o.update('renamed-1', { submit: voucherOf('renamed-1') })
    })
    await tick(100)
    // The server accepts renamed-1; the other tab's check sees it first and
    // removes the entry.
    fake.answers.set('renamed-1', {
      requestId: 'renamed-1',
      state: 'accepted',
      receipt: {
        receiptId: 'receipt-renamed-1',
        articleId: ARTICLE,
        amountCents: 100,
        passage: { startOffset: 4, endOffset: 10 },
        writerName: 'A writer',
        articleTitle: 'An article',
      },
    })
    fake.recent = ['renamed-1']
    await otherTabWrites((o) => o.remove('renamed-1'))
    releaseOther?.()
    await tick(1_500)
    await tick(10_000)
    // Accepted under its new id: Sent, before the first id's row closes.
    expect(control().state.phase).toBe('sent')
    // Six minutes after its prepare, none-pressed-1's row is closed: prepared,
    // never submitted.
    fake.answers.set('none-pressed-1', {
      requestId: 'none-pressed-1',
      state: 'closed',
    })
    await tick(10_000)
    await tick(10_000)
    const state = control().state
    // Every id the tip had was asked about.
    const asked = new Set(fake.checks.flat())
    expect(asked.has('none-pressed-1') && asked.has('renamed-1')).toBe(true)
    expect(fake.sends).toEqual([])
    // The product rule: one press, accepted under renamed-1, reads Sent.
    expect(state.phase).toBe('sent')
  }, 30000)

  it('the other tab\'s prepare was refused (no row): the pressing tab must not stay "Checking" for ever', async () => {
    await pressWhileOtherTabHoldsIt()
    // The other tab's queue wrote the tip's ids before its prepare.
    writeTipIds(fake.user, ['none-pressed-1'])
    // The other tab: prepare refused (a Convex refusal leaves no row); it
    // removes the entry and reports the refusal in its own tab only.
    await otherTabWrites((o) => o.remove('none-pressed-1'))
    releaseOther?.()
    // Twenty minutes, every check answered 'none'.
    for (let i = 0; i < 120; i++) await tick(10_000)
    const state = control().state
    // Asked less often over time: far fewer than one question per 10 s.
    expect(fake.checks.length).toBeLessThan(30)
    // No id ever held a prepared row, and the window has passed: a
    // confirmed refusal, nothing was charged.
    expect(state).toMatchObject({ phase: 'failed', code: 'EXPIRED_CONFIRMED' })
  }, 60000)

  it('with no record of its ids, the pressing tab never says "not charged": it cannot confirm it', async () => {
    await pressWhileOtherTabHoldsIt()
    await otherTabWrites((o) => o.remove('none-pressed-1'))
    releaseOther?.()
    for (let i = 0; i < 120; i++) await tick(10_000)
    expect(control().state.phase).toBe('unconfirmed')
  }, 60000)
})
