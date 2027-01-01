// @vitest-environment happy-dom
/**
 * A page that looks at its reader's session again, on one load: the phone
 * slept past the end of the session's token, say. Or a reader who asks to
 * withdraw and cancels it. The next press is one tip. A tip that was on its
 * way goes out once, under its own request, or ends as not sent with its
 * prepare closed. Nothing of it goes out for anybody else, in another session
 * or from another wallet that the same reader links meanwhile, and the button
 * never stays on "Sending". The real shell, engine,
 * queue and tip flow, over a stand-in server that keeps the prepares and
 * accepts each of them once.
 */
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  engineMemoryForTest,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { loadReceipt } from '../../components/read/receiptLoader'
import {
  EARLIER_SENT,
  PRESS_SENT_NOTHING,
} from '../../components/read/refusalWords'
import { TipBar } from '../../components/read/TipBar'
import {
  PrivateView,
  VisiblePair,
  type Visibility,
} from '../../lib/auth/privateView'
import { refreshKey } from '../../lib/auth/rejectedToken'
import { balanceStop } from '../../lib/payments/balanceStop'
import { earlierEnds } from '../../lib/payments/earlierEnds'
import { pressTooOld } from '../../lib/payments/firstTipRequest'
import { leftTips } from '../../lib/payments/leftTips'
import { idsOf, pageOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { pageLoad } from '../../lib/payments/pageLoad'
import { PREPARE_KEY } from '../../lib/payments/reconcile'
import { holdFigures } from '../../lib/payments/sameReader'
import type { QueueSigner } from '../../lib/payments/send-queue'
import {
  TAP_WAIT_MS,
  figuresOf,
  paymentsStore,
  requestEngine,
} from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import { OUTBOX_KEY } from '../../lib/payments/storedTips'
import { sendBalanceTip } from '../../lib/payments/tip'
import type { TipTarget } from '../../lib/payments/types'
import { lineActsFirst, noKeep } from '../read/lineActsFirst'
import { freshWebLocks } from './freshLocks'
import { numberNow } from './otherTips'
import { pressNow } from './pressNow'
import { refusingStorage } from './refusingStorage'
import { A, A_AGAIN, B, writeToken } from './sessionToken'

const storage = refusingStorage()
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type Row = {
  prepareId: string
  pair: string
  /** What was tipped: the article, its line and the amount. */
  tip: string
  at: number
  state: 'open' | 'accepted' | 'closed'
  /** The wallet it was prepared for. */
  wallet: string
  /** From when the balance lists it, for an accepted one. */
  listed?: number
}
const server = vi.hoisted(() => ({
  /** Whose session the page's token names. */
  pair: '',
  status: 'open',
  /** The wallet linked to the account now, and the one that the page was told
   * of. Null: the one the reader began with. */
  wallet: null as string | null,
  toldWallet: null as string | null,
  /** How long a prepare is on its way to the server. */
  reach: 0,
  /** What happened, in order, each with its wallet. */
  story: [] as string[],
  rows: new Map<string, Row>(),
  calls: [] as string[],
  /** The prepares whose voucher this browser has. */
  signed: new Set<string>(),
  /** How long an answer is on its way, and how long this browser signs, or
   * looks for the voucher that it has. */
  late: { prepare: 0, sign: 0, submit: 0 } as {
    prepare: number
    sign: number
    submit: number
    /** Until a release is done at the server. */
    release?: number
  },
  /** The same for the question how the tips of this browser ended. */
  lateEnds: 0,
  /** What the page was last told: it changes at a draw, never within one. */
  told: {
    ...{ pair: '', status: 'open', ids: [] as string[], read: true },
    wallet: null as string | null,
  },
  /** Whether the balance is read: not yet, for a while, once a reader is
   * back after a longer look. */
  read: true,
  /** Whether it takes this page's token: not, for a moment. */
  takesToken: true,
  /** The code that it refuses each prepare with; null: none. */
  refuses: null as string | null,
  /** What that refusal says beside its code. */
  proves: {} as object,
  /** Its answer to each submit: none ('lost'), or this code. */
  submits: null as string | null,
  answers: new Map<string, unknown>(),
}))
const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb'
const OTHER = 'jh8888s11fpgcd26ntb8fzy45s8k1jkb'
const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))
const accepted = () =>
  [...server.rows].filter(([, row]) => row.state === 'accepted')
/** A refusal, as the server's errors carry one. */
const refusal = (code: string, more: object = {}) =>
  Object.assign(new Error(code), { data: { code, message: code, ...more } })
/** For so long an open prepare is in the way of another of the same tip. */
const OPEN_MS = 360_000

vi.mock('convex/react', async () => {
  const { noOtherTips, numberNow } = await import('./otherTips')
  const session = () => {
    const [userId, sessionId] = server.told.pair.split('|')
    const at = Date.now()
    const units = '200000000'
    return {
      userId,
      sessionId,
      accountAddress: server.told.wallet ?? `G${userId}`,
      network: 'testnet',
      wallet: { address: server.told.wallet ?? `G${userId}`, verifiedAt: 1 },
      prices: [{ token: 'xlm', usd: 0.127328, at }],
      ledger: { sequence: 100, closedAt: at },
      settlement: { enabled: true, expectedWithinMs: 75_000 },
      status: server.told.status,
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
      recentRequestIds: server.told.ids,
      onChain: true,
    }
  }
  const page = { results: [], status: 'Exhausted', loadMore: () => {} }
  const read = (name: string): unknown =>
    name === 'balance:session'
      ? server.told.read
        ? session()
        : undefined
      : name === 'balance:acceptedRequests'
        ? server.told.ids
        : name === 'balance:tipContext'
          ? { tippable: true, reason: null, ownArticle: false }
          : undefined
  return (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
    useQuery: (fn: unknown, args: unknown) => {
      if (args === 'skip') return undefined
      const name = getFunctionName(fn as never)
      // The same answer until something changes at the server.
      const key = `${name}|${JSON.stringify(server.told)}`
      if (!server.answers.has(key)) server.answers.set(key, read(name))
      return server.answers.get(key)
    },
    usePaginatedQuery: () => page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: {
        requestId: string
        prepareId: string
        requestIds: string[]
        prepareIds?: string[]
        articleId?: string
        amountCents?: number
        highlight?: unknown
        replacesRequestId?: string
        pressId?: string
        expectedReader?: { readerAddress: string }
      }) => {
        server.calls.push(name)
        if (!server.takesToken) throw refusal('UNAUTHENTICATED')
        const byId = (id: string) =>
          [...server.rows.values()].find(({ prepareId }) => prepareId === id)
        if (name === 'tabs:prepareTip') {
          const asks = args.expectedReader!.readerAddress
          server.story.push(`prepare for ${asks}`)
          if (server.reach) await after(server.reach, null)
          const wallet = server.wallet ?? `G${server.pair.split('|')[0]}`
          const otherWallet = async () => {
            await after(server.late.prepare, null)
            server.story.push('refused')
            return refusal('TAB_READER_CHANGED')
          }
          if (asks !== wallet) throw await otherWallet()
          if (server.refuses) {
            const { refuses: code, proves } = server
            await after(server.late.prepare, null)
            throw refusal(code, proves)
          }
          const { articleId, amountCents, highlight } = args
          const tip = JSON.stringify([articleId, amountCents, highlight])
          const user = (pair: string) => pair.split('|')[0]
          // One open prepare of a tip at a time, as the real server has it.
          const [earlierRequestId, earlier] =
            [...server.rows].find(
              ([id, row]) =>
                id !== args.requestId &&
                row.state === 'open' &&
                row.tip === tip &&
                user(row.pair) === user(server.pair) &&
                Date.now() - row.at <= OPEN_MS
            ) ?? []
          if (earlier && !server.rows.has(args.requestId)) {
            if (args.replacesRequestId !== earlierRequestId) {
              await after(server.late.prepare, null)
              throw refusal('TAB_TIP_PENDING', { earlierRequestId })
            }
            earlier.state = 'closed'
          }
          const row = server.rows.get(args.requestId) ?? {
            prepareId: `prepare-${args.requestId}`,
            pair: server.pair,
            tip,
            at: Date.now(),
            state: 'open' as const,
            wallet,
          }
          server.rows.set(args.requestId, row)
          // One that is closed is answered as that, whose wallet it ever was.
          if (row.state !== 'closed' && row.wallet !== asks)
            throw await otherWallet()
          await after(server.late.prepare, null)
          // One of a session that ended: its press goes on under a new id.
          if (row.state === 'open' && row.pair !== server.pair)
            throw refusal('TAB_PREPARE_EXPIRED', { tipRevision: numberNow() })
          if (row.state === 'closed')
            throw refusal('TAB_PREPARE_EXPIRED', { tipRevision: numberNow() })
          return {
            prepareId: row.prepareId,
            keyId: 1,
            writer: 'GWRITER',
            expiresAt: row.at + 300_000,
            ...noOtherTips(args),
          }
        }
        if (name === 'tabs:submitTip') {
          if (server.submits === 'lost') return new Promise(() => {})
          if (server.submits && server.submits !== 'unanswered')
            throw refusal(server.submits)
          const row = byId(args.prepareId)
          server.story.push(`submit for ${row?.wallet}`)
          // It compares the wallet again, for a voucher it has not taken yet.
          if (
            row?.state === 'open' &&
            row.wallet !== (server.wallet ?? `G${server.pair.split('|')[0]}`)
          ) {
            server.story.push('stale')
            throw refusal('TAB_STALE_PREPARE')
          }
          if (row?.state !== 'accepted') {
            if (row?.state !== 'open' || row.pair !== server.pair)
              throw refusal('TAB_PREPARE_EXPIRED')
            if (server.status !== 'open') throw refusal('TAB_CLOSING')
          }
          const alreadyAccepted = row.state === 'accepted'
          row.state = 'accepted'
          // The balance lists it as its answer comes, and does so too when
          // that answer is lost.
          row.listed ??= Date.now() + Math.min(server.late.submit, 10_000)
          if (server.submits === 'unanswered') return new Promise(() => {})
          return after(server.late.submit, {
            receiptId: `receipt-${row.prepareId}`,
            receipt: { amount: '7853700' },
            voucher: { writer: 'GWRITER' },
            alreadyAccepted,
          })
        }
        if (name === 'tabs:releasePrepare') {
          if (server.late.release) await after(server.late.release, null)
          const row = server.rows.get(args.requestId)
          if (!row || row.state === 'accepted') return false
          if (row.state === 'open' && row.pair !== server.pair) return false
          row.state = 'closed'
          return true
        }
        if (name === 'tabs:checkTipRequests') {
          if (server.lateEnds) await after(server.lateEnds, null)
          const now = Date.now()
          const answer = (requestId: string, row?: Row) => {
            if (row?.state === 'open' && now - row.at > OPEN_MS)
              row.state = 'closed'
            const state = row?.state ?? 'none'
            const [articleId, amountCents, passage] = JSON.parse(
              row?.tip ?? '[]'
            )
            return state === 'accepted'
              ? {
                  requestId,
                  state,
                  receipt: {
                    articleId,
                    amountCents,
                    passage,
                    receiptId: 'receipt',
                    writerName: null,
                    articleTitle: null,
                  },
                }
              : state === 'none'
                ? { requestId, state, checkedAt: now }
                : { requestId, state }
          }
          return [
            ...args.requestIds.map((id) => answer(id, server.rows.get(id))),
            ...(args.prepareIds ?? []).map((id) =>
              answer(PREPARE_KEY + id, byId(id))
            ),
          ]
        }
        throw new Error(`never called here: ${name}`)
      }
    },
  })
})
lineActsFirst()
// The bar says "Sent" until its receipt has covered it: here on a fast machine
// and on a slow one.
beforeAll(async () => void (await loadReceipt()))
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: () => false,
  showingArticle: () => {},
}))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/dockReceipt.css', () => ({}))
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
vi.mock('@/shell/Dock', () => ({
  Dock: ({ children }: { children: unknown }) => children,
}))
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
  const profile = { status: 'ready', saved, profile: saved }
  return { useProfile: () => ({ ...profile, passkeyAccount: true }) }
})
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    heldKeyIds: async () => [],
    retireAfterBind: async () => [],
    send: ((entry, keyId, deps) =>
      sendBalanceTip(entry, keyId, {
        ...deps,
        // As `signTabTip` (lib/stellar/v2/tab/sign-tip.ts) answers. A prepare
        // whose voucher this browser has gets the same one again. Any other is
        // signed never for a press too old by then, only once what bounds it
        // is saved, and never for a tip that has such a bound already. One
        // difference: the browser forgets a voucher that it could not save, or
        // that was refused (lib/payments/live/signer.ts). This one keeps all.
        sign: async ({ prepareId, expiresAt }) => {
          if (!server.signed.has(prepareId)) {
            const isBound = !!entry.signBase
            if (
              !isBound &&
              pressTooOld(entry.pressedAt ?? entry.createdAt, Date.now())
            )
              return { kind: 'press_old' as const }
            const reason = 'concurrent_update' as const
            if (isBound) return { kind: 'retry_prepare' as const, reason }
            const base = { keyId, writer: 'GWRITER', cumulative: '0' }
            if (!deps.noteSignBase?.({ ...base, expiresAt }))
              throw refusal('NOT_SENT')
          }
          server.calls.push('sign')
          server.story.push(`sign for ${readerAddress}`)
          await after(server.late.sign, null)
          server.signed.add(prepareId)
          const submit = { prepareId, receipt: {}, signature: 'signed' }
          return { kind: 'signed', submit } as never
        },
        commit: async () => {},
      })) as QueueSigner['send'],
  }),
}))

