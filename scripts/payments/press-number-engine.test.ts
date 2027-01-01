// @vitest-environment happy-dom
/**
 * One press, one tip, on the real engine (components/payments/PaymentsEngine):
 * which number and which ids a press takes to the server, and what a button
 * says when its tip was accepted elsewhere. The queue, the outbox and the press
 * rule are the real ones; the server is scripted, and the key signs at once.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import {
  PaymentsEngine,
  engineMemoryForTest,
  forgetEngineMemory,
} from '@/components/payments/PaymentsEngine'
import { earlierEnds } from '@/lib/payments/earlierEnds'
import { tipAmount } from '@/lib/payments/money'
import { leftChoiceOf, leftTips } from '@/lib/payments/leftTips'
import {
  createOutbox,
  pageOutbox,
  type OutboxEntry,
} from '@/lib/payments/outbox'
import { pageLoad } from '@/lib/payments/pageLoad'
import type { AcceptedFacts } from '@/lib/payments/reconcile'
import { walletChangeOnly } from '@/lib/payments/pressAfterResult'
import { shellController } from '@/lib/payments/runtime'
import { paymentsStore } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import { saidSavedTips } from '@/lib/payments/saidSavedTips'
import { OUTBOX_KEY } from '@/lib/payments/storedTips'
import { targetKey } from '@/lib/payments/target'
import { NOT_SENT, sendBalanceTip } from '@/lib/payments/tip'
import { tipNumber } from '@/lib/payments/tipNumber'
import { tipOffers } from '@/lib/payments/tipOffers'
import type { FirstPrepared, TipTarget } from '@/lib/payments/types'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { pressNow } from './pressNow'
import { browserGives, createLateLocks } from './lateLocks'
import { refusingStorage } from './refusingStorage'
import { A, B, tokenNames } from './sessionToken'

const storage = refusingStorage()
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

const G = 'a'.repeat(16)
const at = (n: number) => `${G}:${n}`
const UUID =
  '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const NEW_ID = new RegExp(`^${G}-${UUID}$`)

type Args = Record<string, unknown> & { requestId: string }
const server = vi.hoisted(() => ({
  /** What the two reads answer. Undefined: nothing now. */
  session: undefined as object | null | undefined,
  number: undefined as object | null | undefined | Error,
  auth: { isAuthenticated: true, isLoading: false },
  now: 1,
  prepare: null as null | ((args: never) => object | Promise<object>),
  submit: null as null | (() => Promise<object>),
  /** Which of the ids that a page asks about it has accepted. */
  accepted: [] as string[],
  release: true as boolean | 'another-press',
  states: new Map<string, object>(),
  /** A saved first tip for the whole article, sent and told to nobody. */
  untold: null as string | null,
  /** How many of the page's words that it was told are lost. */
  lost: 0,
  /** The number that the server gave with the word that came. */
  word: null as number | null,
  calls: { prepare: [], submit: [], release: [], seen: [] } as Record<
    'prepare' | 'submit' | 'release' | 'seen',
    Record<string, unknown>[]
  >,
  signed: [] as string[],
  /** While set, this browser still reads which key it has. */
  reads: null as Promise<void> | null,
}))

/** The server changes its number by one tip's step. */
const step = () => ({ from: at(server.now), to: at(++server.now) })
/** The server hears that the reader was told of the saved first tip. That
 * changes the number too, and a press from before it is refused. The page has
 * the new number only once its read brings it (`readsNumber`). */
const hears = () => {
  server.untold = null
  server.word = ++server.now
}
const readsNumber = () => {
  server.number = { ...NUMBER, revision: at(server.now) }
}
const isBeforeWord = (seen: unknown) =>
  server.word !== null &&
  typeof seen === 'string' &&
  Number(seen.split(':')[1]) < server.word
const prepared = ({ requestId }: { requestId: string }, over: object = {}) => ({
  ...{ prepareId: `p-${requestId}`, existing: false, keyId: 1 },
  ...{ revision: step(), otherChangeAgoMs: null, otherOpen: [] },
  ...(server.untold
    ? { otherOpen: [server.untold], sameSavedTip: server.untold }
    : {}),
  ...over,
})
const refusal = (code: string, more: object = {}) =>
  Object.assign(new Error(code), { data: { code, ...more } })

const SESSION = {
  ...{ userId: 'user-a', sessionId: 'session-1', status: 'open' },
  ...{ accountAddress: 'GREADER', network: 'testnet', onChain: true },
  wallet: { address: 'GREADER', verifiedAt: 1 },
  prices: [{ token: 'xlm', usd: 0.127328, at: Date.now() }],
  ledger: { sequence: 100, closedAt: Date.now() },
  settlement: { enabled: true, expectedWithinMs: 75_000 },
  tokens: [
    {
      ...{ token: 'xlm', contractId: 'C', confirmed: '9000000000' },
      ...{ outstanding: '0', available: '9000000000', availableCents: 0 },
    },
  ],
  ...{ availableCents: 0, pendingCents: 0 },
  limits: {
    ...{ perTipCents: 500, dailyCents: 50_000, acceptedTodayCents: 0 },
    acceptedDay: new Date().toISOString().slice(0, 10),
    ...{ minTipCents: 10, quickTipMaxCents: 500, defaultTipCents: 100 },
  },
  devices: [
    { keyId: 1, publicKey: 'P', validUntilLedger: 1_000_000, revoked: false },
  ],
  comparesTips: true,
  recentRequestIds: [] as string[],
}
const NUMBER = { userId: 'user-a', sessionId: 'session-1' }

vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => server.auth,
    useQuery: (fn: unknown, args: unknown) => {
      if (args === 'skip') return undefined
      const name = getFunctionName(fn as never)
      if (name === 'balance:tipRevision') {
        if (server.number instanceof Error) throw server.number
        return server.number
      }
      return name === 'balance:session'
        ? server.session
        : name === 'balance:acceptedRequests'
          ? acceptedOf(args as { requestIds: string[] })
          : name === 'balance:tipContext'
            ? CONTEXT
            : undefined
    },
    usePaginatedQuery: () => PAGE,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: Args) => {
        if (name === 'tabs:prepareTip') {
          server.calls.prepare.push(args)
          if (isBeforeWord(args.seenRevision))
            throw refusal('TAB_TIP_CROSSED', { tipRevision: at(server.now) })
          return (server.prepare ?? prepared)(args as never)
        }
        if (name === 'tabs:submitTip') {
          server.calls.submit.push(args)
          if (server.submit) return server.submit()
          return {
            ...{ status: 'ACCEPTED', receiptId: `r-${args.prepareId}` },
            ...{ receipt: { amount: '1' }, voucher: { writer: 'GWRITER' } },
            ...{ alreadyAccepted: false, revision: step() },
          }
        }
        if (name === 'tabs:releasePrepare') {
          server.calls.release.push(args)
          return server.release
        }
        if (name === 'savedTips:seen') {
          server.calls.seen.push(args)
          if (server.lost-- > 0) throw new Error('lost')
          if (args.requestId === server.untold) hears()
          return null
        }
        if (name === 'tabs:checkTipRequests')
          return [
            ...(args.requestIds as string[]),
            ...((args.prepareIds ?? []) as string[]).map(
              (id) => `prepare:${id}`
            ),
          ].map((requestId) => ({
            requestId,
            ...(server.states.get(requestId) ?? { state: 'open' }),
          }))
        throw new Error(`nobody answers ${name}`)
      }
    },
  })
)
const NONE: string[] = []
/** The same list for the same answer, as a query gives it. */
let accepted = NONE
const acceptedOf = ({ requestIds }: { requestIds: string[] }) => {
  const now = server.accepted.filter((id) => requestIds.includes(id))
  if (now.join() !== accepted.join()) accepted = now
  return accepted
}
const CONTEXT = { tippable: true, reason: null, ownArticle: false }
const PAGE = { results: [], status: 'Exhausted', loadMore: () => {} }

vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => {
      if (server.reads) await server.reads
      return { state: 'ready', keyId: 1, view: 'ready' }
    },
    retireAfterBind: async () => [],
    send: (entry: OutboxEntry, keyId: number, deps: object) =>
      sendBalanceTip(entry, keyId, {
        ...(deps as Parameters<typeof sendBalanceTip>[2]),
        sign: async ({ prepareId }) => {
          server.signed.push(prepareId)
          const receipt = { clientRef: prepareId, amount: '1' }
          const submit = { prepareId, receipt, signature: 'now' }
          return { kind: 'signed', submit } as never
        },
        commit: async () => {},
      }),
  }),
}))

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
const WHOLE: TipTarget = { kind: 'article', articleId: ARTICLE }
const LINE: TipTarget = {
  ...{ kind: 'passage', articleId: ARTICLE },
  passage: { text: 'Line B', startOffset: 40, endOffset: 46 },
}
const CHOICE = leftChoiceOf(WHOLE, 100)

