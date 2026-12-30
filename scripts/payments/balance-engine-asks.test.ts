// @vitest-environment happy-dom
/**
 * The real PaymentsEngine with a stand-in Convex client and signer: how it
 * asks the server about tips it does not know yet (in groups the server
 * takes whole), reads a device again that it could not read, keeps the job
 * reports of a remount, and ages a tip it never saw from its first question.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PaymentsEngine,
  engineMemoryForTest,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import type { RequestAnswer } from '../../lib/payments/reconcile'
import { paymentsStore } from '../../lib/payments/store'
import { pageLoad } from '../../lib/payments/pageLoad'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { DeviceReading } from '../../lib/payments/live/signer'
import type { TipTarget } from '../../lib/payments/types'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { tokenNames } from './sessionToken'
import { writeTipIds } from '../../lib/payments/tipEnds'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { PASSPHRASE, READER, SCOPE, TAB } from '../tab/helpers'
import { createSessionKeyStore } from '../../lib/stellar/v2/tab'
import { ACCEPT_MARGIN_LEDGERS } from '../../lib/stellar/v2/tab/session-key'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const fake = vi.hoisted(() => ({
  user: 'reader-k1',
  /** Each question: its request ids and prepared rows together. */
  questions: [] as string[][],
  answers: new Map<string, unknown>(),
  /** The device readings the signer gives, in order; the last repeats. */
  readings: [] as (DeviceReading | Promise<DeviceReading>)[],
  reads: 0,
  /** Request ids the session lists as accepted. */
  recent: [] as string[],
  /** Renders that get no session answer yet (it comes late). */
  coldRenders: 0,
  /** Holds every answer until released. */
  hold: null as Promise<void> | null,
  /** When set, device readings come from this real signer. */
  real: null as null | {
    deviceState: (...args: never[]) => Promise<DeviceReading>
  },
  /** Whether this browser can make a key, each time it is asked. */
  makesKeys: vi.fn(async (): Promise<'yes' | 'no'> => 'yes'),
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const cache = new Map<string, unknown>()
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
    recentRequestIds: [...recent],
    onChain: true,
  })
  return {
    of(name: string, user: string, recent: string[]): unknown {
      const key =
        name === 'balance:session'
          ? `${name}:${user}:${recent.join(',')}`
          : name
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
    useQuery: (fn: unknown, args: unknown) => {
      if (args === 'skip') return undefined
      const name = getFunctionName(fn as never)
      if (name === 'balance:session' && fake.coldRenders > 0) {
        fake.coldRenders--
        return undefined
      }
      return answers.of(name, fake.user, fake.recent)
    },
    usePaginatedQuery: () => answers.page,
    useMutation: (fn: unknown) => {
      if (getFunctionName(fn as never) !== 'tabs:checkTipRequests')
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
        const keys = [...requestIds, ...prepareIds.map((p) => `prepare:${p}`)]
        fake.questions.push(keys)
        if (fake.hold) await fake.hold
        return keys.map(
          (key): RequestAnswer =>
            (fake.answers.get(key) as RequestAnswer | undefined) ?? {
              requestId: key,
              state: 'open',
            }
        )
      }
    },
  })
)

vi.mock('@/components/newcomer/keySupport', () => ({
  keySupport: () => fake.makesKeys(),
}))
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async (...args: never[]) => {
      if (fake.real) {
        fake.reads++
        return fake.real.deviceState(...args)
      }
      const r =
        fake.readings[Math.min(fake.reads, fake.readings.length - 1)] ??
        ({ state: 'ready', keyId: 1, view: 'ready' } as const)
      fake.reads++
      return r
    },
    retireAfterBind: async () => [],
    send: () => new Promise(() => {}),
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

function start() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fake.user = `reader-k${++users}`
  fake.questions = []
  fake.answers = new Map()
  fake.readings = []
  fake.reads = 0
  fake.recent = []
  fake.coldRenders = 0
  fake.hold = null
  fake.real = null
  fake.makesKeys.mockReset().mockResolvedValue('yes')
  detach = paymentsStore.attachShell()
  tokenNames(`${fake.user}|session-${fake.user}`)
  paymentsStore.setAuth('signed-in')
}
const pair = () => `${fake.user}|session-${fake.user}`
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
const signed = (requestId: string): OutboxEntry => ({
  requestId,
  userId: fake.user,
  articleId: ARTICLE,
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: Date.now() - 30_000,
  meta,
  pressedFor: pair(),
  submit: {
    prepareId: `prep-${requestId}`,
    receipt: {
      amount: '1',
      articleId: 'A',
      clientRef: `ref-${requestId}`,
      contentHash: 'H',
      cumulativeAfter: '1',
      highlightId: null,
      seq: 1,
    },
    signature: 's',
  },
})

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

