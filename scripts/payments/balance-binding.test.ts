// @vitest-environment happy-dom
/**
 * Figures and sends are bound to the pair the server answered for (user and
 * auth session), and shown only while this deployment's session token names
 * the same pair. First with the real `PaymentsShell` and `PaymentsEngine`
 * over a stand-in Convex client and signer; then each reader of the store
 * (the shell's balance item, the tip hook) on its own, against a store that
 * holds one pair's figures while the token names another, as an engine
 * without its own check would leave it.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PaymentsShell,
  engineCode,
} from '../../components/payments/PaymentsShell'
import { convertedMoney, money } from '../../lib/payments/money'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { forgetEngineMemory } from '../../components/payments/PaymentsEngine'
import {
  shellController,
  shellRuntime,
  viewsOf,
} from '../../lib/payments/runtime'
import { figuresShown, paymentsStore } from '../../lib/payments/store'
import { pageLoad } from '../../lib/payments/pageLoad'
import { paymentsActions } from '../../lib/payments/storeActions'
import type {
  BalanceView,
  TipController,
  TipTarget,
} from '../../lib/payments/types'
import { useLiveBalance } from '../../shell/liveBalance'
import { A, A_AGAIN, B, jwt, storageEvent, writeToken } from './sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom has no Web Locks; the send queue needs one.
installWebLocks()

/** Who the stand-in server answers for: `<userId>|<sessionId>`. */
const fake = vi.hoisted(() => ({
  pair: 'user-a|session-1',
  sends: [] as { requestId: string; userId: string }[],
  /** When set, the signer's sends wait on it (one in flight). */
  gate: null as Promise<unknown> | null,
  /** The server answers no session (no user row for the token). */
  noSession: false,
  /** The pair whose balance reads under the smallest tip (about 6 cents). */
  low: null as string | null,
}))

const answers = vi.hoisted(() => {
  const at = Date.now()
  const cache = new Map<string, unknown>()
  const session = (pair: string, low: boolean) => {
    const [userId, sessionId] = pair.split('|')
    const units = low ? '5000000' : '200000000'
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
          availableCents: low ? 6 : 254,
        },
      ],
      availableCents: low ? 6 : 254,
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
    }
  }
  return {
    of(name: string, pair: string): unknown {
      const low = fake.low === pair
      const key = name === 'balance:session' ? `${name}:${pair}:${low}` : name
      if (!cache.has(key))
        cache.set(
          key,
          name === 'balance:session'
            ? session(pair, low)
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
        : fake.noSession && getFunctionName(fn as never) === 'balance:session'
          ? null
          : answers.of(getFunctionName(fn as never), fake.pair),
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
    send: (entry: OutboxEntry) => {
      fake.sends.push({ requestId: entry.requestId, userId: entry.userId })
      return fake.gate ?? new Promise(() => {})
    },
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const target: TipTarget = { kind: 'article', articleId: ARTICLE }

let root: Root | null = null
let detach: (() => void) | null = null
afterEach(async () => {
  forgetEngineMemory()
  // A new browser for the next test: no lock left held by a send that
  // never ends.
  freshWebLocks()
  await act(async () => root?.unmount())
  root = null
  detach?.()
  detach = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  window.localStorage.clear()
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  paymentsStore.set({ engine: 'idle', balance: null, tips: {} })
  fake.pair = A
  fake.sends.length = 0
  fake.gate = null
  fake.noSession = false
  fake.low = null
  answers.auth.isAuthenticated = true
  answers.auth.isLoading = false
  document.body.innerHTML = ''
})

const pause = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })

/** The figure a screen reads, or null while hidden. */
const figure = () =>
  viewsOf(paymentsStore.get()).balance.available?.display ?? null

/** Another tab writes a token, and this tab hears its storage event. */
async function otherTabSignsIn(pair: string | null) {
  await act(async () => {
    writeToken(pair)
    storageEvent()
  })
}

/** The stand-in server answers for `pair` from now on (a live query's new
 * answer re-renders the engine). */
async function serverAnswersFor(pair: string) {
  fake.pair = pair
  await act(async () => root!.render(h(PaymentsShell)))
}

/** The real shell and engine, signed in as A, with one tip control ready. */
async function readyA() {
  writeToken(A)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(h(PaymentsShell)))
  paymentsActions.register('control', { target, meta })
  await vi.waitFor(
    () => {
      const s = paymentsStore.get()
      expect(figure()).toBe('≈ $2.54')
      expect(s.tips.control?.ready).toBe(true)
      expect(s.tips.control?.unavailable).toBeNull()
    },
    { timeout: 4000 }
  )
  return paymentsStore.get().tips.control!
}

