// @vitest-environment happy-dom
/**
 * A tip pressed on an earlier load of the page, on the page as it is wired:
 * the real PaymentsEngine and the article bar's live part (`LiveTip`), with a
 * stand-in Convex client and signer. The page never sends that tip. Only the
 * same tip is held while the server is asked; its end is said once, in the
 * bar of its article or in Balance; and until the server has answered it is
 * "Checking", never "not sent".
 */
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { TipBar } from '../../components/read/TipBar'
import {
  EARLIER_CHECKING,
  EARLIER_FAILED,
  EARLIER_LOST,
  EARLIER_NOT_SENT,
  EARLIER_SENT,
} from '../../components/read/refusalWords'
import { TIP_LOST_WORDS } from '../../system/money/tipNote'
import { earlierEnds } from '../../lib/payments/earlierEnds'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { loadLockName, pageLoad } from '../../lib/payments/pageLoad'
import type { RequestAnswer } from '../../lib/payments/reconcile'
import { shellRuntime } from '../../lib/payments/runtime'
import { answerOnDevice, NOT_THIS_LOAD } from '../../lib/payments/sentOnce'
import { paymentsStore } from '../../lib/payments/store'
import { forgetTipIds } from '../../lib/payments/tipEnds'
import type { ActivityView } from '../../lib/payments/types'
import { SELF_CLOSE_HOLD_MS } from '../../system/pressGuard'
import { installWebLocks } from '../browser/webLocks'
import { lineActsFirst, noKeep } from '../read/lineActsFirst'
import { freshWebLocks } from './freshLocks'
import { tokenNames } from './sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()
lineActsFirst()