let root: Root | null = null
let detach: (() => void) | null = null
const draw = () => act(async () => root!.render(h(PaymentsEngine)))
async function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await draw()
}
/** Both reads as one answer of the server brings them. */
async function says(over: {
  session?: object | null | undefined
  number?: object | string | null | undefined
}) {
  if ('session' in over)
    server.session = over.session && { ...SESSION, ...over.session }
  if ('number' in over)
    server.number =
      typeof over.number === 'string'
        ? { ...NUMBER, revision: over.number }
        : over.number
  await draw()
}
const until = (test: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {})
    test()
  })
const control = (id = 'whole') => paymentsStore.get().tips[id]!
const phase = (id?: string) => control(id).state.phase
const ends = (id: string | undefined, name: string) =>
  until(() => expect(phase(id)).toBe(name))
/** What the page knows for a press that goes down now. */
const known = () => tipNumber.at(A, performance.now())
/** A press on a button, as the bar makes it. */
async function press(
  id = 'whole',
  options: Partial<
    NonNullable<Parameters<ReturnType<typeof control>['tip']>[0]>
  > = {}
) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2))
    const steady = performance.now()
    void control(id).tip({
      ...pressNow({ steady, seenRevision: tipNumber.at(A, steady) }),
      ...options,
    })
  })
}
const entries = () => createOutbox().list('user-a')
/** An entry as another load, or this one before now, wrote it. */
const entry = (over: Partial<OutboxEntry>): OutboxEntry => ({
  ...{ requestId: 'was', userId: 'user-a', articleId: ARTICLE, passage: null },
  ...{ amountCents: 100, estimate: '1', createdAt: Date.now(), meta },
  ...{ pressedFor: A, load: pageLoad.mark() },
  press: {
    ...{ id: 'old', seen: null, waited: false, names: [] },
    ...{
      down: { steady: null, wall: Date.now() },
      madeAt: { steady: null, wall: Date.now() },
    },
  },
  ...over,
})

async function begin() {
  detach = paymentsStore.attachShell()
  tokenNames(A)
  paymentsStore.setAuth('signed-in')
  paymentsActions.register('whole', { target: WHOLE, meta })
  paymentsActions.register('line', { target: LINE, meta })
}
async function ready() {
  await begin()
  await mount()
  await until(() => expect(control()?.ready).toBe(true))
  await until(() => expect(control('line')?.ready).toBe(true))
}

beforeEach(() => {
  server.session = SESSION
  server.number = { ...NUMBER, revision: at(1) }
  server.auth = { isAuthenticated: true, isLoading: false }
  server.now = 1
  server.prepare = null
  server.submit = null
  server.accepted = []
  server.release = true
  server.states.clear()
  server.calls = { prepare: [], submit: [], release: [], seen: [] }
  server.signed = []
  server.reads = null
  server.untold = null
  server.lost = 0
  server.word = null
  saidSavedTips.clear()
})
afterEach(async () => {
  forgetEngineMemory()
  leftTips.clear()
  earlierEnds.keepOnly(null)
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
  vi.restoreAllMocks()
})