const of = (articleId: string) =>
  ({ kind: 'article', articleId }) as unknown as TipTarget
const LINE = {
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text: 'A line of it.', startOffset: 5, endOffset: 18 },
} as unknown as TipTarget
/** What the control on the page tips. */
let tipped = of(ARTICLE)
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }

let root: Root
let host: HTMLElement
/** Whether the page has its bar: an article page. */
let withBar = false
const article = {
  id: ARTICLE,
  slug: 'ledger',
  title: 'The ledger',
  href: '/tomas/ledger',
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
  tippable: true,
  version: {},
} as never
const dollar = { cents: 100, display: '$1.00' }
const barProps = {
  article,
  firstPaint: {
    control: true,
    known: true,
    offer: { amount: dollar, short: { ...dollar, display: '$1' } },
  },
  passage: null,
  keep: noKeep,
  onLockChange: () => {},
  onSent: () => {},
}
function Bar() {
  const [live, setLive] = useState<LiveTipValue | null>(null)
  return [
    h(LiveTip, { key: 'live', article, passage: null, onLive: setLive }),
    h(TipBar, { key: 'bar', ...barProps, live } as never),
  ]
}
/** What the page shows of its session (`lib/auth/privateView`). */
let view: Visibility = 'current'
const draw = () =>
  act(async () => {
    server.told = {
      pair: server.pair,
      status: server.status,
      read: server.read,
      wallet: server.toldWallet,
      ids: accepted()
        .filter(([, row]) => row.listed! <= Date.now())
        .map(([requestId]) => requestId),
    }
    root.render(
      h(
        VisiblePair.Provider,
        { value: view === 'signed-out' ? null : server.pair },
        h(
          PrivateView.Provider,
          { value: view },
          h(PaymentsShell),
          withBar ? h(Bar) : null
        )
      )
    )
  })
/** In small steps, with a new draw at each, as a server's answers make them. */
async function runs(ms: number, step = 100) {
  for (let gone = 0; gone < ms; gone += step) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(step)))
    await draw()
  }
}
const control = (id = 'control') => paymentsStore.get().tips[id]
const phase = (id = 'control') => control(id)?.state.phase
const stored = (): OutboxEntry[] =>
  JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]')
async function usable() {
  for (let step = 0; step < 100 && !control()?.ready; step++) await runs(50, 50)
  expect(control()).toMatchObject({ ready: true, unavailable: null })
}
const press = (id = 'control') => act(async () => void control(id)!.tip())
const button = () =>
  host.querySelector<HTMLElement>('[data-when="held"] .qt-tip__button')
const tap = () =>
  act(async () => {
    for (const type of ['pointerdown', 'pointerup'])
      button()!.dispatchEvent(new PointerEvent(type, { bubbles: true }))
    button()!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 })
    )
  })
const said = () =>
  [...host.querySelectorAll('[role=status]')].map((e) => e.textContent).join()
const shows = async (next: Visibility, pair: string | null = server.pair) => {
  view = next
  if (pair !== null) server.pair = pair
  writeToken(next === 'signed-out' ? null : server.pair)
  await draw()
}
const has = (status: string) => {
  server.status = status
  return draw()
}
const count = (call: string) => server.calls.filter((c) => c === call).length
const NOT_SENT = { phase: 'failed', code: 'NOT_SENT' }
/** The withdrawal is asked for, and cancelled a moment later. */
async function closesAndOpens(ms = 300) {
  await has('closing')
  await runs(ms)
  await has('open')
}
/** The page is told that nobody is here. No sign-out: the server refused its
 * token twice, and a later one of the same session is good. */
async function nobodyIsHere() {
  localStorage.setItem(refreshKey()!, 'refresh')
  view = 'signed-out'
  await draw()
}
/** What the server and this browser hold of the tips made so far. `signed`: how
 * often this browser had a voucher to send, also where it was the same one. */
const books = () => ({
  signed: count('sign'),
  accepted: accepted().length,
  rows: [...server.rows.values()].map(({ state }) => state),
  stored: stored().map(({ waiting, submit }) => [!!waiting, !!submit]),
})

/** The page looks at its session again. How it came to have its engine. */
const pages: Record<string, () => Promise<void>> = {
  'a page the reader opened signed in': async () => {
    await draw()
    await act(async () => registers())
  },
  'a page whose button was pressed before its engine came': async () => {
    await draw()
    await act(async () => registers())
    await act(async () => requestEngine())
  },
  'a page the reader opened signed out': async () => {
    await shows('signed-out')
    await act(async () => registers())
    await runs(1_000)
    await shows('current')
  },
}
const registers = () => {
  paymentsActions.register('control', { target: tipped, meta })
  paymentsActions.register('other', { target: of(OTHER), meta })
}
const opens = async (page = pages['a page the reader opened signed in']!) => {
  await page()
  await usable()
}
/** The session is looked at again for `ms`, with this answer. */
async function looksAgain(ms = 600) {
  await shows('checking')
  await runs(ms)
  await shows('current')
}
async function pressAgain() {
  server.late = { prepare: 100, sign: 0, submit: 100 }
  await usable()
  // "Sent" stands for a moment; then the button is one again.
  if (phase() === 'sent') await act(async () => control()!.reset())
  await press()
  await runs(3_000)
}
/** The next press is one tip, and the button says so. What `beside` it is
 * put aside for its own reader stays as it is. */
async function nextIsOneTip(beside = 0) {
  const before = accepted().length
  await pressAgain()
  expect(accepted()).toHaveLength(before + 1)
  expect(phase()).toBe('sent')
  expect(stored()).toHaveLength(beside)
}