const server = vi.hoisted(() => ({
  user: '',
  answers: new Map<string, unknown>(),
  /** Whether a question gets an answer at all. */
  reachable: true,
  asked: [] as string[][],
  closed: [] as string[],
  sends: [] as { requestId: string; passage: unknown }[],
  /** What the signer does with a tip; null: it never answers. */
  send: null as
    | null
    | ((
        entry: { requestId: string },
        calls: Record<'prepareTip' | 'submitTip', (args: object) => unknown>
      ) => Promise<unknown>),
  /** The calls that can send a tip, as the Convex client was given them. */
  calls: [] as { name: string; args: object }[],
  /** What closing a prepared tip does. */
  close: null as null | (() => Promise<boolean>),
}))
const reads = vi.hoisted(() => {
  const at = Date.now()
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
  const cache = new Map<string, unknown>()
  return {
    of(name: string, user: string): unknown {
      const key = `${name}:${user}`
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
// The page has been in front of the reader a while: no press here comes
// with it. That rule has its own cases (tip-bar-with-page.test.ts).
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: () => false,
  showingArticle: () => {},
}))
vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => reads.auth,
    useQuery: (fn: unknown, args: unknown) =>
      args === 'skip'
        ? undefined
        : reads.of(getFunctionName(fn as never), server.user),
    usePaginatedQuery: () => reads.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: {
        requestIds: string[]
        prepareIds?: string[]
        requestId: string
      }) => {
        if (name === 'tabs:prepareTip' || name === 'tabs:submitTip') {
          server.calls.push({ name, args })
          return new Promise(() => {})
        }
        if (!server.reachable) return new Promise(() => {})
        if (name === 'tabs:releasePrepare') {
          server.closed.push(args.requestId)
          return server.close ? server.close() : true
        }
        if (name !== 'tabs:checkTipRequests')
          throw new Error(`never called here: ${name}`)
        server.asked.push(args.requestIds)
        return [
          ...args.requestIds,
          ...(args.prepareIds ?? []).map((id) => `prepare:${id}`),
        ].map(
          (requestId) =>
            (server.answers.get(requestId) as RequestAnswer | undefined) ?? {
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
    send: async (entry: OutboxEntry, _keyId: number, calls: never) => {
      const { requestId, passage } = entry
      server.sends.push({ requestId, passage })
      return server.send ? server.send(entry, calls) : new Promise(() => {})
    },
  }),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
vi.mock('@/shell/balance', () => {
  const reading = { auth: 'signed-in', available: null, status: 'ready' }
  return { useBalanceReading: () => reading }
})
vi.mock('@/hooks/payments/usePracticeAsk', () => {
  const ask = Object.assign(async () => ({ ok: false, code: null }), {
    warm: () => () => {},
  })
  return { usePracticeAsk: () => ask }
})
vi.mock('@/hooks/profile/useProfile', () => {
  const saved = { username: 'reader', name: 'Reader', bio: '', avatar: null }
  const profile = {
    status: 'ready',
    saved,
    profile: saved,
    passkeyAccount: true,
  }
  return { useProfile: () => profile }
})

const ARTICLE_ID = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb'
const OTHER_ID = 'jh7777s11fpgcd26ntb8fzy45s8k1jkc'
const articleOf = (id: string) =>
  ({
    id,
    title: 'The ledger',
    href: '/tomas/ledger',
    writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
  }) as never
const LINE = { text: 'Line A', startOffset: 4, endOffset: 10 }
const OTHER_LINE = { text: 'Line B', startOffset: 20, endOffset: 26 }
type Line = typeof LINE | null

let root: Root
let detach: () => void
let users = 0
const bar: { live: LiveTipValue | null } = { live: null }
const balance: { rows: ActivityView | null } = { rows: null }

/** Balance, as its page reads it: it watches while it is mounted. */
function BalanceRows() {
  balance.rows = shellRuntime.useActivity('reader')
  return null
}
const place = { article: ARTICLE_ID as string | null, balance: false }
let line: Line = null
let bars = 0
async function draw(
  next: { article?: string | null; line?: Line; balance?: boolean } = {}
) {
  if (next.article !== undefined && next.article !== place.article) bars += 1
  if (next.article !== undefined) place.article = next.article
  if (next.balance !== undefined) place.balance = next.balance
  if (next.line !== undefined) line = next.line
  bar.live = null
  balance.rows = null
  await act(async () =>
    root.render([
      h(PaymentsEngine, { key: 'engine' }),
      place.article
        ? h(LiveTip, {
            key: `bar-${bars}`,
            article: articleOf(place.article),
            passage: line as never,
            onLive: (value) => void (bar.live = value),
          })
        : null,
      place.balance ? h(BalanceRows, { key: 'balance' }) : null,
    ])
  )
  await tick(0)
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
/** The tip an earlier load of the page left in this browser. */
function left(over: Partial<OutboxEntry> = {}): OutboxEntry {
  const entry: OutboxEntry = {
    requestId: `earlier-${server.user}`,
    userId: server.user,
    pressedFor: `${server.user}|session-${server.user}`,
    articleId: ARTICLE_ID,
    passage: null,
    amountCents: 100,
    estimate: '7853700',
    createdAt: Date.now() - 2_000,
    load: 'an-earlier-load',
    meta: {
      articleTitle: 'The ledger',
      writerName: 'Tomás Reyes',
      href: '/tomas/ledger',
    },
    ...over,
  } as OutboxEntry
  createOutbox().put(entry)
  return entry
}
const answer = (entry: OutboxEntry, state: object) =>
  server.answers.set(entry.requestId, {
    requestId: entry.requestId,
    ...state,
  })
const receiptOf = (entry: OutboxEntry) => ({
  state: 'accepted',
  receipt: {
    receiptId: 'receipt-1',
    articleId: entry.articleId,
    amountCents: entry.amountCents,
    passage: entry.passage && {
      startOffset: entry.passage.startOffset,
      endOffset: entry.passage.endOffset,
    },
    writerName: 'Tomás Reyes',
    articleTitle: 'The ledger',
  },
})
const held = () => bar.live?.heldChoice?.said ?? null
const said = () => bar.live?.heldEnd ?? null
const rows = () => balance.rows!.items.map(({ id }) => id)

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.user = `reader-b${++users}`
  server.answers = new Map()
  server.reachable = true
  server.asked = []
  server.closed = []
  server.sends = []
  server.send = null
  server.calls = []
  server.close = null
  place.article = ARTICLE_ID
  place.balance = false
  line = null
  detach = paymentsStore.attachShell()
  tokenNames(`${server.user}|session-${server.user}`)
  paymentsStore.setAuth('signed-in')
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  forgetEngineMemory()
  earlierEnds.keepOnly(null)
  paymentsStore.setAuth('signed-out')
  detach()
  tokenNames(null)
  localStorage.clear()
  freshWebLocks()
  vi.useRealTimers()
})

