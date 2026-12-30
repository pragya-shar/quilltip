// @vitest-environment happy-dom
/**
 * A tip shows in the reader's balance at the press, on the real
 * `PaymentsEngine` and the shell's own reading (`useLiveBalance`), with a
 * stand-in Convex client and signer: the figure drops and a "Sending" row
 * comes in the press itself, before the signer is asked; then the server
 * settles it. Accepted: the figure never rises again. Refused: the figure
 * returns and the row goes. Not known: both stay. Two tips drop twice; a
 * tip pressed in another tab drops here too; a reload while one is on its
 * way draws the lowered figure from the first paint. The press calls no
 * backend mutation of any kind, and a reader of practice money sees the
 * same drop, exact.
 */
import { act, createElement as h, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import { centsToBaseUnits } from '../../lib/payments/money'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { rowWords } from '../../components/pocket/copy'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { TipTarget } from '../../lib/payments/types'
import type { TabTipOutcome } from '../../lib/tab-ui/tip-flow'
import { useLiveBalance } from '../../shell/liveBalance'
import type { BalanceReading } from '../../shell/balance'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom has no Web Locks; the send queue needs one.
installWebLocks()

/** 20 XLM at $0.127328: $2.54. A $1 tip, in base units at that price. */
const HELD = BigInt(200_000_000)
const ONE_DOLLAR = centsToBaseUnits(100, 0.127328)

const fake = vi.hoisted(() => ({
  user: 'reader-1',
  /** Holds practice money from Quilltip only, counted in cents. */
  practice: false,
  /** Every backend mutation called, by name, in order. */
  mutations: [] as string[],
  /** Each send the signer was asked for, with the call that ends it. */
  sends: [] as {
    requestId: string
    end: (outcome: TabTipOutcome) => void
  }[],
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  /** What the server holds: what is left, and the tips it accepted. */
  const server = {
    available: '200000000',
    accepted: [] as string[],
    practice: false,
  }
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
        outstanding: (
          BigInt(200_000_000) - BigInt(server.available)
        ).toString(),
        available: server.available,
        availableCents: 0,
        ...(server.practice
          ? {
              // Practice money only: $2.54 counted in cents, nothing of
              // the reader's own.
              pots: {
                gift: {
                  available: server.available,
                  availableCents: 254 - server.accepted.length * 100,
                  converted: false,
                },
                own: { available: '0', availableCents: 0, converted: false },
              },
            }
          : {}),
      },
    ],
    availableCents: 0,
    pendingCents: server.accepted.length * 100,
    limits: {
      perTipCents: 500,
      dailyCents: 500,
      acceptedDay: new Date().toISOString().slice(0, 10),
      acceptedTodayCents: server.accepted.length * 100,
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
    recentRequestIds: [...server.accepted],
    onChain: true,
    ...(server.practice
      ? {
          practice: { started: true, grantsOn: true, grantWaiting: false },
        }
      : {}),
  })
  return {
    server,
    /** The server's state changed: a new snapshot, as Convex sends one. */
    changed() {
      cache.clear()
    },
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
    // Asked about its own unanswered tips, the server answers each by its
    // request id: accepted, with this tip's receipt, or still open.
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      const call = mutationOf(name)
      return async (args: never) => {
        fake.mutations.push(name)
        return call(args)
      }
    },
  })
)

function mutationOf(name: string) {
  return name === 'tabs:checkTipRequests'
    ? async ({ requestIds }: { requestIds: string[] }) =>
        requestIds.map((requestId) =>
          answers.server.accepted.includes(requestId)
            ? {
                requestId,
                state: 'accepted',
                receipt: {
                  receiptId: `receipt-${requestId}`,
                  articleId: 'jh7777s11fpgcd26ntb8fzy45s8k1jkb',
                  amountCents: 100,
                  passage: { startOffset: 0, endOffset: 6 },
                  writerName: 'A writer',
                  articleTitle: 'An article',
                },
              }
            : { requestId, state: 'open' }
        )
    : async () => {
        throw new Error('the stand-in signer never calls the server')
      }
}