beforeEach(() => {
  vi.useFakeTimers()
  freshWebLocks()
  view = 'current'
  server.pair = A
  server.status = 'open'
  server.wallet = null
  server.toldWallet = null
  server.reach = 0
  server.story = []
  server.read = true
  server.takesToken = true
  server.refuses = null
  server.proves = {}
  server.submits = null
  server.lateEnds = 0
  server.rows.clear()
  server.calls = []
  server.signed.clear()
  server.late = { prepare: 100, sign: 0, submit: 100 }
  server.answers.clear()
  writeToken(A)
  withBar = false
  tipped = of(ARTICLE)
  host = document.createElement('div')
  document.body.replaceChildren(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  pageLoad.renew()
  forgetEngineMemory()
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  localStorage.clear()
  vi.useRealTimers()
})

describe.each(Object.entries(pages))('%s', (_name, page) => {
  it('the next press after a second look at the session is one tip', async () => {
    await opens(page)
    await looksAgain()
    await nextIsOneTip()
  })

  it.each([
    ['its prepare is answered during the look', { prepare: 400 }],
    ['its prepare is answered once the reader is back', { prepare: 1_500 }],
    ['its prepare is answered long after', { prepare: 6_000 }],
    ['the look begins as it is signed', { prepare: 50, sign: 400 }],
    ['its acceptance is answered during the look', { submit: 500 }],
    ['its acceptance is answered once the reader is back', { submit: 1_500 }],
  ])('a tip on its way: %s: one tip, signed once', async (_when, late) => {
    await opens(page)
    server.late = { prepare: 50, sign: 0, submit: 100, ...late }
    await press()
    await runs(200)
    await looksAgain()
    await runs(15_000)
    expect(phase()).toBe('sent')
    expect(books()).toEqual({
      signed: 1,
      accepted: 1,
      rows: ['accepted'],
      stored: [],
    })
    await nextIsOneTip()
  })

  it('a tip on its way, and the balance is read again only a while after the reader is back: one tip, signed once', async () => {
    await opens(page)
    server.late = { prepare: 400, sign: 0, submit: 100 }
    await press()
    await runs(200)
    server.read = false
    await looksAgain(4_000)
    await runs(2_000)
    expect(books()).toMatchObject({ signed: 0, rows: ['open'] })
    expect(phase()).not.toBe('failed')
    server.read = true
    await runs(3_000)
    expect(phase()).toBe('sent')
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
    await nextIsOneTip()
  })

  it.each([
    ['its prepare is answered while nobody is here', { prepare: 500 }, true],
    ['its prepare is answered after', { prepare: 3_000 }, true],
    ['it is being signed', { sign: 500 }, false],
  ])(
    'a tip on its way as the page says that nobody is here, and then the same session again: sent once, or not sent once it is signed: %s',
    async (_when, late, sent) => {
      await opens(page)
      server.late = { prepare: 50, sign: 0, submit: 100, ...late }
      await press()
      await runs(200)
      await nobodyIsHere()
      await runs(1_000)
      expect(count('sign')).toBe(sent ? 0 : 1)
      expect(count('tabs:submitTip')).toBe(0)
      await shows('current')
      await runs(25_000)
      if (sent) {
        expect(phase()).toBe('sent')
        expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
        await nextIsOneTip()
      } else {
        expect(control()!.state).toMatchObject({
          phase: 'failed',
          code: 'NOT_SENT',
        })
        // It waits for its reader's own press on "Send". Its prepare is open
        // until then, so the server takes no other one of the same tip.
        await pressAgain()
        expect(control()!.state).toMatchObject({
          phase: 'failed',
          code: 'TAB_TIP_PENDING',
        })
        expect(books().accepted).toBe(0)
        const [waits] = stored()
        await act(async () => paymentsActions.sendWaiting(waits!.requestId))
        await runs(3_000)
        // "Send" is a press of its own: the server is asked again first, and
        // the voucher of the same prepare is used again.
        expect(books()).toMatchObject({ signed: 2, accepted: 1, stored: [] })
      }
      const { accepted, signed } = books()
      // One prepare signed for each tip.
      expect(server.signed.size).toBe(accepted)
      await runs(400_000, 1_000)
      expect(books()).toMatchObject({ signed, accepted, stored: [] })
    }
  )

  it('a signed tip put aside as the page said that nobody is here is in the way of the same tip for six minutes, and not of another one', async () => {
    await opens(page)
    server.late = { prepare: 50, sign: 500, submit: 100 }
    await press()
    await runs(200)
    await nobodyIsHere()
    await runs(1_000)
    await shows('current')
    await usable()
    await press('other')
    await runs(3_000)
    expect(phase('other')).toBe('sent')
    await runs(360_000, 1_000)
    await nextIsOneTip()
    expect(books().accepted).toBe(2)
  })

  it.each([600, 2_000])(
    'a press on the bar during the look, %s ms before its end, is one tip',
    async (ms) => {
      withBar = true
      await opens(page)
      await runs(2_000)
      await shows('checking')
      await runs(700)
      await tap()
      await runs(ms)
      expect(books()).toMatchObject({ signed: 0, rows: [] })
      await shows('current')
      await runs(700)
      expect(button()!.textContent).toContain('Sent $1')
      expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
    }
  )

  it('a press on the bar more than 3 seconds before the end of the look sends nothing, and the bar says so', async () => {
    withBar = true
    await opens(page)
    await runs(2_000)
    await shows('checking')
    await runs(700)
    await tap()
    await runs(3_500)
    expect(said()).toContain('Nothing was sent. Tap to tip again.')
    await shows('current')
    await runs(20_000)
    expect(books()).toMatchObject({ signed: 0, rows: [], stored: [] })
    await tap()
    await runs(700)
    expect(button()!.textContent).toContain('Sent $1')
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
  })
})

it('one tip is one prepare and one submit, and between its signature and the submit the page asks nothing', async () => {
  await opens()
  await press()
  await runs(3_000)
  expect(phase()).toBe('sent')
  expect(server.calls).toEqual([
    'tabs:prepareTip',
    'sign',
    // As the signature begins, and once the voucher has left.
    'tabs:checkTipRequests',
    'tabs:submitTip',
    'tabs:checkTipRequests',
  ])
})

it('a first tip whose press is older than its open balance is one tip', async () => {
  server.status = 'none'
  await draw()
  await act(async () => registers())
  await runs(1_000)
  const at = Date.now()
  await runs(20_000, 500)
  await has('open')
  await usable()
  const requestId = crypto.randomUUID()
  await act(async () => {
    void control()!.tip({
      ...pressNow({ at, steady: null, waited: true }),
      first: {
        requestId,
        articleId: ARTICLE,
        amountCents: 100,
        highlight: null,
        madeAt: { wall: at, steady: null },
      },
    })
  })
  await runs(3_000)
  expect(phase()).toBe('sent')
  expect([...server.rows.keys()]).toEqual([requestId])
  expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
  await nextIsOneTip()
})

describe('a tip on its way as the session is looked at again', () => {
  const begins = async (late: Partial<typeof server.late>) => {
    await opens(pages['a page the reader opened signed out'])
    server.late = { prepare: 50, sign: 0, submit: 100, ...late }
    await press()
    await runs(200)
    await shows('checking')
  }

  it('is not signed before the page knows who is here', async () => {
    await begins({ prepare: 400 })
    await runs(5_000)
    expect(books()).toMatchObject({ signed: 0, rows: ['open'] })
    expect(stored()[0]!.waiting).toBeUndefined()
    await shows('current')
    await runs(3_000)
    expect(phase()).toBe('sent')
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
  })

  it('and the balance stops taking tips as the look begins: nothing is asked for before the reader is confirmed, then it ends as not sent', async () => {
    await opens(pages['a page the reader opened signed in'])
    server.late = { prepare: 400, sign: 0, submit: 100 }
    await press()
    await runs(200)
    await has('closing')
    await shows('checking')
    await runs(5_000)
    expect(count('tabs:releasePrepare')).toBe(0)
    await shows('current')
    await runs(1_000)
    expect(control()!.state).toMatchObject({
      phase: 'failed',
      code: 'NOT_SENT',
    })
    expect(books()).toEqual({
      signed: 0,
      accepted: 0,
      rows: ['closed'],
      stored: [],
    })
    expect(engineMemoryForTest().live.looks.size).toBe(0)
  })

  it('takes no second press of its button, and another button is a tip of its own', async () => {
    await begins({ prepare: 400 })
    await shows('current')
    await usable()
    await press()
    await press('other')
    await runs(6_000)
    expect([phase(), phase('other')]).toEqual(['sent', 'sent'])
    expect(books()).toEqual({
      signed: 2,
      accepted: 2,
      rows: ['accepted', 'accepted'],
      stored: [],
    })
  })

  it('goes out with the one behind it, each once', async () => {
    await opens(pages['a page the reader opened signed out'])
    server.late = { prepare: 400, sign: 0, submit: 100 }
    await press()
    await press('other')
    await runs(200)
    await looksAgain()
    await runs(6_000)
    expect([phase(), phase('other')]).toEqual(['sent', 'sent'])
    expect(books()).toMatchObject({ signed: 2, accepted: 2, stored: [] })
  })

  it.each([
    ['unsigned', { prepare: 400 }, 0],
    ['signed, and never left', { sign: 400 }, 1],
  ])(
    'ends as not sent, and closes its prepare, when the look lasts longer than the press may: %s',
    async (_what, late, signed) => {
      for (const minutes of [4, 4.4, 5.5, 20]) {
        server.rows.clear()
        server.calls = []
        await opens(pages['a page the reader opened signed out'])
        server.late = { prepare: 50, sign: 0, submit: 100, ...late }
        await press()
        await runs(200)
        await shows('checking')
        await runs(minutes * 60_000, 1_000)
        await shows('current')
        await runs(2_000)
        expect(control()!.state).toMatchObject({
          phase: 'failed',
          code: 'TAB_PREPARE_EXPIRED',
        })
        expect(books()).toEqual({
          signed,
          accepted: 0,
          rows: ['closed'],
          stored: [],
        })
        await nextIsOneTip()
        await act(async () => control()!.reset())
      }
    }
  )

  describe.each([
    ['nobody, then the same person signed in again', 'signed-out', A_AGAIN],
    ['the same person in another session', 'current', A_AGAIN],
    ['somebody else', 'current', B],
  ] as const)('and names %s', (_who, then, pair) => {
    it.each([
      ['its prepare is still out', { prepare: 400 }, 0],
      ['its prepare is answered once they are here', { prepare: 4_000 }, 0],
      ['it is being signed', { sign: 400 }, 1],
    ])('sends nothing of it: %s', async (_when, late, signed) => {
      await begins(late)
      await runs(600)
      if (then === 'signed-out') {
        await shows('signed-out')
        await runs(2_000)
      }
      await shows('current', pair)
      await usable()
      await runs(25_000)
      // Another person's page says nothing of it, now or later. After a
      // sign-out the server is asked how it ended, until its time is up.
      if (pair === B) expect(phase()).toBe('idle')
      await runs(400_000, 1_000)
      expect(pair === B ? ['idle'] : ['idle', 'failed']).toContain(phase())
      expect(books()).toMatchObject({ signed, accepted: 0 })
      expect(count('tabs:submitTip')).toBe(0)
      await nextIsOneTip(pair === B ? 1 : 0)
    })
  })

  it.each([
    { who: 'somebody with a balance', status: 'open', prepare: 4_000 },
    { who: 'somebody with no balance', status: 'none', prepare: 4_000 },
    // Answered before the page hears from the server how the tip ended.
    { who: 'somebody with a balance', status: 'open', prepare: 2_800 },
    { who: 'somebody with no balance', status: 'none', prepare: 2_800 },
  ])(
    'is given up once $who was here: with the first session again it is closed, never sent, and the next press is one tip: its prepare is answered after $prepare ms',
    async ({ status, prepare }) => {
      await begins({ prepare })
      await runs(600)
      server.status = status
      await shows('current', B)
      await runs(1_500)
      server.status = 'open'
      server.lateEnds = 1_000
      await shows('current', A)
      await usable()
      await runs(25_000)
      expect(books()).toEqual({
        signed: 0,
        accepted: 0,
        rows: ['closed'],
        stored: [],
      })
      expect(phase()).toBe('idle')
      await nextIsOneTip()
    }
  )

  it('goes out once, however often the session is looked at', async () => {
    await begins({ prepare: 3_000 })
    for (let look = 0; look < 3; look++) {
      await runs(300)
      await shows('current')
      await runs(300)
      await shows('checking')
    }
    await runs(3_000)
    await shows('current')
    await runs(3_000)
    expect(phase()).toBe('sent')
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
    await nextIsOneTip()
  })

  it('is never sent by the page once the browser had put it away', async () => {
    await begins({ prepare: 400 })
    await runs(600)
    await act(async () => pageLoad.renew())
    await shows('current')
    await runs(400_000, 1_000)
    expect(books()).toMatchObject({ signed: 0, accepted: 0, stored: [] })
    expect(phase()).not.toBe('sending')
    await nextIsOneTip()
  })

  it('with no answer to its submit is asked about, never signed again', async () => {
    await begins({ submit: 60_000 })
    await runs(20_000)
    await shows('current')
    await runs(10_000)
    expect(phase()).toBe('sent')
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
  })
})

describe('a reader who asks to withdraw, and cancels it', () => {
  it('the next press is one tip', async () => {
    await opens()
    await has('closing')
    await runs(600)
    await has('open')
    await nextIsOneTip()
  })

  it.each([
    ['its prepare is still out', { prepare: 400 }, 0],
    ['it is being signed', { sign: 400 }, 1],
  ])(
    'a tip on its way ends as not sent, at once: %s',
    async (_when, late, signed) => {
      await opens()
      server.late = { prepare: 50, sign: 0, submit: 100, ...late }
      await press()
      await runs(200)
      await has('closing')
      await runs(1_000)
      expect(control()!.state).toMatchObject({
        phase: 'failed',
        code: 'NOT_SENT',
      })
      expect(books()).toEqual({
        signed,
        accepted: 0,
        rows: ['closed'],
        stored: [],
      })
      await has('open')
      await nextIsOneTip()
    }
  )

  it('a tip behind it ends too, and nothing is asked for it', async () => {
    await opens()
    server.late = { prepare: 400, sign: 0, submit: 100 }
    await press()
    await press('other')
    await runs(200)
    await has('closing')
    await runs(1_000)
    expect([phase(), phase('other')]).toEqual(['failed', 'failed'])
    expect(books()).toMatchObject({ accepted: 0, rows: ['closed'], stored: [] })
  })

  it('a tip whose voucher has left ends as the server says', async () => {
    await opens()
    server.late = { prepare: 50, sign: 0, submit: 500 }
    await press()
    await runs(200)
    await has('closing')
    await runs(3_000)
    expect(phase()).toBe('sent')
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
  })

  it.each([
    ['its prepare is still out', { prepare: 2_000 }, 0],
    ['it is being signed', { sign: 2_000 }, 1],
  ])(
    'a tip on its way ends as not sent, also when the balance is open again before: %s',
    async (_when, late, signed) => {
      await opens()
      server.late = { prepare: 50, sign: 0, submit: 100, ...late }
      await press()
      await runs(200)
      await closesAndOpens()
      await runs(30_000, 500)
      expect(control()!.state).toMatchObject(NOT_SENT)
      expect(count('tabs:submitTip')).toBe(0)
      expect(books()).toEqual({
        signed,
        accepted: 0,
        rows: ['closed'],
        stored: [],
      })
      await nextIsOneTip()
    }
  )

  it('a signed tip whose prepare could not be closed is not sent later: it ends as not sent, and the next press is one tip', async () => {
    await opens()
    server.late = { prepare: 50, sign: 1_000, submit: 100 }
    await press()
    await runs(200)
    await closesAndOpens()
    server.takesToken = false
    await runs(1_000)
    expect(count('tabs:releasePrepare')).toBe(1)
    expect(books()).toMatchObject({ rows: ['open'], stored: [[false, true]] })
    server.takesToken = true
    await runs(30_000, 500)
    expect(control()!.state).toMatchObject(NOT_SENT)
    expect(count('tabs:submitTip')).toBe(0)
    expect(books()).toEqual({
      signed: 1,
      accepted: 0,
      rows: ['closed'],
      stored: [],
    })
    await nextIsOneTip()
  })

  it('a tip in line behind another one ends too, also when the balance is open again before its turn', async () => {
    await opens()
    server.late = { prepare: 50, sign: 0, submit: 4_000 }
    await press()
    await press('other')
    await runs(500)
    expect(count('tabs:submitTip')).toBe(1)
    await closesAndOpens()
    await runs(30_000, 500)
    expect(phase()).toBe('sent')
    expect(control('other')!.state).toMatchObject(NOT_SENT)
    expect(books()).toEqual({
      signed: 1,
      accepted: 1,
      rows: ['accepted'],
      stored: [],
    })
    server.late = { prepare: 100, sign: 0, submit: 100 }
    await press('other')
    await runs(3_000)
    expect(phase('other')).toBe('sent')
    expect(books()).toMatchObject({ signed: 2, accepted: 2, stored: [] })
  })

  it('a press that waits for the lock of its page ends too', async () => {
    await opens()
    let give = () => {}
    const given = new Promise<void>((done) => (give = done))
    const { locks } = navigator
    const request = locks.request.bind(locks) as (
      ...args: unknown[]
    ) => Promise<unknown>
    locks.request = (async (...args: unknown[]) => {
      await given
      return request(...args)
    }) as never
    await press()
    await runs(300)
    expect(phase()).toBe('sending')
    expect(books()).toMatchObject({ rows: [], stored: [] })
    await closesAndOpens()
    await act(async () => give())
    await runs(30_000, 500)
    expect(control()!.state).toMatchObject(NOT_SENT)
    expect(books()).toEqual({ signed: 0, accepted: 0, rows: [], stored: [] })
    await nextIsOneTip()
  })

  it('a tip that the server would not take yet is not asked for again', async () => {
    await opens()
    server.takesToken = false
    await press()
    await runs(1_000)
    server.takesToken = true
    expect(books()).toMatchObject({ rows: [], stored: [[false, false]] })
    await closesAndOpens()
    await runs(30_000, 500)
    expect(control()!.state).toMatchObject(NOT_SENT)
    expect(books()).toEqual({ signed: 0, accepted: 0, rows: [], stored: [] })
    await nextIsOneTip()
  })

  it.each([0, 300])(
    'a tip prepared as nobody was named: its prepare is closed when they are back and cancel, the balance open again after %i ms',
    async (ms) => {
      await opens()
      server.late = { prepare: 500, sign: 0, submit: 100 }
      await press()
      await runs(200)
      await nobodyIsHere()
      await runs(1_000)
      expect(books()).toMatchObject({ signed: 0, rows: ['open'] })
      server.status = 'closing'
      await shows('current')
      await runs(ms)
      await has('open')
      await runs(3_000)
      expect(control()!.state).toMatchObject(NOT_SENT)
      expect(books()).toEqual({
        signed: 0,
        accepted: 0,
        rows: ['closed'],
        stored: [],
      })
      await nextIsOneTip()
    }
  )

  it('a tip whose voucher has left is sent once, also when the balance is open again before its answer', async () => {
    await opens()
    server.late = { prepare: 50, sign: 0, submit: 2_000 }
    await press()
    await runs(200)
    expect(count('tabs:submitTip')).toBe(1)
    await closesAndOpens()
    await runs(30_000, 500)
    expect(phase()).toBe('sent')
    expect(books()).toEqual({
      signed: 1,
      accepted: 1,
      rows: ['accepted'],
      stored: [],
    })
    await nextIsOneTip()
  })

  it.each([
    ['the answer to its submit', { submit: 1_500 }, 6_000],
    ['the answer to the question how it ended', { submit: 6_000 }, 1_500],
  ])(
    'an accepted tip is "sent", and stays so when the balance closes after it left: first comes %s',
    async (_which, late, lateEnds) => {
      await opens()
      server.late = { prepare: 50, sign: 0, ...late }
      server.lateEnds = lateEnds
      await press()
      await runs(200)
      expect(count('tabs:submitTip')).toBe(1)
      const seen = new Set<string | undefined>()
      const watched = async (ms: number) => {
        for (let gone = 0; gone < ms; gone += 100) {
          await runs(100)
          seen.add(phase())
        }
      }
      await has('closing')
      await watched(10_000)
      expect(phase()).toBe('sent')
      await has('open')
      await watched(5_000)
      await closesAndOpens()
      await watched(20_000)
      expect([...seen]).toEqual(['sending', 'sent'])
      expect(books()).toEqual({
        signed: 1,
        accepted: 1,
        rows: ['accepted'],
        stored: [],
      })
    }
  )

  it('a tip whose voucher has left and whose answer is lost is one accepted tip, never "not sent", when the balance closes and is open again', async () => {
    await opens()
    server.late = { prepare: 50, sign: 0, submit: 300_000 }
    server.lateEnds = 20_000
    await press()
    await runs(16_000, 200)
    expect(phase()).toBe('checking')
    expect(count('tabs:submitTip')).toBe(1)
    await closesAndOpens()
    server.lateEnds = 100
    const seen = new Set<string | undefined>()
    for (let gone = 0; gone < 30_000; gone += 200) {
      await runs(200, 200)
      seen.add(phase())
    }
    // The balance lists it by then: it is asked about, and not sent again.
    expect([...seen]).toEqual(['checking', 'sent'])
    expect(count('tabs:submitTip')).toBe(1)
    expect(books()).toEqual({
      signed: 1,
      accepted: 1,
      rows: ['accepted'],
      stored: [],
    })
  })

  it('the next press goes under an id that this browser has used before, and is one tip', async () => {
    await opens()
    const requestId = crypto.randomUUID()
    const choice = {
      articleId: ARTICLE,
      amountCents: 100,
      highlight: null,
    }
    await act(async () =>
      leftTips.leave(A, {
        requestId,
        ...choice,
        madeAt: { wall: Date.now(), steady: null },
      })
    )
    await closesAndOpens()
    await usable()
    await press()
    await runs(3_000)
    expect(phase()).toBe('sent')
    expect([...server.rows.keys()]).toEqual([requestId])
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
  })

  it('the next press of a tip whose prepare is still being closed waits for that, and is one tip', async () => {
    await opens()
    server.late = { prepare: 500, sign: 0, submit: 100 }
    await press()
    await runs(200)
    await nobodyIsHere()
    await runs(1_000)
    expect(books()).toMatchObject({ rows: ['open'], stored: [[false, false]] })
    server.late = { prepare: 100, sign: 0, submit: 100, release: 2_000 }
    server.status = 'closing'
    await shows('current')
    await runs(300)
    await has('open')
    for (let step = 0; step < 100 && phase() !== 'failed'; step++)
      await runs(100)
    expect(control()!.state).toMatchObject(NOT_SENT)
    expect(books()).toMatchObject({ rows: ['open'], stored: [] })
    await press()
    await runs(1_000)
    expect(phase()).toBe('sending')
    await runs(4_000)
    expect(phase()).toBe('sent')
    expect(books()).toEqual({
      signed: 1,
      accepted: 1,
      rows: ['closed', 'accepted'],
      stored: [],
    })
  })

  it('a tip that went on under a new id ends too, and its button takes the next press', async () => {
    await opens()
    const requestId = crypto.randomUUID()
    const choice = { articleId: ARTICLE, amountCents: 100, highlight: null }
    // The server closed what was prepared under the id that is used again.
    server.rows.set(requestId, {
      prepareId: 'prepare-before',
      pair: A,
      tip: JSON.stringify(Object.values(choice)),
      at: Date.now(),
      wallet: `G${A.split('|')[0]}`,
      state: 'closed',
    })
    await act(async () =>
      leftTips.leave(A, {
        requestId,
        ...choice,
        madeAt: { wall: Date.now(), steady: null },
      })
    )
    // A press goes on with what stood here before the finger went down.
    await runs(100)
    server.late = { prepare: 500, sign: 0, submit: 100 }
    await press()
    await runs(700)
    expect(stored()).toMatchObject([{ originId: requestId }])
    await nobodyIsHere()
    await runs(1_000)
    server.status = 'closing'
    await shows('current')
    await runs(300)
    await has('open')
    await runs(5_000)
    // The button waits on the first id, so the server is asked about both.
    expect(control()!.state).toMatchObject({
      phase: 'failed',
      code: 'EXPIRED_CONFIRMED',
    })
    expect(books()).toEqual({
      signed: 0,
      accepted: 0,
      rows: ['closed', 'closed'],
      stored: [],
    })
    await nextIsOneTip()
  })

  it('a kept tip whose "Send" waits for the lock of its page ends too', async () => {
    await opens()
    server.late = { prepare: 50, sign: 500, submit: 100 }
    await press()
    await runs(200)
    await nobodyIsHere()
    await runs(1_000)
    await shows('current')
    await usable()
    expect(books()).toMatchObject({ accepted: 0, stored: [[true, true]] })
    // The browser took the lock away, and gives it again only after a while.
    pageLoad.letGo()
    const { locks } = navigator
    const request = locks.request.bind(locks) as (
      ...args: unknown[]
    ) => Promise<unknown>
    locks.request = (async (...args: unknown[]) => {
      await after(1_000, null)
      return request(...args)
    }) as never
    await act(async () => paymentsActions.sendWaiting(stored()[0]!.requestId))
    await runs(200)
    await closesAndOpens()
    await runs(30_000, 500)
    expect(count('tabs:submitTip')).toBe(0)
    expect(books()).toEqual({
      signed: 1,
      accepted: 0,
      rows: ['closed'],
      stored: [],
    })
  })

  it('a kept tip whose "Send" is pressed meanwhile stays kept, and goes out once on the next "Send"', async () => {
    await opens()
    server.late = { prepare: 50, sign: 500, submit: 100 }
    await press()
    await runs(200)
    await nobodyIsHere()
    await runs(1_000)
    await shows('current')
    await usable()
    const send = () =>
      act(async () => paymentsActions.sendWaiting(stored()[0]!.requestId))
    expect(books()).toMatchObject({ accepted: 0, stored: [[true, true]] })
    await has('closing')
    await runs(300)
    await send()
    await runs(300)
    await has('open')
    await runs(30_000, 500)
    expect(books()).toMatchObject({
      signed: 1,
      accepted: 0,
      stored: [[true, true]],
    })
    await send()
    await runs(3_000)
    // The same prepare and its voucher, in the name of the press that sent it.
    expect(books()).toMatchObject({ signed: 2, accepted: 1, stored: [] })
    expect(server.signed.size).toBe(1)
  })

  it('a kept tip whose "Send" waits in line behind another one ends too', async () => {
    await opens()
    server.late = { prepare: 50, sign: 500, submit: 100 }
    await press()
    await runs(200)
    await nobodyIsHere()
    await runs(1_000)
    await shows('current')
    await usable()
    expect(books()).toMatchObject({ accepted: 0, stored: [[true, true]] })
    server.late = { prepare: 50, sign: 0, submit: 4_000 }
    await press('other')
    await runs(500)
    await act(async () => paymentsActions.sendWaiting(stored()[0]!.requestId))
    await runs(300)
    expect(books()).toMatchObject({ signed: 2, accepted: 1 })
    await closesAndOpens()
    await runs(30_000, 500)
    expect(phase('other')).toBe('sent')
    expect(books()).toEqual({
      signed: 2,
      accepted: 1,
      rows: ['closed', 'accepted'],
      stored: [],
    })
    await nextIsOneTip()
  })
})

describe('a tip on its way as somebody else is named, and then the first session again', () => {
  it.each([
    ['its prepare is out', 'open', { prepare: 4_000 }, 0],
    ['its prepare is out', 'none', { prepare: 4_000 }, 0],
    ['it is being signed', 'open', { sign: 4_000 }, 1],
    ['it is being signed', 'none', { sign: 4_000 }, 1],
  ])(
    'goes out only on its reader\'s own press on "Send": %s, and their balance is "%s"',
    async (_when, status, late, signed) => {
      await opens()
      server.late = { prepare: 50, sign: 0, submit: 100, ...late }
      await press()
      await runs(500)
      server.status = status
      await shows('current', B)
      await runs(1_000)
      server.status = 'open'
      await shows('current', A)
      await runs(30_000, 500)
      expect(count('tabs:submitTip')).toBe(0)
      expect(books()).toMatchObject({ signed, accepted: 0 })
    }
  )
})

describe('a tip on its way as its reader signs in again, and then the first session is back', () => {
  it.each([
    ['its prepare is out', { prepare: 4_000 }, 1],
    ['it is being signed', { sign: 4_000 }, 2],
  ])(
    'goes out only on its reader\'s own press on "Send": %s',
    async (_when, late, signed) => {
      await opens()
      server.late = { prepare: 50, sign: 0, submit: 100, ...late }
      await press()
      await runs(500)
      await shows('current', A_AGAIN)
      await runs(1_000)
      await shows('current', A)
      await runs(30_000, 500)
      expect(count('tabs:submitTip')).toBe(0)
      expect(stored()).toMatchObject([{ waiting: true }])
      server.late = { prepare: 50, sign: 0, submit: 100 }
      await act(async () => paymentsActions.sendWaiting(stored()[0]!.requestId))
      await runs(3_000)
      // "Send" is a press of its own: what an earlier one signed never left,
      // and is used again for the same prepare. One submit, one tip.
      expect(books()).toEqual({
        signed,
        accepted: 1,
        rows: ['accepted'],
        stored: [],
      })
      expect(server.signed.size).toBe(1)
      expect(count('tabs:submitTip')).toBe(1)
    }
  )
})

describe.each([
  [
    'signed here, and it never left',
    async () => {
      server.late = { prepare: 50, sign: 500, submit: 100 }
      await press()
      await runs(200)
      await nobodyIsHere()
      await runs(1_000)
      await shows('current')
    },
    'failed',
  ],
  [
    'not signed yet as its reader signed in again',
    async () => {
      server.late = { prepare: 4_000, sign: 0, submit: 100 }
      await press()
      await runs(500)
      await shows('current', A_AGAIN)
      await runs(4_000)
    },
    // Another session: nothing of the last one stands on its buttons.
    'idle',
  ],
])('"Send" on a tip that waits in Balance: %s', (_kind, waits, stands) => {
  let watch: (() => void) | null = null
  const closesBalance = () => {
    watch?.()
    watch = null
  }
  /** The reader is in Balance, and the tip waits there. The article with its
   * button is left (`leaves`), or stands behind Balance. */
  const keeps = async (leaves = true) => {
    await opens()
    await waits()
    await usable()
    expect(phase()).toBe(stands)
    server.late = { prepare: 50, sign: 0, submit: 100 }
    watch = paymentsActions.watch('reader')
    if (leaves)
      act(() => {
        for (const id of ['control', 'other']) paymentsActions.unregister(id)
      })
    await draw()
    expect(stored()).toMatchObject([{ waiting: true }])
    expect(books().accepted).toBe(0)
    server.calls = []
    return stored()[0]!.requestId
  }
  afterEach(() => {
    closesBalance()
    earlierEnds.keepOnly(null)
  })
  const send = (id: string) => act(async () => paymentsActions.sendWaiting(id))
  const missed = () => paymentsStore.get().missedSends
  /** What Balance says of tips that it does not list by themselves. */
  const told = () =>
    earlierEnds.inBalance(server.pair).map(({ entry, outcome }) => {
      expect(entry.meta).toMatchObject({ articleTitle: 'An article' })
      return outcome
    })
  /** The ids it says that under: a receipt that is open finds its tip by the
   * last one. */
  const toldUnder = () =>
    earlierEnds.inBalance(server.pair).map(({ entry }) => entry.requestId)
  const balanceIsLeft = async () => {
    await act(async () => {
      closesBalance()
      earlierEnds.leftBalance()
    })
    await draw()
  }
  const balanceOpens = async () => {
    await act(async () => {
      watch = paymentsActions.watch('reader')
    })
    await draw()
  }
  /** What the bar of the article has to say of an earlier tip. */
  const inBar = () =>
    earlierEnds.forBar(server.pair, ARTICLE, {})?.outcome ?? null
  /** The tip gets a new id, as the answer to a prepare from before it waited
   * gives it one. */
  const getsNewId = (id: string) => {
    const next = crypto.randomUUID()
    const [tip] = stored()
    pageOutbox().update(id, {
      requestId: next,
      originId: tip!.originId ?? id,
      pastIds: idsOf(tip!).slice(1),
      replacesRequestId: id,
      submit: undefined,
    })
    return next
  }
  /** What was asked for, signed or sent. The server may still be asked how an
   * earlier sending of the tip ended. */
  const sends = () =>
    server.calls.filter((name) => name !== 'tabs:checkTipRequests')
  const isKept = (id: string) => {
    expect(stored()).toMatchObject([{ requestId: id, waiting: true }])
    expect(books()).toMatchObject({ signed: 0, accepted: 0 })
    expect(told()).toEqual([])
  }
  const isSentOnce = () => {
    expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
    expect(missed()).toEqual({})
    expect(told()).toEqual([])
  }
  /** What comes of a "Send" whose tip needs a new prepare: the old one is
   * closed, or of a session that ended. A tip that was not signed yet goes out
   * once. For one that was, nothing new is signed: it is asked about until the
   * server has closed the new prepare too, and ends as not sent. */
  const goesOrEnds = async () => {
    await runs(3_000)
    if (stands === 'idle') return isSentOnce()
    let last = ''
    const isAskedAbout = () => {
      last = stored()[0]!.requestId
      expect(books()).toEqual({
        signed: 0,
        accepted: 0,
        rows: ['closed', 'open'],
        stored: [[false, false]],
      })
      expect(missed()).toEqual({})
      expect(told()).toEqual([])
    }
    isAskedAbout()
    await runs(300_000, 1_000)
    isAskedAbout()
    for (let s = 0; stored().length > 0 && s < 900; s++)
      await runs(1_000, 1_000)
    await runs(60_000, 1_000)
    expect(count('tabs:submitTip')).toBe(0)
    expect(books()).toEqual({
      signed: 0,
      accepted: 0,
      rows: ['closed', 'closed'],
      stored: [],
    })
    expect(missed()).toEqual({})
    expect(told()).toEqual(['not-sent'])
    expect(toldUnder()).toEqual([last])
    await act(async () => registers())
    await nextIsOneTip()
  }

  it('is one tip, and nothing more is said', async () => {
    const id = await keeps()
    await send(id)
    await runs(3_000)
    isSentOnce()
    await runs(400_000, 1_000)
    isSentOnce()
  })

  it('while the balance closes: nothing is sent, and it is said. Nothing goes by itself later, and the next press is one tip', async () => {
    const id = await keeps()
    await has('closing')
    await runs(300)
    await send(id)
    expect(missed()).toEqual({ [id]: true })
    await runs(300)
    await has('open')
    await runs(11_000)
    isKept(id)
    expect(missed()).toEqual({ [id]: true })
    await send(id)
    expect(missed()).toEqual({})
    await runs(3_000)
    isSentOnce()
  })

  it('and the withdrawal comes before the engine takes the press: nothing is sent, and it is said', async () => {
    const id = await keeps()
    await act(async () => {
      paymentsActions.sendWaiting(id)
      server.status = 'closing'
    })
    await draw()
    await runs(1_000)
    expect(books().accepted).toBe(0)
    // Taken before the page heard of it, or not taken: never both, and never
    // without a word.
    const says = [Object.keys(missed()).length, told().length]
    expect(says).toEqual(stored().length === 1 ? [1, 0] : [0, 1])
  })

  it('and its reader signs in again before the engine takes the press: nothing is sent, and it is said. The next "Send" is one tip, or none where it was signed before', async () => {
    const id = await keeps()
    const next = `${A.split('|')[0]}|session-9`
    await act(async () => {
      paymentsActions.sendWaiting(id)
      writeToken(next)
      paymentsStore.readSession()
    })
    await shows('current', next)
    await runs(2_000)
    isKept(id)
    expect(missed()).toEqual({ [id]: true })
    await send(id)
    await goesOrEnds()
  })

  describe('pressed in a new session of its reader that the server has not answered yet', () => {
    const next = `${A.split('|')[0]}|session-9`
    /** The token names it, and the engine still answers for the last one. */
    const named = (pair: string) =>
      act(async () => {
        writeToken(pair)
        paymentsStore.readSession()
      })
    /** As a passkey sign-in on this page leaves it: the last figures are held,
     * so "Send" stands. */
    const inBetween = async () => {
      const id = await keeps()
      const over = holdFigures(A.split('|')[0]!)
      await named(next)
      over()
      const { owner } = paymentsStore.get()
      const { balance } = figuresOf(paymentsStore.get())
      expect([owner, balanceStop(balance!)]).toEqual([null, null])
      return id
    }
    const waits = () =>
      paymentsStore.get().waitingSends.map(({ requestId }) => requestId)

    it('waits for the answer: one tip, or none where it was signed before', async () => {
      const id = await inBetween()
      await send(id)
      await runs(1_000)
      expect([waits(), missed()]).toEqual([[id], {}])
      expect(server.calls).toEqual([])
      await shows('current', next)
      await goesOrEnds()
    })

    it('twice: the same press, with one end', async () => {
      const id = await inBetween()
      await send(id)
      await runs(500)
      await send(id)
      expect(waits()).toEqual([id])
      await shows('current', next)
      await goesOrEnds()
    })

    it('and the answer takes longer than its limit: that press sends nothing, and it is said. The next one goes on', async () => {
      const id = await inBetween()
      await send(id)
      await runs(TAP_WAIT_MS - 100)
      expect(missed()).toEqual({})
      await runs(100)
      expect([waits(), missed()]).toEqual([[], { [id]: true }])
      await shows('current', next)
      await runs(11_000)
      isKept(id)
      expect(missed()).toEqual({ [id]: true })
      await send(id)
      await goesOrEnds()
    })

    it('and somebody else comes after that limit: it is not said to them, and no later session of its reader sends it', async () => {
      const id = await inBetween()
      await send(id)
      await runs(TAP_WAIT_MS)
      expect([waits(), missed()]).toEqual([[], { [id]: true }])
      await named(B)
      await shows('current', B)
      await runs(5_000)
      expect([missed(), told()]).toEqual([{}, []])
      await named(next)
      await shows('current', next)
      await runs(11_000)
      expect(missed()).toEqual({})
      expect(count('tabs:submitTip')).toBe(0)
      isKept(id)
    })

    it('and one more session comes before the answer: nothing is sent, and it is said', async () => {
      const id = await inBetween()
      await send(id)
      const last = `${A.split('|')[0]}|session-10`
      await named(last)
      await shows('current', last)
      await runs(11_000)
      isKept(id)
      expect(missed()).toEqual({ [id]: true })
    })

    it('and another wallet is linked before the answer: nothing is sent from that one, and it is said', async () => {
      const id = await inBetween()
      await send(id)
      server.wallet = server.toldWallet = 'GNEW'
      await shows('current', next)
      await runs(11_000)
      expect([waits(), sends()]).toEqual([[], []])
      isKept(id)
      expect(missed()).toEqual({ [id]: true })
    })

    it('and somebody else comes before the answer: nothing is sent, and nothing is said to them', async () => {
      const id = await inBetween()
      await send(id)
      await named(B)
      await shows('current', B)
      await runs(5_000)
      expect(waits()).toEqual([])
      expect(count('tabs:submitTip')).toBe(0)
      expect(missed()).toEqual({})
      expect(told()).toEqual([])
    })
  })

  it('held down as another wallet is linked: nothing is sent, and it is said', async () => {
    const id = await keeps()
    const down = { steady: performance.now(), wall: Date.now() }
    await runs(100)
    server.wallet = server.toldWallet = 'GNEW'
    await runs(500)
    await act(async () => paymentsActions.sendWaiting(id, down))
    await runs(11_000)
    expect(sends()).toEqual([])
    isKept(id)
    expect(missed()).toEqual({ [id]: true })
  })

  it('pressed as the page already names somebody else: nothing is sent, and nothing is said to them or later to its reader', async () => {
    const id = await keeps()
    await act(async () => {
      writeToken(B)
      paymentsStore.readSession()
    })
    await send(id)
    // The press is that session's: the engine answering for it takes it.
    expect(paymentsStore.get().waitingSends).toMatchObject([
      { requestId: id, pair: B },
    ])
    await shows('current', B)
    await runs(5_000)
    expect(paymentsStore.get().waitingSends).toEqual([])
    expect([missed(), told()]).toEqual([{}, []])
    const next = `${A.split('|')[0]}|session-9`
    await act(async () => {
      writeToken(next)
      paymentsStore.readSession()
    })
    await shows('current', next)
    await runs(11_000)
    expect(missed()).toEqual({})
    for (const call of ['tabs:prepareTip', 'tabs:submitTip'])
      expect(count(call)).toBe(0)
    isKept(id)
  })

  it('and the page looks at its session again before the engine takes the press: nothing is sent, and it is said', async () => {
    const id = await keeps()
    await act(async () => {
      paymentsActions.sendWaiting(id)
      paymentsStore.setAuth('loading')
    })
    await act(async () => paymentsStore.setAuth('signed-in'))
    await runs(2_000)
    isKept(id)
    expect(missed()).toEqual({ [id]: true })
    await send(id)
    await runs(3_000)
    isSentOnce()
  })

  it('and somebody else comes: nothing is sent, and nothing is said to them', async () => {
    const id = await keeps()
    await act(async () => {
      paymentsActions.sendWaiting(id)
      writeToken(B)
      paymentsStore.readSession()
    })
    await shows('current', B)
    await runs(5_000)
    expect(count('tabs:submitTip')).toBe(0)
    expect(missed()).toEqual({})
    expect(told()).toEqual([])
  })

  it('and the page has no engine for four seconds: that press sends nothing, and it is said', async () => {
    const id = await keeps()
    await act(async () => root.render(null))
    const passes = (ms: number) =>
      act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await passes(200)
    await send(id)
    await passes(TAP_WAIT_MS - 1)
    expect(missed()).toEqual({})
    await passes(1)
    expect(missed()).toEqual({ [id]: true })
    await passes(1_000)
    await runs(11_000)
    isKept(id)
    expect(missed()).toEqual({ [id]: true })
    await send(id)
    await runs(3_000)
    isSentOnce()
  })

  it('and the tip gets a new id before an engine takes the press: that press sends nothing, and it is said under the new id. The next one is one tip, or none where it was signed before', async () => {
    const id = await keeps()
    await act(async () => root.render(null))
    const passes = (ms: number) =>
      act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await passes(200)
    await send(id)
    await passes(1_000)
    const next = getsNewId(id)
    await passes(TAP_WAIT_MS)
    expect(missed()).toEqual({ [next]: true })
    await runs(11_000)
    isKept(next)
    expect(missed()).toEqual({ [next]: true })
    await send(next)
    expect(missed()).toEqual({})
    await goesOrEnds()
  })

  it('and is pressed again under a new id before an engine takes both: one tip, or none where it was signed before, and nothing is said of the first press', async () => {
    const id = await keeps()
    server.late.prepare = 1_000
    await act(async () => root.render(null))
    const passes = (ms: number) =>
      act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await passes(200)
    await send(id)
    await send(getsNewId(id))
    await runs(500)
    expect(stored()).toHaveLength(1)
    expect(stored()[0]!.waiting).toBeUndefined()
    expect(missed()).toEqual({})
    await goesOrEnds()
  })

  it.each([
    ['TAB_DAILY_LIMIT', 'not-sent'],
    ['TAB_OVER_BALANCE', 'not-sent'],
    ['TAB_PRICE_UNAVAILABLE', 'not-sent'],
    // Another tip of the same choice, and nobody knows its end yet.
    ['TAB_TIP_PENDING', 'lost'],
    ['TAB_FIRST_TIP_HELD', 'lost'],
  ])(
    'was taken, and the server refuses it with %s: Balance says so once, "%s"',
    async (code, outcome) => {
      const id = await keeps()
      server.refuses = code
      await send(id)
      await runs(3_000)
      expect(books()).toMatchObject({ signed: 0, accepted: 0, stored: [] })
      expect(missed()).toEqual({})
      expect(told()).toEqual([outcome])
      await runs(60_000, 500)
      expect(told()).toEqual([outcome])
      // Balance is left: it is said nowhere again.
      await act(async () => {
        closesBalance()
        earlierEnds.leftBalance()
      })
      await draw()
      await runs(5_000)
      expect(told()).toEqual([])
      expect(earlierEnds.forBar(server.pair, ARTICLE, {})).toBeNull()
    }
  )

  it('was taken, and the balance closes before the server answers: Balance says so once', async () => {
    const id = await keeps()
    server.late.prepare = 1_000
    await send(id)
    await runs(300)
    await closesAndOpens()
    await runs(20_000)
    expect(books()).toMatchObject({ signed: 0, accepted: 0, stored: [] })
    expect(missed()).toEqual({})
    expect(told()).toEqual(['stopped'])
    await act(async () => registers())
    await nextIsOneTip()
  })

  it('was taken, and nobody knows how it ended until the server says that it never came: Balance says so once', async () => {
    const id = await keeps()
    server.late.sign = 200
    await send(id)
    await runs(100)
    server.takesToken = false
    await runs(400_000, 1_000)
    expect(told()).toEqual([])
    expect(books()).toMatchObject({ accepted: 0, stored: [[false, true]] })
    server.takesToken = true
    await runs(330_000, 1_000)
    expect(books()).toMatchObject({ accepted: 0, stored: [] })
    expect(missed()).toEqual({})
    expect(told()).toEqual(['not-sent'])
  })

  it.each([
    [
      'nobody is here for a moment',
      { sign: 500 },
      async () => {
        await nobodyIsHere()
        await runs(1_000)
        await shows('current')
      },
      true,
    ],
    [
      'its reader signs in again',
      { prepare: 4_000 },
      async () => {
        await shows('current', `${A.split('|')[0]}|session-9`)
        await runs(4_000)
      },
      // A prepare of the session that ended is no use to the next "Send".
      false,
    ],
  ])(
    'was taken, and %s before it leaves: it waits again, and its press is said to have sent nothing',
    async (_what, late, happens, isOfUse) => {
      const id = await keeps()
      Object.assign(server.late, late)
      await send(id)
      await runs(200)
      expect(missed()).toEqual({})
      await happens()
      await runs(11_000)
      // Under the id that Balance has for it now: a fresh prepare gave it one.
      const [tip] = stored()
      expect(stored()).toEqual([tip])
      expect(tip!.waiting).toBe(true)
      expect(idsOf(tip!)).toContain(id)
      expect(books().accepted).toBe(0)
      expect(told()).toEqual([])
      expect(missed()).toEqual({ [tip!.requestId]: true })
      server.late = { prepare: 50, sign: 0, submit: 100 }
      await send(tip!.requestId)
      expect(missed()).toEqual({})
      if (!isOfUse) return goesOrEnds()
      await runs(3_000)
      expect(books()).toMatchObject({ accepted: 1, stored: [] })
      expect(missed()).toEqual({})
      expect(told()).toEqual([])
    }
  )

  // A prepare that the server has closed is no use, nor one of a session that
  // ended: its press goes on under a new id, and a later try knows only that. A
  // tip that was signed before has no voucher then: the next case has it.
  it.each(stands === 'idle' ? [false, true] : [false])(
    'was taken, its signed tip got no answer, and a later try is refused: Balance says so once (its prepare was closed before: %s)',
    async (closed) => {
      const id = await keeps()
      if (closed) {
        for (const row of server.rows.values()) row.state = 'closed'
        // The new prepare is there before the page hears how the old one ended.
        server.lateEnds = 1_000
      }
      server.submits = 'lost'
      await send(id)
      await runs(16_000)
      expect(stored()).toMatchObject([{ submit: { signature: 'signed' } }])
      const last = stored()[0]!.requestId
      expect(last === id).toBe(stands === 'failed' && !closed)
      expect(told()).toEqual([])
      server.submits = 'TAB_DAILY_LIMIT'
      await runs(12_000)
      expect(books()).toMatchObject({ accepted: 0, stored: [] })
      expect(missed()).toEqual({})
      expect(told()).toEqual(['not-sent'])
      expect(toldUnder()).toEqual([last])
      await runs(60_000, 500)
      expect(told()).toEqual(['not-sent'])
    }
  )

  it('is closed by the server a moment before its "Send", and the new prepare is there before the page hears so: one tip, or none where it was signed before', async () => {
    const id = await keeps()
    for (const row of server.rows.values()) row.state = 'closed'
    server.lateEnds = 1_000
    await send(id)
    await goesOrEnds()
  })

  // The other order. "Send" puts the voucher of a signed tip aside, and the page
  // asks at once how that one ended. Of a tip not signed yet it asks nothing.
  it('is closed by the server a moment before its "Send", and the page hears so first: a signed one ends there, and nothing of it leaves', async () => {
    const id = await keeps()
    for (const row of server.rows.values()) row.state = 'closed'
    await send(id)
    await runs(16_000)
    const ends = stands === 'failed'
    const isSo = () => {
      expect(count('tabs:submitTip')).toBe(ends ? 0 : 1)
      const sent = ends ? 0 : 1
      expect(books()).toMatchObject({
        signed: sent,
        accepted: sent,
        stored: [],
      })
      // Nor was it prepared again.
      if (ends) expect(books().rows).toEqual(['closed'])
      expect(missed()).toEqual({})
      expect(told()).toEqual(ends ? ['not-sent'] : [])
    }
    isSo()
    await runs(60_000, 500)
    isSo()
    await act(async () => registers())
    await nextIsOneTip()
  })

  it.each([false, true])(
    'is closed by the server first: it goes, and Balance says so once (its Send pressed in that moment: %s)',
    async (pressed) => {
      const id = await keeps()
      for (let s = 0; stored().length > 0 && s < 900; s++) await runs(1_000)
      expect(stored()).toEqual([])
      if (pressed) await send(id)
      await runs(5_000)
      expect(missed()).toEqual({})
      expect(told()).toEqual(['not-sent'])
      expect(
        earlierEnds.inBalance(server.pair).map(({ ids }) => ids.includes(id))
      ).toEqual([true])
      expect(books().accepted).toBe(0)
      await runs(60_000, 500)
      expect(told()).toEqual(['not-sent'])
    }
  )

  /** Balance is closed, and the server closes the tip that waited there. */
  const goesUnseen = async () => {
    await keeps()
    await balanceIsLeft()
    for (let s = 0; stored().length > 0 && s < 900; s++) await runs(1_000)
    expect(stored()).toEqual([])
    await runs(5_000)
    // No bar says it: that could stand under a tip that was sent since.
    expect(inBar()).toBeNull()
  }

  it('is closed by the server, Balance is not open, and its button does not come back: Balance says so once as it opens', async () => {
    await goesUnseen()
    await balanceOpens()
    expect(told()).toEqual(['not-sent'])
    expect(inBar()).toBeNull()
    await balanceIsLeft()
    await balanceOpens()
    expect(told()).toEqual([])
  })

  it.each([true, false])(
    'is closed by the server, Balance is not open, and somebody else comes: nothing is said to them, nor to its reader after them (they open Balance: %s)',
    async (opened) => {
      await goesUnseen()
      const its = server.pair
      await shows('current', B)
      await runs(1_000)
      if (opened) {
        await balanceOpens()
        expect(told()).toEqual([])
        await balanceIsLeft()
      }
      await shows('current', its)
      await runs(1_000)
      await balanceOpens()
      expect(told()).toEqual([])
    }
  )

  it('was refused, and the reader is back at the article by then: its button says so, and Balance does not', async () => {
    const id = await keeps()
    server.late.prepare = 1_000
    server.refuses = 'TAB_DAILY_LIMIT'
    await send(id)
    await runs(200)
    // The reader is at the article again: its button takes the tip up.
    await act(async () => {
      closesBalance()
      paymentsActions.register('again', { target: of(ARTICLE), meta })
    })
    await runs(300)
    expect(phase('again')).toBe('checking')
    await runs(3_000)
    expect(control('again')!.state).toMatchObject({
      phase: 'failed',
      code: 'TAB_DAILY_LIMIT',
    })
    expect(told()).toEqual([])
    expect(earlierEnds.forBar(server.pair, ARTICLE, {})).toBeNull()
  })

  describe('and the article stands behind Balance with its button', () => {
    it('is one tip: the button says so, and never that the tip was not sent. A press meanwhile sends nothing, and the next one is one tip', async () => {
      const id = await keeps(false)
      server.late.prepare = 1_000
      await send(id)
      await runs(200)
      expect(phase()).toBe('checking')
      await press()
      await runs(3_000)
      isSentOnce()
      expect(phase()).toBe('sent')
      await balanceIsLeft()
      await press()
      await runs(3_000)
      isSentOnce()
      await nextIsOneTip()
      expect(books().accepted).toBe(2)
    })

    it('and that button was pressed once more before: one tip, and the button says so', async () => {
      const id = await keeps(false)
      await press()
      await runs(3_000)
      // The one that waits is in the way of another.
      expect(control()!.state).toMatchObject({ code: 'TAB_TIP_PENDING' })
      server.calls = []
      await send(id)
      await runs(3_000)
      isSentOnce()
      expect(phase()).toBe('sent')
      await nextIsOneTip()
      expect(books().accepted).toBe(2)
    })

    it('a button that sends a tip of its own keeps to that one', async () => {
      const id = await keeps(false)
      server.late.prepare = 1_000
      await press()
      await runs(200)
      const own = control()!.state
      expect(own).toMatchObject({ phase: 'sending' })
      await send(id)
      await runs(100)
      expect(control()!.state).toEqual(own)
    })

    it('while the balance closes: nothing is sent, and the button offers the tip as before', async () => {
      const id = await keeps(false)
      const before = control()!.state
      await has('closing')
      await runs(300)
      await send(id)
      await runs(300)
      await has('open')
      await runs(11_000)
      isKept(id)
      expect(missed()).toEqual({ [id]: true })
      expect(control()!.state).toEqual(before)
    })

    it.each([
      ['TAB_DAILY_LIMIT', 'not-sent', 'TAB_DAILY_LIMIT'],
      ['TAB_TIP_PENDING', 'lost', 'TAB_TIP_PENDING'],
      // Another tip of its reader came between.
      ['TAB_TIP_CROSSED', 'stopped', 'NOT_SENT'],
    ])(
      'and the server refuses it with %s: Balance says so once, where the reader is, and the button says it too',
      async (refuses, outcome, code) => {
        const id = await keeps(false)
        server.refuses = refuses
        await send(id)
        await runs(3_000)
        expect(books()).toMatchObject({ signed: 0, accepted: 0, stored: [] })
        expect(told()).toEqual([outcome])
        expect(control()!.state).toMatchObject({ phase: 'failed', code })
        await balanceIsLeft()
        await runs(5_000)
        expect(told()).toEqual([])
        expect(earlierEnds.forBar(server.pair, ARTICLE, {})).toBeNull()
        server.refuses = null
        await nextIsOneTip()
        expect(books().accepted).toBe(1)
      }
    )

    it('a button that was refused another amount keeps its words', async () => {
      const id = await keeps(false)
      await act(async () => control()!.setAmount(200))
      server.refuses = 'TAB_DAILY_LIMIT'
      await press()
      await runs(1_000)
      const refused = control()!.state
      expect(refused).toMatchObject({ phase: 'failed', amount: { cents: 200 } })
      server.refuses = null
      server.calls = []
      await send(id)
      await runs(3_000)
      isSentOnce()
      expect(control()!.state).toEqual(refused)
    })
  })

  it('was refused, and Balance is not open: Balance says it once it opens, or before that the bar of the article where no button does', async () => {
    const id = await keeps()
    server.late.prepare = 1_000
    server.refuses = 'TAB_DAILY_LIMIT'
    await send(id)
    await balanceIsLeft()
    await runs(3_000)
    expect(stored()).toEqual([])
    expect(inBar()).toBe(stands === 'failed' ? null : 'not-sent')
    await balanceOpens()
    expect(told()).toEqual(['not-sent'])
    expect(inBar()).toBeNull()
  })

  it('was refused as the page had no engine for a moment: said once by the next one', async () => {
    const id = await keeps()
    server.late.prepare = 1_000
    server.refuses = 'TAB_DAILY_LIMIT'
    await send(id)
    await runs(200)
    await act(async () => root.render(null))
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)))
    expect(told()).toEqual([])
    await runs(3_000)
    expect(told()).toEqual(['not-sent'])
  })

  describe.each([
    ['the article', of(ARTICLE)],
    ['a line of it', LINE],
  ])('from another page, and the button of %s comes back', (_name, target) => {
    beforeEach(() => void (tipped = target))
    const leaves = async () => {
      await act(async () => paymentsActions.unregister('control'))
      await draw()
      expect(control()).toBeUndefined()
    }
    const comesBack = async () => {
      await act(async () => registers())
      await usable()
    }

    it('once the tip has ended: it does not say that the tip was not sent, and its next press is one tip', async () => {
      const id = await keeps(false)
      await leaves()
      await send(id)
      await runs(3_000)
      isSentOnce()
      await comesBack()
      expect(phase()).toBe(stands === 'failed' ? 'sent' : 'idle')
      await nextIsOneTip()
      expect(books().accepted).toBe(2)
    })

    it('while the tip is on its way, and once more after its end: it takes no press first, and then says that the tip was sent', async () => {
      const id = await keeps(false)
      server.late.prepare = 3_000
      await leaves()
      await send(id)
      await runs(200)
      await comesBack()
      expect(phase()).toBe('checking')
      await press()
      await runs(200)
      expect(books()).toMatchObject({ signed: 0, accepted: 0 })
      expect(stored()).toHaveLength(1)
      await leaves()
      await runs(9_000)
      isSentOnce()
      await comesBack()
      expect(phase()).toBe('sent')
      await nextIsOneTip()
      expect(books().accepted).toBe(2)
    })

    it('once the server has refused the tip: it says why, and its next press is one tip', async () => {
      const id = await keeps(false)
      server.refuses = 'TAB_DAILY_LIMIT'
      await leaves()
      await send(id)
      await runs(3_000)
      expect(books()).toMatchObject({ signed: 0, accepted: 0, stored: [] })
      await comesBack()
      expect(control()!.state).toMatchObject(
        stands === 'failed'
          ? { phase: 'failed', code: 'TAB_DAILY_LIMIT' }
          : { phase: 'idle' }
      )
      server.refuses = null
      await nextIsOneTip()
      expect(books().accepted).toBe(1)
    })

    it('once the server has refused the tip, with Balance closed by then: it says why, and nothing says so again after its next press', async () => {
      const id = await keeps(false)
      server.late.prepare = 1_000
      server.refuses = 'TAB_DAILY_LIMIT'
      await leaves()
      await send(id)
      await balanceIsLeft()
      await runs(3_000)
      expect(books()).toMatchObject({ signed: 0, accepted: 0, stored: [] })
      // A button of the last session says nothing: there it is the bar.
      const bar = stands === 'failed' ? null : 'not-sent'
      expect(inBar()).toBe(bar)
      await comesBack()
      expect(control()!.state).toMatchObject(
        bar ? { phase: 'idle' } : { phase: 'failed', code: 'TAB_DAILY_LIMIT' }
      )
      expect(inBar()).toBe(bar)
      server.refuses = null
      await nextIsOneTip()
      expect(books().accepted).toBe(1)
      expect(inBar()).toBe(bar)
      await balanceOpens()
      expect(told()).toEqual(bar ? [bar] : [])
    })

    it('once the server has refused the tip, and Balance opens before that: both say it, each once', async () => {
      const id = await keeps(false)
      server.late.prepare = 1_000
      server.refuses = 'TAB_DAILY_LIMIT'
      await leaves()
      await send(id)
      await balanceIsLeft()
      await runs(3_000)
      expect(books()).toMatchObject({ signed: 0, accepted: 0, stored: [] })
      await balanceOpens()
      expect(told()).toEqual(['not-sent'])
      await balanceIsLeft()
      await comesBack()
      expect(control()!.state).toMatchObject(
        stands === 'failed'
          ? { phase: 'failed', code: 'TAB_DAILY_LIMIT' }
          : { phase: 'idle' }
      )
      expect(inBar()).toBeNull()
      server.refuses = null
      await nextIsOneTip()
      expect(books().accepted).toBe(1)
      expect(inBar()).toBeNull()
      await balanceOpens()
      expect(told()).toEqual([])
    })

    it('once the server has closed the tip, with Balance closed: it says so, or else Balance does as it opens', async () => {
      await keeps(false)
      await leaves()
      await balanceIsLeft()
      for (let s = 0; stored().length > 0 && s < 900; s++)
        await runs(1_000, 500)
      await runs(5_000)
      expect(stored()).toEqual([])
      await comesBack()
      const says = stands === 'failed'
      expect(control()!.state).toMatchObject(
        says ? NOT_SENT : { phase: 'idle' }
      )
      // No bar says it: that could stand under a tip that was sent since.
      expect(inBar()).toBeNull()
      await balanceOpens()
      expect(told()).toEqual(says ? [] : ['not-sent'])
      await balanceIsLeft()
      await balanceOpens()
      expect(told()).toEqual([])
      await nextIsOneTip()
      expect(books().accepted).toBe(1)
    })

    it('and was pressed once more before it left: it says that the tip was sent', async () => {
      const id = await keeps(false)
      await press()
      await runs(3_000)
      expect(control()!.state).toMatchObject({ code: 'TAB_TIP_PENDING' })
      server.calls = []
      await leaves()
      await send(id)
      await runs(3_000)
      isSentOnce()
      await comesBack()
      expect(phase()).toBe('sent')
      await nextIsOneTip()
      expect(books().accepted).toBe(2)
    })

    it('and was refused another amount before it left: it keeps its words', async () => {
      const id = await keeps(false)
      await act(async () => control()!.setAmount(200))
      server.refuses = 'TAB_DAILY_LIMIT'
      await press()
      await runs(1_000)
      const refused = control()!.state
      expect(refused).toMatchObject({ phase: 'failed', amount: { cents: 200 } })
      server.refuses = null
      server.calls = []
      await leaves()
      await send(id)
      await runs(3_000)
      isSentOnce()
      await comesBack()
      expect(control()!.state).toEqual(refused)
    })
  })
})

