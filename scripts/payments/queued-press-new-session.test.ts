// @vitest-environment happy-dom
/**
 * A press that waits in the store (`queuedTaps`) for a new session's engine
 * while a tip of the same reader has no known result: the real engine and
 * the runtime's own controllers, with a stand-in Convex client and signer.
 * The first tip's voucher has left (`submitTip` is called and not answered)
 * when the page gets a new session of the same account.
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
import FirstTipHandoff from '../../components/read/FirstTipHandoff'
import { pageOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { leftTips } from '../../lib/payments/leftTips'
import { noteResult } from '../../lib/payments/pressAfterResult'
import { shellRuntime } from '../../lib/payments/runtime'
import { holdFigures } from '../../lib/payments/sameReader'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type {
  FirstTipRequest,
  TipController,
  TipTarget,
} from '../../lib/payments/types'
import { firstTip, firstTipWriter, READY_WAIT_MS } from '../../shell/firstTip'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { pressNow } from './pressNow'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom has no Web Locks; the send queue needs one.
installWebLocks()

const fake = vi.hoisted(() => ({
  user: 'reader-1',
  /** The signer answers `checking` while the session has no ledger. */
  checkWithLedger: false,
  /** How often the engine asked the signer to retire older keys. */
  retires: 0,
  /** What the signer was asked to send, in order. */
  sends: [] as {
    requestId: string
    articleId: string
    amountCents: number
    passage: unknown
    priceUsd?: number
    priceToken?: string
    payTo?: string
    pressedAt?: number
  }[],
}))

/** The vouchers the server has and has not answered, in order. */
const server = vi.hoisted(() => ({
  open: [] as {
    prepareId: string
    accept: () => void
    refuse: () => void
  }[],
  /** The requests it took, as the session's answer lists them. */
  accepted: [] as string[],
}))

// Stable answers, as Convex gives: the same object until the data changes.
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
        contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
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
      acceptedDay: '2026-11-28',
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
  /** Per-test answers by function name, over the defaults. */
  const overrides = new Map<string, unknown>()
  return {
    overrides,
    of(name: string, user: string): unknown {
      if (overrides.has(name)) return overrides.get(name)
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
      return (args: { prepareId: string; requestIds?: string[] }) => {
        if (name === 'tabs:submitTip')
          return new Promise((done) => {
            server.open.push({
              prepareId: args.prepareId,
              accept: () => {
                const id = args.prepareId.replace('prepare-', '')
                if (!server.accepted.includes(id)) server.accepted.push(id)
                done({ receiptId: `receipt-${args.prepareId}` })
              },
              refuse: () => done({ refused: 'TAB_PREPARE_EXPIRED' }),
            })
          })
        // Asked about a tip: no answer yet, so nothing is known of it here.
        return new Promise(() => {})
      }
    },
  })
)

// The signer the engine imports when idle: a ready device whose sends stay
// in flight, so a control stays `sending`.
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async (_devices: unknown, clock: unknown) =>
      fake.checkWithLedger && !clock
        ? { state: 'checking', keyId: null, view: 'unchecked' }
        : { state: 'ready', keyId: 1, view: 'ready' },
    retireAfterBind: async () => {
      fake.retires++
      return []
    },
    send: async (
      entry: OutboxEntry,
      _keyId: number,
      deps: {
        saveSubmit(id: string, submit: never): boolean
        submitTip(
          args: never
        ): Promise<{ receiptId: string } | { refused: string }>
      }
    ) => {
      fake.sends.push({
        requestId: entry.requestId,
        articleId: entry.articleId,
        amountCents: entry.amountCents,
        passage: entry.passage,
        priceUsd: entry.priceUsd,
        priceToken: entry.priceToken,
        payTo: entry.payTo,
        pressedAt: entry.pressedAt,
      })
      const voucher = {
        prepareId: `prepare-${entry.requestId}`,
        receipt: {},
        signature: 'signature',
      }
      deps.saveSubmit(entry.requestId, voucher as never)
      const answer = await deps.submitTip(voucher as never)
      if ('refused' in answer)
        return { kind: 'refused', code: answer.refused, message: null }
      return { kind: 'accepted', receiptId: answer.receiptId }
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const line = (text: string, start: number): TipTarget => ({
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text, startOffset: start, endOffset: start + text.length },
})