describe('the engine asks about tips not known yet', () => {
  it.each([
    ['this load', () => pageLoad.mark()],
    ['an earlier load', () => 'an-earlier-load'],
  ])(
    'of %s in groups the server takes whole: at most fifty keys a question',
    async (_name, load) => {
      start()
      const outbox = createOutbox()
      for (let i = 0; i < 30; i++)
        outbox.put({ ...signed(`many-${i}`), load: load() }, true)
      await mountEngine()
      await vi.waitFor(() => expect(fake.questions.length).toBeGreaterThan(1), {
        timeout: 3000,
      })
      // 30 tips, each by its request id and its prepared row: 60 keys.
      const first = fake.questions.slice(0, 2)
      expect(first.every((q) => q.length <= 50)).toBe(true)
      expect(new Set(first.flat()).size).toBe(60)
    }
  )
})

describe('a device the engine could not read', () => {
  it('is read again after a while, and tipping comes back', async () => {
    start()
    fake.readings = [
      { state: 'checking', keyId: null, view: 'unchecked' },
      { state: 'ready', keyId: 1, view: 'ready' },
    ]
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.device).toBe('checking')
    )
    await tick(6_000)
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 3000 }
    )
    expect(fake.reads).toBeGreaterThan(1)
  })
})

describe('practice money with a new key, on a phone without one', () => {
  const offered = () => paymentsStore.get().balance?.practice?.refillNew
  /** The server offers it (or not), and this browser holds no key. */
  function onNewPhone(offers = true) {
    start()
    const session = answers.of('balance:session', fake.user, fake.recent)
    Object.assign(session as object, {
      ledger: { sequence: 100, closedAt: Date.now() },
      practice: {
        started: true,
        grantsOn: true,
        grantWaiting: false,
        ...(offers
          ? { refillNew: { refillFor: 'one', signedInUntil: null } }
          : {}),
      },
    })
    fake.readings = [
      {
        state: 'needs-setup',
        keyId: null,
        view: 'none',
        practiceKeyHere: false,
      },
    ]
  }
  const mounted = async () => {
    await mountEngine()
    // The keys are read once the page is idle.
    await tick(1_000)
    expect(fake.reads).toBeGreaterThan(0)
    expect(paymentsStore.get().balance?.practice?.started).toBe(true)
  }

  it('is offered once this browser says it can make a key, not before', async () => {
    onNewPhone()
    let says = (_: 'yes' | 'no') => {}
    fake.makesKeys.mockReturnValue(new Promise((resolve) => (says = resolve)))
    await mounted()
    expect(fake.makesKeys).toHaveBeenCalledTimes(1)
    expect(offered()).toBeUndefined()
    await act(async () => says('yes'))
    expect(offered()).toEqual({ refillFor: 'one', signedInUntil: null })
    // It said yes once: no later render asks again.
    await tick(10_000)
    expect(fake.makesKeys).toHaveBeenCalledTimes(1)
  })

  it('is not offered in a browser that cannot make one: no passkey prompt for nothing', async () => {
    onNewPhone()
    fake.makesKeys.mockResolvedValue('no')
    await mounted()
    expect(fake.makesKeys).toHaveBeenCalled()
    expect(offered()).toBeUndefined()
  })

  it('asks the browser nothing where the server offers none', async () => {
    onNewPhone(false)
    await mounted()
    expect(fake.makesKeys).not.toHaveBeenCalled()
  })
})