describe('while the server is asked about a tip of an earlier load', () => {
  it.each<[string, Line, Line[]]>([
    ['the whole article', null, [LINE, OTHER_LINE]],
    ['a line', LINE, [null, OTHER_LINE]],
  ])(
    '%s is held, and nothing else on the article',
    async (_name, passage, free) => {
      server.reachable = false
      left({ passage: passage as OutboxEntry['passage'] })
      await draw({ line: passage })
      await tick(1_000)
      expect(held()).toBe(EARLIER_CHECKING)
      expect(bar.live!.heldChoice!.face).toBe('checking')
      expect(bar.live!.tip.state).toEqual({ phase: 'idle' })
      // It is spoken of here, so it is not counted among the other tips.
      expect(bar.live!.firstRequest).toBe(`earlier-${server.user}`)
      for (const other of free) {
        await draw({ line: other })
        expect(held()).toBeNull()
        expect(bar.live!.tip.state).toEqual({ phase: 'idle' })
        expect(bar.live!.tip.unavailable).toBeNull()
      }
      await draw({ line: passage })
      expect(held()).toBe(EARLIER_CHECKING)
      expect(server.sends).toEqual([])
    }
  )

  it('another line is tipped meanwhile; the earlier tip is closed, not sent', async () => {
    server.reachable = false
    const entry = left()
    await draw({ line: LINE })
    await tick(1_000)
    await act(async () => void bar.live!.tip.tip())
    await tick(100)
    expect(server.sends).toEqual([
      { requestId: expect.not.stringContaining('earlier'), passage: LINE },
    ])
    server.reachable = true
    answer(entry, { state: 'open' })
    await tick(60_000)
    expect(server.closed).toEqual([entry.requestId])
    expect(server.sends).toHaveLength(1)
    await draw({ line: null })
    expect(held()).toBeNull()
  })

  it('with no answer it stays "Checking", for as long as there is none', async () => {
    server.reachable = false
    left()
    await draw({ balance: true })
    for (let minute = 0; minute < 12; minute++) {
      await tick(60_000)
      expect(held()).toBe(EARLIER_CHECKING)
      expect(said()).toBeNull()
      expect(rows()).toEqual([`sending:earlier-${server.user}`])
      expect(balance.rows!.items[0]).toMatchObject({ checking: true })
    }
    expect(server.sends).toEqual([])
  })
})

describe('a tip whose words went while somebody else, or nobody, was here', () => {
  const voucher = {
    prepareId: 'prepared',
    receipt: {},
    signature: 'signature',
  } as unknown as NonNullable<OutboxEntry['submit']>
  type Case = [
    string,
    Line,
    Partial<OutboxEntry>,
    (entry: OutboxEntry) => object,
    string,
  ]
  it.each<Case>([
    ['unsigned', null, {}, () => ({ state: 'open' }), EARLIER_NOT_SENT],
    ['unsigned, a line', LINE, {}, () => ({ state: 'none' }), EARLIER_NOT_SENT],
    [
      'signed',
      null,
      { submit: voucher },
      () => ({ state: 'closed', code: 'TAB_NOT_ACCEPTED' }),
      EARLIER_FAILED,
    ],
    ['signed, a line', LINE, { submit: voucher }, receiptOf, EARLIER_SENT],
  ])(
    '%s: it still holds its own button, and ends on the server’s answer',
    async (_n, passage, over, of, words) => {
      server.reachable = false
      const entry = left({ passage: passage as never, ...over })
      createOutbox().clearOthers(null)
      expect(JSON.stringify(createOutbox().list(server.user))).not.toMatch(
        /ledger|Tomás|Line A/
      )
      answer(entry, of(entry))
      server.answers.set('prepare:prepared', {
        requestId: 'prepare:prepared',
        ...of(entry),
      })
      await draw({ line: passage })
      await tick(1_000)
      expect(held()).toBe(EARLIER_CHECKING)
      server.reachable = true
      await tick(60_000)
      expect(held()).toBeNull()
      expect(said()).toBe(words)
      expect(server.sends).toEqual([])
      expect(createOutbox().list(server.user)).toEqual([])
    }
  )
})