describe('the same place in an edited article', () => {
  const atWords = (text: string): TipTarget => ({
    kind: 'passage',
    articleId: ARTICLE,
    passage: { text, startOffset: 40, endOffset: 46 },
  })
  const show = async (text: string) => {
    const target = atWords(text)
    const id = 'read:' + targetKey(target)
    await act(async () => paymentsActions.register(id, { target, meta }))
    await until(() => expect(control(id)?.ready).toBe(true))
    return id
  }
  const hide = async (id: string) => {
    await act(async () => paymentsActions.unregister(id))
    await until(() => expect(control(id)).toBeUndefined())
  }

  it.each(['sign-out', 'another reader', 'no change'])(
    'keeps an unanswered tip after %s without putting its words back',
    async (change) => {
      const box = createOutbox()
      const submit = { prepareId: 'p-was', receipt: {}, signature: 'before' }
      box.put(
        entry({
          passage: { text: 'Line B', startOffset: 40, endOffset: 46 },
          load: 'earlier',
          submit: submit as never,
        }),
        true
      )
      if (change === 'sign-out') box.leaveAtSignOut()
      if (change === 'another reader') box.clearOthers('user-b')
      const removed = change !== 'no change'
      expect(entries()[0]?.passage?.text).toBe(removed ? '' : 'Line B')
      for (const key of ['was', 'prepare:p-was'])
        server.states.set(key, { state: 'unknown', why: 'not-yet' })
      await ready()
      const edited = await show('Line C')
      await ends('line', 'checking')
      expect(phase(edited)).toBe(removed ? 'checking' : 'idle')
      expect(phase('whole')).toBe('idle')
      const target = atWords('Line C')
      if (target.kind !== 'passage') throw new Error('expected a passage')
      for (const other of [
        { ...target, passage: { ...target.passage, startOffset: 39 } },
        { ...target, passage: { ...target.passage, endOffset: 47 } },
        {
          ...target,
          articleId: 'jh7777s11fpgcd26ntb8fzy45s8k1jkc' as Id<'articles'>,
        },
      ]) {
        const id = 'read:' + targetKey(other)
        await act(async () =>
          paymentsActions.register(id, { target: other, meta })
        )
        await until(() => expect(control(id)?.ready).toBe(true))
        expect(phase(id)).toBe('idle')
      }
      await act(async () => control('line').setAmount(200))
      expect(control('line').amount?.cents).toBe(200)
      expect(phase('line')).toBe('checking')
      await press('line')
      if (removed) await press(edited)
      expect(server.calls.prepare).toEqual([])
      expect(server.signed).toEqual([])
      expect(server.calls.submit).toEqual([])
      expect(entries()[0]?.passage?.text).toBe(removed ? '' : 'Line B')

      // The earlier receipt belongs in Balance. Neither line was tipped here.
      const receipt = {
        receiptId: 'r-was',
        articleId: ARTICLE,
        amountCents: 100,
        passage: { startOffset: 40, endOffset: 46 },
        writerName: 'A writer',
        amount: '1',
      }
      server.states.set('was', { state: 'accepted', receipt })
      await says({ session: { recentRequestIds: ['was'] } })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await ends('line', 'idle')
      expect(phase(edited)).toBe('idle')
      expect(entries()).toEqual([])
      expect(server.calls.submit).toEqual([])
    }
  )

  // A result stays on this page across an engine remount. The same
  // words also have a different tip, from another load, still unanswered.
  it.each([
    ['sent', 'reset'],
    ['failed', 'change amount'],
    ['failed', 'retry'],
    ['failed', 'queued retry'],
    ['found', 'retry'],
    ['unconfirmed', 'tip again'],
    ['unconfirmed', 'tip again and press together'],
  ] as const)(
    'keeps checking beside a retained %s result on %s',
    async (outcome, action) => {
      await begin()
      // A press waiting for the engine can predate a second tab's entry.
      // If that entry were visible already the shell would reject the tap.
      if (action === 'queued retry') {
        await shellController('line').tip()
        expect(paymentsStore.get().queuedTaps.line).toBeDefined()
      }
      const box = createOutbox()
      const submit = { prepareId: 'p-was', receipt: {}, signature: 'before' }
      box.put(
        entry({
          passage: { text: 'Line A', startOffset: 40, endOffset: 46 },
          load: 'earlier',
          submit: submit as never,
        }),
        true
      )
      box.leaveAtSignOut()
      for (const key of ['was', 'prepare:p-was'])
        server.states.set(key, { state: 'unknown', why: 'not-yet' })
      const result =
        outcome === 'found'
          ? {
              phase: outcome,
              receipt: {
                writerName: 'A writer',
                amount: tipAmount(100),
                targetLabel: null,
              },
            }
          : {
              phase: outcome,
              amount: tipAmount(100),
              requestId: 'other',
              ...(outcome === 'failed' ? { code: NOT_SENT } : {}),
            }
      engineMemoryForTest().tips = {
        pair: A,
        all: { line: { phase: result, chosen: null } },
      }
      await mount()
      await until(() => expect(control('line')?.ready).toBe(true))
      if (action === 'queued retry') {
        await until(() =>
          expect(paymentsStore.get().missedTaps.line).toBe('earlier')
        )
      } else {
        expect(control('line').state).toEqual(result)
        await act(async () => {
          const button = control('line')
          switch (action) {
            case 'reset':
              button.reset()
              break
            case 'change amount':
              button.setAmount(200)
              break
            case 'retry':
              await button.tip()
              break
            case 'tip again':
              await button.tipAgain!()
              break
            case 'tip again and press together':
              void button.tipAgain!()
              await button.tip()
              break
          }
        })
      }
      await until(() =>
        expect(control('line').state).toMatchObject({
          phase: 'checking',
          earlier: true,
          requestId: 'was',
        })
      )
      expect(paymentsStore.get().queuedTaps.line).toBeUndefined()
      if (action === 'change amount')
        expect(control('line').amount?.cents).toBe(200)
      await press('line')
      expect(server.calls.prepare).toEqual([])
      expect(server.signed).toEqual([])
      expect(server.calls.submit).toEqual([])
      expect(entries().map((e) => e.requestId)).toEqual(['was'])

      // Only an answer for the outstanding tip frees this button.
      for (const key of ['was', 'prepare:p-was'])
        server.states.set(key, { state: 'closed' })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await ends('line', 'idle')
      expect(server.calls.prepare).toEqual([])
      await press('line')
      await ends('line', 'sent')
      expect(server.calls.prepare).toHaveLength(1)
      expect(server.calls.submit).toHaveLength(1)
    }
  )

  // The server has said yes but its subscription has not caught up.
  // Sending a second tip must not send the first one's voucher again.
  const twoPressesOnly = () => {
    const preparedIds = server.calls.prepare.map(
      ({ requestId }) => 'p-' + requestId
    )
    expect(new Set(preparedIds).size).toBe(2)
    expect(server.signed).toEqual(preparedIds)
    const submitted = server.calls.submit.map(({ prepareId }) =>
      preparedIds.indexOf(String(prepareId))
    )
    expect(submitted, 'which prepared tips were submitted').toEqual([0, 1])
  }

  it('keeps the answer for an article tip while the balance read is late', async () => {
    await ready()
    await press()
    await ends('whole', 'sent')
    expect(server.calls.submit).toHaveLength(1)
    await act(async () => control().reset())
    await ends('whole', 'idle')
    await press()
    await ends('whole', 'sent')
    twoPressesOnly()
  })

  // The bar keeps its answer. A second control on this very page sends
  // for the same words. Until it hears back, neither may send a third.
  it.each(['sent', 'unconfirmed', 'found'] as const)(
    'holds for another control on this page after %s',
    async (phase) => {
      await begin()
      const earlier =
        phase === 'found'
          ? {
              phase,
              receipt: {
                writerName: 'A writer',
                amount: tipAmount(100),
                targetLabel: null,
              },
            }
          : { phase, requestId: 'other', amount: tipAmount(100) }
      engineMemoryForTest().tips = {
        pair: A,
        all: { line: { phase: earlier, chosen: null } },
      }
      await mount()
      await until(() => expect(control('line')?.ready).toBe(true))
      const beside = await show('Line B')
      const edited = await show('Line C')
      let answer = (_: object) => {}
      server.prepare = () =>
        new Promise<object>((resolve) => (answer = resolve))
      await press(beside)
      await until(() => expect(server.calls.prepare).toHaveLength(1))
      const first = server.calls.prepare[0] as Args
      try {
        expect(control('line').state).toEqual(earlier)
        const button = control('line')
        await act(async () => {
          if (phase === 'sent') button.reset()
          else if (phase === 'unconfirmed') {
            void button.tipAgain!()
            await button.tip()
          } else await button.tip()
        })
        expect(control('line').state).toEqual({
          phase: 'checking',
          requestId: first.requestId,
          amount: tipAmount(100),
        })
        expect(control(edited).state.phase).toBe('idle')
        await press('line')
        expect(entries().map((e) => e.requestId)).toEqual([first.requestId])
        expect(server.signed).toEqual([])
      } finally {
        server.prepare = null
        answer(prepared(first))
        await ends(beside, 'sent')
      }
      await ends('line', 'sent')
      expect(control('line').state).toMatchObject({
        requestId: first.requestId,
      })
      expect(server.calls.prepare).toHaveLength(1)
      expect(server.calls.submit).toHaveLength(1)
      await act(async () => control('line').reset())
      await ends('line', 'idle')
      await press('line')
      await ends('line', 'sent')
      expect(server.calls.prepare).toHaveLength(2)
      twoPressesOnly()
    }
  )

  it('keeps a second earlier tip on hold when the exact one ends', async () => {
    const box = createOutbox()
    const passage = { text: 'Line B', startOffset: 40, endOffset: 46 }
    for (const requestId of ['removed', 'exact']) {
      const prepareId = 'p-' + requestId
      const submit = { prepareId, receipt: {}, signature: 'before' }
      const old = entry({
        requestId,
        passage,
        load: 'load-' + requestId,
        submit: submit as never,
      })
      box.put(
        { ...old, press: { ...old.press!, id: 'press-' + requestId } },
        true
      )
      if (requestId === 'removed') box.leaveAtSignOut()
      for (const key of [requestId, 'prepare:' + prepareId])
        server.states.set(key, { state: 'unknown', why: 'not-yet' })
    }
    await ready()
    const changed = await show('Line C')
    const checks = (id: string, requestId: string) =>
      expect(control(id).state).toMatchObject({
        phase: 'checking',
        earlier: true,
        requestId,
      })
    await until(() => checks('line', 'exact'))
    checks(changed, 'removed')
    const count = async (requestId: string, recentRequestIds: string[]) => {
      const receipt = {
        receiptId: 'r-' + requestId,
        articleId: ARTICLE,
        amountCents: 100,
        passage: { startOffset: 40, endOffset: 46 },
        writerName: 'A writer',
        amount: '1',
      }
      server.states.set(requestId, { state: 'accepted', receipt })
      await says({ session: { recentRequestIds } })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }
    await count('exact', ['exact'])
    await until(() => checks('line', 'removed'))
    checks(changed, 'removed')
    await press('line')
    await press(changed)
    expect(server.calls.prepare).toEqual([])
    await count('removed', ['exact', 'removed'])
    await ends('line', 'idle')
    await ends(changed, 'idle')
    expect(server.signed).toEqual([])
    expect(server.calls.submit).toEqual([])
    expect(entries()).toEqual([])
  })

  /** Another tab's signed tip for the whole article, with no answer yet. */
  const elsewhere = () => {
    const old = entry({
      requestId: 'other',
      load: 'other-tab',
      submit: {
        ...{ prepareId: 'p-other', receipt: {}, signature: 'other' },
      } as never,
    })
    for (const key of ['other', 'prepare:p-other'])
      server.states.set(key, { state: 'unknown', why: 'not-yet' })
    return { ...old, press: { ...old.press!, id: 'other-press' } }
  }
  const heard = () =>
    act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: OUTBOX_KEY }))
    })
  const asksAgain = () =>
    act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

  // Two tabs pressed for the same words. This page has the answer for its own
  // tip, and the balance read does not list it yet. The other tab's has none.
  it.each(['before', 'after'])(
    'holds for the open tip of another tab that stands %s its own sent one',
    async (place) => {
      await ready()
      await press()
      await ends('whole', 'sent')
      const own = entries()[0]!
      const box = createOutbox()
      expect(box.put(elsewhere(), true)).toBe(true)
      if (place === 'before') expect(box.put(own, true)).toBe(true)
      await heard()
      expect(entries().map((e) => e.requestId)).toEqual(
        place === 'before' ? ['other', own.requestId] : [own.requestId, 'other']
      )
      expect(phase()).toBe('sent')
      await act(async () => control().reset())
      await until(() =>
        expect(control().state).toMatchObject({
          phase: 'checking',
          earlier: true,
          requestId: 'other',
        })
      )
      await press()
      expect(server.calls.prepare).toHaveLength(1)
      expect(server.calls.submit).toHaveLength(1)

      // Only the other tip's own answer frees the button.
      for (const key of ['other', 'prepare:p-other'])
        server.states.set(key, { state: 'closed' })
      await asksAgain()
      // The button then says again how this page's own tip ended, and offers
      // the next one once that is put away.
      await until(() =>
        expect(control().state).toMatchObject({
          phase: 'sent',
          requestId: own.requestId,
        })
      )
      expect(server.calls.prepare).toHaveLength(1)
      await act(async () => control().reset())
      await ends('whole', 'idle')
      // The closed one never left: the next press goes on under its id, and
      // the server opens that id again.
      server.states.clear()
      await press()
      await ends('whole', 'sent')
      expect(server.calls.prepare[1]).toMatchObject({ requestId: 'other' })
      twoPressesOnly()
    }
  )

  // A sign-out took the words off an earlier tip that has no answer. This
  // page's own tip for the words that stand there now has one.
  it.each(['before', 'after'])(
    'holds for an open tip without its words that stands %s the sent one of these words',
    async (place) => {
      const box = createOutbox()
      const old = entry({
        requestId: 'removed',
        load: 'earlier',
        amountCents: 300,
        passage: { text: 'Line B', startOffset: 40, endOffset: 46 },
        submit: {
          ...{ prepareId: 'p-removed', receipt: {}, signature: 'before' },
        } as never,
      })
      box.put({ ...old, press: { ...old.press!, id: 'removed-press' } }, true)
      box.leaveAtSignOut()
      const removed = entries()[0]!
      expect(removed.passage?.text).toBe('')
      expect(box.remove('removed')).toBe(true)
      for (const key of ['removed', 'prepare:p-removed'])
        server.states.set(key, { state: 'unknown', why: 'not-yet' })

      await ready()
      const target = atWords('Line B')
      if (target.kind !== 'passage') throw new Error('expected a passage')
      const moved: TipTarget = {
        ...target,
        passage: { ...target.passage, endOffset: 47 },
      }
      const beside = 'read:' + targetKey(moved)
      await act(async () =>
        paymentsActions.register(beside, { target: moved, meta })
      )
      await until(() => expect(control(beside)?.ready).toBe(true))
      await press('line')
      await ends('line', 'sent')
      const own = entries()[0]!
      expect(box.put(removed, true)).toBe(true)
      if (place === 'before') expect(box.put(own, true)).toBe(true)
      await heard()
      const words = () =>
        entries().map((e) => [e.requestId, e.passage?.text ?? null])
      const both = [
        ['removed', ''],
        [own.requestId, 'Line B'],
      ]
      expect(words()).toEqual(place === 'before' ? both : both.reverse())

      await act(async () => control('line').reset())
      await until(() =>
        expect(control('line').state).toMatchObject({
          phase: 'checking',
          earlier: true,
          requestId: 'removed',
        })
      )
      await press('line')
      expect(server.calls.prepare).toHaveLength(1)
      expect(server.calls.submit).toHaveLength(1)
      expect(phase(beside)).toBe('idle')
      expect(phase('whole')).toBe('idle')
      expect(words()).toContainEqual(['removed', ''])

      // Its receipt is its own. The button says again how the tip of its own
      // words ended, and nothing of the other one.
      const receipt: AcceptedFacts = {
        ...{ receiptId: 'r-removed', articleId: ARTICLE, amountCents: 300 },
        passage: { startOffset: 40, endOffset: 46 },
        ...{ writerName: 'A writer', articleTitle: null },
      }
      server.states.set('removed', { state: 'accepted', receipt })
      await says({ session: { recentRequestIds: ['removed'] } })
      await asksAgain()
      await until(() =>
        expect(control('line').state).toMatchObject({
          phase: 'sent',
          requestId: own.requestId,
          amount: tipAmount(100),
        })
      )
      expect(words()).toEqual([[own.requestId, 'Line B']])
      expect(server.calls.prepare).toHaveLength(1)
      await act(async () => control('line').reset())
      await ends('line', 'idle')
      await press('line')
      await ends('line', 'sent')
      twoPressesOnly()
    }
  )

  it('sends a tip once while the balance read does not list it for 40 s, and the server ends it by its id', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await ready()
      await press()
      await ends('whole', 'sent')
      const { requestId } = entries()[0]!
      const unknown = { state: 'unknown', why: 'not-yet' }
      for (const key of [requestId, 'prepare:p-' + requestId])
        server.states.set(key, unknown)
      for (let s = 0; s < 40; s++)
        await act(async () => vi.advanceTimersByTimeAsync(1000))
      expect(server.calls.submit).toHaveLength(1)
      expect(server.signed).toHaveLength(1)
      expect(entries().map((e) => e.requestId)).toEqual([requestId])

      const receipt: AcceptedFacts = {
        ...{ receiptId: 'r-own', articleId: ARTICLE, amountCents: 100 },
        ...{ passage: null, writerName: 'A writer', articleTitle: null },
      }
      server.states.set(requestId, { state: 'accepted', receipt })
      await asksAgain()
      await until(() => expect(entries()).toEqual([]))
      expect(phase()).toBe('sent')
      expect(server.calls.prepare).toHaveLength(1)
      expect(server.calls.submit).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['sent', 'failed'])(
    'does not attribute a %s tip to different words at identical offsets',
    async (outcome) => {
      await ready()
      await hide('line')
      const first = await show('Line B')
      if (outcome === 'failed') {
        server.prepare = () => Promise.reject(refusal('TAB_DAILY_LIMIT'))
      }
      await press(first)
      await ends(first, outcome)
      await hide(first)

      // The same article, letters and position bring back the same result.
      const again = await show('Line B')
      await ends(again, outcome)
      await hide(again)

      // The article now says something else at the very same offsets.
      const edited = await show('Line C')
      expect(phase(edited)).toBe('idle')
      expect(server.calls.submit).toHaveLength(outcome === 'sent' ? 1 : 0)
      expect(server.calls.prepare).toHaveLength(1)
    }
  )
})

