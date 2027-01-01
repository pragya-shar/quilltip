// @vitest-environment happy-dom
/**
 * A press, and another tab that reads the outbox at once. The browser gives a
 * page the lock of its load in its own time; a tab that asks a moment later
 * can have it first, and then takes the tip for one that nobody sends. The
 * real `PaymentsEngine`, bar and outbox here, the real `createLeftovers` in the
 * other tab, over one browser's storage and locks, with a stand-in Convex
 * client and signer.
 */
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import FirstTipHandoff from '../../components/read/FirstTipHandoff'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { TipBar } from '../../components/read/TipBar'
import { withCrossTabLock } from '../../lib/browser/crossTabLock'
import { earlierEnds } from '../../lib/payments/earlierEnds'
import { createLeftovers, type Leftovers } from '../../lib/payments/leftovers'
import { leftTips } from '../../lib/payments/leftTips'
import {
  createOutbox,
  pageOutbox,
  type OutboxEntry,
} from '../../lib/payments/outbox'
import { loadLockName, pageLoad } from '../../lib/payments/pageLoad'
import { TAP_WAIT_MS, paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import { OUTBOX_KEY } from '../../lib/payments/storedTips'
import type { TipTarget } from '../../lib/payments/types'
import { firstTip, firstTipWriter } from '../../shell/firstTip'
import { firstTipUnderWay } from '../../shell/firstTipState'
import { SELF_CLOSE_HOLD_MS } from '../../system/pressGuard'
import { lineActsFirst, noKeep } from '../read/lineActsFirst'
import { createLateLocks, browserGives } from './lateLocks'
import { tokenNames, writeToken } from './sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
lineActsFirst()

const server = vi.hoisted(() => ({
  user: '',
  /** The session the server knows; null: the reader's first one. */
  session: null as string | null,
  account: '',
  /** 'none': the reader has no open balance. */
  status: 'open',
  /** No session answer yet: no control is ready. */
  quiet: false,
  /** Articles that nothing is known of yet: their controls are not ready. */
  unknown: new Set<string>(),
  asked: [] as string[][],
  closed: [] as string[],
  sends: [] as { requestId: string; passage: unknown; amountCents: number }[],
  /** Whether each send was asked for while its load held its lock. */
  under: [] as boolean[],
  held: () => false as boolean,
  /** What a send comes to; null: no answer. */
  send: null as null | (() => Promise<unknown>),
}))
const reads = vi.hoisted(() => {
  const session = (user: string) => {
    const at = Date.now()
    return {
      userId: user,
      sessionId: server.session ?? `session-${user}`,
      accountAddress: server.account,
      network: 'testnet',
      wallet: { address: 'GREADER', verifiedAt: 1 },
      prices: [{ token: 'xlm', usd: 0.127328, at }],
      ledger: { sequence: 100, closedAt: at },
      settlement: { enabled: true, expectedWithinMs: 75_000 },
      status: server.status,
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
        acceptedDay: new Date(at).toISOString().slice(0, 10),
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
  const cache = new Map<string, unknown>()
  return {
    cache,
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
// No press here comes with the page: tip-bar-with-page.test.ts has that rule.
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: () => false,
  showingArticle: () => {},
}))
vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => reads.auth,
    useQuery: (fn: unknown, args: unknown) => {
      const name = getFunctionName(fn as never)
      if (args === 'skip') return undefined
      if (server.quiet && name === 'balance:session') return undefined
      if (server.unknown.has((args as { articleId?: string }).articleId ?? ''))
        return undefined
      return reads.of(name, server.user)
    },
    usePaginatedQuery: () => reads.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: { requestIds: string[]; requestId: string }) => {
        if (name === 'tabs:releasePrepare') {
          server.closed.push(args.requestId)
          return true
        }
        if (name !== 'tabs:checkTipRequests')
          throw new Error(`never called here: ${name}`)
        server.asked.push(args.requestIds)
        return args.requestIds.map((requestId) => ({
          requestId,
          state: 'unknown',
        }))
      }
    },
  })
)
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    send: async ({ requestId, passage, amountCents }: OutboxEntry) => {
      server.sends.push({ requestId, passage, amountCents })
      server.under.push(server.held())
      return server.send ? server.send() : new Promise(() => {})
    },
  }),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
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

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb'
const LINE = { text: 'Line A', startOffset: 4, endOffset: 10 }
const OTHER_LINE = { text: 'Line B', startOffset: 20, endOffset: 26 }
const meta = { articleTitle: 'The ledger', writerName: 'Tomás', href: null }
const targetOf = (passage: typeof LINE | null): TipTarget =>
  (passage
    ? { kind: 'passage', articleId: ARTICLE, passage }
    : { kind: 'article', articleId: ARTICLE }) as TipTarget