// A ready device; each send waits until the test ends it.
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({
      state: 'ready',
      keyId: 1,
      view: 'ready',
      ...(fake.practice ? { practiceKeyHere: true } : {}),
    }),
    retireAfterBind: async () => [],
    send: (entry: OutboxEntry) =>
      new Promise<TabTipOutcome>((end) => {
        fake.sends.push({ requestId: entry.requestId, end })
      }),
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const line = (text: string, start: number): TipTarget => ({
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text, startOffset: start, endOffset: start + text.length },
})

/** What the shell's balance item and the dock's caption read. */
let shown: BalanceReading | null = null
function ShellFigure() {
  shown = useLiveBalance()
  return null
}

let root: Root | null = null
let detach: (() => void) | null = null
let stopWatch: (() => void) | null = null
let users = 0
/** Every figure the store published, in order, in cents. */
let figures: number[] = []

const app = () => h(Fragment, null, h(PaymentsEngine), h(ShellFigure))

async function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root!.render(app()))
}

/** The server sends a new snapshot; the engine renders with it. */
async function serverAnswers() {
  answers.changed()
  await act(async () => root!.render(app()))
}

function start(o: { practice?: boolean } = {}) {
  fake.user = `reader-p${++users}`
  fake.sends.length = 0
  fake.mutations.length = 0
  fake.practice = o.practice === true
  answers.server.available = HELD.toString()
  answers.server.accepted = []
  answers.server.practice = fake.practice
  answers.changed()
  figures = []
  detach = paymentsStore.attachShell()
  tokenNames(`${fake.user}|session-${fake.user}`)
  paymentsStore.setAuth('signed-in')
  stopWatch = paymentsStore.subscribe(() => {
    const cents = paymentsStore.get().balance?.available?.cents
    if (cents !== undefined && figures.at(-1) !== cents) figures.push(cents)
  })
}

/** The figure the shell shows now, in cents (null: no figure). */
const figure = () => shown?.available?.cents ?? null
/** The reader's rows, by status. */
const rows = () =>
  paymentsStore.get().readerActivity?.items.map((i) => i.status) ?? []

async function ready(id: string) {
  await vi.waitFor(
    () => {
      const s = paymentsStore.get()
      expect(s.tips[id]?.ready && s.tips[id]?.amount?.cents).toBe(100)
      expect(s.balance?.device).toBe('ready')
      expect(figure()).toBe(254)
    },
    { timeout: 3000 }
  )
  return paymentsStore.get().tips[id]!
}

/** Presses the control; returns what was true in the press itself. */
async function press(id: string) {
  const tip = await ready(id)
  const asked = fake.sends.length
  const called = fake.mutations.length
  await act(async () => {
    void tip.tip()
  })
  const phase = paymentsStore.get().tips[id]!.state
  return {
    figure: figure(),
    rows: rows(),
    // Nothing had reached the signer when the figure changed.
    signerAsked: fake.sends.length > asked,
    // Nor had any backend mutation been called.
    mutations: fake.mutations.slice(called),
    requestId: phase.phase === 'sending' ? phase.requestId : null,
  }
}

/** The signer's send for `requestId`, once the queue reached it. */
async function sendOf(requestId: string) {
  await vi.waitFor(
    () => expect(fake.sends.map((s) => s.requestId)).toContain(requestId),
    { timeout: 3000 }
  )
  return fake.sends.find((s) => s.requestId === requestId)!
}

const accepted = (amount = ONE_DOLLAR): TabTipOutcome => ({
  kind: 'accepted',
  receiptId: 'receipt-1',
  amount: amount.toString(),
  writer: 'GWRITER',
  alreadyAccepted: false,
})

afterEach(async () => {
  for (const s of fake.sends) s.end({ kind: 'unconfirmed' })
  forgetEngineMemory()
  freshWebLocks()
  await act(async () => root?.unmount())
  root = null
  shown = null
  stopWatch?.()
  stopWatch = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
  paymentsStore.setSession(null)
  detach?.()
  detach = null
  document.body.innerHTML = ''
})