describe('the number that a press carries', () => {
  it('is the one that its page knew as it went down, with an id that begins like it', async () => {
    await ready()
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare).toEqual([
      expect.objectContaining({
        ...{ requestId: expect.stringMatching(NEW_ID), seenRevision: at(1) },
        ...{ pressId: expect.any(String), leftPressId: [] },
      }),
    ])
    const [{ pressId } = {}] = server.calls.prepare
    expect(server.calls.submit).toMatchObject([{ pressId }])
    // Its own two steps are known before the read brings them.
    expect(known()).toBe(at(3))
  })

  it('is none beside a balance that is kept from before: that one may not list the tip yet', async () => {
    await ready()
    await says({ session: undefined, number: at(2) })
    expect(control().ready).toBe(true)
    expect(known()).toBeNull()
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare).toMatchObject([{ seenRevision: null }])
    await says({ session: {}, number: at(4) })
    expect(tipNumber.at(A, Infinity)).toBe(at(4))
  })

  it('is none while the number itself is one that is kept from before', async () => {
    await ready()
    await says({ session: {}, number: undefined })
    expect(known()).toBeNull()
    await says({ number: at(2) })
    expect(tipNumber.at(A, Infinity)).toBe(at(2))
  })

  it.each([
    ['has not come', undefined],
    ['failed', new Error('a server of an earlier release')],
    ['names nobody', null],
    ['is of another session', { ...NUMBER, sessionId: 'x', revision: at(2) }],
    ['is of another reader', { ...NUMBER, userId: 'x', revision: at(2) }],
  ])(
    'is none while the read of it %s: the press goes at once',
    async (_, number) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      server.number = number
      await ready()
      await press()
      await ends('whole', 'sent')
      const [asked] = server.calls.prepare
      expect(asked).toMatchObject({ seenRevision: null })
      expect(asked!.requestId).toBe(`none-${asked!.pressId}`)
    }
  )

  it('is taken in only after the tips that the same answer lists', async () => {
    await ready()
    server.prepare = () => Promise.reject(refusal('TAB_NOT_READY'))
    await press()
    await ends('whole', 'failed')
    const [{ requestId } = { requestId: '' }] = server.calls.prepare
    expect(tipOffers.ids(A)).toEqual([requestId])
    const offered: [string | null, string[]][] = []
    const took = tipNumber.took
    vi.spyOn(tipNumber, 'took').mockImplementation(
      (pair, revision, ...rest) => {
        offered.push([revision, tipOffers.ids(A)])
        took(pair, revision, ...rest)
      }
    )
    await says({
      session: { recentRequestIds: [requestId as string] },
      number: at(5),
    })
    expect(offered).toEqual([[at(5), []]])
  })
})

