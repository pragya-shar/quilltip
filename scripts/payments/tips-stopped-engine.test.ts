// @vitest-environment happy-dom
/**
 * The real PaymentsEngine while the account's tips are stopped (a passkey of
 * it is being removed, or one changed outside Quilltip). The controller says
 * so before what the reader could add or set up here, since the server
 * refuses new practice money too and a removal stops this phone's own key;
 * only the article's own reasons go first. It says so without waiting for
 * this phone's key check, nothing is sent, and the tip is back when it ends.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import type { OutboxEntry } from '../../lib/payments/outbox'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { TipTarget } from '../../lib/payments/types'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const USER = 'reader'
const fake = vi.hoisted(() => ({
  sends: [] as unknown[],
  /** This phone's key: working, cut by a removal, or not answered yet. */
  key: 'ready' as 'ready' | 'cut' | 'checking',
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const base = {
    userId: 'reader',
    sessionId: 'session-reader',
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: 0.127328, at }],
    ledger: { sequence: 100, closedAt: at },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    comparesTips: true,
    recentRequestIds: [] as string[],
    pendingCents: 0,
  }
  const open = {
    ...base,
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
      { keyId: 1, publicKey: 'P', validUntilLedger: 1_000_000, revoked: false },
    ],
    onChain: true,
  }
  const none = {
    ...base,
    status: 'none',
    tokens: [],
    availableCents: 0,
    limits: null,
    devices: [],
    onChain: false,
  }
  const context = { tippable: true, reason: null as string | null }
  // Stable answers, as Convex gives: the same object until the data changes.
  const accepted: string[] = []
  return {
    open,
    none,
    now: { session: open as unknown, context: context as unknown },
    context,
    of(name: string): unknown {
      if (name === 'balance:session') return this.now.session
      if (name === 'balance:acceptedRequests') return accepted
      if (name === 'balance:tipContext') return this.now.context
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
      args === 'skip' ? undefined : answers.of(getFunctionName(fn as never)),
    usePaginatedQuery: () => answers.page,
    useMutation: () => async () => {
      throw new Error('unused')
    },
  })
)
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: () =>
      fake.key === 'checking'
        ? new Promise(() => {})
        : Promise.resolve(
            fake.key === 'ready'
              ? { state: 'ready', keyId: 1, view: 'ready' }
              : { state: 'needs-setup', view: 'revoked' }
          ),
    retireAfterBind: async () => [],
    send: (entry: OutboxEntry) => {
      fake.sends.push(entry)
      return new Promise(() => {})
    },
  }),
}))

const target: TipTarget = {
  kind: 'article',
  articleId: 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>,
}
const meta = {
  articleTitle: 'An article',
  writerName: 'A writer',
  href: null,
  payTo: 'GAJ3FMWXZYAD2CVD5MQSQNDRR6DQS3VBYXTCNKSLJVBX6NFE2KYAZMRH',
}
const CLOSED = { backupClosed: { mode: 'wait', cause: 'removal' } }

let root: Root
let detach: () => void
const draw = () => act(async () => root.render(h(PaymentsEngine)))
const tip = () => paymentsStore.get().tips.control
const says = (reason: string | null) =>
  vi.waitFor(
    async () => {
      await draw()
      expect(tip()?.ready).toBe(true)
      expect(tip()?.unavailable).toBe(reason)
    },
    { timeout: 3000 }
  )

beforeEach(async () => {
  vi.stubEnv(
    'NEXT_PUBLIC_NETWORK_PASSPHRASE',
    'Test SDF Network ; September 2015'
  )
  vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
  fake.sends.length = 0
  fake.key = 'ready'
  answers.now = { session: answers.open, context: answers.context }
  detach = paymentsStore.attachShell()
  tokenNames(`${USER}|session-${USER}`)
  paymentsStore.setAuth('signed-in')
  paymentsActions.register('control', { target, meta })
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  forgetEngineMemory()
  freshWebLocks()
  await act(async () => root.unmount())
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
  paymentsStore.setSession(null)
  detach()
  document.body.innerHTML = ''
  vi.unstubAllEnvs()
})

describe('while the account’s tips are stopped', () => {
  it('with money and a working key: said, and nothing is sent', async () => {
    await says(null)
    answers.now.session = { ...answers.open, ...CLOSED }
    await says('passkey-change')
    await act(() => tip()!.tip())
    expect(fake.sends).toHaveLength(0)
    expect(tip()!.state.phase).toBe('idle')
  })

  it('with no balance: said before any way to add money', async () => {
    answers.now.session = { ...answers.none, ...CLOSED }
    await says('passkey-change')
  })

  it('with this phone’s key cut by the removal: said before the set-up', async () => {
    fake.key = 'cut'
    answers.now.session = { ...answers.open, ...CLOSED }
    await says('passkey-change')
  })

  it('without waiting for this phone’s key check', async () => {
    fake.key = 'checking'
    answers.now.session = { ...answers.open, ...CLOSED }
    await says('passkey-change')
    expect(paymentsStore.get().balance?.device).toBe('loading')
  })

  it('also when settlement takes no tip now, for everybody', async () => {
    answers.now.session = {
      ...answers.open,
      ...CLOSED,
      settlement: { enabled: false, expectedWithinMs: 75_000 },
    }
    await says('passkey-change')
  })

  it.each([
    ['own-article', 'own-article'],
    ['split', 'not-tippable'],
  ])('the article’s own reason goes first (%s)', async (reason, said) => {
    answers.now = {
      session: { ...answers.open, ...CLOSED },
      context: { tippable: false, reason },
    }
    await says(said)
  })

  it('the tip is back when it ends, and one press sends one tip', async () => {
    answers.now.session = { ...answers.open, ...CLOSED }
    await says('passkey-change')
    answers.now.session = answers.open
    await says(null)
    await act(() => tip()!.tip())
    // The signer's code loads for the press.
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1))
  })

  it('without a stop each reason is as before', async () => {
    answers.now.session = answers.none
    await says('no-balance')
    fake.key = 'cut'
    answers.now.session = answers.open
    await says('device')
  })
})
