// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer. A tip
 * another tab ran: a tab that never rendered the rename still learns every
 * id from the other tab's record, and "Checking your tip" ends within 30 s
 * of the server knowing, for a tip another tab ran and for this tab's own.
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
import { writeTipIds } from '../../lib/payments/tipEnds'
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

function start() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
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

describe('a tip another tab ran, and how soon it ends', () => {
  it('the pressing tab never rendered the rename (frozen or busy): must not say "not charged"', async () => {
    await pressWhileOtherTabHoldsIt()
    fake.answers.set('none-pressed-1', {
      requestId: 'none-pressed-1',
      state: 'open',
    })
    // The other tab, while this tab does not run: rename, sign, submit,
    // accepted, its own check removes the entry. One event reaches this tab
    // when it runs again; storage already holds the end state.
    const o = createOutbox()
    o.update('none-pressed-1', {
      requestId: 'renamed-1',
      originId: 'none-pressed-1',
      submit: undefined,
    })
    o.update('renamed-1', { submit: voucherOf('renamed-1') })
    // The other tab's queue wrote the tip's ids before its first prepare
    // and again on the rename, before using the new id.
    writeTipIds(fake.user, ['none-pressed-1', 'renamed-1'])
    fake.answers.set('renamed-1', accepted('renamed-1'))
    fake.answers.set(
      'prepare:prep-renamed-1',
      accepted('prepare:prep-renamed-1')
    )
    fake.recent = ['renamed-1']
    await otherTabWrites((x) => x.remove('renamed-1'))
    releaseOther?.()
    await tick(1_500)
    // Six minutes after its prepare, none-pressed-1's row is closed.
    fake.answers.set('none-pressed-1', {
      requestId: 'none-pressed-1',
      state: 'closed',
    })
    for (let i = 0; i < 70; i++) await tick(10_000)
    const state = control().state
    expect(state.phase).toBe('sent')
  }, 60000)

  it('orphan accepted late: how long "Checking" stays after the server knows', async () => {
    await pressWhileOtherTabHoldsIt()
    const t0 = Date.now()
    fake.answers.set('none-pressed-1', {
      requestId: 'none-pressed-1',
      state: 'open',
    })
    await otherTabWrites((o) => {
      o.update('none-pressed-1', {
        requestId: 'renamed-1',
        originId: 'none-pressed-1',
        submit: undefined,
      })
      o.update('renamed-1', { submit: voucherOf('renamed-1') })
    })
    // The other tab's resends keep failing; its check removes nothing yet.
    await otherTabWrites((o) => o.remove('renamed-1'))
    releaseOther?.()
    let acceptedAt = 0
    let sentAt = 0
    for (let i = 0; i < 160 && !sentAt; i++) {
      await tick(5_000)
      if (!acceptedAt && Date.now() - t0 >= 160_000) {
        acceptedAt = Date.now()
        fake.answers.set('renamed-1', accepted('renamed-1'))
        fake.answers.set(
          'prepare:prep-renamed-1',
          accepted('prepare:prep-renamed-1')
        )
      }
      if (control().state.phase === 'sent') sentAt = Date.now()
    }
    // A press while checking.
    expect(sentAt - acceptedAt).toBeLessThan(30_000)
  }, 60000)

  it('own signed tip, reply lost, accepted later and listed: how long "Checking" stays', async () => {
    start()
    fake.mode = 'lost'
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(
      'own-1' as `${string}-${string}-${string}-${string}-${string}`
    )
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(() => expect(control()?.ready).toBe(true), {
      timeout: 3000,
    })
    await act(async () => control().tip())
    await vi.waitFor(() => expect(control().state.phase).toBe('checking'), {
      timeout: 3000,
    })
    const t0 = Date.now()
    fake.answers.set('own-1', { requestId: 'own-1', state: 'open' })
    fake.answers.set('prepare:prep-own-1', {
      requestId: 'prepare:prep-own-1',
      state: 'open',
    })
    let acceptedAt = 0
    let sentAt = 0
    let pressedWhileChecking = ''
    for (let i = 0; i < 160 && !sentAt; i++) {
      await tick(5_000)
      if (!acceptedAt && Date.now() - t0 >= 160_000) {
        acceptedAt = Date.now()
        fake.answers.set('own-1', accepted('own-1'))
        fake.answers.set('prepare:prep-own-1', accepted('prepare:prep-own-1'))
        // The session lists it now (a reactive query).
        fake.recent = ['own-1']
        await act(async () =>
          paymentsActions.register('other', {
            target: {
              kind: 'article',
              articleId: 'jh7777s11fpgcd26ntb8fzy45s8k1zzz' as Id<'articles'>,
            },
            meta,
          })
        )
      }
      if (
        acceptedAt &&
        !pressedWhileChecking &&
        control().state.phase === 'checking'
      ) {
        await act(async () => control().tip())
        pressedWhileChecking = `${control().state.phase} entries=${createOutbox().list(fake.user).length}`
      }
      if (control().state.phase === 'sent') sentAt = Date.now()
    }
    expect(sentAt - acceptedAt).toBeLessThan(30_000)
  }, 60000)
})
