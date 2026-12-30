// @vitest-environment happy-dom
/**
 * The real PaymentsShell and PaymentsEngine over a stand-in Convex client
 * and signer (as balance-binding.test.ts). A payments query fails while a
 * tip is in flight. Failed once: the engine asks for it again and stays.
 * Failed every time: the boundary catches it and the shell mounts the engine
 * again, for the same pair: one job per tip, and the control still says
 * "Sending".
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import type { OutboxEntry } from '../../lib/payments/outbox'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { TipTarget } from '../../lib/payments/types'
import { A, writeToken } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { forgetEngineMemory } from '../../components/payments/PaymentsEngine'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom has no Web Locks; the send queue needs one.
installWebLocks()

const fake = vi.hoisted(() => ({
  pair: 'user-a|session-1',
  sends: [] as { requestId: string; userId: string }[],
  throwAccepted: false,
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const cache = new Map<string, unknown>()
  const session = (pair: string) => {
    const [userId, sessionId] = pair.split('|')
    const units = '200000000'
    return {
      userId,
      sessionId,
      accountAddress: `G${userId}`,
      network: 'testnet',
      wallet: { address: `G${userId}`, verifiedAt: 1 },
      prices: [{ token: 'xlm', usd: 0.127328, at }],
      ledger: { sequence: 100, closedAt: at },
      settlement: { enabled: true, expectedWithinMs: 75_000 },
      status: 'open',
      tokens: [
        {
          token: 'xlm',
          contractId: 'C',
          confirmed: units,
          outstanding: '0',
          available: units,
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
    }
  }
  return {
    of(name: string, pair: string): unknown {
      const key = name === 'balance:session' ? `${name}:${pair}` : name
      if (!cache.has(key))
        cache.set(
          key,
          name === 'balance:session'
            ? session(pair)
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
    useQuery: (fn: unknown, args: unknown) => {
      if (args === 'skip') return undefined
      const name = getFunctionName(fn as never)
      if (fake.throwAccepted && name === 'balance:acceptedRequests')
        throw new Error('a server error on one payments query')
      return answers.of(name, fake.pair)
    },
    usePaginatedQuery: () => answers.page,
    useMutation: () => async () => {
      throw new Error('the stand-in signer never calls the server')
    },
  })
)
vi.mock('next/navigation', () => ({ usePathname: () => '/pocket' }))
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    heldKeyIds: async () => [],
    // A send in flight that has not answered yet (a slow server).
    send: (entry: OutboxEntry) => {
      fake.sends.push({ requestId: entry.requestId, userId: entry.userId })
      return new Promise(() => {})
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const target: TipTarget = { kind: 'article', articleId: ARTICLE }

let root: Root | null = null
afterEach(async () => {
  forgetEngineMemory()
  await act(async () => root?.unmount())
  root = null
  window.localStorage.clear()
  fake.sends = []
  fake.throwAccepted = false
})

/** The engine up, with one tip on its way. */
async function tipInFlight() {
  writeToken(A)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(h(PaymentsShell)))
  paymentsActions.register('control', { target, meta })
  await vi.waitFor(
    () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
    { timeout: 4000 }
  )
  await act(async () => paymentsStore.get().tips.control!.tip())
  await vi.waitFor(() => expect(fake.sends).toHaveLength(1))
}
const pass = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })

describe('an engine mounted again while a tip is in flight', () => {
  it('after one failed read and after a lasting one: one job per tip, and the control keeps its phase', async () => {
    await tipInFlight()
    // One payments query fails once: it is asked again, nothing reads
    // unavailable, and the tip goes on.
    const seen = new Set<string>()
    const off = paymentsStore.subscribe(() => {
      seen.add(paymentsStore.get().engine)
    })
    fake.throwAccepted = true
    await act(async () => root!.render(h(PaymentsShell)))
    fake.throwAccepted = false
    await pass(1500)
    off()
    expect(seen).not.toContain('failed')
    expect(paymentsStore.get().engine).toBe('ready')
    expect(paymentsStore.get().tips.control?.state.phase).toBe('sending')
    expect(fake.sends).toHaveLength(1)
    // One payments query fails every time it is asked: the boundary
    // catches it.
    fake.throwAccepted = true
    await act(async () => root!.render(h(PaymentsShell)))
    for (let i = 0; i < 12 && paymentsStore.get().engine !== 'failed'; i++)
      await pass(500)
    expect(paymentsStore.get().engine).toBe('failed')
    fake.throwAccepted = false
    // The shell mounts the engine again after FIRST_RETRY_MS (5 s).
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 9000, interval: 100 }
    )
    await pass(1500)
    const after = paymentsStore.get().tips.control?.state.phase
    expect(after).toBe('sending')
    expect(fake.sends).toHaveLength(1)
  }, 25000)
})