let locks: ReturnType<typeof createLateLocks>
let root: Root
let detach = () => {}
let users = 0
const pairOf = (user: string) => `${user}|session-${user}`
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
/** In small steps: one long step hides what an effect starts within it. */
async function runs(ms: number, step = 100) {
  for (let gone = 0; gone < ms; gone += step) await tick(step)
}
/** The tips that were sent, each once: until the server lists a tip, its page
 * asks for the same one again, under its own id. */
const sent = () => [
  ...new Map(server.sends.map((tip) => [tip.requestId, tip])).values(),
]
const sentFor = () => sent().map(({ passage }) => passage)
/** What this browser has stored, for whichever tab reads it. */
const stored = (): OutboxEntry[] =>
  JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]')
const tips = () => paymentsStore.get().tips
const said = (id: string) => ({
  phase: tips()[id]!.state.phase,
  missed: tips()[id]!.missed,
})
const holds = () => locks.browser.held.has(loadLockName(pageLoad.mark()))

/** The other tab of this browser: its own load and outbox, and the page's own
 * code for the tips of other loads. It looks each time the outbox changes. */
let other: Leftovers | null = null
let otherAsked: string[][] = []
let otherClosed: string[] = []
let stopOther = () => {}
function otherTab() {
  const outbox = createOutbox()
  const mine = 'the-other-load'
  other = createLeftovers({
    list: () => outbox.list(server.user).filter((entry) => entry.load !== mine),
    outbox,
    counted: () => false,
    moreIds: () => [],
    ask: async (keys) => {
      otherAsked.push(keys)
      return new Map(
        keys.map((requestId) => [requestId, { requestId, state: 'none' }])
      ) as never
    },
    close: async ({ requestId }) => {
      otherClosed.push(requestId)
      return true
    },
    mayAsk: () => true,
    report: () => {},
    neverLeft: () => {},
    lock: (name, fn, options) =>
      withCrossTabLock(name, fn, { ...options, locks: locks.browser }),
    locksSupported: () => true,
  })
  stopOther = pageOutbox().subscribe(() => other?.check(true))
}

const engine = (key = 'engine') => h(PaymentsEngine, { key })
const show = (...nodes: unknown[]) =>
  act(async () => root.render(nodes as never))
/** Controls of this article: the whole article, and lines of it. */
async function controls(
  all: Record<string, typeof LINE | null> = { article: null }
) {
  await show(engine())
  await act(async () => {
    for (const [id, passage] of Object.entries(all))
      paymentsActions.register(id, { target: targetOf(passage), meta } as never)
  })
  await tick(50)
  if (!server.quiet) await ready(...Object.keys(all))
}
/** Until the engine can send for these controls. */
async function ready(...ids: string[]) {
  for (let step = 0; step < 100; step++) {
    if (ids.every((id) => tips()[id]?.ready)) break
    await tick(20)
  }
  for (const id of ids)
    expect(tips()[id]).toMatchObject({ ready: true, unavailable: null })
}
const press = (id = 'article') => act(async () => void tips()[id]!.tip())
/** A press that waits for the engine. */
const early = (id: string, passage: typeof LINE | null, at = Date.now()) =>
  act(async () =>
    paymentsActions.queueTap(id, {
      target: targetOf(passage),
      meta,
      cents: 100,
      requestId: `early-${id}`,
      at,
      pair: pairOf(server.user),
    } as never)
  )