describe('a tip in the balance at the press', () => {
  it('lowers the figure and adds a Sending row in the press, before the signer is asked', async () => {
    start()
    paymentsActions.register('control', { target: line('Line A', 0), meta })
    await mount()
    const at = await press('control')
    expect(at).toMatchObject({
      figure: 154,
      rows: ['sending'],
      signerAsked: false,
      mutations: [],
    })
    // The view the Balance sheet reads says the same.
    expect(paymentsStore.get().balance!.available!.display).toBe('≈ $1.54')
    expect(paymentsStore.get().balance!.pending!.cents).toBe(100)
  })

  it('accepted: the figure stays down through the answer and the server’s snapshot, never rising', async () => {
    start()
    paymentsActions.register('control', { target: line('Line A', 0), meta })
    await mount()
    const { requestId } = await press('control')
    const send = await sendOf(requestId!)
    await act(async () => send.end(accepted()))
    await vi.waitFor(() =>
      expect(paymentsStore.get().tips.control!.state.phase).toBe('sent')
    )
    // Sent, and the server's snapshot not here yet: the entry still counts.
    expect([figure(), rows()]).toEqual([154, ['sending']])
    answers.server.available = (HELD - ONE_DOLLAR).toString()
    answers.server.accepted = [requestId!]
    await serverAnswers()
    // The server's figure now holds the tip, and the row is the server's.
    expect([figure(), rows()]).toEqual([154, []])
    // The entry goes once the server listed it; the figure did not move.
    await vi.waitFor(() => expect(createOutbox().list(fake.user)).toEqual([]))
    expect(figures).toEqual([254, 154])
  })

  it('refused: the figure returns, the row goes, and the control keeps the refusal', async () => {
    start()
    paymentsActions.register('control', { target: line('Line A', 0), meta })
    await mount()
    const { requestId } = await press('control')
    const send = await sendOf(requestId!)
    await act(async () =>
      send.end({ kind: 'refused', code: 'TAB_SELF_TIP', message: null })
    )
    await vi.waitFor(() => expect(figure()).toBe(254))
    expect(rows()).toEqual([])
    expect(paymentsStore.get().tips.control!.state).toMatchObject({
      phase: 'failed',
      code: 'TAB_SELF_TIP',
    })
    expect(figures).toEqual([254, 154, 254])
  })

  it('not known: the figure stays down and the row says it is being checked', async () => {
    start()
    paymentsActions.register('control', { target: line('Line A', 0), meta })
    await mount()
    const { requestId } = await press('control')
    const send = await sendOf(requestId!)
    await act(async () => send.end({ kind: 'unconfirmed' }))
    await vi.waitFor(() =>
      expect(paymentsStore.get().tips.control!.state.phase).toBe('checking')
    )
    expect([figure(), rows()]).toEqual([154, ['sending']])
    expect(figures).toEqual([254, 154])
  })

  it('two tips in a row: each press drops the figure at once', async () => {
    start()
    paymentsActions.register('a', { target: line('Line A', 0), meta })
    paymentsActions.register('b', { target: line('Line B', 20), meta })
    await mount()
    const first = await press('a')
    expect(first.figure).toBe(154)
    // The second press waits behind the first in the queue; its figure
    // does not.
    const tipB = paymentsStore.get().tips.b!
    await act(async () => {
      void tipB.tip()
    })
    expect(figure()).toBe(54)
    expect(rows()).toEqual(['sending', 'sending'])
    // The first is accepted and the server says so; the second still counts.
    const send = await sendOf(first.requestId!)
    await act(async () => send.end(accepted()))
    answers.server.available = (HELD - ONE_DOLLAR).toString()
    answers.server.accepted = [first.requestId!]
    await serverAnswers()
    expect([figure(), rows()]).toEqual([54, ['sending']])
    expect(figures).toEqual([254, 154, 54])
  })

  it('a tip pressed in another tab lowers the figure here as its entry lands', async () => {
    start()
    await mount()
    await vi.waitFor(() => expect(figure()).toBe(254))
    // The other tab's press: its entry in the shared outbox, and the
    // storage event this tab receives for it.
    const pair = `${fake.user}|session-${fake.user}`
    expect(
      createOutbox().put(
        {
          requestId: 'other-tab-1',
          userId: fake.user,
          pressedFor: pair,
          articleId: ARTICLE,
          passage: null,
          amountCents: 100,
          estimate: ONE_DOLLAR.toString(),
          createdAt: Date.now(),
          meta,
        },
        true
      )
    ).toBe(true)
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'quilltip-balance-tips' })
      )
    })
    expect([figure(), rows()]).toEqual([154, ['sending']])
  })

  it('a reload while a tip is on its way draws the lowered figure from its first figure', async () => {
    start()
    paymentsActions.register('control', { target: line('Line A', 0), meta })
    await mount()
    const { requestId } = await press('control')
    await sendOf(requestId!)
    // The page goes; a new page loads the engine again with the same
    // storage and no answer yet.
    await act(async () => root!.unmount())
    forgetEngineMemory()
    freshWebLocks()
    paymentsActions.unregister('control')
    paymentsStore.setAuth('loading')
    paymentsStore.setSession(null)
    paymentsStore.setAuth('signed-in')
    tokenNames(`${fake.user}|session-${fake.user}`)
    figures = []
    shown = null
    await mount()
    await vi.waitFor(() => expect(figure()).toBe(154))
    expect(rows()).toEqual(['sending'])
    // No figure without the tip was ever published after the reload.
    expect(figures).toEqual([154])
  })

  it('accepted for a base unit more or less than the estimate, as when the price moved: the figure never rises', async () => {
    for (const off of [BigInt(1), BigInt(-1)]) {
      start()
      paymentsActions.register('control', { target: line('Line A', 0), meta })
      await mount()
      const { requestId } = await press('control')
      const send = await sendOf(requestId!)
      const charged = ONE_DOLLAR + off
      await act(async () => send.end(accepted(charged)))
      answers.server.available = (HELD - charged).toString()
      answers.server.accepted = [requestId!]
      await serverAnswers()
      await vi.waitFor(() => expect(createOutbox().list(fake.user)).toEqual([]))
      expect(rows()).toEqual([])
      // Every figure published after the press is at or under the one the
      // press showed.
      const [before, atPress, ...later] = figures
      expect([before, atPress]).toEqual([254, 154])
      for (const f of later) expect(f).toBeLessThanOrEqual(154)
      expect(figure()!).toBeLessThanOrEqual(154)
      await act(async () => root?.unmount())
      root = null
      for (const id of Object.keys(paymentsStore.get().registrations))
        paymentsActions.unregister(id)
      stopWatch?.()
      detach?.()
    }
  })

  it('not known: the row’s words promise no money back, now or once it is being checked', async () => {
    start()
    paymentsActions.register('control', { target: line('Line A', 0), meta })
    await mount()
    const { requestId } = await press('control')
    const send = await sendOf(requestId!)
    await act(async () => send.end({ kind: 'unconfirmed' }))
    await vi.waitFor(() =>
      expect(paymentsStore.get().tips.control!.state.phase).toBe('checking')
    )
    const shown = paymentsStore.get().readerActivity!.items[0]!
    // The same row once a signed tip's answer has been missing a while.
    const checking = { ...shown, checking: true as const }
    for (const item of [shown, checking]) {
      const words = rowWords(item)
      expect(words.status).toBe('sending')
      for (const said of [words.short, words.long])
        expect(said).not.toMatch(
          /refund|money back|returned|not charged|back to you|get it back/i
        )
    }
    expect(rowWords(checking)).toMatchObject({
      short: 'Checking your tip',
      long: 'Checking your tip. Nothing new is sent for it.',
    })
  })

  it('practice money: the exact figure drops at the press, before the signer or any mutation is called', async () => {
    start({ practice: true })
    paymentsActions.register('control', { target: line('Line A', 0), meta })
    await mount()
    await vi.waitFor(() =>
      expect(paymentsStore.get().balance?.holds).toBe('practice')
    )
    const at = await press('control')
    expect(at).toMatchObject({
      figure: 154,
      rows: ['sending'],
      signerAsked: false,
      mutations: [],
    })
    const balance = paymentsStore.get().balance!
    expect(balance.available).toMatchObject({ cents: 154, display: '$1.54' })
    expect(balance.available!.converted).not.toBe(true)
    expect(balance.practiceLeft).toMatchObject({ cents: 154 })
    // Accepted: the server's cents now hold the tip; the figure stays.
    const send = await sendOf(at.requestId!)
    await act(async () => send.end(accepted()))
    answers.server.available = (HELD - ONE_DOLLAR).toString()
    answers.server.accepted = [at.requestId!]
    await serverAnswers()
    await vi.waitFor(() => expect(createOutbox().list(fake.user)).toEqual([]))
    expect([figure(), rows()]).toEqual([154, []])
    expect(figures).toEqual([254, 154])
  })
})