// The number says only that something came between. The server adds, where it
// can prove it, that this was a tip for the very same choice, and was sent.
it.each([
  ['and nothing more is known', {}, PRESS_SENT_NOTHING, ['stopped']],
  ['for the same choice, and sent', { earlierTipSent: true }, EARLIER_SENT, []],
])(
  'a tip pressed in the bar, sent from Balance later, and stopped there as another tip came between, %s: the bar says so and nothing about a charge, nothing goes by itself, and a press after "Keep reading" is one tip',
  async (_what, proof, words, rows) => {
    withBar = true
    await opens()
    await runs(2_000)
    server.late = { prepare: 50, sign: 500, submit: 100 }
    await tap()
    await runs(200)
    await nobodyIsHere()
    await runs(1_000)
    await shows('current')
    await usable()
    const [waits] = stored()
    expect(waits).toMatchObject({ waiting: true })
    // The reader opens Balance over the article, and presses "Send" there.
    const closes = paymentsActions.watch('reader')
    await draw()
    server.refuses = 'TAB_TIP_CROSSED'
    server.proves = { tipRevision: numberNow(), ...proof }
    await act(async () => paymentsActions.sendWaiting(waits!.requestId))
    await runs(3_000)
    expect(books()).toMatchObject({ accepted: 0, stored: [] })
    expect(count('tabs:submitTip')).toBe(0)
    expect(
      earlierEnds.inBalance(server.pair).map(({ outcome }) => outcome)
    ).toEqual(rows)
    // The list as Balance draws it. One that was sent is there by itself.
    expect(
      paymentsStore.get().readerActivity?.withNotSent?.items ?? []
    ).toMatchObject(
      rows.map(() => ({ status: 'not-paid', notSent: true, stopped: true }))
    )
    await act(async () => {
      closes()
      earlierEnds.leftBalance()
    })
    await draw()
    await runs(2_000)
    expect(host.textContent).toContain(words)
    expect(host.textContent).not.toMatch(/charged|try again/i)
    // Nothing goes out by itself after it.
    await runs(60_000, 500)
    expect(books()).toMatchObject({ accepted: 0, stored: [] })
    server.refuses = null
    expect(button()!.textContent).toContain('Keep reading')
    await tap()
    await runs(1_500)
    expect(books()).toMatchObject({ accepted: 0, stored: [] })
    await tap()
    await runs(3_000)
    expect(books()).toMatchObject({ accepted: 1, stored: [] })
  }
)