/** A tip of this reader comes into the outbox from another tab. */
const theirs = () =>
  act(async () => {
    localStorage.setItem(
      OUTBOX_KEY,
      JSON.stringify([
        {
          requestId: 'theirs',
          load: 'another-load',
          userId: server.user,
          pressedFor: pairOf(server.user),
          articleId: 'another-article',
          passage: null,
          amountCents: 100,
          estimate: '1',
          createdAt: Date.now(),
          meta,
        },
      ])
    )
    window.dispatchEvent(new StorageEvent('storage', { key: OUTBOX_KEY }))
  })
/** The same reader signs in again: another session, in this browser and for
 * the server. */
const signedInAgain = () =>
  act(async () => {
    server.session = `session-new-${server.user}`
    reads.cache.clear()
    tokenNames(`${server.user}|${server.session}`)
  })

beforeEach(() => {
  vi.useFakeTimers()
  server.user = `reader-${++users}`
  server.session = null
  server.account = 'GREADER'
  server.status = 'open'
  server.quiet = false
  server.unknown.clear()
  server.asked = []
  server.closed = []
  server.sends = []
  server.under = []
  server.held = holds
  server.send = async () => ({
    kind: 'accepted',
    receiptId: 'receipt',
    amount: '7853700',
    writer: 'GWRITER',
    alreadyAccepted: false,
  })
  otherAsked = []
  otherClosed = []
  locks = createLateLocks()
  browserGives(locks.page)
  locks.late.ms = 400
  detach = paymentsStore.attachShell()
  tokenNames(pairOf(server.user))
  paymentsStore.setAuth('signed-in')
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  other?.stop()
  other = null
  stopOther()
  stopOther = () => {}
  pageLoad.renew()
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  forgetEngineMemory()
  earlierEnds.keepOnly(null)
  paymentsStore.setAuth('signed-out')
  detach()
  tokenNames(null)
  firstTipWriter.set({ phase: 'idle' })
  localStorage.clear()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('another tab that looks at each tip of this browser at once', () => {
  it('never takes over the one that its page sends: it goes out, once', async () => {
    otherTab()
    await controls()
    await press()
    await tick(2_000)
    expect(sent()).toHaveLength(1)
    expect(server.under).toEqual([true])
    expect(said('article').phase).toBe('sent')
    expect({ otherAsked, otherClosed }).toEqual({
      otherAsked: [],
      otherClosed: [],
    })
  })

  it('takes it over once its page has gone, and that page sends no more', async () => {
    server.send = null
    otherTab()
    await controls()
    await press()
    await tick(5_000)
    expect(sent()).toHaveLength(1)
    expect(otherAsked).toEqual([])
    await act(async () => pageLoad.renew(true))
    await tick(1_000)
    expect(otherAsked).toEqual([[server.sends[0]!.requestId]])
    expect(stored()).toEqual([])
    await tick(60_000)
    expect(sent()).toHaveLength(1)
  })
})

describe('while a press waits for the lock of its load', () => {
  it('its control says that it is sent, and takes no second press', async () => {
    locks.late.ms = 2_000
    await controls()
    await press()
    expect(said('article')).toEqual({ phase: 'sending', missed: false })
    await tick(500)
    await press()
    await tick(1_000)
    await press()
    expect(server.sends).toEqual([])
    await tick(1_000)
    expect(sent()).toHaveLength(1)
    expect(said('article').phase).toBe('sent')
    await tick(30_000)
    expect(sent()).toHaveLength(1)
  })

  it('nothing asks about it, sends it or stores it: not the timers of the page either', async () => {
    locks.late.ms = 2_500
    await controls()
    // Both timers of the engine run within the wait.
    await tick(8_900)
    await press()
    for (let ms = 0; ms < 2_400; ms += 100) {
      await tick(100)
      expect(stored()).toEqual([])
    }
    expect(server).toMatchObject({ sends: [], asked: [], closed: [] })
    await tick(200)
    expect(sent()).toHaveLength(1)
  })

  it('a change of a tip that stands writes that tip alone', async () => {
    const stands = {
      requestId: 'stands',
      load: 'another-load',
      userId: server.user,
      pressedFor: pairOf(server.user),
      articleId: 'another-article',
      passage: null,
      amountCents: 100,
      estimate: '1',
      createdAt: Date.now(),
      meta,
    } as OutboxEntry
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([stands]))
    await controls()
    await press()
    await tick(100)
    await act(async () => {
      pageOutbox().update('stands', { signBase: undefined, estimate: '2' })
    })
    expect(stored().map(({ requestId }) => requestId)).toEqual(['stands'])
    await tick(500)
    expect(sent()).toHaveLength(1)
  })

  it('Balance counts it from the press on, and no more once it is let go', async () => {
    locks.late.ms = 60_000
    await controls({ one: LINE, two: OTHER_LINE })
    const shown = () => ({
      left: paymentsStore.get().balance!.available!.cents,
      rows: paymentsStore.get().readerActivity!.items.map((i) => i.status),
      under: Object.values(paymentsStore.get().pending).flat().length,
    })
    expect(shown()).toEqual({ left: 254, rows: [], under: 0 })
    await press('one')
    expect(shown()).toEqual({ left: 154, rows: ['sending'], under: 1 })
    await press('two')
    expect(shown()).toEqual({
      left: 54,
      rows: ['sending', 'sending'],
      under: 2,
    })
    await tick(TAP_WAIT_MS)
    expect(shown()).toEqual({ left: 254, rows: [], under: 0 })
  })

  it('another control for the same tip says that one is being checked', async () => {
    await controls({ article: null, again: null })
    await press()
    await tick(100)
    expect(said('again').phase).toBe('checking')
    await press('again')
    await tick(1_000)
    expect(sent()).toHaveLength(1)
  })

  it('two buttons that are ready, one after the other: two tips, in order', async () => {
    await controls({ one: LINE, two: OTHER_LINE })
    await press('one')
    await tick(100)
    await press('two')
    await tick(1_000)
    expect(sentFor()).toEqual([LINE, OTHER_LINE])
    expect([said('one').phase, said('two').phase]).toEqual(['sent', 'sent'])
  })

  it('the engine is taken away and comes back: one tip', async () => {
    await controls()
    await press()
    await tick(100)
    await show()
    await tick(100)
    await show(engine('again'))
    await runs(2_000)
    expect(sent()).toHaveLength(1)
    expect(said('article').phase).toBe('sent')
    await runs(30_000, 1_000)
    expect(sent()).toHaveLength(1)
  })

  it('the lock comes while the engine is away: one tip', async () => {
    await controls()
    await press()
    await tick(100)
    await show()
    await runs(1_000)
    // Not only once the engine is back and looks at what stands.
    expect(sent()).toHaveLength(1)
    expect(server.under).toEqual([true])
    await show(engine('again'))
    await runs(2_000)
    expect(sent()).toHaveLength(1)
    expect(said('article').phase).toBe('sent')
    await runs(30_000, 1_000)
    expect(sent()).toHaveLength(1)
  })
})

describe('a press that was kept for the engine', () => {
  it('with its own reservation standing: exactly one tip, also with one pressed after it', async () => {
    server.quiet = true
    await controls({ one: LINE, two: OTHER_LINE })
    await early('one', LINE)
    server.quiet = false
    await show(engine())
    await ready('one', 'two')
    // Taken, and it waits for the lock: another button is ready by now.
    expect(said('one').phase).toBe('sending')
    expect(server.sends).toEqual([])
    await press('two')
    await tick(1_000)
    expect(sentFor()).toEqual([LINE, OTHER_LINE])
  })

  it('of two that were kept, the first is a tip; the second says that nothing new was sent', async () => {
    server.quiet = true
    await controls({ one: LINE, two: OTHER_LINE })
    await early('one', LINE)
    await tick(300)
    await early('two', OTHER_LINE)
    server.quiet = false
    await show(engine())
    await ready('one', 'two')
    await tick(1_000)
    expect(sentFor()).toEqual([LINE])
    expect(said('two')).toEqual({ phase: 'idle', missed: 'earlier' })
  })
})

describe('a press kept for a button that is ready later than another', () => {
  it('is no tip while the other one waits for the lock, and it says so', async () => {
    const LATER = 'jh7777s11fpgcd26ntb8fzy45s8k1jkc'
    const target = { kind: 'article', articleId: LATER } as TipTarget
    server.unknown.add(LATER)
    await controls()
    await act(async () =>
      paymentsActions.register('later', { target, meta } as never)
    )
    await act(async () =>
      paymentsActions.queueTap('later', {
        target,
        meta,
        cents: 100,
        requestId: 'early-later',
        at: Date.now(),
        pair: pairOf(server.user),
      } as never)
    )
    await tick(200)
    expect(tips().later).toMatchObject({ ready: false, queued: true })
    await press()
    server.unknown.clear()
    await show(engine())
    await tick(50)
    expect(tips().later!.ready).toBe(true)
    expect(said('later')).toEqual({ phase: 'idle', missed: 'earlier' })
    await tick(10_000)
    expect(sent()).toHaveLength(1)
    expect(said('article').phase).toBe('sent')
    // The next press on it is a tip of its own.
    await press('later')
    await tick(1_000)
    expect(sent()).toHaveLength(2)
  })
})

describe('a press that is let go', () => {
  /** Nothing of it was sent or stored, and the next press sends one tip. */
  const nextSends = async () => {
    expect(server.sends).toEqual([])
    expect(stored().filter(({ load }) => load === pageLoad.mark())).toEqual([])
    locks.late.ms = 0
    await press()
    await tick(1_000)
    expect(sent()).toHaveLength(1)
  }

  it('no lock within the time a press waits: not sent, and not charged', async () => {
    locks.late.ms = 60_000
    await controls()
    await press()
    await tick(TAP_WAIT_MS - 100)
    expect(said('article').phase).toBe('sending')
    await tick(100)
    expect(tips().article!.state).toMatchObject({
      phase: 'failed',
      code: 'NOT_SENT',
    })
    await nextSends()
  })

  it('a browser that has no locks: no wait, and not sent', async () => {
    browserGives(undefined)
    await controls()
    await press()
    await tick(0)
    expect(tips().article!.state).toMatchObject({
      phase: 'failed',
      code: 'NOT_SENT',
    })
  })

  it('a tip came from another tab meanwhile: it says so', async () => {
    await controls()
    await press()
    await tick(100)
    await theirs()
    await tick(500)
    expect(said('article')).toEqual({ phase: 'idle', missed: 'earlier' })
    await nextSends()
  })

  it('its reader has another account by then: it says that nothing was sent', async () => {
    await controls()
    await press()
    await tick(100)
    await act(async () => {
      server.account = 'GANOTHER'
      reads.cache.clear()
    })
    await show(engine())
    await runs(1_000)
    expect(said('article')).toEqual({ phase: 'idle', missed: true })
    expect(stored()).toEqual([])
    await nextSends()
  })

  it('its control is gone by then: nothing of it is kept for the next one', async () => {
    await controls({ article: null, again: null })
    await press()
    await tick(100)
    await act(async () => paymentsActions.unregister('article'))
    await act(async () => pageLoad.renew(true))
    await act(async () => pageLoad.renew())
    await tick(1_000)
    expect(server.sends).toEqual([])
    expect(paymentsStore.get().missedTaps).toEqual({})
  })

  it('it goes on under the id of an ask that was given up: the next press has that id', async () => {
    locks.late.ms = 60_000
    await controls()
    await act(async () =>
      leftTips.leave(pairOf(server.user), {
        requestId: 'given-up',
        articleId: ARTICLE,
        amountCents: 100,
        highlight: null,
        madeAt: { steady: null, wall: Date.now() },
      } as never)
    )
    await press()
    await tick(TAP_WAIT_MS)
    expect(leftTips.has(pairOf(server.user), 'given-up')).toBe(true)
    await nextSends()
    expect(sent()[0]!.requestId).toBe('given-up')
    expect(leftTips.has(pairOf(server.user), 'given-up')).toBe(false)
  })

  it('the page was put away and came back: it says that nothing was sent', async () => {
    await controls()
    await press()
    await tick(100)
    await act(async () => pageLoad.renew(true))
    await tick(100)
    await act(async () => pageLoad.renew())
    await tick(1_000)
    expect(said('article')).toEqual({ phase: 'idle', missed: true })
    await nextSends()
  })

  it('the page looks at its session again: not sent, and not charged', async () => {
    await controls()
    await press()
    await tick(100)
    const here = reads.auth
    reads.auth = { isAuthenticated: false, isLoading: true }
    await act(async () => paymentsStore.setAuth('loading'))
    await show(engine())
    await runs(1_000)
    reads.auth = here
    await act(async () => paymentsStore.setAuth('signed-in'))
    await show(engine())
    await runs(500)
    expect(tips().article!.state).toMatchObject({
      phase: 'failed',
      code: 'NOT_SENT',
    })
    await ready('article')
    await nextSends()
  })

  // No event of this browser has said that the last reader left.
  it.each(['none', 'open'])(
    'the server answers for another reader first, whose balance is %s: they see nothing of it',
    async (status) => {
      locks.late.ms = 60_000
      await controls()
      await press()
      await tick(100)
      const next = `${server.user}-next`
      writeToken(pairOf(next))
      server.user = next
      server.status = status
      reads.cache.clear()
      await show(engine())
      await runs(1_000)
      const { session, readerActivity } = paymentsStore.get()
      expect(session).toBe(pairOf(next))
      expect({
        phase: said('article').phase,
        rows: readerActivity?.items ?? [],
      }).toEqual({ phase: 'idle', rows: [] })
      expect(server.sends).toEqual([])
    }
  )

  it.each([
    ['another reader', () => pairOf(`${server.user}-next`)],
    ['nobody', () => null],
    ['the same reader again', () => `${server.user}|session-new`],
  ])('%s is signed in by now: they hear nothing of it', async (_name, who) => {
    await controls()
    const before = pairOf(server.user)
    await press()
    await tick(100)
    const pair = who()
    await act(async () => {
      tokenNames(pair)
      if (pair === null) paymentsStore.setAuth('signed-out')
    })
    await tick(1_000)
    expect(server.sends).toEqual([])
    expect(stored()).toEqual([])
    const now = paymentsStore.get()
    if (pair?.split('|')[0] !== server.user)
      expect({ missed: now.missedTaps, pending: now.pending }).toEqual({
        missed: {},
        pending: {},
      })
    // Back again: it was let go for good.
    await act(async () => {
      tokenNames(before)
      paymentsStore.setAuth('signed-in')
    })
    await tick(30_000)
    expect(server.sends).toEqual([])
  })
})

describe('a tip that waits in Balance for its reader', () => {
  const kept = (): OutboxEntry =>
    ({
      requestId: 'kept',
      load: pageLoad.mark(),
      userId: server.user,
      pressedFor: pairOf(server.user),
      articleId: ARTICLE,
      passage: null,
      amountCents: 100,
      estimate: '1',
      createdAt: Date.now(),
      waiting: true,
      meta,
    }) as OutboxEntry
  const send = () => act(async () => paymentsActions.sendWaiting('kept'))
  /** The tips whose last press on Send sent nothing. */
  const missed = () => paymentsStore.get().missedSends

  it('goes out under the lock, once, also when Send is pressed again', async () => {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({})
    await send()
    await tick(100)
    await send()
    await tick(100)
    expect(server.sends).toEqual([])
    expect(stored()).toEqual([expect.objectContaining({ waiting: true })])
    await tick(1_000)
    expect(sent()).toHaveLength(1)
    expect(server.under).toEqual([true])
    // The second press was the first one: it says nothing of its own.
    await tick(2 * TAP_WAIT_MS)
    expect(missed()).toEqual({})
  })

  it('is one row in Balance all the time, also beside a tip that is pressed then', async () => {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({ line: LINE })
    const rows = () =>
      paymentsStore
        .get()
        .readerActivity!.items.map(({ requestId }) => requestId === 'kept')
    await send()
    await tick(100)
    await press('line')
    expect(rows().sort()).toEqual([false, true])
    await tick(1_000)
    expect(sentFor()).toEqual([null, LINE])
  })

  it('goes out also when the engine is taken away before the lock is there, and is as old as that press', async () => {
    server.send = null
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({ line: LINE })
    const pressedAt = Date.now()
    await send()
    await tick(100)
    await show()
    await runs(1_000)
    expect(sent()).toHaveLength(1)
    expect(server.under).toEqual([true])
    expect(stored()).toEqual([
      expect.objectContaining({ requestId: 'kept', pressedAt }),
    ])
  })

  it('does not go out once another tab has taken it over', async () => {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({})
    await send()
    await tick(100)
    await act(async () => void pageOutbox().takeOver('kept'))
    await runs(20_000)
    expect(server.sends).toEqual([])
    // It is being checked now, and has no Send to press again.
    expect(missed()).toEqual({})
  })

  it('does not go out under another account of its reader', async () => {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({})
    await send()
    await tick(100)
    await act(async () => {
      server.account = 'GANOTHER'
      reads.cache.clear()
    })
    await show(engine())
    await runs(20_000)
    expect(server.sends).toEqual([])
    expect(stored()).toEqual([expect.objectContaining({ waiting: true })])
  })

  it('stays there as it was when no lock came, and this is said', async () => {
    locks.late.ms = 60_000
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({})
    await send()
    await tick(TAP_WAIT_MS - 100)
    // Pressed again meanwhile: the same press, with no words of its own.
    await send()
    expect(missed()).toEqual({})
    await tick(100)
    expect(missed()).toEqual({ kept: true })
    await tick(TAP_WAIT_MS)
    expect(server.sends).toEqual([])
    expect(stored()).toEqual(
      [kept()].map((tip) =>
        expect.objectContaining({
          requestId: tip.requestId,
          waiting: true,
        })
      )
    )
    locks.late.ms = 0
    await send()
    expect(missed()).toEqual({})
    await tick(500)
    expect(sent()).toHaveLength(1)
    expect(missed()).toEqual({})
  })

  it('stays there when another tip comes into this browser meanwhile, and this is said', async () => {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({})
    await send()
    await tick(100)
    await act(async () => {
      const other = { ...kept(), requestId: 'other', load: 'another-load' }
      pageOutbox().put({ ...other, waiting: undefined }, true)
    })
    await tick(1_000)
    expect(server.sends).toEqual([])
    expect(missed()).toEqual({ kept: true })
    await send()
    await tick(500)
    expect(sent()).toHaveLength(1)
    expect(missed()).toEqual({})
  })

  it('and the page is put away while the press waits for the lock: nothing is said of it', async () => {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([kept()]))
    await controls({})
    await send()
    await tick(100)
    await act(async () => pageLoad.renew(true))
    expect(missed()).toEqual({})
    await act(async () => pageLoad.renew())
    await tick(TAP_WAIT_MS)
    expect(missed()).toEqual({})
    expect(server.sends).toEqual([])
  })
})