describe('a saved first tip that was sent, and that the server knows of nobody who was told', () => {
  const SAVED = 'saved-tip'
  const TOLD = { requestId: SAVED }
  /** A press that is stopped for it: nothing is signed, and its bar goes on.
   * Only a page that said how that tip ended says so again. */
  async function stopped(code: 'TAB_TIP_PENDING' | 'EARLIER_TIP_SENT') {
    const { prepare, release } = server.calls
    const [asked, closed] = [prepare.length, release.length]
    await press()
    await ends('whole', 'failed')
    expect(control().state).toMatchObject({ code })
    await until(() => expect(release).toHaveLength(closed + 1))
    expect(prepare).toHaveLength(asked + 1)
    expect(server.signed).toEqual([])
    expect(entries()).toEqual([])
    await act(async () => control().reset())
  }
  /** The number that the server gave with that word is on the page. */
  async function knowsOfWord() {
    readsNumber()
    await draw()
    expect(server.word).toBe(server.now)
    expect(known()).toBe(at(server.now))
  }
  /** The next press is one tip. */
  async function sends() {
    await press()
    await ends('whole', 'sent')
    expect(server.signed).toHaveLength(1)
    expect(server.calls.submit).toHaveLength(1)
  }

  it('a refused step updates the number without ever becoming a signature', async () => {
    server.untold = SAVED
    server.prepare = (args) => {
      const { revision, ...answer } = prepared(args)
      return { ...answer, stoppedRevision: revision }
    }
    await ready()
    await stopped('TAB_TIP_PENDING')
    expect(server.calls.seen).toEqual([])
    expect(known()).toBe(at(2))
    saidSavedTips.add(SAVED)
    await stopped('EARLIER_TIP_SENT')
    expect(server.calls.seen).toEqual([TOLD])
    expect(known()).toBe(at(3))
    await knowsOfWord()
    server.prepare = null
    await sends()
    expect(server.calls.prepare.map((p) => p.seenRevision)).toEqual([
      at(1),
      at(2),
      at(4),
    ])
  })

  it('a page that said so, and whose word was lost: one press is stopped and the server is told again, the next is a tip', async () => {
    server.untold = SAVED
    saidSavedTips.add(SAVED)
    await ready()
    await stopped('EARLIER_TIP_SENT')
    expect(server.calls.seen).toEqual([TOLD])
    await knowsOfWord()
    await sends()
    expect(server.calls.seen).toEqual([TOLD])
  })

  it('a press before the number of that word is here: refused once, and the next one is a tip', async () => {
    server.untold = SAVED
    saidSavedTips.add(SAVED)
    await ready()
    await stopped('EARLIER_TIP_SENT')
    expect(known()).toBe(at(2))
    await press()
    await ends('whole', 'failed')
    expect(control().state).toMatchObject({ code: 'NOT_SENT' })
    expect(server.signed).toEqual([])
    await act(async () => control().reset())
    await sends()
    expect(server.calls.prepare.map((p) => p.seenRevision)).toEqual([
      at(1),
      at(2),
      at(3),
    ])
  })

  it('that word is lost once more: once for each press that is stopped, by no clock', async () => {
    server.untold = SAVED
    server.lost = 1
    saidSavedTips.add(SAVED)
    await ready()
    await stopped('EARLIER_TIP_SENT')
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    expect(server.calls.seen).toEqual([TOLD])
    await stopped('EARLIER_TIP_SENT')
    expect(server.calls.seen).toEqual([TOLD, TOLD])
    await knowsOfWord()
    await sends()
  })

  it.each([
    ['nothing', []],
    ['the end of another tip', ['tip-of-an-earlier-reader']],
  ])(
    'a page that has said %s writes nothing: each press is stopped until it has',
    async (_, said) => {
      server.untold = SAVED
      for (const id of said) saidSavedTips.add(id)
      await ready()
      await stopped('TAB_TIP_PENDING')
      await stopped('TAB_TIP_PENDING')
      expect(server.calls.seen).toEqual([])
      expect(server.untold).toBe(SAVED)
      // It says it now, and the server hears so at once.
      saidSavedTips.add(SAVED)
      hears()
      await knowsOfWord()
      await sends()
      expect(server.calls.seen).toEqual([])
    }
  )

  it('another reader comes before the answer: nothing is written in their name', async () => {
    server.untold = SAVED
    saidSavedTips.add(SAVED)
    let answer = () => {}
    server.prepare = (args) =>
      new Promise((resolve) => {
        answer = () => resolve(prepared(args))
      })
    await ready()
    await press()
    await until(() => expect(server.calls.prepare).toHaveLength(1))
    tokenNames(B)
    await act(async () => {
      paymentsStore.readSession()
      answer()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(server.calls.seen).toEqual([])
    expect(server.signed).toEqual([])
    expect(server.calls.submit).toEqual([])
  })

  it('two pages are open: only the one that said so tells the server, and then a press is a tip on both', async () => {
    server.untold = SAVED
    /** The other page of this browser: a memory of its own. */
    const other = async (said: string[]) => {
      await act(async () => root?.unmount())
      forgetEngineMemory()
      saidSavedTips.clear()
      for (const id of said) saidSavedTips.add(id)
      readsNumber()
      await mount()
      await until(() => expect(control()?.ready).toBe(true))
    }
    await ready()
    await stopped('TAB_TIP_PENDING')
    expect(server.calls.seen).toEqual([])
    await other([SAVED])
    await stopped('EARLIER_TIP_SENT')
    expect(server.calls.seen).toEqual([TOLD])
    await other([])
    await sends()
    expect(server.calls.seen).toEqual([TOLD])
  })

  it('a server that names none, or another choice: a press is a tip, and nothing is written', async () => {
    server.untold = SAVED
    saidSavedTips.add(SAVED)
    server.prepare = (args) =>
      prepared(args, { otherOpen: [SAVED], sameSavedTip: undefined })
    await ready()
    await sends()
    expect(server.calls.seen).toEqual([])
  })
})

describe('a tip that a button offers again', () => {
  /** A press that ends with no tip. */
  async function notSent(id = 'whole') {
    server.prepare = () => Promise.reject(refusal('TAB_NOT_READY'))
    await press(id)
    await ends(id, 'failed')
    server.prepare = null
    return server.calls.prepare.at(-1) as Args & { pressId: string }
  }

  it('goes on under its id and names at the next press, and at another amount it does not', async () => {
    await ready()
    const one = await notSent()
    await act(async () => control().setAmount(200))
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare[1]).toMatchObject({
      ...{ amountCents: 200, leftPressId: [] },
    })
    expect(server.calls.prepare[1]!.requestId).not.toBe(one.requestId)
    await act(async () => control().reset())
    await act(async () => control().setAmount(100))
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare[2]).toMatchObject({
      ...{ requestId: one.requestId, leftPressId: [one.pressId] },
      firstPressId: one.pressId,
    })
  })

  it('is said as sent on its button once the server lists it, and takes no press', async () => {
    await ready()
    const one = await notSent()
    await says({
      session: { recentRequestIds: [one.requestId] },
      number: at(3),
    })
    expect(control().state).toMatchObject({
      ...{ phase: 'sent', requestId: one.requestId, amount: { cents: 100 } },
    })
    await press()
    await act(async () => {})
    expect(server.calls.prepare).toHaveLength(1)
    expect(phase('line')).toBe('idle')
    // The next one there is a tip of its own.
    await act(async () => control().reset())
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare[1]).toMatchObject({
      ...{ seenRevision: at(3), leftPressId: [] },
    })
    expect(server.calls.prepare[1]!.requestId).not.toBe(one.requestId)
  })

  it('stays on offer while its button shows another amount: that one says nothing of it', async () => {
    await ready()
    const one = await notSent()
    await act(async () => control().setAmount(200))
    await says({
      session: { recentRequestIds: [one.requestId] },
      number: at(3),
    })
    expect(phase()).toBe('idle')
    // The press there goes under the same id, and the server knows it.
    await act(async () => control().setAmount(100))
    server.prepare = () => ({
      ...{ accepted: true, requestId: one.requestId, revision: null },
      receipt: { receiptId: 'r-1' },
    })
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare[1]).toMatchObject({ requestId: one.requestId })
    expect(server.signed).toEqual([])
  })

  it('is asked about by its own id: the list of the newest tips may not hold it', async () => {
    await ready()
    const one = await notSent()
    server.accepted = [one.requestId]
    await says({ number: at(3) })
    expect(control().state).toMatchObject({
      ...{ phase: 'sent', requestId: one.requestId },
    })
    expect(tipOffers.ids(A)).toEqual([])
  })

  it.each(['its entry', 'only the record of its ids'])(
    'is also one whose answer was lost, once the server says that it is closed: %s is still here',
    async (what) => {
      await ready()
      server.submit = () => Promise.reject(new Error('no answer'))
      await press()
      await until(() => expect(server.calls.submit).not.toEqual([]))
      const { requestId, pressId } = server.calls.prepare[0]!
      for (const id of [requestId, `prepare:p-${requestId}`])
        server.states.set(id as string, { state: 'closed' })
      if (what !== 'its entry')
        await act(async () => createOutbox().remove(requestId as string))
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await vi.waitFor(
        async () => {
          await act(async () => {})
          expect(phase()).toBe('failed')
        },
        { timeout: 4_000 }
      )
      server.submit = null
      // Its row has ended, so the server wants another id for it.
      server.prepare = (args: Args) =>
        args.requestId === requestId
          ? Promise.reject(refusal('TAB_PREPARE_EXPIRED'))
          : prepared(args)
      await press()
      // Behind the first one's job, which waits a second before it asks again.
      await vi.waitFor(() => ends('whole', 'sent'), { timeout: 2_500 })
      const names = { leftPressId: [pressId], firstPressId: pressId }
      expect(server.calls.prepare.slice(1)).toMatchObject([
        { requestId, ...names },
        { replacesRequestId: requestId, ...names },
      ])
    }
  )

  /** A press whose submit has no answer. The page asks once `states` are set. */
  async function unheard(states: (id: string) => Record<string, object>) {
    await ready()
    server.submit = () => Promise.reject(new Error('no answer'))
    await press()
    await until(() => expect(server.calls.submit).not.toEqual([]))
    const one = server.calls.prepare[0] as Args & { pressId: string }
    for (const [id, said] of Object.entries(states(one.requestId)))
      server.states.set(id, said)
    return one
  }
  const asksNow = () =>
    act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  const later = (test: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {})
        test()
      },
      { timeout: 4_000 }
    )
  const NOT_HERE = { state: 'unknown', why: 'not-here' }
  const NOT_YET = { state: 'unknown', why: 'not-yet' }
  const receipt = {
    ...{ receiptId: 'r-1', articleId: ARTICLE, amountCents: 100 },
    ...{ passage: null, writerName: 'A writer', amount: '1' },
  }

  it('may be one that nobody can tell the end of: nothing more goes out for it, and the next press is one tip that names it', async () => {
    const { requestId, pressId } = await unheard((id) => ({
      [id]: NOT_YET,
      [`prepare:p-${id}`]: NOT_YET,
    }))
    // Tips are held back: nothing is said yet.
    await asksNow()
    expect(['sending', 'checking']).toContain(phase())
    expect(entries()).toHaveLength(1)
    for (const id of [requestId, `prepare:p-${requestId}`])
      server.states.set(id, NOT_HERE)
    await asksNow()
    await later(() =>
      expect(control().state).toMatchObject({
        ...{ phase: 'failed', code: 'OUTCOME_LOST' },
      })
    )
    expect(entries()).toEqual([])
    expect(leftTips.has(A, requestId)).toBe(true)
    const sent = server.calls.submit.length
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    expect(server.calls.submit).toHaveLength(sent)
    expect(server.calls.prepare).toHaveLength(1)
    server.submit = null
    // Its number is from before: the server wants another id.
    server.prepare = (args: Args) =>
      args.requestId === requestId
        ? Promise.reject(refusal('TAB_OLD_ID', { tipRevision: at(7) }))
        : prepared(args)
    await press()
    await vi.waitFor(() => ends('whole', 'sent'), { timeout: 2_500 })
    const names = { leftPressId: [pressId], firstPressId: pressId }
    expect(server.calls.prepare.slice(1)).toMatchObject([
      { requestId, ...names },
      { replacesRequestId: requestId, ...names },
    ])
    expect(server.calls.submit).toHaveLength(sent + 1)
  })

  it.each([
    ['accepted: this tip was sent', 'sent'],
    ['closed: it was not', 'failed'],
    ['open: nothing is said', 'checking'],
  ])(
    'may be one whose prepare was made again under other ids, and the last of them is %s',
    async (_, wanted) => {
      const by = (replacedByRequestId: string) => ({
        ...{ state: 'closed', replacedByRequestId },
      })
      await unheard((id) => ({
        [id]: by('next'),
        [`prepare:p-${id}`]: by('next'),
        next: by('last'),
        last:
          wanted === 'sent'
            ? { state: 'accepted', receipt }
            : { state: wanted === 'failed' ? 'closed' : 'open' },
      }))
      await asksNow()
      if (wanted === 'checking') {
        await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
        expect(['sending', 'checking']).toContain(phase())
        expect(entries()).toHaveLength(1)
        return
      }
      await later(() => expect(phase()).toBe(wanted))
      expect(entries()).toEqual([])
      if (wanted === 'failed')
        expect(control().state).toMatchObject({ code: 'EXPIRED_CONFIRMED' })
    }
  )

  it('is asked about on a page that has only the record of its ids, also under the id that took its place', async () => {
    const { requestId } = await unheard((id) => ({
      [id]: { state: 'closed', replacedByRequestId: 'next' },
      [`prepare:p-${id}`]: { state: 'closed' },
      next: NOT_HERE,
    }))
    await act(async () => createOutbox().remove(requestId))
    await asksNow()
    await later(() =>
      expect(control().state).toMatchObject({
        ...{ phase: 'failed', code: 'OUTCOME_LOST' },
      })
    )
  })

  it.each(['its entry', 'only the record of its ids'])(
    'was made after the data was put back: nothing under its id is no reason to say that nobody can tell (%s is still here)',
    async (what) => {
      server.number = null
      const { requestId, pressId } = await unheard((id) => ({
        [id]: { ...NOT_HERE, restoredAgoMs: 60_000 },
        [`prepare:p-${id}`]: { state: 'none', checkedAt: Date.now() },
      }))
      expect(requestId).toBe(`none-${pressId}`)
      if (what !== 'its entry')
        await act(async () => createOutbox().remove(requestId))
      await asksNow()
      await act(() => new Promise((resolve) => setTimeout(resolve, 1_300)))
      expect(['sending', 'checking']).toContain(phase())
    }
  )

  it('was sent when the server accepted it under the id that it went on with', async () => {
    await ready()
    const one = await notSent()
    // The first press's row had ended: the second one goes under a new id.
    server.prepare = (args: Args) =>
      args.requestId === one.requestId
        ? Promise.reject(refusal('TAB_PREPARE_EXPIRED'))
        : prepared(args)
    server.submit = () => Promise.reject(new Error('no answer'))
    await press()
    await until(() => expect(server.calls.submit).not.toEqual([]))
    const two = server.calls.prepare.at(-1)!
    expect(two).toMatchObject({ replacesRequestId: one.requestId })
    for (const id of [two.requestId, `prepare:p-${two.requestId}`])
      server.states.set(id as string, { state: 'closed' })
    server.states.set(one.requestId, { state: 'accepted', receipt })
    await asksNow()
    await later(() => expect(phase()).toBe('sent'))
    expect(entries()).toEqual([])
    expect(tipOffers.ids(A)).toEqual([])
  })

  it('outlives a second look at the session, and ends with a sign-out', async () => {
    await ready()
    const one = await notSent()
    server.auth = { isAuthenticated: false, isLoading: true }
    await act(async () => paymentsStore.setAuth('loading'))
    await draw()
    expect(tipNumber.at(A, Infinity)).toBeNull()
    expect(tipOffers.ids(A)).toEqual([one.requestId])
    server.auth = { isAuthenticated: false, isLoading: false }
    await act(async () => paymentsStore.setAuth('signed-out'))
    await draw()
    expect(tipOffers.ids(A)).toEqual([])
    expect(tipNumber.text(A)).toBeNull()
  })
})