describe('the real shell and engine', () => {
  it('show A again after another tab signs in as B and then as A, with no reload', async () => {
    await readyA()
    // The engine is still answering for A throughout.
    await otherTabSignsIn(B)
    expect(figure()).toBeNull()
    await act(async () => shellRuntimeTip())
    await otherTabSignsIn(A)
    await vi.waitFor(() => expect(figure()).toBe('≈ $2.54'), {
      timeout: 1500,
    })
    // The press made under B is never sent for A.
    await pause(300)
    expect(fake.sends).toHaveLength(0)
    expect(paymentsStore.get().queuedTaps).toEqual({})
    // A's own press now is sent once.
    await act(async () => paymentsStore.get().tips.control!.tip())
    await pause(300)
    expect(fake.sends).toEqual([
      { requestId: expect.any(String), userId: 'user-a' },
    ])
  })

  /** Signed out, with the engine here: a visitor's tip button needs it. */
  async function readySignedOut() {
    answers.auth.isAuthenticated = false
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root!.render(h(PaymentsShell)))
    paymentsActions.register('control', { target, meta })
    await vi.waitFor(() =>
      expect(paymentsStore.get().tips.control).toBeDefined()
    )
    expect(paymentsStore.get().auth).toBe('signed-out')
  }
  /** The store is `pair`'s, with their balance and a button that sends. */
  const holds = (pair: string) =>
    vi.waitFor(() => {
      expect(paymentsStore.get().owner).toBe(pair)
      expect(figure()).toBe('≈ $2.54')
      expect(paymentsStore.get().tips.control?.ready).toBe(true)
      expect(paymentsStore.get().tips.control?.unavailable).toBeNull()
    })

  it('hold a new sign-in whose balance came with it', async () => {
    await readySignedOut()
    // Another part of the page asked for the balance as the token was
    // written, so the server's yes to the token and that answer are drawn
    // together.
    writeToken(A)
    answers.auth.isAuthenticated = true
    await act(async () => root!.render(h(PaymentsShell)))
    await holds(A)
  })

  it('hold a new sign-in whose balance came before it', async () => {
    await readySignedOut()
    writeToken(A)
    answers.auth.isAuthenticated = true
    answers.auth.isLoading = true
    await act(async () => root!.render(h(PaymentsShell)))
    expect(paymentsStore.get().auth).toBe('loading')
    expect(paymentsStore.get().owner).toBeNull()
    answers.auth.isLoading = false
    await act(async () => root!.render(h(PaymentsShell)))
    await holds(A)
  })

  it('hold nothing of A’s after a sign-out, though A’s answer is still here', async () => {
    const held = await readyA()
    // The shell says it first; the engine is drawn with A's answer.
    await act(async () => paymentsStore.setAuth('signed-out'))
    expect(paymentsStore.get().owner).toBeNull()
    expect(paymentsStore.get().balance).toBeNull()
    await act(async () => held.tip())
    await pause(300)
    expect(fake.sends).toHaveLength(0)
  })

  it('hold B once A’s sign-out and B’s sign-in are drawn together', async () => {
    const held = await readyA()
    writeToken(B)
    await serverAnswersFor(B)
    await holds(B)
    // A's button, still in somebody's hand, sends nothing for B.
    await act(async () => held.tip())
    await pause(300)
    expect(fake.sends).toHaveLength(0)
  })

  it('keep B’s waiting press while the engine still answers for A, and send it once', async () => {
    await readyA()
    // Another tab signed in as B, and no event said so: the press itself
    // reads the token.
    await act(async () => {
      writeToken(B)
      await shellRuntimeTip()
    })
    const waits = () => paymentsStore.get().queuedTaps.control?.pair
    expect(waits()).toBe(B)
    expect(paymentsStore.get().owner).toBeNull()
    await pause(300)
    expect(waits()).toBe(B)
    expect(fake.sends).toHaveLength(0)
    await serverAnswersFor(B)
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1), {
      timeout: 4000,
    })
    await pause(300)
    expect(paymentsStore.get().owner).toBe(B)
    expect(fake.sends).toEqual([
      { requestId: expect.any(String), userId: 'user-b' },
    ])
  })

  it('show A’s new session once the engine answers for it', async () => {
    await readyA()
    await otherTabSignsIn(B)
    await serverAnswersFor(B)
    await vi.waitFor(() => expect(paymentsStore.get().owner).toBe(B))
    await otherTabSignsIn(A_AGAIN)
    expect(figure()).toBeNull()
    await serverAnswersFor(A_AGAIN)
    await vi.waitFor(() => expect(figure()).toBe('≈ $2.54'), {
      timeout: 1500,
    })
    expect(paymentsStore.get().owner).toBe(A_AGAIN)
  })

  it('show A’s figures when another deployment left a token, listed first', async () => {
    window.localStorage.setItem('__convexAuthJWT_aaaolddeployment', jwt(B))
    await readyA()
    expect(figure()).toBe('≈ $2.54')
  })

  it('hide A’s figures on focus after the token changed with no event', async () => {
    await readyA()
    writeToken(B)
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(figure()).toBeNull()
    expect(figuresShown(paymentsStore.get())).toBe(false)
  })

  it('reports an unsaved first tap as failed and leaves no tip to resume', async () => {
    const control = await readyA()
    const storage = window.localStorage
    const setItem = storage.setItem
    Object.defineProperty(storage, 'setItem', {
      configurable: true,
      value(key: string, value: string) {
        if (key === 'quilltip-balance-tips')
          throw new Error('read-only storage')
        setItem.call(storage, key, value)
      },
    })
    try {
      await act(async () => control.tip())
      await vi.waitFor(() =>
        expect(paymentsStore.get().tips.control?.state).toMatchObject({
          phase: 'failed',
          code: 'NOT_SENT',
        })
      )
      expect(fake.sends).toHaveLength(0)
      expect(createOutbox().list('user-a')).toEqual([])
    } finally {
      Object.defineProperty(storage, 'setItem', {
        configurable: true,
        value: setItem,
      })
    }
  })

  it('send nothing from a controller held across a token change no event announced', async () => {
    const held = await readyA()
    writeToken(B)
    await act(async () => held.tip())
    await pause(300)
    expect(fake.sends).toHaveLength(0)
  })

  it('publish no controller for A while the token names B', async () => {
    await readyA()
    await otherTabSignsIn(B)
    await pause(300)
    expect(paymentsStore.get().tips.control).toBeUndefined()
    expect(paymentsStore.get().balance).toBeNull()
  })

  it('start no send queued behind one in flight once the token names someone else', async () => {
    let release!: (outcome: unknown) => void
    fake.gate = new Promise((resolve) => (release = resolve))
    await readyA()
    const line: TipTarget = {
      kind: 'passage',
      articleId: ARTICLE,
      passage: { text: 'A line', startOffset: 0, endOffset: 6 },
    }
    paymentsActions.register('second', { target: line, meta })
    await vi.waitFor(
      () => expect(paymentsStore.get().tips.second?.ready).toBe(true),
      { timeout: 4000 }
    )
    await act(async () => paymentsStore.get().tips.control!.tip())
    await act(async () => paymentsStore.get().tips.second!.tip())
    await pause(100)
    // The first is in flight; the second waits behind it.
    expect(fake.sends).toHaveLength(1)
    // Another tab signs B in; no event reaches this one.
    writeToken(B)
    await act(async () => release({ kind: 'accepted' }))
    await pause(300)
    expect(fake.sends).toHaveLength(1)
  })

  /** An unanswered tip of A's in this browser's outbox: pressed on this load
   * of the page, or on an earlier one. */
  function unansweredOfA(
    pressedFor: string | null = A,
    load: string | null = pageLoad.mark()
  ) {
    createOutbox().put({
      requestId: 'left-from-before',
      userId: 'user-a',
      ...(pressedFor ? { pressedFor } : {}),
      ...(load ? { load } : {}),
      articleId: ARTICLE,
      passage: null,
      amountCents: 100,
      estimate: '7853732',
      createdAt: Date.now(),
      meta,
    })
  }

  it.each([['an earlier load'], [null]])(
    'never send an unanswered tip of A’s that was pressed on %s: it is being checked, with no Send',
    async (load) => {
      unansweredOfA(A, load)
      writeToken(A)
      root = createRoot(
        document.body.appendChild(document.createElement('div'))
      )
      await act(async () => root!.render(h(PaymentsShell)))
      const row = () =>
        viewsOf(paymentsStore.get()).readerActivity.items.find(
          (i) => i.requestId === 'left-from-before'
        )
      await vi.waitFor(() => expect(row()?.checking).toBe(true), {
        timeout: 4000,
      })
      // Its amount stays off the balance: nobody knows yet that it is over.
      expect(figure()).toBe('≈ $2.44')
      expect(row()?.waiting).toBeUndefined()
      // A press of Send that this page never offered does nothing either.
      await act(async () => paymentsActions.sendWaiting('left-from-before'))
      await pause(1500)
      expect(fake.sends).toHaveLength(0)
      expect(createOutbox().list('user-a')).toHaveLength(1)
    }
  )

  it('run an unanswered tip of A’s of this load again under A', async () => {
    unansweredOfA()
    writeToken(A)
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root!.render(h(PaymentsShell)))
    await vi.waitFor(
      () =>
        expect(fake.sends.map((s) => s.requestId)).toContain(
          'left-from-before'
        ),
      { timeout: 4000 }
    )
  })

  it.each([A, null])(
    'ask for a fresh press on a later sign-in for an unsigned tip from %s',
    async (previous) => {
      unansweredOfA(previous)
      fake.pair = A_AGAIN
      writeToken(A_AGAIN)
      root = createRoot(
        document.body.appendChild(document.createElement('div'))
      )
      await act(async () => root!.render(h(PaymentsShell)))
      await vi.waitFor(
        () => {
          const rows = viewsOf(paymentsStore.get()).readerActivity.items
          expect(
            rows.find((row) => row.requestId === 'left-from-before')?.waiting
          ).toBe(true)
        },
        { timeout: 4000 }
      )
      expect(fake.sends).toHaveLength(0)
      await act(async () => paymentsActions.sendWaiting('left-from-before'))
      await vi.waitFor(() =>
        expect(fake.sends).toEqual([
          { requestId: 'left-from-before', userId: 'user-a' },
        ])
      )
      const sent = createOutbox().list('user-a')[0]!
      expect(sent.pressedFor).toBe(A_AGAIN)
      // Its age counts from this press, not from the first one.
      expect(sent.pressedAt).toBeGreaterThan(sent.createdAt)
    }
  )

  it('never resume an unanswered tip of A’s while the token names B', async () => {
    unansweredOfA()
    writeToken(B)
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root!.render(h(PaymentsShell)))
    // The engine is here and answers for A: the store is nobody's.
    await vi.waitFor(() => expect(paymentsStore.get().engine).toBe('ready'), {
      timeout: 4000,
    })
    expect(paymentsStore.get().owner).toBeNull()
    await pause(1500)
    expect(fake.sends).toHaveLength(0)
  })

  it('never send A’s kept tip after a switch away and back: it lost its words, and is only asked about', async () => {
    unansweredOfA()
    writeToken(B)
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root!.render(h(PaymentsShell)))
    // The engine is here and answers for A: the store is nobody's.
    await vi.waitFor(() => expect(paymentsStore.get().engine).toBe('ready'), {
      timeout: 4000,
    })
    expect(paymentsStore.get().owner).toBeNull()
    await serverAnswersFor(B)
    await vi.waitFor(() => expect(paymentsStore.get().owner).toBe(B))
    // B is here: the browser keeps A's tip, and none of its words.
    await vi.waitFor(() =>
      expect(createOutbox().list('user-a')).toMatchObject([
        {
          requestId: 'left-from-before',
          meta: { articleTitle: '', writerName: '', href: null },
        },
      ])
    )
    // A comes back.
    await otherTabSignsIn(A)
    await serverAnswersFor(A)
    await vi.waitFor(() => expect(figure()).toBe('≈ $2.44'), {
      timeout: 4000,
    })
    // A sees it in Balance, being checked: no Send on a tip that cannot say
    // what it is for, and a press of one does nothing.
    const row = viewsOf(paymentsStore.get()).readerActivity.items.find(
      (i) => i.requestId === 'left-from-before'
    )
    expect(row).toMatchObject({ checking: true, kept: true })
    expect(row?.waiting).toBeUndefined()
    await act(async () => paymentsActions.sendWaiting('left-from-before'))
    await pause(1500)
    expect(fake.sends).toHaveLength(0)
    expect(createOutbox().list('user-a')).toHaveLength(1)
  })

  it.each([
    [B, 'user-b'],
    // The same reader in a new session: its control state is new too.
    [A_AGAIN, 'user-a'],
  ])(
    'carry no control state of A’s into the session of %s, and send its press for it',
    async (next, nextUser) => {
      // A's balance is under the smallest tip: A's press leaves the control
      // saying how much A has, a phase only the control state holds.
      fake.low = A
      writeToken(A)
      root = createRoot(
        document.body.appendChild(document.createElement('div'))
      )
      await act(async () => root!.render(h(PaymentsShell)))
      paymentsActions.register('control', { target, meta })
      await vi.waitFor(
        () => {
          const c = paymentsStore.get().tips.control
          expect(c?.ready).toBe(true)
          expect(c?.blocked).toBe('balance')
        },
        { timeout: 4000 }
      )
      await act(async () => paymentsStore.get().tips.control!.tip())
      expect(paymentsStore.get().tips.control?.state).toMatchObject({
        phase: 'needs-funds',
        available: { cents: 6 },
      })
      // Every control published for B, from the first.
      const seenByB: string[] = []
      const stop = paymentsStore.subscribe(() => {
        const s = paymentsStore.get()
        const c = s.tips.control
        if (s.owner === next && c) seenByB.push(c.state.phase)
      })
      try {
        // Another tab signs in as B; the engine stays mounted and answers
        // for B.
        await otherTabSignsIn(next)
        await serverAnswersFor(next)
        await vi.waitFor(
          () => {
            expect(paymentsStore.get().owner).toBe(next)
            expect(figure()).toBe('≈ $2.54')
            expect(paymentsStore.get().tips.control?.ready).toBe(true)
          },
          { timeout: 4000 }
        )
        expect(paymentsStore.get().tips.control?.state.phase).toBe('idle')
        expect(seenByB.length).toBeGreaterThan(0)
        expect(seenByB.filter((phase) => phase !== 'idle')).toEqual([])
        // B's press is sent once, for B.
        await act(async () => paymentsStore.get().tips.control!.tip())
        await pause(300)
        expect(fake.sends).toEqual([
          { requestId: expect.any(String), userId: nextUser },
        ])
        // The entry records the pair it was pressed under.
        expect(
          createOutbox()
            .list(nextUser)
            .map((e) => e.pressedFor)
        ).toEqual([next])
      } finally {
        stop()
      }
    }
  )

  it('carry no amount A chose into B’s session', async () => {
    await readyA()
    await act(async () => paymentsStore.get().tips.control!.setAmount(200))
    await vi.waitFor(() =>
      expect(paymentsStore.get().tips.control?.amount?.cents).toBe(200)
    )
    // Another tab signs in as B; the engine stays mounted and answers for B.
    await otherTabSignsIn(B)
    await serverAnswersFor(B)
    await vi.waitFor(
      () => {
        expect(paymentsStore.get().owner).toBe(B)
        expect(paymentsStore.get().tips.control?.ready).toBe(true)
      },
      { timeout: 4000 }
    )
    // B starts from the default, $1, not from A's $2.
    expect(paymentsStore.get().tips.control?.amount?.cents).toBe(100)
  })

  it('leave a held controller idle, not sending, when it is pressed under another pair', async () => {
    const held = await readyA()
    writeToken(B)
    await act(async () => held.tip())
    // The token names A again: the control is as it was, with nothing sent.
    writeToken(A)
    await act(async () => paymentsStore.readSession())
    await vi.waitFor(() => expect(figure()).toBe('≈ $2.54'), {
      timeout: 1500,
    })
    expect(paymentsStore.get().tips.control?.state.phase).toBe('idle')
    expect(fake.sends).toHaveLength(0)
  })

  /** Signed in as A, with the server answering no session for A. */
  async function noSessionForA() {
    fake.noSession = true
    writeToken(A)
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root!.render(h(PaymentsShell)))
    await vi.waitFor(
      () =>
        expect(viewsOf(paymentsStore.get()).balance.status).toBe('unavailable'),
      { timeout: 4000 }
    )
  }

  it('say payments are unavailable, not loading for ever, when the server answers no session, and recover', async () => {
    await noSessionForA()
    // The bar's item says so too.
    let bar: ReturnType<typeof useLiveBalance> | null = null
    function Bar() {
      bar = useLiveBalance()
      return null
    }
    const barRoot = createRoot(document.createElement('div'))
    await act(async () => barRoot.render(h(Bar)))
    expect(bar!.status).toBe('unavailable')
    // An answer arrives: the figure shows and payments read ready again.
    fake.noSession = false
    await serverAnswersFor(A)
    await vi.waitFor(() => expect(figure()).toBe('≈ $2.54'), {
      timeout: 1500,
    })
    expect(paymentsStore.get().engine).toBe('ready')
    await act(async () => barRoot.unmount())
  })

  it('load payments again on Try again when the server answered no session', async () => {
    await noSessionForA()
    // The answer would now come, but nothing asks until Try again.
    fake.noSession = false
    await act(async () => paymentsStore.retry())
    await vi.waitFor(() => expect(figure()).toBe('≈ $2.54'), {
      timeout: 4000,
    })
  })

  it('run a pending tip of this load again for A after a failure and Try again', async () => {
    unansweredOfA()
    await noSessionForA()
    await pause(200)
    expect(fake.sends).toHaveLength(0)
    // The server answers again and the reader presses Try again.
    fake.noSession = false
    await act(async () => paymentsStore.retry())
    await vi.waitFor(
      () => {
        // Available reflects the $2.54 balance less the pending outbox entry's
        // 7,853,732-stroop ($0.10) estimate, and the entry resumes for A.
        expect(figure()).toBe('≈ $2.44')
        expect(paymentsStore.get().pending[ARTICLE]).toEqual([
          ['left-from-before'],
        ])
        expect(fake.sends).toEqual([
          { requestId: 'left-from-before', userId: 'user-a' },
        ])
      },
      { timeout: 4000 }
    )
  })

  it('drop a tap pressed while the engine loads when the account changes before it arrives', async () => {
    const realLoad = engineCode.load
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    engineCode.load = async () => {
      await gate
      return realLoad()
    }
    try {
      writeToken(A)
      root = createRoot(
        document.body.appendChild(document.createElement('div'))
      )
      await act(async () => root!.render(h(PaymentsShell)))
      paymentsActions.register('control', { target, meta })
      await vi.waitFor(
        () => expect(paymentsStore.get().engine).toBe('loading'),
        { timeout: 4000 }
      )
      // A presses while the engine chunk is still loading.
      await act(async () => shellRuntimeTip())
      expect(paymentsStore.get().queuedTaps.control?.pair).toBe(A)
      // Another tab switches to B before the engine finishes loading.
      await otherTabSignsIn(B)
      expect(paymentsStore.get().queuedTaps).toEqual({})
      await serverAnswersFor(B)
      release()
      await vi.waitFor(
        () => {
          expect(paymentsStore.get().owner).toBe(B)
          expect(figure()).toBe('≈ $2.54')
          expect(paymentsStore.get().tips.control?.ready).toBe(true)
        },
        { timeout: 4000 }
      )
      await pause(300)
      expect(fake.sends).toHaveLength(0)
      expect(paymentsStore.get().missedTaps).toEqual({})
      // B's own press sends once for B.
      await act(async () => paymentsStore.get().tips.control!.tip())
      await pause(300)
      expect(fake.sends).toEqual([
        { requestId: expect.any(String), userId: 'user-b' },
      ])
    } finally {
      release()
      engineCode.load = realLoad
    }
  })

  it('leave no unavailable behind after sign-out from a missing session', async () => {
    await noSessionForA()
    answers.auth.isAuthenticated = false
    await act(async () => root!.render(h(PaymentsShell)))
    await vi.waitFor(() =>
      expect(paymentsStore.get().engine).not.toBe('failed')
    )
    answers.auth.isAuthenticated = true
  })

  it('hide the figures when the token is removed while auth still reads signed in', async () => {
    await readyA()
    await otherTabSignsIn(null)
    await pause(100)
    expect(figure()).toBeNull()
  })
})