describe('a practice key reaching its signing cutoff', () => {
  function practiceSession() {
    start()
    const session = answers.of('balance:session', fake.user, fake.recent) as {
      practice?: {
        started: boolean
        grantsOn: boolean
        grantWaiting: boolean
        refillKeyId?: number
        refillFor?: string
      }
      ledger: { sequence: number; closedAt: number }
    }
    session.practice = { started: true, grantsOn: true, grantWaiting: false }
    session.ledger = { sequence: 100, closedAt: Date.now() }
    fake.readings.push(
      {
        state: 'ready',
        keyId: 1,
        view: 'ready',
        practiceKeyHere: true,
        practiceCutoffLedger: 110,
      },
      {
        state: 'needs-setup',
        keyId: null,
        view: 'expired',
        practiceKeyHere: false,
      }
    )
    return session
  }

  it('rechecks the practice key at its cutoff without another indexer update', async () => {
    practiceSession()
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
    )
    const reads = fake.reads
    await tick(50_000)
    expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
    expect(fake.reads).toBeGreaterThan(reads)
  })

  it('offers practice money again while the key it raises is this phone’s, and not past its cutoff', async () => {
    const session = practiceSession()
    Object.assign(session.practice!, { refillKeyId: 0, refillFor: 'one' })
    const first = fake.readings[0] as DeviceReading
    // The key that signs here is another one: its id says nothing of this.
    Object.assign(first, { keyId: 1, practiceKeyId: 0 })
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.practice?.refillFor).toBe('one')
    )
    await tick(50_000)
    expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
    expect(paymentsStore.get().balance?.practice?.refillFor).toBeUndefined()
  })

  it('offers none when the server raises another phone’s key', async () => {
    const session = practiceSession()
    Object.assign(session.practice!, { refillKeyId: 1, refillFor: 'one' })
    Object.assign(fake.readings[0] as DeviceReading, {
      keyId: 1,
      practiceKeyId: 0,
    })
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
    )
    expect(paymentsStore.get().balance?.practice?.refillFor).toBeUndefined()
  })

  it('expires the cached approval while the newer ledger’s device read is pending', async () => {
    const session = practiceSession()
    let finish!: (reading: DeviceReading) => void
    fake.readings[1] = new Promise<DeviceReading>((resolve) => {
      finish = resolve
    })
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
    )
    await tick(3_000)
    session.ledger = { sequence: 109, closedAt: Date.now() }
    await act(async () => root!.render(h(PaymentsEngine)))
    expect(fake.reads).toBe(2)
    await tick(5_100)
    expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
    await act(async () =>
      finish({ state: 'needs-setup', keyId: null, view: 'expired' })
    )
    expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
  })

  it('drops a cached practice approval when a new ledger reaches its cutoff early', async () => {
    const session = practiceSession()
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
    )
    // Even if the next device read repeats the old result, the new ledger
    // has gone past the acceptance boundary for that approval.
    fake.readings[1] = fake.readings[0]!
    session.ledger = { sequence: 111, closedAt: Date.now() }
    await act(async () => root!.render(h(PaymentsEngine)))
    expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
  })

  it('with the real signer, ends the practice key at its cutoff while the indexer stays still', async () => {
    vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
    vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
    globalThis.indexedDB = new IDBFactory()
    try {
      const held = await createSessionKeyStore().generate(SCOPE)
      const actual = await vi.importActual<
        typeof import('../../lib/payments/live/signer')
      >('../../lib/payments/live/signer')
      const session = practiceSession()
      // IndexedDB's own tasks run on real time; the engine's clock is fake.
      vi.useRealTimers()
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: [
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'Date',
        ],
      })
      session.ledger = { sequence: 100, closedAt: Date.now() }
      fake.real = actual.createSigner(READER)
      // The indexer stopped at ledger 100; Convex refuses from ledger 110,
      // about 50 s on, and the session never changes again.
      ;(session as unknown as { devices: unknown[] }).devices = [
        {
          keyId: 1,
          publicKey: held.info.publicKey,
          granted: true,
          revoked: false,
          validUntilLedger: 100 + ACCEPT_MARGIN_LEDGERS + 10,
        },
      ]
      await mountEngine()
      await vi.waitFor(() =>
        expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
      )
      await tick(45_000)
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
      const reads = fake.reads
      await tick(10_000)
      await vi.waitFor(() => expect(fake.reads).toBeGreaterThan(reads))
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('drops the approval at once when the server revokes the key, before the new read ends', async () => {
    const session = practiceSession() as ReturnType<typeof practiceSession> & {
      devices: { revoked: boolean }[]
    }
    // The read after the change never ends (storage busy).
    fake.readings[1] = new Promise<DeviceReading>(() => {})
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
    )
    session.devices = session.devices.map((d) => ({ ...d, revoked: true }))
    await act(async () => root!.render(h(PaymentsEngine)))
    expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
  })

  it('drops the approval when a ledger at its cutoff comes with a server clock ahead of this one', async () => {
    const session = practiceSession()
    await mountEngine()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.practice?.keyHere).toBe(true)
    )
    fake.readings[1] = fake.readings[0]!
    session.ledger = { sequence: 110, closedAt: Date.now() + 90_000 }
    await act(async () => root!.render(h(PaymentsEngine)))
    expect(paymentsStore.get().balance?.practice?.keyHere).toBe(false)
  })
})