// Its article is not on the page as it ends, and the button that comes back is
// of another session: it knows nothing of this tip. So the row for earlier tips
// says it.
it('a tip from before its reader signed in again, sent from Balance and stopped there as another tip came between: the bar of its article says so as it opens again, and nothing about a charge. Its next press is one tip', async () => {
  withBar = true
  await opens()
  await runs(2_000)
  server.late = { prepare: 4_000, sign: 0, submit: 100 }
  await tap()
  await runs(500)
  await shows('current', A_AGAIN)
  await runs(4_000)
  const [waits] = stored()
  expect(waits).toMatchObject({ waiting: true })
  // The reader leaves the article, and presses "Send" in Balance.
  withBar = false
  act(() => {
    for (const id of ['control', 'other']) paymentsActions.unregister(id)
  })
  const closes = paymentsActions.watch('reader')
  await draw()
  expect(button()).toBeNull()
  server.late.prepare = 1_000
  server.refuses = 'TAB_TIP_CROSSED'
  server.proves = { tipRevision: numberNow() }
  await act(async () => paymentsActions.sendWaiting(waits!.requestId))
  await runs(300)
  // Balance is closed before the answer comes.
  await act(async () => {
    closes()
    earlierEnds.leftBalance()
  })
  await draw()
  await runs(3_000)
  expect(books()).toMatchObject({ accepted: 0, stored: [] })
  withBar = true
  await draw()
  await runs(2_000)
  expect(host.textContent).toContain(PRESS_SENT_NOTHING)
  expect(host.textContent).not.toMatch(/charged|try again/i)
  await runs(60_000, 500)
  expect(host.textContent).toContain(PRESS_SENT_NOTHING)
  expect(books()).toMatchObject({ accepted: 0, stored: [] })
  expect(count('tabs:submitTip')).toBe(0)
  server.refuses = null
  await tap()
  await runs(3_000)
  expect(books()).toMatchObject({ accepted: 1, stored: [] })
  expect(host.textContent).not.toContain(PRESS_SENT_NOTHING)
})