describe('the end of a tip of an earlier load, in the bar of its article', () => {
  const ENDS: [string, (entry: OutboxEntry) => object, string][] = [
    ['closed now', () => ({ state: 'open' }), EARLIER_NOT_SENT],
    ['never arrived', () => ({ state: 'none' }), EARLIER_NOT_SENT],
    ['sent after all', receiptOf, EARLIER_SENT],
    [
      'not completed',
      () => ({ state: 'closed', code: 'TAB_NOT_ACCEPTED' }),
      EARLIER_FAILED,
    ],
    [
      'nobody can tell',
      () => ({ state: 'unknown', why: 'not-here' }),
      EARLIER_LOST,
    ],
  ]
  it.each(ENDS)(
    '%s: said once, and the tip can be pressed',
    async (_n, of, words) => {
      const entry = left()
      answer(entry, of(entry))
      await draw()
      await tick(2_000)
      expect(said()).toBe(words)
      expect(held()).toBeNull()
      expect(bar.live!.tip.state).toEqual({ phase: 'idle' })
      act(() => bar.live!.onHeldEndRead!())
      expect(said()).toBeNull()
      // Not in the next bar of the same article, and not in Balance.
      await draw({ article: null, balance: true })
      expect(rows().filter((id) => id.startsWith('not-sent'))).toEqual([])
      await draw({ article: ARTICLE_ID, balance: false })
      expect(said()).toBeNull()
      expect(server.sends).toEqual([])
    }
  )

  it.each<[string, () => Promise<void>]>([
    ['chooses a line', () => draw({ line: LINE })],
    ['presses', async () => void (await act(async () => bar.live!.tip.tip()))],
    [
      'chooses another amount',
      async () => act(() => bar.live!.tip.setAmount(200)),
    ],
  ])('goes when the reader %s, and does not come back', async (_n, does) => {
    const entry = left()
    answer(entry, { state: 'none' })
    await draw()
    await tick(2_000)
    expect(said()).toBe(EARLIER_NOT_SENT)
    await does()
    await tick(100)
    expect(said()).toBeNull()
    await draw({ line: null })
    expect(said()).toBeNull()
  })

  it('does not come back when the tip the reader pressed has ended', async () => {
    const entry = left()
    answer(entry, { state: 'open' })
    await draw()
    await tick(2_000)
    expect(said()).toBe(EARLIER_NOT_SENT)
    server.send = async () => ({ kind: 'refused', code: 'TAB_DAILY_LIMIT' })
    await act(async () => void bar.live!.tip.tip())
    await tick(100)
    expect(bar.live!.tip.state).toMatchObject({ phase: 'failed' })
    await act(async () => bar.live!.tip.reset())
    await tick(100)
    expect(bar.live!.tip.state).toEqual({ phase: 'idle' })
    expect(said()).toBeNull()
  })

  it('is not in Balance too when that opens over the article', async () => {
    const entry = left()
    answer(entry, { state: 'none' })
    await draw()
    await tick(2_000)
    await draw({ balance: true })
    await tick(100)
    expect(said()).toBe(EARLIER_NOT_SENT)
    expect(rows()).toEqual([])
  })

  it('is not said in the bar of another article', async () => {
    const entry = left()
    answer(entry, { state: 'none' })
    await draw({ article: OTHER_ID })
    await tick(2_000)
    expect(said()).toBeNull()
    await draw({ article: ARTICLE_ID })
    expect(said()).toBe(EARLIER_NOT_SENT)
  })
})

