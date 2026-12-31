// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer: it
 * publishes, per article, the request ids of the signed-in reader's tips
 * with no outcome yet (`pending` in the payments store), from the outbox,
 * and follows another tab's changes through the storage event.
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
import type { OutboxEntry } from '../../lib/payments/outbox'
import { paymentsStore } from '../../lib/payments/store'
import { pairOf, paymentsActions } from '../../lib/payments/storeActions'
import type { TipController, TipTarget } from '../../lib/payments/types'
import { createOutbox } from '../../lib/payments/outbox'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const WRITER = 'GAJ3FMWXZYAD2CVD5MQSQNDRR6DQS3VBYXTCNKSLJVBX6NFE2KYAZMRH'

const fake = vi.hoisted(() => ({
  user: 'pending-reader',
  sends: [] as OutboxEntry[],
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const session = (user: string, usd: number) => ({
    userId: user,
    sessionId: `session-${user}`,
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd, at }],
    ledger: { sequence: 100, closedAt: at },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'open',
    tokens: [
      {
        token: 'xlm',
        contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
        confirmed: '3200000000',
        outstanding: '0',
        available: '3200000000',
        availableCents: 4000,
      },
    ],
    availableCents: 4000,
    pendingCents: 0,
    limits: {
      perTipCents: 500,
      dailyCents: 5000,
      acceptedDay: '2026-11-30',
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
  const state = { usd: 0.127328, current: null as unknown }
  // Stable answers, as Convex gives: the same object until the data changes.
  const accepted: string[] = []
  const context = { tippable: true, reason: null, ownArticle: false }
  return {
    state,
    session,
    of(name: string, user: string): unknown {
      if (name === 'balance:session') {
        if (!state.current) state.current = session(user, state.usd)
        return state.current
      }
      if (name === 'balance:acceptedRequests') return accepted
      if (name === 'balance:tipContext') return context
      return undefined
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
    useMutation: () => async () => {
      throw new Error('unused')
    },
  })
)

vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    send: (entry: OutboxEntry) => {
      fake.sends.push(entry)
      return new Promise(() => {})
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const target: TipTarget = {
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text: 'Line A', startOffset: 0, endOffset: 6 },
}
const meta = {
  articleTitle: 'An article',
  writerName: 'A writer',
  href: null,
  payTo: WRITER,
}
// The `answers.page` object is shared and stable; `meta` and `target` are
// module constants, so no render makes a new registration.

let root: Root | null = null
let detach: (() => void) | null = null

afterEach(async () => {
  forgetEngineMemory()
  freshWebLocks()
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
  vi.unstubAllEnvs()
})

const KEY = 'quilltip-balance-tips'
const other = (
  requestId: string,
  o: Partial<OutboxEntry> = {}
): OutboxEntry => ({
  requestId,
  userId: fake.user,
  articleId: 'article-2',
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: Date.now(),
  meta: { articleTitle: 'B', writerName: 'W', href: null },
  // Pressed in another tab of the same session.
  pressedFor: pairOf(fake.user, `session-${fake.user}`),
  ...o,
})
/** Another tab of this browser writes the outbox, and this tab hears it. */
async function fromAnotherTab(
  change: (o: ReturnType<typeof createOutbox>) => void
) {
  change(createOutbox())
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    await new Promise((r) => setTimeout(r, 20))
  })
}
const pending = () => paymentsStore.get().pending

describe('the tips with no outcome yet, in the payments store', () => {
  it('follow the outbox: a press, another tab, a rename and an outcome, for this reader only', async () => {
    fake.sends.length = 0
    detach = paymentsStore.attachShell()
    tokenNames(`${fake.user}|session-${fake.user}`)
    paymentsStore.setAuth('signed-in')
    paymentsActions.register('control', { target, meta })
    const el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    await act(async () => root!.render(h(PaymentsEngine)))
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 3000 }
    )
    expect(pending()).toEqual({})
    // A press puts an entry: it is pending at once (its send never ends).
    const tip: TipController = paymentsStore.get().tips.control!
    await act(async () => void tip.tip())
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1), {
      timeout: 3000,
    })
    const pressed = fake.sends[0]!.requestId
    await vi.waitFor(() => expect(pending()[ARTICLE]).toEqual([[pressed]]))
    // Another tab presses on another article.
    await fromAnotherTab((o) => o.put(other('tab-2')))
    await vi.waitFor(() => expect(pending()['article-2']).toEqual([['tab-2']]))
    // It renames its tip: still one tip, under both ids.
    await fromAnotherTab((o) =>
      o.update('tab-2', { requestId: 'tab-2b', originId: 'tab-2' })
    )
    await vi.waitFor(() =>
      expect(pending()['article-2']).toEqual([['tab-2', 'tab-2b']])
    )
    // Another reader's entry never appears.
    await fromAnotherTab((o) =>
      o.put(
        other('someone-else', {
          userId: 'another-reader',
          articleId: 'article-3',
        })
      )
    )
    expect(pending()['article-3']).toBeUndefined()
    // An outcome removes the entry: it is no longer pending.
    await fromAnotherTab((o) => o.remove('tab-2b'))
    await vi.waitFor(() => expect(pending()['article-2']).toBeUndefined())
    expect(pending()[ARTICLE]).toEqual([[pressed]])
  })

  it('is cleared with everything of a reader at sign-out', async () => {
    paymentsStore.set({ pending: { 'article-1': [['r-1']] } })
    paymentsActions.claim('someone|else')
    expect(pending()).toEqual({})
  })
})