describe('a tip that was accepted before', () => {
  it('is said as sent: nothing is signed or sent, and nothing stays of it', async () => {
    await ready()
    server.prepare = () => ({
      ...{ accepted: true, requestId: 'elsewhere', revision: step() },
      receipt: { receiptId: 'r-1', articleId: ARTICLE, amountCents: 100 },
    })
    await press()
    await ends('whole', 'sent')
    expect(server.signed).toEqual([])
    expect(server.calls).toMatchObject({ submit: [], release: [] })
    expect(entries()).toEqual([])
    expect(known()).toBe(at(2))
  })
})

describe('a server that compares no tips', () => {
  it('is asked for none: the press ends at once, and the next one is a tip once the server does', async () => {
    server.session = { ...SESSION, comparesTips: undefined }
    await ready()
    await press()
    await ends('whole', 'failed')
    expect(control().state).toMatchObject({ code: NOT_SENT })
    expect(server.calls).toEqual({
      prepare: [],
      submit: [],
      release: [],
      seen: [],
    })
    await says({ session: {} })
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare).toHaveLength(1)
  })

  it('is not one that names nobody for a moment', async () => {
    await ready()
    await says({ session: null })
    expect(engineMemoryForTest().live.comparesTips).toBe(true)
  })
})

describe('a press that waited', () => {
  /** The prepares whose voucher went to the server. */
  const sent = () => [
    ...new Set(server.calls.submit.map(({ prepareId }) => prepareId)),
  ]
  /** Another tip that can still be accepted. */
  const beside = (args: Args) => prepared(args, { otherOpen: ['another'] })

  it('behind a tip of this page is none beside another open one; with nothing before it, it is', async () => {
    await ready()
    let answer = (_: object) => {}
    server.prepare = () => new Promise<object>((resolve) => (answer = resolve))
    await press()
    await until(() => expect(server.calls.prepare).toHaveLength(1))
    // Pressed while the first one is on its way.
    await press('line')
    server.prepare = beside
    answer(prepared(server.calls.prepare[0] as Args))
    await ends('whole', 'sent')
    await ends('line', 'failed')
    expect(sent()).toHaveLength(1)
    expect(server.calls.release).toMatchObject([
      { requestId: server.calls.prepare[1]!.requestId },
    ])
    // The same press once more: this one waits for nothing.
    await press('line')
    await ends('line', 'sent')
    // The balance lists neither tip yet, so each is asked about again.
    expect(sent()).toHaveLength(2)
    expect(server.signed).toEqual(sent())
  })

  it('behind a tip that still waits for the lock of this load is none beside another open one', async () => {
    const { page, late } = createLateLocks()
    browserGives(page)
    await ready()
    late.ms = 200
    server.prepare = beside
    await press()
    expect(server.calls.prepare).toEqual([])
    await press('line')
    await ends('line', 'failed')
    await ends('whole', 'sent')
    expect(sent()).toHaveLength(1)
  })

  it('for its own reasons is none beside another open one, also when its page knew the number', async () => {
    await ready()
    server.prepare = beside
    await press('whole', { waited: true })
    await ends('whole', 'failed')
    expect(server.calls.submit).toEqual([])
    await press('line')
    await ends('line', 'sent')
  })

  it('for this code goes under an id of the number, in its own name, and knew none', async () => {
    await begin()
    await shellController('whole').tip()
    const tap = paymentsStore.get().queuedTaps.whole!
    await mount()
    await ends('whole', 'sent')
    expect(server.calls.prepare).toMatchObject([
      {
        ...{ requestId: expect.stringMatching(NEW_ID), pressId: tap.requestId },
        ...{ seenRevision: null, leftPressId: [] },
      },
    ])
    expect(server.calls.submit).toHaveLength(1)
  })

  it.each([
    ['5 s before', 5_000, 'failed', 0],
    ['12 s before', 12_000, 'sent', 1],
  ] as const)(
    'for this code, 10 s ago by the page’s clock alone (the wall clock was set back): another tab’s tip %s the answer',
    async (_, otherChangeAgoMs, phase, tips) => {
      await begin()
      const steady = performance.now() - 10_000
      await shellController('whole').tip(pressNow({ steady }))
      server.prepare = (args: Args) =>
        prepared(args as never, { otherChangeAgoMs })
      await mount()
      await ends('whole', phase)
      expect(sent()).toHaveLength(tips)
    }
  )

  it.each([
    [5_000, 'failed', 0],
    [12_000, 'sent', 1],
  ] as const)(
    'on its way here, 10 s ago by the page’s clock alone: another tab’s tip %i ms before the answer, %s',
    async (otherChangeAgoMs, phase, tips) => {
      await ready()
      server.prepare = (args: Args) =>
        prepared(args as never, { otherChangeAgoMs })
      const steady = performance.now() - 10_000
      await press('whole', { steady, seenRevision: null })
      await ends('whole', phase)
      expect(sent()).toHaveLength(tips)
    }
  )

  it('for this code is no tip beside another open one', async () => {
    await begin()
    server.prepare = beside
    await shellController('whole').tip()
    await mount()
    await ends('whole', 'failed')
    expect(server.calls.submit).toEqual([])
  })
})