describe('what a remount keeps', () => {
  it('a render with no reader yet never wipes the job reports kept for the reader', async () => {
    start()
    // An earlier mount: this reader's control sends request r-kept, and its
    // job reported it accepted before the engine went away.
    const memory = engineMemoryForTest()
    const key = `${fake.user}|GREADER`
    memory.jobs = { key, jobs: { 'r-kept': { status: 'sent' } } }
    memory.tips = {
      pair: pair(),
      all: {
        control: {
          phase: {
            phase: 'sending',
            requestId: 'r-kept',
            amount: { cents: 100, display: '$1.00', short: '$1' },
          },
          chosen: null,
        },
      },
    }
    paymentsActions.register('control', { target: LINE, meta })
    // The first renders have no session answer, so no reader yet.
    fake.coldRenders = 3
    await mountEngine()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    // The answer arrives; a registration change renders the engine.
    fake.coldRenders = 0
    await act(async () => {
      paymentsActions.register('other', {
        target: { kind: 'article', articleId: ARTICLE },
        meta,
      })
    })
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.state.phase).toBe('sent'),
      { timeout: 3000 }
    )
  })
})

describe('a tip this page never saw', () => {
  const press = () => {
    const memory = engineMemoryForTest()
    memory.tips = {
      pair: pair(),
      all: {
        control: {
          phase: {
            phase: 'checking',
            requestId: 'never-seen',
            amount: { cents: 100, display: '$1.00', short: '$1' },
          },
          chosen: null,
        },
      },
    }
    fake.answers.set('never-seen', { requestId: 'never-seen', state: 'none' })
    paymentsActions.register('control', { target: LINE, meta })
  }

  it('with no record of its ids: never refused, and after the window it cannot be confirmed', async () => {
    start()
    press()
    await mountEngine()
    await tick(2_000)
    expect(fake.questions.flat()).toContain('never-seen')
    // Ten minutes after the first question: still not known, since a
    // renamed id could still be accepted until the last run's own window.
    for (let i = 0; i < 20; i++) await tick(30_000)
    expect(paymentsStore.get().tips.control?.state.phase).toBe('checking')
    for (let i = 0; i < 3; i++) await tick(30_000)
    expect(paymentsStore.get().tips.control?.state.phase).toBe('unconfirmed')
    // And the questions stop.
    const asked = fake.questions.length
    for (let i = 0; i < 4; i++) await tick(60_000)
    expect(fake.questions.length).toBe(asked)
  }, 30000)

  it('with the running tab’s record of every id: a confirmed refusal after the window', async () => {
    start()
    writeTipIds(fake.user, ['never-seen'])
    press()
    await mountEngine()
    await tick(2_000)
    for (let i = 0; i < 10; i++) await tick(30_000)
    expect(paymentsStore.get().tips.control?.state.phase).toBe('checking')
    for (let i = 0; i < 4; i++) await tick(30_000)
    expect(paymentsStore.get().tips.control?.state).toMatchObject({
      phase: 'failed',
      code: 'EXPIRED_CONFIRMED',
    })
  }, 30000)
})

describe('when the engine asks at once', () => {
  it('when the session newly lists an asked id', async () => {
    start()
    createOutbox().put(signed('listed-1'), true)
    await mountEngine()
    await vi.waitFor(() => expect(fake.questions.length).toBeGreaterThan(0))
    await tick(1_000)
    const before = fake.questions.length
    // The session lists it now; a render follows.
    fake.recent = ['listed-1']
    await act(async () => {
      paymentsActions.register('other', {
        target: { kind: 'article', articleId: ARTICLE },
        meta,
      })
    })
    await tick(100)
    expect(fake.questions.length).toBeGreaterThan(before)
  })

  it('when the page is shown again', async () => {
    start()
    createOutbox().put(signed('shown-1'), true)
    await mountEngine()
    await vi.waitFor(() => expect(fake.questions.length).toBeGreaterThan(0))
    await tick(1_000)
    const before = fake.questions.length
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    await tick(100)
    expect(fake.questions.length).toBeGreaterThan(before)
  })
})