describe.each([
  ['', 0],
  [', and storage refuses once to put it aside', 1],
])(
  'another wallet is linked in another tab while a tip of the bar is on its way%s',
  (_storage, nth) => {
    beforeEach(() => storage.refuse(nth))
    afterEach(() => storage.refuse(0))
    /** The page put the tip aside once, and storage refused that or took it. */
    const wasPutAside = () => {
      expect(storage.marks.asked).toBeGreaterThan(0)
      expect(storage.marks.refused).toBe(nth)
    }
    const NEW = 'GNEW'
    const OLD = `G${A.split('|')[0]}`
    const told = async () => {
      server.toldWallet = NEW
      server.story.push(`told of ${NEW}`)
      await draw()
    }
    const pressed = async () => {
      withBar = true
      await opens()
      await runs(2_000)
      await tap()
      await runs(100)
      server.wallet = NEW
    }
    /** The page stays open for longer than its tips take to run again. */
    const nothingWent = async (story: string[]) => {
      await runs(25_000)
      expect(server.story).toEqual(story)
      expect(books()).toMatchObject({ signed: 0, accepted: 0 })
      expect(host.textContent).toContain(PRESS_SENT_NOTHING)
      expect(host.textContent).not.toMatch(/charged|try again/i)
      expect(button()!.textContent).toContain('Keep reading')
    }
    /** A new press by its reader is one tip, from the wallet that is linked. */
    const nextIsOneFromTheNew = async () => {
      server.reach = 0
      server.story = []
      await tap()
      await runs(1_500)
      expect(server.story).toEqual([])
      await tap()
      await runs(3_000)
      expect(server.story).toEqual([
        `prepare for ${NEW}`,
        `sign for ${NEW}`,
        `submit for ${NEW}`,
      ])
      await runs(25_000)
      expect(server.story).toHaveLength(3)
      expect(accepted().map(([, { wallet }]) => wallet)).toEqual([NEW])
    }

    it('the page hears of it before the refusal: that press sends nothing, and the bar says so', async () => {
      server.reach = 300
      await pressed()
      await told()
      await nothingWent([`prepare for ${OLD}`, `told of ${NEW}`, 'refused'])
      wasPutAside()
      await nextIsOneFromTheNew()
    })

    it('the refusal comes first: the same', async () => {
      server.reach = 300
      await pressed()
      await runs(1_000)
      expect(server.story).toEqual([`prepare for ${OLD}`, 'refused'])
      await told()
      await nothingWent([`prepare for ${OLD}`, 'refused', `told of ${NEW}`])
      // That tip had its end before: nothing was there to put aside.
      expect(storage.marks.asked).toBe(0)
      await nextIsOneFromTheNew()
    })

    it('a finger that is down on the button meanwhile sends nothing as it comes up, and the next press is one tip', async () => {
      withBar = true
      await opens()
      await runs(2_000)
      await act(async () => {
        button()!.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true })
        )
      })
      await runs(200)
      server.wallet = NEW
      await told()
      await usable()
      await act(async () => {
        button()!.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true })
        )
        button()!.dispatchEvent(
          new MouseEvent('click', { bubbles: true, detail: 1 })
        )
      })
      await runs(12_000)
      expect(server.story).toEqual([`told of ${NEW}`])
      expect(button()!.textContent).toBe('Wallet changed. Tip $1')
      expect(said()).toContain(
        'Your linked wallet changed. This press sent nothing.'
      )
      expect(said()).not.toContain('An earlier tip may have gone through')
      await tap()
      await runs(3_000)
      expect(server.story.slice(1)).toEqual([
        `prepare for ${NEW}`,
        `sign for ${NEW}`,
        `submit for ${NEW}`,
      ])
    })

    it('the tip had been prepared for the wallet before: that press sends nothing, and the bar says so', async () => {
      server.late.prepare = 500
      await pressed()
      await told()
      await nothingWent([`prepare for ${OLD}`, `told of ${NEW}`])
    })

    it('the voucher is made while the page hears of it: it never leaves, and the bar says so', async () => {
      server.late = { prepare: 50, sign: 1_500, submit: 100 }
      withBar = true
      await opens()
      await runs(2_000)
      await tap()
      await runs(600)
      expect(server.story).toEqual([`prepare for ${OLD}`, `sign for ${OLD}`])
      server.wallet = NEW
      await told()
      await runs(25_000)
      expect(server.story).toEqual([
        `prepare for ${OLD}`,
        `sign for ${OLD}`,
        `told of ${NEW}`,
      ])
      expect(books()).toMatchObject({ signed: 1, accepted: 0 })
      expect(host.textContent).toContain(PRESS_SENT_NOTHING)
      expect(host.textContent).not.toMatch(/charged|try again/i)
      wasPutAside()
    })

    it('a press on "Send" in Balance then is one tip, from the new wallet', async () => {
      server.reach = 300
      await pressed()
      await told()
      await runs(25_000)
      server.reach = 0
      server.story = []
      server.late.prepare = 50
      const [waits] = pageOutbox().list(A.split('|')[0]!)
      wasPutAside()
      expect(waits?.waiting).toBe(true)
      await act(async () => paymentsActions.sendWaiting(waits!.requestId))
      await runs(3_000)
      expect(server.story).toEqual([
        `prepare for ${NEW}`,
        `sign for ${NEW}`,
        `submit for ${NEW}`,
      ])
      expect(accepted().map(([, { wallet }]) => wallet)).toEqual([NEW])
    })

    it('a signed one that arrived is never called unsent: with its answer lost, the bar says how it ends', async () => {
      server.submits = 'unanswered'
      withBar = true
      await opens()
      await runs(2_000)
      await tap()
      await runs(1_000)
      expect(accepted()).toHaveLength(1)
      server.wallet = NEW
      await told()
      server.submits = null
      for (let second = 0; second < 40; second++) {
        await runs(1_000)
        expect(host.textContent).not.toContain(PRESS_SENT_NOTHING)
        expect(host.textContent).not.toMatch(/charged|try again/i)
      }
      // It is asked about, and never put aside.
      expect(storage.marks.asked).toBe(0)
      expect(server.story.filter((what) => what.includes(NEW))).toEqual([
        `told of ${NEW}`,
      ])
      expect(books()).toMatchObject({ signed: 1, accepted: 1, stored: [] })
      expect(host.textContent).toContain('Sent $1')
    })

    it('a signed one that never arrived is refused by the server, and goes no other way: the next press is one tip from the new wallet', async () => {
      server.submits = 'lost'
      await pressed()
      await runs(1_000)
      await told()
      server.submits = null
      for (let second = 0; second < 40; second++) {
        await runs(1_000)
        expect(host.textContent).not.toContain(PRESS_SENT_NOTHING)
        expect(host.textContent).not.toContain('Sent $1')
      }
      expect(server.story).toEqual([
        `prepare for ${OLD}`,
        `sign for ${OLD}`,
        `told of ${NEW}`,
        `submit for ${OLD}`,
        'stale',
      ])
      expect(storage.marks.asked).toBe(0)
      expect(books()).toMatchObject({ signed: 1, accepted: 0, stored: [] })
      expect(host.textContent).toContain('You were not charged')
      server.story = []
      await tap()
      await runs(25_000)
      // The id of the closed one makes no tip; the same press asks once more.
      expect(server.story).toEqual([
        `prepare for ${NEW}`,
        `prepare for ${NEW}`,
        `sign for ${NEW}`,
        `submit for ${NEW}`,
      ])
      expect(accepted().map(([, { wallet }]) => wallet)).toEqual([NEW])
    })
  }
)