describe('"Send" on a tip that waits for its reader', () => {
  it('is a press of its own that goes on with it: what was signed before is not sent', async () => {
    await begin()
    const submit = { prepareId: 'p-was', receipt: {}, signature: 'before' }
    createOutbox().put(entry({ waiting: true, submit: submit as never }), true)
    await mount()
    await until(() => expect(control('line')?.ready).toBe(true))
    await until(() => expect(known()).toBe(at(1)))
    expect(server.calls.prepare).toEqual([])
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2))
      paymentsActions.sendWaiting('was')
    })
    await until(() => expect(server.calls.submit).toHaveLength(1))
    const [asked] = server.calls.prepare
    expect(asked).toMatchObject({
      ...{ requestId: 'was', seenRevision: at(1) },
      ...{ leftPressId: ['old'], firstPressId: 'old' },
    })
    expect(asked!.pressId).not.toBe('old')
    expect(server.calls.submit).toMatchObject([
      { pressId: asked!.pressId, signature: 'now' },
    ])
  })

  it('sends a tip of 50 cents with its own amount, once, also while only larger ones are on offer', async () => {
    await begin()
    createOutbox().put(entry({ waiting: true, amountCents: 50 }), true)
    await mount()
    await until(() => expect(control('line')?.ready).toBe(true))
    await until(() => expect(known()).toBe(at(1)))
    const onOffer = control('line').amounts.map(({ cents }) => cents)
    expect(onOffer).toEqual([100, 200, 300, 500])
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2))
      paymentsActions.sendWaiting('was')
    })
    await until(() => expect(server.calls.submit).toHaveLength(1))
    expect(server.calls.prepare).toHaveLength(1)
    const [asked] = server.calls.prepare
    expect(asked).toMatchObject({ requestId: 'was', amountCents: 50 })
  })
})

describe('a first tip', () => {
  const first = (over: object = {}) => ({
    ...{ requestId: 'gift', ...CHOICE, highlight: null },
    madeAt: { steady: performance.now(), wall: Date.now() },
    ...over,
  })
  const named = { id: 'gift-press', names: [], first: undefined }

  it('takes the prepare that its gift ask brought for the same press', async () => {
    await ready()
    const own = prepared({ requestId: 'gift' }) as unknown as FirstPrepared
    await press('whole', {
      ...{ seenRevision: null, waited: true },
      first: first({ press: named, prepared: own }),
    })
    await ends('whole', 'sent')
    expect(server.calls.prepare).toEqual([])
    expect(server.calls.submit).toMatchObject([
      { prepareId: 'p-gift', pressId: 'gift-press' },
    ])
  })

  it('asks for its own where the ask named no press, or its answer nothing of the other tips', async () => {
    await ready()
    const { revision: _, ...bare } = prepared({ requestId: 'gift' })
    await press('whole', {
      ...{ seenRevision: null, waited: true },
      first: first({ prepared: bare as unknown as FirstPrepared }),
    })
    await ends('whole', 'sent')
    expect(server.calls.prepare).toMatchObject([
      { requestId: 'gift', seenRevision: null, leftPressId: [] },
    ])
  })
})

describe('a tip of another load of the page', () => {
  it.each(['whole', 'line'])(
    'holds %s when another tab tries the same id after a refusal here',
    async (id) => {
      const passage =
        id === 'whole'
          ? null
          : {
              text: 'Line B',
              startOffset: 40,
              endOffset: 46,
            }
      const box = createOutbox()
      const old = entry({ load: 'before', passage })
      server.states.set('was', { state: 'none', checkedAt: Date.now() })
      box.put(old, true)
      await ready()
      await until(() => expect(entries()).toEqual([]))
      await until(() => expect(phase(id)).toBe('idle'))
      expect(earlierEnds.forBar(A, ARTICLE, {})?.outcome).toBe('not-sent')
      expect(leftTips.has(A, 'was')).toBe(true)

      // A different tab presses the same choice. Even a stopped clock
      // must not make the old refusal an answer to this new press.
      const submit = { prepareId: 'p-new', receipt: {}, signature: 'other' }
      for (const key of ['was', 'prepare:p-new'])
        server.states.set(key, { state: 'unknown', why: 'not-yet' })
      await act(async () => {
        const again = {
          ...old,
          load: 'after',
          submit: submit as never,
          press: { ...old.press!, id: 'next' },
        }
        expect(box.put(again, true)).toBe(true)
        window.dispatchEvent(new StorageEvent('storage', { key: OUTBOX_KEY }))
      })
      expect(entries()).toMatchObject([{ requestId: 'was', load: 'after' }])
      await ends(id, 'checking')
      expect(phase(id === 'whole' ? 'line' : 'whole')).toBe('idle')
      expect(paymentsStore.get().pending[ARTICLE]).toContainEqual(['was'])
      await press(id)
      expect(phase(id)).toBe('checking')
      expect(server.calls.prepare).toEqual([])
      expect(server.signed).toEqual([])
      expect(server.calls.submit).toEqual([])

      const receipt: AcceptedFacts = {
        receiptId: 'r-new',
        articleId: ARTICLE,
        amountCents: 100,
        passage: passage ? { startOffset: 40, endOffset: 46 } : null,
        writerName: 'A writer',
        articleTitle: null,
      }
      server.states.set('was', { state: 'accepted', receipt })
      await says({ session: { recentRequestIds: ['was'] } })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await ends(id, 'idle')
      expect(entries()).toEqual([])
      expect(server.calls.prepare).toEqual([])
      expect(server.signed).toEqual([])
      expect(server.calls.submit).toEqual([])
    }
  )

  it('holds for another tab that tries an id refused here, also as another wallet is linked, and does not blame the wallet alone', async () => {
    const box = createOutbox()
    const old = entry({ load: 'before' })
    server.states.set('was', { state: 'none', checkedAt: Date.now() })
    box.put(old, true)
    await ready()
    await until(() => expect(entries()).toEqual([]))
    await ends('whole', 'idle')

    for (const key of ['was', 'prepare:p-new'])
      server.states.set(key, { state: 'unknown', why: 'not-yet' })
    await act(async () => {
      const again = {
        ...old,
        load: 'after',
        submit: {
          ...{ prepareId: 'p-new', receipt: {}, signature: 'other' },
        } as never,
        press: { ...old.press!, id: 'next' },
      }
      expect(box.put(again, true)).toBe(true)
      window.dispatchEvent(new StorageEvent('storage', { key: OUTBOX_KEY }))
    })
    await ends('whole', 'checking')
    await passes(2)
    const down = Date.now()
    const stood = window.localStorage.getItem(OUTBOX_KEY)!
    await passes(2)
    await says({ session: OTHER_WALLET })
    await settles()
    expect(phase()).toBe('checking')
    await press()
    expect(server.calls.prepare).toEqual([])
    expect(server.calls.submit).toEqual([])
    // A finger that was down meanwhile: an earlier tip is still open.
    expect(walletChangeOnly('user-a', down, stood, stood)).toBe(false)
    expect(walletChangeOnly('user-a', down, stood, '[]')).toBe(false)
  })

  it('that nobody can tell the end of is told as that, and the next press goes on with it', async () => {
    await begin()
    createOutbox().put(entry({ load: 'gone' }), true)
    server.states.set('was', { state: 'unknown', why: 'not-here' })
    await mount()
    await until(() => expect(entries()).toEqual([]))
    expect(server.calls.release).toEqual([])
    expect(earlierEnds.forBar(A, ARTICLE, {})?.outcome).toBe('lost')
    // No other tab may take the id for one that was never signed.
    expect(leftTips.has(A, 'was')).toBe(true)
    expect(leftTips.isOf(A, 'was', 'old')).toBe(false)
    await until(() => expect(control().ready && phase()).toBe('idle'))
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare).toMatchObject([
      { requestId: 'was', leftPressId: ['old'], firstPressId: 'old' },
    ])
  })

  it('stays under way when its row has gone to another press: not "not sent"', async () => {
    await begin()
    createOutbox().put(entry({ load: 'gone' }), true)
    server.release = 'another-press'
    await mount()
    await until(() => expect(server.calls.release).toHaveLength(1))
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(entries()).toHaveLength(1)
    expect(earlierEnds.forBar(A, ARTICLE, {})).toBeNull()
    expect(leftTips.has(A, 'was')).toBe(false)
  })

  it('is closed in the name of its press under both its ids, and the next press goes on with it', async () => {
    await begin()
    createOutbox().put(
      entry({ load: 'gone', replacesRequestId: 'before' }),
      true
    )
    await mount()
    await until(() => expect(server.calls.release).toHaveLength(2))
    expect(server.calls.release).toEqual(
      ['was', 'before'].map((requestId) => ({
        ...{ requestId, pressId: 'old', leftPressId: [] },
      }))
    )
    await until(() => expect(entries()).toEqual([]))
    expect(earlierEnds.forBar(A, ARTICLE, {})?.outcome).toBe('not-sent')
    await until(() => expect(control().ready && phase()).toBe('idle'))
    await press()
    await ends('whole', 'sent')
    expect(server.calls.prepare).toMatchObject([
      {
        ...{ requestId: 'was', replacesRequestId: 'before' },
        ...{ leftPressId: ['old'], firstPressId: 'old' },
      },
    ])
  })
})