/** The press a control makes before the engine has a controller for it. */
async function shellRuntimeTip() {
  const id = Object.keys(paymentsStore.get().registrations)[0]!
  await shellController(id).tip()
}

describe('each reader of the store checks the binding itself', () => {
  const BALANCE: BalanceView = {
    status: 'ready',
    available: convertedMoney(254),
    pending: money(0),
    deviceReady: true,
    device: 'ready',
    limits: null,
    amounts: [],
    noAmountReason: null,
    settlement: { enabled: true, expectedWithinMs: 1 },
    online: true,
    network: 'testnet',
  }

  /** A's figures in the store while the token names B: what an engine with
   * no check of its own would leave. */
  function heldForAUnderB() {
    detach = paymentsStore.attachShell()
    writeToken(A)
    paymentsStore.readSession()
    paymentsStore.setAuth('signed-in')
    paymentsActions.claim(A)
    writeToken(B)
    paymentsStore.readSession()
    paymentsActions.claim(A)
  }

  async function render<T>(use: () => T): Promise<() => T> {
    let last: T
    function Probe() {
      last = use()
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(h(Probe)))
    return () => last
  }

  it('the shell’s balance item shows no figure', async () => {
    heldForAUnderB()
    const read = await render(useLiveBalance)
    await act(async () => paymentsStore.set({ balance: BALANCE }))
    expect(read()).toEqual({
      auth: 'signed-in',
      available: null,
      status: 'loading',
    })
  })

  it('the tip hook hands out no controller of A’s', async () => {
    heldForAUnderB()
    const read = await render(() => shellRuntime.useTip(target, meta))
    const id = Object.keys(paymentsStore.get().registrations)[0]!
    const forA = { ready: true, warming: false } as TipController
    await act(async () => paymentsStore.set({ tips: { [id]: forA } }))
    expect(read()).not.toBe(forA)
    expect(read().warming).toBe(true)
  })
})