let root: Root | null = null
let detach: (() => void) | null = null
let users = 0

function start() {
  // A fresh reader per test: the outbox and the queue are per user.
  fake.user = `reader-${++users}`
  fake.sends.length = 0
  server.open.length = 0
  server.accepted.length = 0
  detach = paymentsStore.attachShell()
  // The token names the pair the server answers for.
  tokenNames(pairOfReader())
  paymentsStore.setAuth('signed-in')
}

/** The pair the stand-in server answers for the reader in this test. */
const pairOfReader = () => `${fake.user}|session-${fake.user}`

afterEach(async () => {
  vi.useRealTimers()
  firstTipWriter.set({ phase: 'idle' })
  handing = false
  handed = 0
  release()
  release = () => {}
  forgetEngineMemory()
  // Its ids are the same in every case.
  leftTips.clear()
  // A new browser for the next test: no lock left held by a send that
  // never ends.
  freshWebLocks()
  await act(async () => root?.unmount())
  root = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
  paymentsStore.setSession(null)
  answers.overrides.clear()
  answers.auth.isAuthenticated = true
  fake.checkWithLedger = false
  detach?.()
  detach = null
  document.body.innerHTML = ''
})

const A = line('Line A', 0)
const B = line('Line B', 20)
const PASSAGE = (A as { passage: NonNullable<OutboxEntry['passage']> }).passage
let release: () => void = () => {}
/** What each control shows, as a surface reads it. */
const shows: Record<string, TipController> = {}

/** Whether line A's control also takes a first tip, as the tip bar does, and
 * how often it took one. */
let handing = false
let handed = 0

function Control({ id, target }: { id: string; target: TipTarget }) {
  const tip = shellRuntime.useTip(target, meta as never, id)
  shows[id] = tip
  if (!handing || id !== 'a') return null
  return h(FirstTipHandoff, {
    article: { id: ARTICLE } as never,
    onState: () => {},
    ready: tip.ready,
    passage: PASSAGE as never,
    lineOf: () => undefined as never,
    tip,
    // As the bar asks (`sendable`, components/read/TipBar.tsx).
    sendable:
      tip.unavailable === null &&
      tip.blocked === null &&
      tip.amount !== null &&
      tip.state.phase === 'idle',
    off: false,
    priceStopped: false,
    send: (_line, options) => void tip.tip(options),
    onHanded: () => void handed++,
    phase: tip.state.phase,
    checking: false,
    onSaid: () => {},
  })
}
const draw = () =>
  act(async () =>
    root!.render(
      h(
        'div',
        null,
        h(PaymentsEngine),
        h(Control, { id: 'a', target: A }),
        h(Control, { id: 'b', target: B })
      )
    )
  )
const settle = (ms = 250) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
/** `at`: when it began, where a busy page handles it later. */
const press = (id: string, at?: number) =>
  act(
    async () =>
      void shows[id]!.tip(
        at === undefined ? undefined : pressNow({ at, steady: null })
      )
  )
const second = () => `${fake.user}|session-second`

/** The page with both lines ready for one reader. */
async function opened(before?: () => void, ready = ['a', 'b']) {
  start()
  before?.()
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await draw()
  await vi.waitFor(
    () => {
      for (const id of ready)
        expect(shows[id]).toMatchObject({
          ready: true,
          unavailable: null,
          amount: { cents: 100 },
          state: { phase: 'idle' },
        })
    },
    { timeout: 3000 }
  )
}
/** A signed tip on line A that an earlier load of the page left behind. */
function leftBehind(createdAt = Date.now()) {
  pageOutbox().put({
    requestId: 'earlier-tip',
    userId: fake.user,
    load: 'an earlier load',
    pressedFor: pairOfReader(),
    articleId: ARTICLE,
    passage: (A as { passage: OutboxEntry['passage'] }).passage,
    amountCents: 100,
    estimate: '1',
    createdAt,
    meta,
    submit: { prepareId: 'prepare-earlier-tip' } as never,
  })
}
/** The first tip, on line A: its voucher has left, with no answer. */
async function firstTipLeaves() {
  await press('a')
  await vi.waitFor(() => expect(server.open).toHaveLength(1), { timeout: 3000 })
  expect(shows.a!.state.phase).toBe('sending')
}
/** The page has a new session of the same account. */
const newSession = () => act(async () => tokenNames(second()))
/** The server answers for that session, with the tips it took by now. */
async function sessionAnswers() {
  answers.overrides.set('balance:session', {
    ...(answers.of('balance:session', fake.user) as object),
    sessionId: 'session-second',
    recentRequestIds: [...server.accepted],
  })
  await draw()
}
const firstResult = () => act(async () => server.open[0]!.accept())
/** Answers every later voucher too, so nothing waits behind another. */
async function toTheEnd() {
  for (let n = 0; n < 3; n++) {
    await settle(250)
    for (const each of [...server.open]) await act(async () => each.accept())
    if (answers.overrides.has('balance:session')) await sessionAnswers()
  }
}
const tipsOn = (text: string) =>
  new Set(
    fake.sends
      .filter((s) => (s.passage as { text: string }).text === text)
      .map((s) => s.requestId)
  ).size