describe('the end of a tip of an earlier load, away from its article', () => {
  it('that nobody can tell has a row in Balance that says so, and no "not sent"', async () => {
    const entry = left()
    answer(entry, { state: 'unknown', why: 'not-here' })
    await draw({ article: null, balance: true })
    await tick(2_000)
    expect(balance.rows!.items).toHaveLength(1)
    expect(balance.rows!.items[0]).toMatchObject({
      ...{ status: 'not-paid', lost: true, amount: { cents: 100 } },
    })
    expect(balance.rows!.items[0]).not.toHaveProperty('notSent')
    expect(paymentsStore.get().readerActivity!.items).toEqual([])
  })

  it('Balance has a row for it, once, and the list the Shelf reads has none', async () => {
    const entry = left()
    answer(entry, { state: 'none' })
    await draw({ article: null, balance: true })
    await tick(2_000)
    expect(rows()).toEqual([`not-sent:${entry.requestId}`])
    expect(balance.rows!.items[0]).toMatchObject({
      status: 'not-paid',
      notSent: true,
      amount: { cents: 100 },
      counterparty: { name: 'Tomás Reyes' },
    })
    expect(paymentsStore.get().readerActivity!.items).toEqual([])
    expect(balance.rows!.items[0]).not.toHaveProperty('checking')
    // It stands as long as Balance does; then it was told.
    await tick(5 * 60_000)
    expect(rows()).toEqual([`not-sent:${entry.requestId}`])
    await draw({ balance: false })
    await draw({ balance: true })
    expect(rows()).toEqual([])
    await draw({ article: ARTICLE_ID, balance: false })
    expect(said()).toBeNull()
  })

  it('one that ended before Balance was opened has its row there', async () => {
    const entry = left()
    answer(entry, { state: 'none' })
    await draw({ article: OTHER_ID })
    await tick(2_000)
    expect(said()).toBeNull()
    await draw({ article: null, balance: true })
    await tick(100)
    expect(rows()).toEqual([`not-sent:${entry.requestId}`])
  })

  it.each<[string, () => Promise<void>]>([
    ['signs out', async () => act(() => forgetTipIds())],
    [
      'is another one now',
      async () => {
        server.user = `${server.user}-next`
        tokenNames(`${server.user}|session-${server.user}`)
        await draw()
      },
    ],
  ])('nothing of it is kept when the reader %s', async (_name, does) => {
    const entry = left()
    const pair = entry.pressedFor!
    answer(entry, { state: 'none' })
    await draw({ article: OTHER_ID })
    await tick(2_000)
    const kept = () => earlierEnds.forBar(pair, ARTICLE_ID, {})
    expect(kept()?.outcome).toBe('not-sent')
    await does()
    await tick(100)
    expect(kept()).toBeNull()
  })

  it('one that was sent has no row of its own: the server lists it', async () => {
    const entry = left()
    answer(entry, receiptOf(entry))
    await draw({ article: null, balance: true })
    await tick(2_000)
    expect(rows().filter((id) => id.startsWith('not-sent'))).toEqual([])
  })
})

describe('the page asks', () => {
  it('once a look, about that tip only', async () => {
    const entry = left()
    answer(entry, { state: 'unknown' })
    await draw()
    await tick(1_000)
    expect(server.asked).toEqual([[entry.requestId]])
  })

  it('nothing while it is put away, and at once when it is back', async () => {
    const entry = left()
    answer(entry, { state: 'unknown' })
    await draw()
    await tick(1_000)
    const before = server.asked.length
    await act(async () => void window.dispatchEvent(new Event('pagehide')))
    await tick(10 * 60_000)
    expect(server.asked).toHaveLength(before)
    answer(entry, { state: 'open' })
    await act(async () => void window.dispatchEvent(new Event('pageshow')))
    await tick(100)
    expect(said()).toBe(EARLIER_NOT_SENT)
  })

  it('again when it is on screen again, though a question is still out', async () => {
    server.reachable = false
    const entry = left()
    await draw()
    await tick(1_000)
    server.reachable = true
    answer(entry, { state: 'open' })
    await act(
      async () => void document.dispatchEvent(new Event('visibilitychange'))
    )
    await tick(100)
    expect(said()).toBe(EARLIER_NOT_SENT)
  })

  it('no more in that look when closing it met a fault: no answer is no refusal', async () => {
    const entry = left()
    answer(entry, { state: 'open' })
    server.close = async () => {
      throw new Error('a fault of the server')
    }
    await draw()
    await tick(1_000)
    expect(server.closed).toEqual([entry.requestId])
    expect(server.asked).toHaveLength(1)
    expect(held()).toBe(EARLIER_CHECKING)
    // Closed at a later look.
    server.close = null
    await tick(60_000)
    expect(server.closed).toEqual([entry.requestId, entry.requestId])
    expect(said()).toBe(EARLIER_NOT_SENT)
  })
})

