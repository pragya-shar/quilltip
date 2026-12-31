// @vitest-environment happy-dom
/**
 * The real PaymentsShell and PaymentsEngine over a stand-in Convex client
 * whose session answer comes late after a remount, as the real client gives
 * it once nothing kept the query alive: the first renders after the remount
 * have no pair. A control that said "Sending" still says it, and a press
 * makes no second tip for the same target while the first is in flight.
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
installWebLocks()

const fake = vi.hoisted(() => ({
  pair: 'user-a|session-1',
  sends: [] as { requestId: string; userId: string }[],
  throwAccepted: false,
  /** The session's answer is not in the client (dropped while unmounted). */
  cold: false,
  coldReads: 0,
  /** Ends the send in flight as accepted, when a test asks. */
  accept: null as null | (() => void),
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
      if (fake.cold && name === 'balance:session') {
        fake.coldReads++
        return undefined
      }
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
      return new Promise((resolve) => {
        fake.accept = () =>
          resolve({
            kind: 'accepted',
            receiptId: `r-${entry.requestId}`,
            amount: '1',
            writer: 'GW',
            alreadyAccepted: false,
          })
      })
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const target: TipTarget = { kind: 'article', articleId: ARTICLE }

let root: Root | null = null
afterEach(async () => {
  fake.accept = null
  fake.sends.length = 0
  fake.cold = false
  fake.coldReads = 0
  forgetEngineMemory()
  await act(async () => root?.unmount())
  root = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  window.localStorage.clear()
})

describe('a remount whose session answer is not cached', () => {
  it('keeps "Sending" and offers no second tip for the same target', async () => {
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
    expect(paymentsStore.get().tips.control?.state.phase).toBe('sending')
    // One payments query throws: the boundary catches it, and the engine is
    // unmounted until the shell's retry. Nothing else holds the session
    // query, so its answer is gone when the engine mounts again.
    fake.throwAccepted = true
    fake.cold = true
    await act(async () => root!.render(h(PaymentsShell)))
    fake.throwAccepted = false
    // The shell mounts the engine again after FIRST_RETRY_MS (5 s); its
    // first renders read no session.
    await vi.waitFor(() => expect(fake.coldReads).toBeGreaterThan(0), {
      timeout: 9000,
      interval: 100,
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300))
    })
    // The answer arrives again; a registration change renders the engine.
    fake.cold = false
    await act(async () => {
      paymentsActions.register('other', {
        target: {
          kind: 'article',
          articleId: 'jh7777s11fpgcd26ntb8fzy45s8k1zzz' as Id<'articles'>,
        },
        meta,
      })
    })
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 4000, interval: 100 }
    )
    await act(async () => {
      await new Promise((r) => setTimeout(r, 500))
    })
    const after = paymentsStore.get().tips.control?.state.phase
    // A second press on the same control.
    await act(async () => paymentsStore.get().tips.control!.tip())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 500))
    })
    const entries = JSON.parse(
      window.localStorage.getItem('quilltip-balance-tips') ?? '[]'
    ) as OutboxEntry[]
    expect(after).toBe('sending')
    // One press, one tip in the outbox.
    expect(entries).toHaveLength(1)
  }, 30000)
})