const ORDERS: [string, () => Promise<void>][] = [
  [
    'the session answers, then the result comes',
    async () => {
      await sessionAnswers()
      await settle()
      await firstResult()
    },
  ],
  [
    'the result comes, then the session answers',
    async () => {
      await firstResult()
      await settle()
      await sessionAnswers()
    },
  ],
]
/** The two ways a control is drawn in between: as it was (a passkey
 * sign-in on this page holds the figures), or the shell's own (the same
 * account signed in again in another tab). */
const WAYS: [string, () => void][] = [
  ['held as it was', () => void (release = holdFigures(fake.user))],
  ['not held', () => {}],
]

describe('a press in a new session while a tip of the reader has no result', () => {
  for (const [way, hold] of WAYS)
    for (const [order, comes] of ORDERS)
      for (const id of ['b', 'a'])
        it(`${id === 'a' ? 'the same line' : 'another line'}, ${way}: ${order}; no tip comes of it`, async () => {
          await opened()
          await firstTipLeaves()
          hold()
          await newSession()
          await press(id)
          await comes()
          await toTheEnd()
          expect(tipsOn('Line A')).toBe(1)
          expect(tipsOn('Line B')).toBe(0)
        })

  it('the control says that an earlier tip stopped it, until its next press', async () => {
    await opened()
    await firstTipLeaves()
    await newSession()
    await press('b')
    expect(shows.b!.missed).toBe('earlier')
    await firstResult()
    await sessionAnswers()
    await toTheEnd()
    expect(shows.b).toMatchObject({
      missed: 'earlier',
      state: { phase: 'idle' },
    })
    await press('b')
    await toTheEnd()
    expect(shows.b!.missed).toBe(false)
    expect(tipsOn('Line B')).toBe(1)
  })

  it('two lines pressed before the answer: the one pressed first is the tip', async () => {
    await opened()
    await newSession()
    await press('b')
    await settle(20)
    await press('a')
    expect(Object.keys(paymentsStore.get().queuedTaps)).toEqual(['b', 'a'])
    await sessionAnswers()
    await toTheEnd()
    expect(tipsOn('Line B')).toBe(1)
    expect(tipsOn('Line A')).toBe(0)
    expect(shows.a!.missed).toBe('earlier')
  })
})

/** The tip an earlier load of the page never sent, on line A. */
const LEFT = {
  requestId: 'earlier-tip',
  articleId: ARTICLE as string,
  amountCents: 100,
  highlight: (A as { passage: OutboxEntry['passage'] }).passage,
}
/** This page learned that it never left: it ended, and its id is kept for the
 * next press of that tip, on every tab of this session. */
function neverLeft() {
  leftTips.leave(pairOfReader(), {
    ...LEFT,
    madeAt: { wall: Date.now() - 20_000, steady: null },
  })
  noteResult(fake.user, [LEFT.requestId])
}
/** Another tab sends that tip under its id: signed, with no answer yet. */
const otherTabSends = () =>
  act(async () => {
    leftTips.take(LEFT.requestId)
    leftBehind()
  })