describe('a device read that keeps failing', () => {
  it('is read again less and less often', async () => {
    start()
    fake.readings = [{ state: 'checking', keyId: null, view: 'unchecked' }]
    await mountEngine()
    await vi.waitFor(() => expect(fake.reads).toBe(1))
    // 5, 10, 20, 40 s: about four more reads in 75 s, not fifteen.
    for (let i = 0; i < 15; i++) await tick(5_000)
    expect(fake.reads).toBeGreaterThanOrEqual(4)
    expect(fake.reads).toBeLessThanOrEqual(6)
  })
})

describe('the engine’s own wiring', () => {
  it('writes the record of a pressed tip’s ids before anything is asked of the server', async () => {
    start()
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.control?.ready).toBe(true),
      { timeout: 3000 }
    )
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(
      'pressed-w' as `${string}-${string}-${string}-${string}-${string}`
    )
    await act(async () => paymentsStore.get().tips.control!.tip())
    // The lock of the page load, then the tip's own.
    await tick(100)
    await tick(100)
    expect(
      window.localStorage.getItem(
        `quilltip-tip-ids:${fake.user}:none-pressed-w`
      )
    ).toContain('none-pressed-w')
    vi.restoreAllMocks()
  })

  it('reads the outbox again when the page is shown, with no storage event', async () => {
    start()
    createOutbox().put(signed('gone-1'), true)
    await mountEngine()
    await vi.waitFor(() =>
      expect(
        paymentsStore
          .get()
          .readerActivity?.items.some((i) => i.requestId === 'gone-1')
      ).toBe(true)
    )
    // Another tab removes it; no event reaches this page.
    const raw = JSON.parse(
      window.localStorage.getItem('quilltip-balance-tips')!
    )
    window.localStorage.setItem(
      'quilltip-balance-tips',
      JSON.stringify(raw.filter((e: OutboxEntry) => e.requestId !== 'gone-1'))
    )
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'))
      await Promise.resolve()
    })
    await vi.waitFor(() =>
      expect(
        paymentsStore
          .get()
          .readerActivity?.items.some((i) => i.requestId === 'gone-1')
      ).toBe(false)
    )
  })

  it('asks at once when the session newly lists a tip another tab ran', async () => {
    start()
    const memory = engineMemoryForTest()
    memory.tips = {
      pair: pair(),
      all: {
        control: {
          phase: {
            phase: 'checking',
            requestId: 'orphan-1',
            amount: { cents: 100, display: '$1.00', short: '$1' },
          },
          chosen: null,
        },
      },
    }
    paymentsActions.register('control', { target: LINE, meta })
    await mountEngine()
    await tick(2_000)
    const before = fake.questions.length
    expect(before).toBeGreaterThan(0)
    fake.recent = ['orphan-1']
    await act(async () => {
      paymentsActions.register('other', {
        target: { kind: 'article', articleId: ARTICLE },
        meta,
      })
    })
    await tick(1_100)
    expect(fake.questions.length).toBeGreaterThan(before)
  })

  it('a late answer, after the session names another reader, ends nothing', async () => {
    start()
    const old = { ...signed('late-1'), createdAt: Date.now() - 20 * 60_000 }
    createOutbox().put(old, true)
    fake.answers.set('late-1', { requestId: 'late-1', state: 'closed' })
    fake.answers.set('prepare:prep-late-1', {
      requestId: 'prepare:prep-late-1',
      state: 'closed',
    })
    let release!: () => void
    fake.hold = new Promise<void>((r) => (release = r))
    await mountEngine()
    await vi.waitFor(() => expect(fake.questions.length).toBeGreaterThan(0))
    // Another tab signs someone else in before the answer lands.
    tokenNames('someone-else|session-x')
    await act(async () => {
      release()
      await Promise.resolve()
    })
    await tick(100)
    expect(
      createOutbox()
        .list(fake.user)
        .map((e) => e.requestId)
    ).toEqual(['late-1'])
  })
})