const OTHER_WALLET = {
  accountAddress: 'GOTHER',
  wallet: { address: 'GOTHER', verifiedAt: 2 },
}
/** The wallets that the page asked a prepare for, in order. */
const askedFor = () =>
  server.calls.prepare.map(
    (args) => (args.expectedReader as { readerAddress: string }).readerAddress
  )
const passes = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
/** The first prepare is held; every later one is answered at once. */
const heldPrepare = () => {
  const held: { answer: () => void; refuse: (error: Error) => void }[] = []
  server.prepare = ((args: Args) => {
    if (held.length > 0) return prepared(args)
    return new Promise<object>((resolve, reject) => {
      held.push({ answer: () => resolve(prepared(args)), refuse: reject })
    })
  }) as never
  return held
}
/** A press whose prepare is out. */
const pressedAndHeld = async () => {
  await ready()
  const held = heldPrepare()
  await press()
  await until(() => expect(held).toHaveLength(1))
  return held[0]!
}
/** Long enough for the new wallet's key to be read and its tips to run. */
const settles = async () => {
  await passes(50)
  await until(() => expect(control().ready).toBe(true))
  await passes(50)
}
const sentNothing = () => {
  expect(askedFor()).toEqual(['GREADER'])
  expect(server.signed).toEqual([])
  expect(server.calls.submit).toEqual([])
}
/** A press that was made while the page could not send yet. */
const tapWaits = (down = { at: Date.now(), steady: performance.now() }) =>
  act(async () => {
    paymentsActions.queueTap('whole', {
      ...{ pair: A, requestId: 'tap-1', cents: 100, target: WHOLE, meta },
      ...down,
    })
  })
const saysItSentNothing = (id?: string) =>
  expect(control(id).state).toMatchObject({ phase: 'failed', code: 'NOT_SENT' })

describe.each([
  ['', 0],
  [', and storage refuses once to put it aside', 1],
])('a tip on its way as another wallet is linked%s', (_storage, nth) => {
  beforeEach(() => storage.refuse(nth))
  afterEach(() => storage.refuse(0))

  it('goes out once when nothing changes', async () => {
    const held = await pressedAndHeld()
    await act(async () => held.answer())
    await ends('whole', 'sent')
    expect([askedFor(), server.signed.length]).toEqual([['GREADER'], 1])
  })

  it('is never sent from the new wallet by itself: the page hears of that one first, and then the refusal', async () => {
    const held = await pressedAndHeld()
    await says({ session: OTHER_WALLET })
    await settles()
    sentNothing()
    saysItSentNothing()
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await settles()
    sentNothing()
    saysItSentNothing()
    expect(pageOutbox().list('user-a')).toMatchObject([{ waiting: true }])
  })

  it('nor when the server had prepared it for the wallet before', async () => {
    const held = await pressedAndHeld()
    await says({ session: OTHER_WALLET })
    await act(async () => held.answer())
    await settles()
    sentNothing()
    saysItSentNothing()
  })

  it('nor when the refusal comes first', async () => {
    const held = await pressedAndHeld()
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await ends('whole', 'failed')
    await says({ session: OTHER_WALLET })
    await settles()
    sentNothing()
    expect(control().state).toMatchObject({ phase: 'failed' })
    expect(entries()).toEqual([])
  })

  it('nor one in line behind it', async () => {
    const held = await pressedAndHeld()
    await press('line')
    await says({ session: OTHER_WALLET })
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await settles()
    sentNothing()
    saysItSentNothing()
    saysItSentNothing('line')
  })

  it('nor one in line behind it, when only the second is refused', async () => {
    storage.refuse(2)
    const held = await pressedAndHeld()
    await press('line')
    await says({ session: OTHER_WALLET })
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await settles()
    expect(storage.marks.refused).toBe(1)
    sentNothing()
    saysItSentNothing()
    saysItSentNothing('line')
  })

  it('nor once the new wallet has a balance, a while after no wallet was linked', async () => {
    const held = await pressedAndHeld()
    await says({
      session: { accountAddress: null, wallet: null, status: 'none' },
    })
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await passes(50)
    await says({ session: OTHER_WALLET })
    await settles()
    sentNothing()
    expect(control().state.phase).toBe('failed')
  })

  it('nor by an engine that is mounted again in between', async () => {
    const held = await pressedAndHeld()
    await act(async () => root!.render(null))
    server.session = { ...SESSION, ...OTHER_WALLET }
    await draw()
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await settles()
    sentNothing()
  })

  it('nor by one that is mounted again after that, and the next press is one tip', async () => {
    const held = await pressedAndHeld()
    await says({ session: OTHER_WALLET })
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await settles()
    await act(async () => root!.render(null))
    await draw()
    await settles()
    sentNothing()
    expect(pageOutbox().list('user-a')).toMatchObject([{ waiting: true }])
    await press()
    await ends('whole', 'sent')
    expect(askedFor()).toEqual(['GREADER', 'GOTHER'])
    expect(server.signed).toHaveLength(1)
  })

  it('nor a press that waits for the engine then, and its button says so at once', async () => {
    await begin()
    // The page knows the wallet, and not yet whether this browser has its key.
    let isRead = () => {}
    server.reads = new Promise((resolve) => (isRead = resolve))
    await mount()
    expect(control()?.ready).toBeFalsy()
    await tapWaits()
    expect(Object.keys(paymentsStore.get().queuedTaps)).toEqual(['whole'])
    await says({ session: OTHER_WALLET })
    // Before this browser knows whether it has a key for the new one either.
    const { queuedTaps, missedTaps } = paymentsStore.get()
    expect([queuedTaps, missedTaps]).toEqual([{}, { whole: 'wallet' }])
    await act(async () => isRead())
    await settles()
    expect(server.calls.prepare).toEqual([])
    expect(paymentsStore.get().missedTaps).toEqual({ whole: 'wallet' })
  })

  it('but the first wallet that a reader links ends no press', async () => {
    await begin()
    server.session = {
      ...SESSION,
      ...{ accountAddress: null, wallet: null, status: 'none' },
    }
    await mount()
    await passes(5)
    const down = { at: Date.now(), steady: performance.now() }
    await passes(5)
    await says({ session: OTHER_WALLET })
    await settles()
    await tapWaits(down)
    await ends('whole', 'sent')
    expect([askedFor(), server.signed.length]).toEqual([['GOTHER'], 1])
  })

  it('one whose voucher has left is never called unsent, and never signed anew', async () => {
    await ready()
    server.submit = () => Promise.reject(new Error('the answer is lost'))
    await press()
    await until(() => expect(server.calls.submit).toHaveLength(1))
    await says({ session: OTHER_WALLET })
    await settles()
    expect(phase()).toBe('checking')
    expect([askedFor(), server.signed.length]).toEqual([['GREADER'], 1])
    const sent = server.calls.submit.map(({ prepareId }) => prepareId)
    expect(new Set(sent).size).toBe(1)
  })

  it('and the next press is one tip, from the new wallet', async () => {
    const held = await pressedAndHeld()
    await says({ session: OTHER_WALLET })
    await act(async () => held.refuse(refusal('TAB_READER_CHANGED')))
    await settles()
    await press()
    await ends('whole', 'sent')
    await settles()
    expect(askedFor()).toEqual(['GREADER', 'GOTHER'])
    expect(server.signed).toHaveLength(1)
    expect(server.calls.submit).toHaveLength(1)
  })
})