describe('a tip that goes out under a request id that ended once', () => {
  for (const used of [true, false])
    for (const [order, comes] of ORDERS)
      for (const id of ['b', 'a'])
        it(`${used ? 'here' : 'control, a new id'}, then ${id === 'a' ? 'the same line' : 'another line'}: ${order}; no tip comes of it`, async () => {
          await opened(() => {
            if (used) neverLeft()
          })
          await settle(50)
          await firstTipLeaves()
          expect(fake.sends[0]!.requestId === LEFT.requestId).toBe(used)
          await newSession()
          await press(id)
          await comes()
          await toTheEnd()
          expect(tipsOn('Line A')).toBe(1)
          expect(tipsOn('Line B')).toBe(0)
        })

  for (const used of [true, false])
    for (const id of ['b', 'a'])
      it(`${used ? 'here' : 'control, a new id'}, and is refused: a press on ${id === 'a' ? 'the same line' : 'another line'} that began before that is handled after it, and is no tip; the next one is`, async () => {
        await opened(() => {
          if (used) neverLeft()
        })
        await settle(50)
        await firstTipLeaves()
        expect(fake.sends[0]!.requestId === LEFT.requestId).toBe(used)
        const began = Date.now()
        await settle(20)
        await act(async () => server.open[0]!.refuse())
        await vi.waitFor(() =>
          expect(pageOutbox().list(fake.user)).toHaveLength(0)
        )
        await newSession()
        await press(id, began)
        expect(shows[id]!.missed).toBe('earlier')
        await sessionAnswers()
        await toTheEnd()
        expect(fake.sends).toHaveLength(1)
        await press(id)
        await toTheEnd()
        expect(fake.sends).toHaveLength(2)
      })

  for (const id of ['b', 'a']) {
    const text = id === 'a' ? 'Line A' : 'Line B'
    it(`in another tab, then ${text} here: no tip comes of it; one made after the other tab's result is one tip`, async () => {
      await opened(neverLeft)
      await settle(50)
      await otherTabSends()
      await newSession()
      await press(id)
      await sessionAnswers()
      await settle()
      expect(tipsOn(text)).toBe(0)
      expect(shows[id]!.missed).toBe('earlier')
      server.accepted.push(LEFT.requestId)
      await sessionAnswers()
      await settle(300)
      expect(tipsOn(text)).toBe(0)
      await press('b')
      await toTheEnd()
      expect(tipsOn('Line B')).toBe(1)
    })

    it(`control, not sent again, then ${text} here: one tip`, async () => {
      await opened(neverLeft)
      await settle(50)
      await newSession()
      await press(id)
      expect(shows[id]!.missed).toBe(false)
      await sessionAnswers()
      await toTheEnd()
      expect(tipsOn(text)).toBe(1)
    })
  }
})

describe('what must stay as it is', () => {
  it.each(WAYS)(
    '%s: with no tip on its way, a press in the wait is one tip',
    async (_way, hold) => {
      await opened()
      hold()
      await newSession()
      await press('b')
      expect(Object.keys(paymentsStore.get().queuedTaps)).toEqual(['b'])
      await sessionAnswers()
      await toTheEnd()
      expect(tipsOn('Line A')).toBe(0)
      expect(tipsOn('Line B')).toBe(1)
    }
  )

  it('one session: a press on another line that is ready is its own tip', async () => {
    await opened()
    await firstTipLeaves()
    await press('b')
    await firstResult()
    await toTheEnd()
    expect(tipsOn('Line A')).toBe(1)
    expect(tipsOn('Line B')).toBe(1)
  })

  it('a tip of an earlier load that the server lists as accepted holds no press back', async () => {
    await opened(() => {
      leftBehind()
      server.accepted.push('earlier-tip')
      answers.overrides.set('balance:session', {
        ...(answers.of('balance:session', fake.user) as object),
        recentRequestIds: ['earlier-tip'],
      })
    })
    // Its own question to the server is still out, so its entry stays.
    expect(pageOutbox().list(fake.user)).toHaveLength(1)
    await newSession()
    await press('b')
    await sessionAnswers()
    await toTheEnd()
    expect(tipsOn('Line B')).toBe(1)
  })

  it('a tip that is checked for minutes: a ready button still tips, a press that waits says each time that an earlier tip stopped it', async () => {
    await opened(() => leftBehind(Date.now() - 6 * 60_000), ['b'])
    expect(shows.a!.state.phase).toBe('checking')
    for (const tips of [1, 2]) {
      await press('b')
      expect(shows.b!.missed).toBe(false)
      await toTheEnd()
      expect(tipsOn('Line B')).toBe(tips)
      // The page has a new session; the press in between is not kept.
      const next = `${fake.user}|session-${tips + 1}`
      await act(async () => tokenNames(next))
      await press('b')
      expect(shows.b!.missed).toBe('earlier')
      answers.overrides.set('balance:session', {
        ...(answers.of('balance:session', fake.user) as object),
        sessionId: `session-${tips + 1}`,
        recentRequestIds: [...server.accepted],
      })
      await draw()
      await settle()
      expect(tipsOn('Line B')).toBe(tips)
      expect(shows.b).toMatchObject({ missed: 'earlier', ready: true })
      expect(shows.a!.state.phase).toBe('checking')
    }
    expect(tipsOn('Line A')).toBe(0)
  })

  it('after the result, a new press in the new session is one more tip', async () => {
    await opened()
    await firstTipLeaves()
    await newSession()
    await firstResult()
    await settle()
    await press('b')
    await sessionAnswers()
    await toTheEnd()
    expect(tipsOn('Line A')).toBe(1)
    expect(tipsOn('Line B')).toBe(1)
  })
})