describe('a tip pressed here, and the page is put away and comes back', () => {
  /** Another tab looks: is the lock of this load taken? */
  const lockHeld = () =>
    navigator.locks.request(
      loadLockName(pageLoad.mark()),
      { ifAvailable: true },
      (lock) => lock === null
    )
  const putAway = () =>
    act(async () => void window.dispatchEvent(new Event('pagehide')))
  const comeBack = () =>
    act(async () => void window.dispatchEvent(new Event('pageshow')))
  const press = async () => {
    await tick(1_000)
    await act(async () => void bar.live!.tip.tip())
    await tick(100)
  }

  it('this load holds its lock from the press to the end of the tip', async () => {
    let end = (_outcome: unknown) => {}
    server.send = () => new Promise((resolve) => (end = resolve))
    await draw()
    expect(await lockHeld()).toBe(false)
    await press()
    expect(await lockHeld()).toBe(true)
    await act(async () => end({ kind: 'refused', code: 'TAB_DAILY_LIMIT' }))
    await tick(100)
    expect(await lockHeld()).toBe(false)
  })

  it('it is not sent on by the queue: the voucher is not asked to leave', async () => {
    let prepared = () => {}
    const reached: string[] = []
    server.send = async (_entry, calls) => {
      await new Promise<void>((resolve) => (prepared = resolve))
      reached.push('prepared')
      return calls.submitTip({ prepareId: 'prep' })
    }
    await draw()
    await press()
    server.reachable = false
    await putAway()
    await comeBack()
    await act(async () => prepared())
    await tick(5_000)
    expect(reached).toEqual(['prepared'])
    expect(server.calls).toEqual([])
  })

  it.each<['prepareTip' | 'submitTip', string, object]>([
    ['prepareTip', 'tabs:prepareTip', { requestId: 'r', articleId: 'a' }],
    ['submitTip', 'tabs:submitTip', { prepareId: 'prep' }],
  ])(
    'a %s with no answer yet is not sent again by the Convex client',
    async (call, udfPath, args) => {
      server.send = async (_entry, calls) => calls[call](args)
      await draw()
      await press()
      expect(server.calls.map(({ name }) => name)).toEqual([udfPath])
      const again = JSON.stringify({
        type: 'Mutation',
        requestId: 7,
        udfPath,
        args: [server.calls[0]!.args],
      })
      expect(answerOnDevice(again)).toBeNull()
      server.reachable = false
      await putAway()
      await comeBack()
      expect(JSON.parse(answerOnDevice(again)!)).toMatchObject({
        requestId: 7,
        success: false,
        errorData: NOT_THIS_LOAD,
      })
    }
  )

  it('"Sent" stays "Sent" while the server is asked about it again', async () => {
    server.send = async () => ({ kind: 'accepted', receiptId: 'receipt-1' })
    await draw()
    await press()
    expect(bar.live!.tip.state).toMatchObject({ phase: 'sent' })
    const waiting = paymentsStore.get().pending
    server.reachable = false
    await putAway()
    await comeBack()
    await tick(1_000)
    expect(bar.live!.tip.state).toMatchObject({ phase: 'sent' })
    expect(held()).toBeNull()
    // And it is no tip on its way again.
    expect(waiting).toEqual({})
    expect(paymentsStore.get().pending).toEqual({})
  })

  it('the control it was pressed with says how it ended, and nothing else does', async () => {
    await draw({ balance: true })
    await press()
    const { requestId } = server.sends[0]!
    server.answers.set(requestId, { requestId, state: 'open' })
    await putAway()
    await comeBack()
    await tick(5_000)
    expect(server.closed).toEqual([requestId])
    expect(bar.live!.tip.state).toMatchObject({ phase: 'failed' })
    expect(said()).toBeNull()
    expect(rows()).toEqual([])
    await act(async () => bar.live!.tip.reset())
    await tick(100)
    expect(said()).toBeNull()
    expect(rows()).toEqual([])
  })
})