describe('the bar of the article', () => {
  const FIRST = {
    control: true,
    known: true,
    offer: {
      amount: { cents: 100, display: '$1.00' },
      short: { cents: 100, display: '$1' },
    },
  }
  const article = {
    id: ARTICLE,
    slug: 'ledger',
    title: 'The ledger',
    href: '/tomas/ledger',
    writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
    tippable: true,
    version: {},
  } as never
  function Page() {
    const [live, setLive] = useState<LiveTipValue | null>(null)
    return [
      engine(),
      h(LiveTip, { key: 'live', article, passage: null, onLive: setLive }),
      h(TipBar, {
        key: 'bar',
        article,
        firstPaint: FIRST as never,
        live,
        passage: null,
        keep: noKeep,
        onLockChange: () => {},
        onSent: () => {},
      }),
    ]
  }
  let host: HTMLElement
  const button = () =>
    host.querySelector<HTMLElement>('[data-when="held"] .qt-tip__button')!
  const tap = () =>
    act(async () => {
      button().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      button().dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      button().dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 1 })
      )
    })
  beforeEach(async () => {
    host = document.createElement('div')
    document.body.append(host)
    await act(async () => root.unmount())
    root = createRoot(host)
  })

  it('tapped again at 500 and at 1,500 ms of the wait: one tip', async () => {
    locks.late.ms = 2_000
    await show(h(Page))
    await tick(SELF_CLOSE_HOLD_MS + 500)
    await tap()
    expect(button().textContent).toContain('Sending')
    await tick(500)
    await tap()
    await tick(1_000)
    await tap()
    expect(server.sends).toEqual([])
    await tick(10_000)
    expect(sent()).toHaveLength(1)
  })

  it('a press kept until the bar was ready, with its own reservation standing: exactly one tip', async () => {
    server.quiet = true
    await show(h(Page))
    await tick(100)
    await tap()
    await tick(300)
    server.quiet = false
    await show(h(Page), h('i', { key: 'drawn again' }))
    for (let step = 0; step < 100; step++) {
      if (button().textContent?.includes('Sending')) break
      await tick(20)
    }
    expect(server.sends).toEqual([])
    expect(button().textContent).toContain('Sending')
    await act(async () => {
      paymentsActions.register('line', {
        target: targetOf(LINE),
        meta,
      } as never)
    })
    await tick(20)
    // One pressed after it, on another control, does not stop it.
    await press('line')
    await tick(10_000)
    expect(sentFor()).toEqual([null, LINE])
  })
})