describe('a first tip that is ready while its reader gets a new session', () => {
  beforeEach(() => void vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'TESTNET'))
  afterEach(() => void vi.unstubAllEnvs())
  /** The price at its press: not the session's price now. */
  const PRESS_USD = 0.125
  /** The page draws the button as it was, for a session that is over, when
   * the account of a first tip pressed `age` ago is ready. */
  async function readyInBetween(age: number, before = () => {}) {
    handing = true
    await opened()
    release = holdFigures(fake.user)
    await newSession()
    expect(shows.a).toMatchObject({ ready: true, unavailable: null })
    before()
    const at = Date.now() - age
    const first: FirstTipRequest = {
      requestId: 'first-tip-request',
      articleId: ARTICLE,
      amountCents: 100,
      highlight: PASSAGE,
      madeAt: { wall: at, steady: null },
    }
    await act(async () =>
      firstTipWriter.set({
        phase: 'ready',
        id: 'first-tip-1',
        articleId: ARTICLE,
        passage: PASSAGE as never,
        amount: { cents: 100, display: '$1.00', short: '$1' } as never,
        detail: 'Opening your account',
        account: fake.user,
        priceUsd: PRESS_USD,
        pressedAt: at,
        first,
      })
    )
    return at
  }

  for (const [age, ms] of [
    ['a second', 1_000],
    ['a minute', 60_000],
  ] as const) {
    it(`pressed ${age} ago: it waits for the new session's button, then goes once, as it was pressed`, async () => {
      const pressedAt = await readyInBetween(ms)
      await settle()
      expect({ phase: firstTip.get().phase, handed }).toEqual({
        phase: 'ready',
        handed: 0,
      })
      expect(paymentsStore.get()).toMatchObject({
        queuedTaps: {},
        missedTaps: {},
      })
      await sessionAnswers()
      await toTheEnd()
      expect(fake.sends).toEqual([
        expect.objectContaining({
          requestId: 'first-tip-request',
          amountCents: 100,
          passage: PASSAGE,
          priceUsd: PRESS_USD,
          pressedAt,
        }),
      ])
      expect(handed).toBe(1)
      expect(firstTip.get().phase).toBe('idle')
    })

    it(`pressed ${age} ago, and the new session never answers: it ends as not sent, and was never on its way`, async () => {
      const phases = new Set<string>()
      const stop = firstTip.subscribe(() => phases.add(firstTip.get().phase))
      await readyInBetween(ms, () =>
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(READY_WAIT_MS - 1)
      })
      expect(firstTip.get().phase).toBe('ready')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
      stop()
      expect([...phases]).toEqual(['ready', 'refused'])
      expect(fake.sends).toEqual([])
      expect(shows.a!.missed).toBe(false)
    })

    it(`pressed ${age} ago, and another reader signs in: nothing is sent`, async () => {
      await readyInBetween(ms)
      fake.user = `reader-${++users}`
      await act(async () => tokenNames(pairOfReader()))
      await draw()
      await toTheEnd()
      expect(fake.sends).toEqual([])
      expect(handed).toBe(0)
    })
  }
})