describe('the bar of the article, as it is drawn', () => {
  const FIRST = {
    control: true,
    known: true,
    offer: {
      amount: { cents: 100, display: '$1.00' },
      short: { cents: 100, display: '$1' },
    },
  }
  /** The live part and the bar, side by side as on the article's page. */
  function Page({ passage }: { passage: Line }) {
    const [live, setLive] = useState<LiveTipValue | null>(null)
    const article = { ...(articleOf(ARTICLE_ID) as object), slug: 'ledger' }
    return [
      h(PaymentsEngine, { key: 'engine' }),
      h(LiveTip, {
        key: 'live',
        article: article as never,
        passage: passage as never,
        onLive: setLive,
      }),
      h(TipBar, {
        key: 'bar',
        article: { ...article, tippable: true, version: {} } as never,
        firstPaint: FIRST as never,
        live,
        passage: passage as never,
        keep: noKeep,
        onLockChange: () => {},
        onSent: () => {},
      }),
    ]
  }
  let host: HTMLElement
  /** Every text a status region of the page came to say, in order. */
  let spoken: string[]
  let heard: MutationObserver
  const show = async (passage: Line = null) => {
    await act(async () => root.render(h(Page, { passage })))
    await tick(0)
  }
  const button = () =>
    host.querySelector<HTMLElement>('[data-when="held"] .qt-tip__button')!
  const press = () => act(async () => button().click())
  const note = () =>
    host.querySelector('[data-row="earlier-end"]')?.textContent ?? null
  const opened = () =>
    [...host.querySelectorAll('[data-open], [data-rests]')].length
  /** Waits until the bar has the end in its row, in steps of the clock. */
  const untilNote = async () => {
    for (let step = 0; step < 3_000 && note() === null; step++) await tick(20)
  }

  beforeEach(async () => {
    host = document.createElement('div')
    document.body.append(host)
    await act(async () => root.unmount())
    root = createRoot(host)
    spoken = []
    const last = new Map<Element, string>()
    heard = new MutationObserver(() => {
      for (const region of host.querySelectorAll('[role="status"]')) {
        const text = region.textContent ?? ''
        if (text && text !== last.get(region)) spoken.push(text)
        last.set(region, text)
      }
    })
    heard.observe(host, {
      childList: true,
      characterData: true,
      subtree: true,
    })
  })
  afterEach(() => {
    heard.disconnect()
    host.remove()
  })

  it.each<[string, Line, string]>([
    ['the whole article', null, 'Tip Tomás $1'],
    ['a line', LINE, 'Tip this line $1'],
  ])(
    '%s: the end stands in the row for notes and is spoken once; focus and the bar stay as they are',
    async (_name, passage, usual) => {
      server.reachable = false
      const entry = left({ passage: passage as OutboxEntry['passage'] })
      await show(passage)
      await tick(1_000)
      expect(button().textContent).toBe('Checking this tip $1')
      expect(button().getAttribute('aria-disabled')).toBe('true')
      expect(note()).toBeNull()
      const before = opened()
      const stood = button()
      stood.focus()
      expect(document.activeElement).toBe(stood)

      server.reachable = true
      answer(entry, { state: 'open' })
      await tick(60_000)
      expect(server.closed).toEqual([entry.requestId])
      expect(note()).toBe(EARLIER_NOT_SENT)
      expect(button().textContent).toBe(usual)
      expect(button()).toBe(stood)
      expect(document.activeElement).toBe(stood)
      expect(opened()).toBe(before)
      expect(spoken.filter((text) => text === EARLIER_NOT_SENT)).toHaveLength(1)
      // No amount and no name: nothing was pressed on this page.
      expect(note()).not.toMatch(/\$|Tomás/)
      expect(server.sends).toEqual([])
    }
  )

  it.each<[string, Line]>([
    ['the whole article', null],
    ['a line', LINE],
  ])(
    '%s: nobody can tell its end: the bar names the earlier tip and never says "this tip", and the next press is one tip, asked for under that id first',
    async (_name, passage) => {
      const entry = left({ passage: passage as OutboxEntry['passage'] })
      answer(entry, { state: 'unknown', why: 'not-here' })
      await show(passage)
      const drawn = new Set<string>()
      for (let step = 0; step < 300; step++) {
        await tick(20)
        drawn.add(host.textContent ?? '')
      }
      expect(note()).toBe(EARLIER_LOST)
      expect(spoken.filter((text) => text === EARLIER_LOST)).toHaveLength(1)
      for (const text of [...drawn, ...spoken])
        expect(text).not.toContain(TIP_LOST_WORDS)
      expect(server.sends).toEqual([])
      await press()
      await tick(50)
      expect(server.sends).toHaveLength(1)
      expect(server.sends[0]!.requestId).toBe(entry.requestId)
      expect(note()).toBeNull()
    }
  )

  it.each([
    ['finger', false, -100],
    ['finger', false, 100],
    ['finger', true, -100],
    ['finger', true, 100],
    ['Space', false, -100],
    ['Space', false, 100],
    ['Space', true, -100],
    ['Space', true, 100],
  ] as const)(
    '%s held while an earlier tip without words ends cannot tip the new words (sent: %s, lift: %i ms from the guard)',
    async (how, sent, after) => {
      server.reachable = false
      const submit = {
        prepareId: 'prepared',
        receipt: {},
        signature: 'signature',
      } as unknown as NonNullable<OutboxEntry['submit']>
      const entry = left({ passage: LINE, ...(sent ? { submit } : {}) })
      const box = createOutbox()
      if (sent) box.leaveAtSignOut()
      else box.clearOthers(null)
      expect(box.list(server.user)[0]?.passage?.text).toBe('')
      const edited = { ...LINE, text: 'Line C' }
      await show(edited)
      await tick(SELF_CLOSE_HOLD_MS + 100)
      const on = button()
      expect(on.textContent).toBe('Checking this tip $1')
      expect(on.getAttribute('aria-disabled')).toBe('true')
      const finger = how === 'finger'
      const pointer = { bubbles: true, isPrimary: true, pointerType: 'touch' }
      const key = { bubbles: true, key: ' ' }
      // Match the event's clock to this simulated page, including a long
      // press that finishes after the guard has ended.
      const now = (event: Event) =>
        Object.defineProperty(event, 'timeStamp', { value: performance.now() })
      const down = () =>
        act(async () => {
          on.focus()
          on.dispatchEvent(
            now(
              finger
                ? new PointerEvent('pointerdown', pointer)
                : new KeyboardEvent('keydown', key)
            )
          )
        })
      await down()
      answer(entry, sent ? receiptOf(entry) : { state: 'open' })
      if (sent)
        server.answers.set('prepare:prepared', {
          requestId: 'prepare:prepared',
          ...receiptOf(entry),
        })
      server.reachable = true
      await untilNote()
      const end = sent ? EARLIER_SENT : EARLIER_NOT_SENT
      expect(note()).toBe(end)
      // Even a long hold began on Checking. Waiting out the guard
      // before lifting does not turn it into a new press.
      await tick(SELF_CLOSE_HOLD_MS + after)
      expect(button()).toBe(on)
      expect(on.textContent).toBe('Tip this line $1')
      const lift = async () => {
        await act(async () => {
          on.dispatchEvent(
            finger
              ? new PointerEvent('pointerup', pointer)
              : new KeyboardEvent('keyup', key)
          )
          on.dispatchEvent(
            now(
              new MouseEvent('click', {
                bubbles: true,
                cancelable: true,
                detail: finger ? 1 : 0,
              })
            )
          )
        })
        await tick(100)
      }
      await lift()
      expect(server.sends).toEqual([])
      expect(note()).toBe(end)
      await tick(SELF_CLOSE_HOLD_MS + 100)
      await down()
      await lift()
      expect(server.sends).toEqual([
        { requestId: expect.not.stringContaining('earlier'), passage: edited },
      ])
    }
  )

  it.each([0, 120, 300, 600, SELF_CLOSE_HOLD_MS - 100])(
    'a tap meant for "Checking" that lands %i ms after the button came back sends nothing',
    async (after) => {
      const entry = left()
      server.reachable = false
      await show()
      await tick(1_000)
      await press()
      expect(server.sends).toEqual([])
      server.reachable = true
      answer(entry, { state: 'open' })
      await untilNote()
      expect(note()).toBe(EARLIER_NOT_SENT)
      await tick(after)
      await press()
      await tick(50)
      expect(server.sends).toEqual([])
      expect(note()).toBe(EARLIER_NOT_SENT)
      // Once the moment is over, one press is one tip, and a new one: the
      // earlier request was closed.
      await tick(SELF_CLOSE_HOLD_MS)
      await press()
      await tick(50)
      expect(server.sends).toHaveLength(1)
      expect(server.sends[0]!.requestId).not.toBe(entry.requestId)
      expect(note()).toBeNull()
    }
  )

  it('one the server never had goes out under its own id at the next press, so one that arrives late is the same tip', async () => {
    const entry = left()
    answer(entry, { state: 'none' })
    await show()
    await untilNote()
    expect(note()).toBe(EARLIER_NOT_SENT)
    await tick(SELF_CLOSE_HOLD_MS + 100)
    expect(server.sends).toEqual([])
    await press()
    await tick(50)
    expect(server.sends).toEqual([
      { requestId: entry.requestId, passage: null },
    ])
  })
})