describe("a newcomer's first tip, handed over by its sheet", () => {
  let live: LiveTipValue | null = null
  const article = {
    id: ARTICLE,
    title: 'The ledger',
    href: '/tomas/ledger',
    writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
  } as never
  function Handoff() {
    const [value, setValue] = useState<LiveTipValue | null>(null)
    live = value
    const tip = value?.tip
    return [
      h(LiveTip, { key: 'live', article, passage: null, onLive: setValue }),
      tip
        ? h(FirstTipHandoff, {
            key: 'handoff',
            article: { id: ARTICLE as never },
            onState: () => {},
            ready: tip.ready,
            passage: null,
            lineOf: () => undefined,
            tip,
            sendable: tip.ready && tip.state.phase === 'idle',
            off: false,
            priceStopped: false,
            send: (_line, options) => void tip.tip(options),
            onHanded: () => {},
            phase: tip.state.phase,
            checking: false,
            onSaid: () => {},
          })
        : null,
    ]
  }
  /** The bar has its tip, and says "Sending" while it waits for the lock. */
  async function handedOver() {
    const pressedAt = Date.now() - 20_000
    await show(engine(), h(Handoff, { key: 'handoff' }))
    await act(async () => {
      paymentsActions.register('line', {
        target: targetOf(LINE),
        meta,
      } as never)
    })
    await tick(100)
    await act(async () =>
      firstTipWriter.set({
        phase: 'ready',
        id: 'first-tip',
        articleId: ARTICLE,
        passage: null,
        amount: { cents: 100, display: '$1.00', short: '$1' },
        detail: '',
        account: server.user,
        priceUsd: 0.127328,
        pressedAt,
      } as never)
    )
    await tick(100)
    expect(live!.tip.state.phase).toBe('sending')
    expect(server.sends).toEqual([])
    expect(firstTip.get().phase).toBe('handed')
  }

  it('with its own reservation standing: exactly one tip, also with one pressed after it', async () => {
    await handedOver()
    await press('line')
    await tick(10_000)
    expect(sentFor()).toEqual([null, LINE])
    expect(firstTip.get().phase).toBe('idle')
  })

  // The bar's lines, its balance and the figures are free again at once, not
  // only when the hand-over runs out.
  it('let go for a tip of another tab: it is over at once, and the next press is one tip', async () => {
    await handedOver()
    await theirs()
    await runs(600)
    expect(live!.tip.missed).toBe('earlier')
    expect(firstTip.get().phase).toBe('idle')
    expect(firstTipUnderWay()).toBe(false)
    expect(server.sends).toEqual([])
    await act(async () => void live!.tip.tip())
    await runs(1_000)
    expect(sentFor()).toEqual([null])
  })

  it('let go for a new session of its reader: it is over at once, and the next press is one tip', async () => {
    await handedOver()
    await signedInAgain()
    await runs(600)
    expect(firstTip.get().phase).toBe('idle')
    expect(firstTipUnderWay()).toBe(false)
    expect(server.sends).toEqual([])
    for (let step = 0; step < 100 && !live!.tip.ready; step++) await tick(20)
    await act(async () => void live!.tip.tip())
    await runs(1_000)
    expect(sentFor()).toEqual([null])
  })

  it('written already when its reader signs in again: it went out once, and holds nothing any more', async () => {
    server.send = null
    await handedOver()
    await runs(600)
    expect(sentFor()).toEqual([null])
    expect(firstTip.get().phase).toBe('handed')
    await signedInAgain()
    await runs(20_000)
    expect(firstTip.get().phase).toBe('idle')
    expect(sentFor()).toEqual([null])
  })
})
