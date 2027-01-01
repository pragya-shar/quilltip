// @vitest-environment happy-dom
/// <reference types="vite/client" />
/**
 * A page that slept through its reader's withdrawal, and the server that knows
 * of it. The reader pressed before; the withdrawal began and was cancelled
 * while nobody looked. That tip is never sent, the page says so, nothing goes
 * by itself after it, and the next press is one tip. A tip that was accepted
 * before is still told as sent. The same for a server where an operator holds
 * back new tips (`TAB_NEW_TIPS_PAUSED`). And for a page that told of a saved
 * first tip, where the server was not told so (`untoldSavedTip`).
 *
 * The real bar, engine, queue and tip flow in a page, against the real public
 * functions (`noteClosingEnd` in convex/lib/chain/tabLedger.ts): each answer
 * is the server's own. Only the network between the two, the browser's key and
 * the way a page subscribes to a query are stand-ins.
 */
import { act as reactAct, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { convexTest } from 'convex-test'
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
import { forgetEngineMemory } from '../../components/payments/PaymentsEngine'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { firstTipKit } from '../../components/read/firstTipKit'
import {
  EARLIER_SENT,
  PRESS_SENT_NOTHING,
} from '../../components/read/refusalWords'
import { TipBar } from '../../components/read/TipBar'
import { tipStops } from '../../components/read/tipStops'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import {
  DAY_LEDGERS,
  LEDGER_SECONDS,
  TAB_PREPARE_TTL_MS,
  TIP_CLOSED_MARGIN_MS,
} from '../../convex/lib/chain/tabLedger'
import { bytesToHex } from '../../convex/lib/chain/ids'
import { START_TEXT, renewRevisions } from '../../convex/lib/chain/tipRevision'
import {
  PrivateView,
  VisiblePair,
  type Visibility,
} from '../../lib/auth/privateView'
import {
  FIRST_TIP_FOR_MS,
  pressTooOld,
} from '../../lib/payments/firstTipRequest'
import { leftTips } from '../../lib/payments/leftTips'
import { pageLoad } from '../../lib/payments/pageLoad'
import { noteResult } from '../../lib/payments/pressAfterResult'
import type { QueueSigner } from '../../lib/payments/send-queue'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import { saidSavedTips } from '../../lib/payments/saidSavedTips'
import { OUTBOX_KEY } from '../../lib/payments/storedTips'
import { sendBalanceTip } from '../../lib/payments/tip'
import { publicKeyOf } from '../../lib/stellar/v2/tab/encoding'
import { firstTip, firstTipWriter } from '../../shell/firstTip'
import { freshWebLocks } from '../payments/freshLocks'
import { writeToken } from '../payments/sessionToken'
import { lineActsFirst, noKeep } from '../read/lineActsFirst'
import { pageOf } from './fixtures/pageCaller'
import {
  HIGHLIGHT,
  LEDGER,
  READER,
  T0,
  TAB,
  XLM,
  declareKey,
  ev,
  ingest,
  modules,
  receiptStatuses,
  seed,
  setLedger,
  sign as signed,
  toSign,
  withTabEnv,
  type Prepared,
} from './tab-kit'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/** As the live site is built: a newcomer's first tip is on. */
vi.hoisted(() => (process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'))
/** The page's side of the wire. */
const page = vi.hoisted(() => ({
  /** The server's functions, called as this page's session. */
  send: null as null | {
    query: (fn: never, args: never) => Promise<unknown>
    mutation: (fn: never, args: never) => Promise<unknown>
  },
  /** What the page subscribed to, and what it was last told. */
  asked: new Map<string, { fn: unknown; args: unknown }>(),
  told: new Map<string, unknown>(),
  /** Reads whose answer has not come to this page yet. */
  unread: new Set<string>(),
  calls: [] as string[],
  /** How long a call is on its way to the server, and how long this browser
   * takes to sign. */
  late: {} as Record<string, number>,
  /** Calls that never arrive, and calls whose answer is lost: the page waits
   * for it, or is told that the connection failed. */
  lost: {
    call: new Set<string>(),
    answer: new Map<string, 'waits' | 'fails'>(),
  },
  /** The article under the id the page has, and under the server's. */
  ids: ['', ''] as [string, string],
}))
const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb'
const after = (ms = 0) => new Promise((done) => setTimeout(done, ms))
/** The real clock: the server's functions hash and take real turns. */
const realTimeout = globalThis.setTimeout
const turn = () => new Promise((done) => realTimeout(done, 0))
/** The test server's ids have no form that a page takes for one. */
const swapped = <V>(value: V, from: string, to: string): V =>
  JSON.parse(JSON.stringify(value ?? null), (_key, each) =>
    each === from ? to : each
  )

vi.mock('convex/react', async () => {
  const none = { results: [], status: 'Exhausted', loadMore: () => {} }
  return (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
    useQuery: (fn: unknown, args: unknown) => {
      if (args === 'skip') return undefined
      const key = `${getFunctionName(fn as never)}|${JSON.stringify(args)}`
      page.asked.set(key, { fn, args })
      return page.told.get(key)
    },
    usePaginatedQuery: () => none,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: object) => {
        page.calls.push(name)
        await after(page.late[name])
        if (page.lost.call.has(name)) throw new Error('Server Error')
        const [here, there] = page.ids
        const answer = await page.send!.mutation(
          fn as never,
          swapped(args, here, there) as never
        )
        const lost = page.lost.answer.get(name)
        if (lost === 'waits') return new Promise(() => {})
        if (lost === 'fails') throw new Error('Connection lost')
        return swapped(answer, there, here)
      }
    },
  })
})
lineActsFirst()
vi.mock('next/navigation', () => ({
  usePathname: () => '/writer/on-writing-well',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: () => false,
  showingArticle: () => {},
}))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/firstTipNote.css', () => ({}))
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
/** The browser's key: it signs what the server prepared, for a press that is
 * not too old, once what bounds it is saved (lib/payments/live/signer.ts). */
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: TAB, readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 0, view: 'ready' }),
    heldKeyIds: async () => [],
    retireAfterBind: async () => [],
    send: ((entry, keyId, deps) =>
      sendBalanceTip(entry, keyId, {
        ...deps,
        sign: async (prepared) => {
          if (pressTooOld(entry.pressedAt ?? entry.createdAt, Date.now()))
            return { kind: 'press_old' as const }
          const p = prepared as unknown as Prepared
          const saved = deps.noteSignBase?.({
            keyId,
            writer: p.writer,
            cumulative: '0',
            expiresAt: prepared.expiresAt,
          })
          if (!saved) throw new Error('nothing bounds this signature')
          page.calls.push('sign')
          await after(page.late.sign)
          const { prepareId, receipt } = p
          const submit = { prepareId, receipt, signature: signed(p) }
          return { kind: 'signed', submit } as never
        },
        commit: async () => {},
      })) as QueueSigner['send'],
  }),
}))

withTabEnv()

const LINE = { ...HIGHLIGHT, anchor: null }
const TARGETS = { article: null, line: LINE }
type Target = keyof typeof TARGETS
const dollar = { cents: 100, display: '$1.00' }
const article = {
  id: ARTICLE,
  slug: 'on-writing-well',
  title: 'on-writing-well',
  href: '/writer/on-writing-well',
  writer: { name: 'A Writer', firstName: 'Ana', username: 'writer' },
  tippable: true,
  version: {},
} as never
function Bar({ target }: { target: Target }) {
  const [live, setLive] = useState<LiveTipValue | null>(null)
  const passage = TARGETS[target] as never
  const short = { ...dollar, display: '$1' }
  return [
    h(LiveTip, { key: 'live', article, passage, onLive: setLive }),
    h(TipBar, {
      key: 'bar',
      ...{ article, passage, live, keep: noKeep },
      newcomerKit: firstTipKit,
      firstPaint: {
        control: true,
        known: true,
        offer: { amount: dollar, short },
      },
      onLockChange: () => {},
      onSent: () => {},
    } as never),
  ]
}

let root: Root
let host: HTMLElement
let t: ReturnType<typeof convexTest>
let target: Target
let pair: string
let view: Visibility
/** The phone sleeps: no answer to a subscription reaches the page. */
let asleep: boolean
/** Whether the case that runs now has run out of time, and its word that it
 * has stopped. */
let over: AbortSignal
let stops: () => void
let stopped: Promise<void>

/** Everything a case draws goes through here. A case that runs out of time
 * goes on by itself: it stops here, at its next step, and the next one waits
 * for that. Two that draw at once leave React's count of open `act` calls
 * wrong for good, and nothing in this file would be drawn any more. */
const act = async (work: () => Promise<unknown>) => {
  if (over.aborted) {
    stops()
    throw over.reason
  }
  await reactAct(work)
}

const draw = async () => {
  const shell = () =>
    act(async () => {
      root.render(
        h(
          VisiblePair.Provider,
          { value: pair },
          h(
            PrivateView.Provider,
            { value: view },
            h(PaymentsShell),
            h(Bar, { target })
          )
        )
      )
    })
  await shell()
  if (asleep) return
  let news = false
  const [here, there] = page.ids
  for (const [key, { fn, args }] of page.asked) {
    if (page.unread.has(getFunctionName(fn as never))) continue
    const answer = swapped(
      await page.send!.query(fn as never, swapped(args, here, there) as never),
      there,
      here
    )
    if (JSON.stringify(answer) === JSON.stringify(page.told.get(key))) continue
    page.told.set(key, answer)
    news = true
  }
  if (news) await shell()
}
/** Time passes in small steps, and the server answers in each. A step costs
 * the same however long it is: where a case only waits, it takes larger ones. */
async function runs(ms: number, step = 100) {
  for (let gone = 0; gone < ms; gone += step) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(step)
      await turn()
    })
    await draw()
  }
}
const buttons = () =>
  [...host.querySelectorAll<HTMLElement>('[data-when="held"] button')].filter(
    (b) => !b.closest('[hidden],[aria-hidden=true],[inert]')
  )
/** The button that sends a tip now: the tip's own, or Try again. */
const tipButton = () =>
  buttons().find((b) => /^(Tip|Try again)/.test(b.textContent!.trim()))
/** The button that only leaves a refusal. */
const leave = () =>
  buttons().find((b) => b.textContent!.trim() === 'Keep reading')
const press = (button: HTMLElement | undefined) =>
  act(async () => {
    for (const type of ['pointerdown', 'pointerup'])
      button!.dispatchEvent(new PointerEvent(type, { bubbles: true }))
    button!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  })
const tap = async () => {
  expect(tipButton()?.textContent).toMatch(/\$1/)
  await press(tipButton())
}
/** Every word the bar shows or says, buttons included. */
const words = () => {
  const shown = host.cloneNode(true) as HTMLElement
  for (const e of shown.querySelectorAll(
    '[hidden],[aria-hidden=true],[inert],style'
  ))
    e.remove()
  return shown.textContent!.replace(/\s+/g, ' ')
}
const NOT_CHARGED = /You were not charged/
/** The press was stopped. The bar says only that, or names the tip that came
 * between, and its button does not send. */
function isStopped(told = PRESS_SENT_NOTHING) {
  expect(words()).toContain(told)
  expect(words()).not.toMatch(NOT_CHARGED)
  expect(tipButton()).toBeUndefined()
}
/** The reader leaves that, and the tip button has rested. */
async function leavesIt() {
  await press(leave())
  await runs(1_500, 250)
}
/** Time passes, and after no step is the reader told "not charged". */
async function neverNotCharged(ms: number) {
  for (let gone = 0; gone < ms; gone += 250) {
    await runs(250, 250)
    expect(words()).not.toMatch(NOT_CHARGED)
  }
}
const count = (call: string) => page.calls.filter((c) => c === call).length
const asks = () =>
  ['tabs:prepareTip', 'sign', 'tabs:submitTip'].map((call) => count(call))
/** The same signed tip may go to the server once more; a second one never. */
const askedAndSigned = () => asks().slice(0, 2)
const stored = () => JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]')
const accepted = async () => {
  const all = await receiptStatuses(t)
  expect(all.every((status) => status === 'ACCEPTED')).toBe(true)
  return all.length
}
const at = (step: number) => T0 + step * LEDGER_SECONDS * 1000
const TEN = BigInt(10) * XLM
const STARTED = (o: object) =>
  ev.withdrawStarted(TEN, LEDGER + 3 * DAY_LEDGERS, o)
const CANCELLED = (o: object) => ev.withdrawCancelled(TEN, o)
/** The index reads these events, one ledger after the other, from `step`. */
async function read(step: number, ...events: (typeof STARTED)[]) {
  vi.setSystemTime(Math.max(Date.now(), at(step + events.length)))
  const done = await ingest(
    t,
    ...events.map((make, n) => ({
      ...make({ ledger: LEDGER + step + n }),
      ledgerClosedAt: new Date(at(step + n)).toISOString(),
    }))
  )
  expect(done.byResult.done).toBe(events.length)
  await setLedger(t, LEDGER + step + events.length)
}
/** Time passes with no page open; the price and the ledger are read again. */
async function later(ms: number) {
  vi.setSystemTime(Date.now() + ms)
  await setLedger(t, LEDGER + (Date.now() - T0) / 1000 / LEDGER_SECONDS)
  await t.run(async ({ db }) => {
    const now = Date.now()
    const price = (await db.query('xlmPriceCache').first())!
    await db.patch(price._id, { fetchedAt: now } as never)
    const config = (await db.query('chainConfig').first())!
    const read = { refreshedAt: now, tabStateReadAt: now }
    await db.patch(config._id, read as never)
  })
}
/** The article gets other words. */
const newWords = (
  contentHash = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
) =>
  t.run(async ({ db }) => {
    const it = (await db.query('chainArticles').collect()).find(
      (x) => x.articleId === page.ids[1]
    )!
    await db.patch(it._id, { contentHash } as never)
    return it.contentHash
  })
/** A withdrawal begins and is cancelled, and the page is told of neither. */
async function withdrawalUnseen() {
  asleep = true
  await read(1, STARTED, CANCELLED)
  asleep = false
}
/** The page is drawn, with its button ready. */
async function opens() {
  await draw()
  await runs(3_000, 250)
  expect(tipButton()?.textContent).toMatch(/\$1/)
}
/** The same reader opens the page again. */
async function loadsAgain() {
  await act(async () => root.unmount())
  leavesPage()
  root = createRoot(host)
  await opens()
}
function leavesPage() {
  pageLoad.renew()
  forgetEngineMemory()
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  tipStops.follow('another page')
  tipStops.follow(null)
  page.asked.clear()
  page.told.clear()
  page.unread.clear()
  saidSavedTips.clear()
}
/** The next press is one tip, and the only one. */
async function nextIsOneTip() {
  const before = await accepted()
  await runs(2_000, 250)
  await tap()
  await runs(3_000)
  expect(await accepted()).toBe(before + 1)
  expect(stored()).toEqual([])
}
/** Nothing goes out by itself: as time passes, as the page looks again at its
 * session, and as it is shown again after a sleep. */
async function nothingGoesByItself() {
  const before = { asks: asks(), accepted: await accepted() }
  await runs(60_000, 2_000)
  view = 'checking'
  await runs(1_000, 250)
  view = 'current'
  await runs(1_000, 250)
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
  })
  await runs(15_000, 1_000)
  expect({ asks: asks(), accepted: await accepted() }).toEqual(before)
}

beforeEach(async ({ signal }) => {
  over = signal
  stopped = new Promise((done) => (stops = done))
  freshWebLocks()
  localStorage.clear()
  view = 'current'
  asleep = false
  page.calls = []
  page.late = { 'tabs:prepareTip': 100, 'tabs:submitTip': 100 }
  page.lost.call.clear()
  page.lost.answer.clear()
  t = convexTest(schema, modules)
  const s = await seed(t as never)
  const sessionId = await t.run((ctx) =>
    ctx.db.insert('authSessions', {
      userId: s.readerId,
      expirationTime: Date.now() + 30 * 86_400_000,
    } as never)
  )
  pair = `${s.readerId}|${sessionId}`
  page.send = pageOf(t, pair) as never
  page.ids = [ARTICLE, s.articleId]
  writeToken(pair)
  host = document.createElement('div')
  document.body.replaceChildren(host)
  root = createRoot(host)
})
afterEach(async () => {
  // One that ended by itself meanwhile does not say so.
  if (over.aborted)
    await Promise.race([stopped, new Promise((go) => realTimeout(go, 3_000))])
  await reactAct(async () => root.unmount())
  leavesPage()
  localStorage.clear()
})

describe.each(Object.keys(TARGETS) as Target[])('a tip on the %s', (of) => {
  beforeEach(() => void (target = of))

  it('control: with no withdrawal a press is one tip, and says so', async () => {
    await opens()
    await tap()
    await runs(3_000)
    expect(await accepted()).toBe(1)
    expect(asks()).toEqual([1, 1, 1])
    expect(words()).not.toMatch(NOT_CHARGED)
  })

  it('pressed before the withdrawal, signed, and on its way as the page slept through it: not sent, and the next press is one tip', async () => {
    await opens()
    page.late['tabs:submitTip'] = 2_000
    await tap()
    await runs(1_000)
    expect(asks()).toEqual([1, 1, 1])
    await withdrawalUnseen()
    await runs(5_000)
    expect(await accepted()).toBe(0)
    expect(words()).toMatch(NOT_CHARGED)
    page.late['tabs:submitTip'] = 100
    await nothingGoesByItself()
    await nextIsOneTip()
  })

  it('the same beside more open tips than the end of a withdrawal closes', async () => {
    await opens()
    page.late['tabs:submitTip'] = 2_000
    await tap()
    await runs(1_000)
    // The end closes the newest first: these, and not the one pressed here.
    const own = await t.run(async ({ db }) => {
      const table = of === 'line' ? 'highlightTips' : 'tips'
      const { _id, _creationTime, ...row } = (await db.query(table).first())!
      for (let i = 1; i <= 30; i++)
        await db.insert(
          table as never,
          {
            ...row,
            requestId: `more-${i}`,
            clientRef: i.toString(16).padStart(32, '0'),
            amountCents: 200 + i,
            createdAt: row.createdAt + i,
          } as never
        )
      return { _id, _creationTime }
    })
    const status = () =>
      t.run(async ({ db }) => (await db.get(own._id as Id<'tips'>))!.status)
    await withdrawalUnseen()
    expect(await status()).toBe('PREPARED')
    await runs(5_000, 250)
    expect(await accepted()).toBe(0)
    expect(words()).toMatch(NOT_CHARGED)
    // The page released it.
    expect(await status()).toBe('EXPIRED')
    page.late['tabs:submitTip'] = 100
    await nothingGoesByItself()
    await nextIsOneTip()
  })

  it('a press on a page opened after the withdrawal, which goes on with an earlier ask from before it: one tip, and nothing else goes', async () => {
    const requestId = crypto.randomUUID()
    const choice = {
      articleId: page.ids[1] as Id<'articles'>,
      amountCents: 100,
      ...(TARGETS[of] ? { highlight: HIGHLIGHT } : {}),
    }
    const { api } = await import('../../convex/_generated/api')
    await page.send!.mutation(
      api.tabs.prepareTip as never,
      { ...choice, keyId: 0, requestId } as never
    )
    leftTips.leave(pair, {
      requestId,
      articleId: ARTICLE,
      amountCents: 100,
      highlight: TARGETS[of] ? HIGHLIGHT : null,
      madeAt: { wall: Date.now(), steady: null },
    } as never)
    await withdrawalUnseen()
    await opens()
    await tap()
    await runs(5_000)
    expect(await accepted()).toBe(1)
    expect(words()).toMatch(/Sent \$1/)
    // Under its own id, and once more in the place of that ask.
    expect(askedAndSigned()).toEqual([2, 1])
    await nothingGoesByItself()
    await loadsAgain()
    await nothingGoesByItself()
    await nextIsOneTip()
  })

  it('a press under an id that another page left in this browser, and that never had a tip: one tip under that id', async () => {
    leftTips.leave(pair, {
      requestId: `${START_TEXT}-${crypto.randomUUID()}`,
      articleId: ARTICLE,
      amountCents: 100,
      highlight: TARGETS[of] ? HIGHLIGHT : null,
      madeAt: { wall: Date.now(), steady: null },
    } as never)
    await opens()
    await tap()
    await runs(5_000)
    expect(words()).toMatch(/Sent \$1/)
    expect(asks()).toEqual([1, 1, 1])
    await nothingGoesByItself()
    expect(await accepted()).toBe(1)
    expect(stored()).toEqual([])
    await loadsAgain()
    await nextIsOneTip()
  })

  /** The calls of another page, which left its id in this browser, in the same
   * session. A page of an earlier release names no press (`isNamed`), and
   * writes back an entry without the names that it had (`hasNames`). */
  const theirs = async ({
    keyId = 0,
    isNamed = true,
    hasNames = false,
  } = {}) => {
    const { api } = await import('../../convex/_generated/api')
    const secret = new Uint8Array(32).fill(77)
    const publicKey = bytesToHex(publicKeyOf(secret))
    const by: [string?, Uint8Array?, string?] =
      keyId === 1 ? [READER, secret, publicKey] : []
    if (keyId === 1) {
      await declareKey(t, publicKey)
      const key = { publicKey }
      await ingest(t, ev.keyRegistered(READER, 1, undefined, undefined, key))
    }
    const pressId = crypto.randomUUID()
    const text = isNamed ? `${START_TEXT}-` : ''
    const requestId = `${text}${crypto.randomUUID()}`
    const choice = {
      articleId: page.ids[1] as Id<'articles'>,
      amountCents: 100,
      ...(TARGETS[of] ? { highlight: HIGHLIGHT } : {}),
      ...{ keyId, requestId },
      ...(isNamed ? { pressId, seenRevision: null } : {}),
    }
    const mutate = (fn: unknown, args: object) =>
      page.send!.mutation(fn as never, args as never)
    const p = toSign(
      (await mutate(api.tabs.prepareTip, choice)) as Parameters<
        typeof toSign
      >[0]
    )
    leftTips.leave(pair, {
      requestId,
      articleId: ARTICLE,
      amountCents: 100,
      highlight: TARGETS[of] ? HIGHLIGHT : null,
      madeAt: { wall: Date.now(), steady: null },
      ...(hasNames ? { names: [pressId], first: pressId } : {}),
    } as never)
    const { prepareId, receipt } = p
    const signature = signed(p, ...by)
    return {
      submit: () =>
        mutate(api.tabs.submitTip, {
          ...{ prepareId, receipt, signature },
          ...(isNamed ? { pressId } : {}),
        }),
      release: () =>
        mutate(api.tabs.releasePrepare, {
          requestId,
          ...(isNamed ? { pressId } : {}),
        }),
      /** Its button still offers that tip. */
      pressesAgain: () =>
        mutate(api.tabs.prepareTip, {
          ...choice,
          ...{ pressId: crypto.randomUUID(), firstPressId: pressId },
          leftPressId: [pressId],
        }),
    }
  }

  describe('a press under an id that another page left in this browser, whose press names itself', () => {
    it('control: one that this page asked for itself, too old to be signed now: asked once more as ever, and one tip', async () => {
      await theirs({ isNamed: false })
      await later(FIRST_TIP_FOR_MS + 1)
      await opens()
      await tap()
      await runs(3_000)
      expect(words()).not.toMatch(NOT_CHARGED)
      expect(askedAndSigned()).toEqual([2, 1])
      expect(await accepted()).toBe(1)
      await nothingGoesByItself()
    })

    it('and that was sent, which this page has not heard: told as sent, and it is one tip', async () => {
      const it = await theirs()
      await opens()
      asleep = true
      await it.submit()
      await tap()
      await runs(900)
      expect(words()).toMatch(/Sent \$1/)
      // By the answer to its first call: nothing is signed or sent for it.
      expect(asks()).toEqual([1, 0, 0])
      await runs(2_000)
      asleep = false
      await runs(5_000)
      expect(words()).not.toMatch(NOT_CHARGED)
      expect(await accepted()).toBe(1)
      expect(stored()).toEqual([])
      await nothingGoesByItself()
      await nextIsOneTip()
    })

    it.each(['released', 'over its time', 'released, and of another key'])(
      'and that was %s: asked once more, one tip, and that page finds it',
      async (how) => {
        const isOfOther = how === 'released, and of another key'
        const it = await theirs({ keyId: isOfOther ? 1 : 0 })
        if (how === 'over its time') await later(TAB_PREPARE_TTL_MS + 1)
        else expect(await it.release()).toBe(true)
        await opens()
        await tap()
        await runs(900)
        expect(words()).toMatch(/Sent \$1/)
        await runs(2_100)
        expect(words()).not.toMatch(NOT_CHARGED)
        expect(askedAndSigned()).toEqual([2, 1])
        expect(await accepted()).toBe(1)
        expect(await it.pressesAgain()).toMatchObject({ accepted: true })
        expect(await accepted()).toBe(1)
      }
    )

    it('and that is from before a withdrawal, on a page opened after it: one tip, and the next press is one more', async () => {
      await theirs()
      await withdrawalUnseen()
      await opens()
      await tap()
      await runs(5_000)
      expect(words()).toMatch(/Sent \$1/)
      expect(askedAndSigned()).toEqual([2, 1])
      await nothingGoesByItself()
      expect(await accepted()).toBe(1)
      await nextIsOneTip()
    })

    it('and that is on its way: this press is not sent, and as that tip is accepted the button says so and takes no press for it', async () => {
      const it = await theirs()
      await opens()
      await tap()
      await runs(3_000)
      isStopped()
      await it.submit()
      await runs(500)
      expect(words()).toMatch(/Sent \$1/)
      expect(words()).not.toMatch(NOT_CHARGED)
      expect(tipButton()).toBeUndefined()
      await press(buttons().find((b) => /^Sent/.test(b.textContent!.trim())))
      await runs(5_000)
      expect(asks()).toEqual([1, 0, 0])
      expect(await accepted()).toBe(1)
      await nothingGoesByItself()
      await loadsAgain()
      await nextIsOneTip()
    })

    it('and that is on its way, and this browser knows its press: this press takes it over, one tip, and that page can send it no more', async () => {
      const it = await theirs({ hasNames: true })
      await opens()
      await tap()
      await runs(3_000)
      expect(words()).toMatch(/Sent \$1/)
      expect(askedAndSigned()).toEqual([1, 1])
      await expect(it.submit()).rejects.toMatchObject({
        data: { code: 'TAB_ANOTHER_PRESS' },
      })
      expect(await accepted()).toBe(1)
      expect(await it.pressesAgain()).toMatchObject({ accepted: true })
      expect(await accepted()).toBe(1)
      await nothingGoesByItself()
      await nextIsOneTip()
    })

    it('and that is on its way, of another key, for words that the article has no more and then has again: no press here is sent, and that tip is the only one', async () => {
      const it = await theirs({ keyId: 1 })
      const was = await newWords()
      await opens()
      for (const presses of [1, 2]) {
        if (presses === 2) await leavesIt()
        await tap()
        await runs(3_000)
        isStopped()
        expect(asks()).toEqual([presses, 0, 0])
      }
      await newWords(was)
      await it.submit()
      await runs(1_000)
      expect(words()).toMatch(/Sent \$1/)
      expect(words()).not.toMatch(NOT_CHARGED)
      await nothingGoesByItself()
      expect(await accepted()).toBe(1)
    })
  })

  describe('a press under an id that a page of an earlier release left in this browser, for a tip that names no press', () => {
    const renewed = () =>
      t.run((ctx) =>
        renewRevisions(ctx as never, { now: Date.now(), restored: false })
      )

    it.each(
      ['as ever', 'renewed'].flatMap((number) =>
        [0, FIRST_TIP_FOR_MS + 1].map((age) => ({ number, age }))
      )
    )(
      'that was sent $age ms after it was made, which this page has not heard: told as sent after one call, one debit, and the next press is one more; the number is $number',
      async ({ number, age }) => {
        const it = await theirs({ isNamed: false })
        await later(age)
        await opens()
        asleep = true
        await it.submit()
        if (number === 'renewed') await renewed()
        await tap()
        await runs(900)
        expect(words()).toMatch(/Sent \$1/)
        await runs(5_000)
        expect(words()).not.toMatch(NOT_CHARGED)
        asleep = false
        await runs(11_000, 500)
        expect(words()).not.toMatch(NOT_CHARGED)
        expect(asks()).toEqual([1, 0, 0])
        expect(await accepted()).toBe(1)
        await nothingGoesByItself()
        await nextIsOneTip()
      }
    )

    it.each([
      ['open', 0],
      ['only just over its time', TAB_PREPARE_TTL_MS + 1],
      ['over its time', TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1],
      ['released', null],
    ])(
      'that is %s, and the number is new: one tip in its place, and it can be sent no more',
      async (_, age) => {
        const it = await theirs({ isNamed: false })
        if (age === null) expect(await it.release()).toBe(true)
        else await later(age)
        await renewed()
        await opens()
        await tap()
        await runs(5_000)
        expect(words()).toMatch(/Sent \$1/)
        expect(words()).not.toMatch(NOT_CHARGED)
        expect(askedAndSigned()).toEqual([2, 1])
        await expect(it.submit()).rejects.toThrow()
        expect(await accepted()).toBe(1)
        await nothingGoesByItself()
        await nextIsOneTip()
      }
    )
  })

  it('signed as the page saw the withdrawal, which could not close its prepare: not sent once the balance is open again', async () => {
    await opens()
    page.late.sign = 1_000
    page.lost.call.add('tabs:releasePrepare')
    await tap()
    await runs(500)
    await read(1, STARTED)
    await runs(3_000)
    await read(2, CANCELLED)
    page.lost.call.clear()
    page.late.sign = 0
    await runs(60_000, 1_000)
    expect(await accepted()).toBe(0)
    expect(stored()).toEqual([])
    await nothingGoesByItself()
    isStopped()
    await leavesIt()
    await nextIsOneTip()
  })

  it.each([
    ['the same page', 'waits'],
    ['the page loaded again', 'waits'],
    ['the same page', 'fails'],
    ['the page loaded again', 'fails'],
  ] as const)(
    'accepted before the withdrawal, and its answer never came: told as sent on %s, never as not sent (the call %s)',
    async (where, how) => {
      await opens()
      asleep = true
      page.lost.answer.set('tabs:submitTip', how)
      page.lost.call.add('tabs:checkTipRequests')
      await tap()
      await runs(1_000)
      expect(await accepted()).toBe(1)
      expect(words()).toMatch(/Sending/)
      // A call that fails is made again, until the page says it is checking.
      if (how === 'fails') {
        await neverNotCharged(10_000)
        expect(count('tabs:submitTip')).toBeGreaterThanOrEqual(4)
      }
      expect(await accepted()).toBe(1)
      await withdrawalUnseen()
      page.lost.answer.clear()
      page.lost.call.clear()
      if (where !== 'the same page') await loadsAgain()
      await neverNotCharged(20_000)
      expect(await accepted()).toBe(1)
      expect(stored()).toEqual([])
      await nothingGoesByItself()
      await nextIsOneTip()
    }
  )
})

describe.each(Object.keys(TARGETS) as Target[])(
  'new tips are held back: a tip on the %s',
  (of) => {
    beforeEach(() => void (target = of))
    const holdBack = (on = true) =>
      vi.stubEnv('TAB_NEW_TIPS_PAUSED', String(on))
    /** What a tab of this session asked the server for, outside this page. */
    const elsewhere = async (o: { accepted?: boolean } = {}) => {
      const { api } = await import('../../convex/_generated/api')
      const requestId = crypto.randomUUID()
      const prepared = (await page.send!.mutation(
        api.tabs.prepareTip as never,
        {
          ...{ requestId, keyId: 0, amountCents: 100 },
          articleId: page.ids[1],
          ...(TARGETS[of] ? { highlight: HIGHLIGHT } : {}),
        } as never
      )) as Prepared
      const { prepareId, receipt } = prepared
      const submit = () =>
        page.send!.mutation(
          api.tabs.submitTip as never,
          { prepareId, receipt, signature: signed(prepared) } as never
        )
      if (o.accepted) await submit()
      return { requestId, submit }
    }
    /** This page's next press goes on with that id, and may ask for a new one:
     * the request is over four minutes old. A press goes on with what the page
     * showed before its finger went down. */
    const left = async (requestId: string) => {
      leftTips.leave(pair, {
        requestId,
        articleId: ARTICLE,
        amountCents: 100,
        highlight: TARGETS[of] ? HIGHLIGHT : null,
        madeAt: { wall: Date.now() - 270_000, steady: null },
      } as never)
      await runs(100)
    }

    it('each press is one call and says that nothing was charged, nothing goes by itself, and once it is over a press is one tip', async () => {
      holdBack()
      await opens()
      for (const presses of [1, 2, 3]) {
        await tap()
        await runs(3_000, 250)
        expect(asks()).toEqual([presses, 0, 0])
        expect(words()).toMatch(/Tipping is busy right now/)
        expect(words()).toMatch(NOT_CHARGED)
        expect(stored()).toEqual([])
      }
      await nothingGoesByItself()
      await loadsAgain()
      await nothingGoesByItself()
      expect(await accepted()).toBe(0)
      holdBack(false)
      await nothingGoesByItself()
      await nextIsOneTip()
    })

    it('begun just before: signed and accepted once', async () => {
      await opens()
      page.late.sign = 1_000
      await tap()
      await runs(500)
      expect(asks()).toEqual([1, 1, 0])
      holdBack()
      await neverNotCharged(5_000)
      expect(await accepted()).toBe(1)
      expect(stored()).toEqual([])
    })

    it('begun just before, and the answer to its prepare was lost: asked again under its id, and accepted once', async () => {
      await opens()
      page.lost.answer.set('tabs:prepareTip', 'fails')
      await tap()
      await runs(200)
      holdBack()
      page.lost.answer.clear()
      await neverNotCharged(5_000)
      expect(asks()).toEqual([2, 1, 1])
      expect(await accepted()).toBe(1)
    })

    it('the tip that this press goes on with was accepted, and the page never heard: told as sent', async () => {
      await opens()
      asleep = true
      const { requestId } = await elsewhere({ accepted: true })
      await left(requestId)
      holdBack()
      await tap()
      await neverNotCharged(5_000)
      expect(asks()).toEqual([1, 0, 0])
      expect(words()).toMatch(/Sent \$1/)
      asleep = false
      await neverNotCharged(5_000)
      await nothingGoesByItself()
      expect(await accepted()).toBe(1)
    })

    it('the tip that this press goes on with can still be sent, and is too old to be signed here: only that it is checked, and neither page sends it', async () => {
      await opens()
      asleep = true
      const { requestId, submit } = await elsewhere()
      await left(requestId)
      holdBack()
      await tap()
      await neverNotCharged(5_000)
      // This press takes it over, then asks once for a new one in its place.
      expect(asks()).toEqual([2, 0, 0])
      expect(words()).toMatch(/Checking/)
      await expect(submit()).rejects.toMatchObject({
        data: { code: 'TAB_ANOTHER_PRESS' },
      })
      asleep = false
      await neverNotCharged(5_000)
      await nothingGoesByItself()
      expect(await accepted()).toBe(0)
      // The button is back once the time of that tip is over.
      holdBack(false)
      await later(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS)
      await loadsAgain()
      await nextIsOneTip()
    })

    it('a newcomer whose gift came with no tip prepared: the same words, and it never goes by itself', async () => {
      holdBack()
      const line = TARGETS[of]
      const parts = await import('../../components/read/firstTipParts')
      if (line) parts.pressedOn(line as never)
      // The page was loaded again while the account opened, so its bar takes
      // the part of a first tip that it did not start itself.
      localStorage.setItem('qt:first-tip:started', '1')
      await act(async () => root.unmount())
      root = createRoot(host)
      await opens()
      await act(async () =>
        firstTipWriter.set({
          phase: 'ready',
          ...{ id: 'first', articleId: ARTICLE, passage: line, priceUsd: 1 },
          amount: { ...dollar, short: '$1' },
          detail: 'Opening your account',
          account: pair.split('|')[0]!,
          pressedAt: Date.now(),
        } as never)
      )
      await runs(5_000)
      // The bar took it and sent it by itself: one call, and that is over.
      expect(firstTip.get()).toEqual({ phase: 'idle' })
      expect(asks()).toEqual([1, 0, 0])
      expect(words()).toMatch(/Tipping is busy right now/)
      expect(words()).toMatch(NOT_CHARGED)
      await nothingGoesByItself()
      expect(await accepted()).toBe(0)
      holdBack(false)
      await nextIsOneTip()
    })

    it.each(
      [1, 7, 16].flatMap((minutes) =>
        [true, false].map((held) => ({ minutes, held }))
      )
    )(
      'closed with a press that never arrived, the same tip accepted from another tab, opened again $minutes minutes later: one tip while held back ($held), else two',
      async ({ minutes, held }) => {
        await opens()
        page.late['tabs:prepareTip'] = 3_600_000
        page.lost.call.add('tabs:prepareTip')
        await tap()
        await runs(1_000)
        await act(async () => root.unmount())
        leavesPage()
        page.late['tabs:prepareTip'] = 100
        page.lost.call.clear()
        await elsewhere({ accepted: true })
        if (held) holdBack()
        await vi.advanceTimersByTimeAsync(minutes * 60_000)
        root = createRoot(host)
        await opens()
        expect(asks()).toEqual([1, 0, 0])
        await tap()
        if (held) {
          await neverNotCharged(5_000)
          expect(asks()).toEqual([2, 0, 0])
          expect(words()).toMatch(/Checking/)
          await nothingGoesByItself()
        } else await runs(5_000)
        expect(await accepted()).toBe(held ? 1 : 2)
      }
    )

    /** Another tab's tip changes the number. A press that saw the number before
     * sends nothing. Where that tip was accepted the server can prove it: it is
     * for the same choice, and it made the number. Then the press is told that
     * it was sent, else only that the press sent nothing. Its reader's next
     * press, which knows of that tip, is told that it is checked. */
    const NUMBERS = ['known', 'not read yet'] as const
    const opensWith = async (number: (typeof NUMBERS)[number]) => {
      if (number !== 'known') page.unread.add('balance:tipRevision')
      await opens()
      asleep = true
    }
    const onlyChecked = async (
      number: (typeof NUMBERS)[number],
      told = PRESS_SENT_NOTHING
    ) => {
      const before = asks()
      if (number === 'known') {
        await runs(3_000)
        isStopped(told)
        expect(asks()[1]).toBe(0)
        await leavesIt()
        await tap()
      }
      await neverNotCharged(5_000)
      expect(words()).toMatch(/Checking/)
      expect(asks().slice(1)).toEqual(before.slice(1))
    }

    it.each(NUMBERS)(
      'this page kept an id that the server never saw, and the tip was accepted under another: that tip is checked, now and after a load, and nothing is sent; the number is %s',
      async (number) => {
        await opensWith(number)
        await elsewhere({ accepted: true })
        await left(crypto.randomUUID())
        holdBack()
        await tap()
        await onlyChecked(number, EARLIER_SENT)
        // Under that id, which is of an earlier release, then under one of
        // today.
        expect(asks()).toEqual([number === 'known' ? 3 : 2, 0, 0])
        await nothingGoesByItself()
        asleep = false
        await loadsAgain()
        await nothingGoesByItself()
        expect(words()).not.toMatch(NOT_CHARGED)
        expect(await accepted()).toBe(1)
      }
    )

    it('a second tip like one that was sent: told that the earlier one is checked, and it can be made once this is over', async () => {
      await opens()
      await tap()
      await runs(3_000)
      expect(await accepted()).toBe(1)
      await runs(10_000, 500)
      holdBack()
      const before = asks()
      await tap()
      await neverNotCharged(5_000)
      expect(asks()).toEqual([before[0]! + 1, before[1], before[2]])
      expect(words()).toMatch(/Checking/)
      await nothingGoesByItself()
      expect(await accepted()).toBe(1)
      holdBack(false)
      await loadsAgain()
      await nextIsOneTip()
    })

    it.each(NUMBERS)(
      'another tab has the same tip on its way: it is checked, and only that one is accepted; the number is %s',
      async (number) => {
        await opensWith(number)
        const { submit } = await elsewhere()
        holdBack()
        await tap()
        await onlyChecked(number)
        expect(asks()).toEqual([number === 'known' ? 2 : 1, 0, 0])
        await submit()
        asleep = false
        await neverNotCharged(5_000)
        expect(await accepted()).toBe(1)
      }
    )
  }
)

describe.each(Object.keys(TARGETS) as Target[])(
  'a press on the %s for the same tip as a saved first tip that was sent, where the server knows of nobody who was told',
  (of) => {
    // The page asks this part of the server here for the first time. It loads
    // on the real clock, and the steps of a case do not wait for that.
    beforeAll(async () => void (await modules['../../convex/savedTips.ts']!()))
    beforeEach(() => void (target = of))
    const SENT = /Your earlier tip was sent\./
    const CHECKING = /Checking your earlier tip for this\./
    const savedRow = () =>
      t.run(async ({ db }) => (await db.query('savedTips').first())!)
    /** One tip was accepted, and it is the reader's saved first tip. */
    async function opensAfterIt({ said }: { said: boolean }) {
      await opens()
      await tap()
      await runs(3_000)
      expect(await accepted()).toBe(1)
      const requestId = await t.run(async ({ db }) => {
        const tip = (await db
          .query(of === 'line' ? 'highlightTips' : 'tips')
          .first())!
        const session = (await db.query('authSessions').first())!
        const receipt = (await db.query('tabReceipts').first())!
        const { network, chainEpoch, writerAddress, amount } = receipt
        const { articleKey, clientRef, contentHash } = receipt
        const now = Date.now()
        await db.insert('savedTips', {
          ...{ userId: tip.tipperId!, requestId: tip.requestId! },
          ...{ articleId: tip.articleId, amountCents: tip.amountCents },
          ...(TARGETS[of] ? { highlight: HIGHLIGHT } : {}),
          // As its receipt has them: else it proves nothing.
          ...{ network, chainEpoch, writerAddress, amount },
          ...{ articleKey, clientRef, contentHash },
          ...{ highlightId: receipt.highlightId ?? null, textHash: '' },
          ...{ articleTitle: '', writerName: '', reader: READER },
          ...{ tabContractId: TAB, sessionId: session._id },
          ...{ devicePublicKey: '', credentialId: '', tries: 0 },
          ...{ priceUsd: 0.1, priceSource: 'test' },
          ...{ priceFetchedAt: now, articleUpdatedAt: now },
          ...{ expiresAt: now, nextTryAt: now, createdAt: now },
          ...{ updatedAt: now, status: 'sent', signedAt: now, sentAt: now },
          ...{ tipRowId: tip._id, receiptId: tip.tabReceiptId as never },
        })
        return tip.requestId!
      })
      await runs(10_000, 500)
      if (said) saidSavedTips.add(requestId)
    }
    /** A press that is refused: until the bar says so. One after another that
     * was refused asks first under the id that this one had, which is closed. */
    async function refused(said: RegExp, prepares = 1) {
      const before = asks()
      await tap()
      for (let i = 0; i < 100 && !said.test(words()); i++) await runs(20, 20)
      expect(words()).toMatch(said)
      expect(words()).not.toMatch(NOT_CHARGED)
      expect(asks()).toEqual([before[0]! + prepares, before[1], before[2]])
      expect(leave()).toBeDefined()
      expect(tipButton()).toBeUndefined()
    }
    /** Presses whatever stands in the button's place. */
    const pressThere = () => press(leave() ?? tipButton())

    it('the page has told of it: the press says so again, the server is told, and after "Keep reading" the next press is one tip', async () => {
      await opensAfterIt({ said: true })
      await refused(SENT)
      expect(words()).not.toMatch(CHECKING)
      await runs(2_000)
      expect(count('savedTips:seen')).toBe(1)
      expect((await savedRow()).seenAt).toBeTypeOf('number')
      await press(leave())
      await nextIsOneTip()
      expect(await accepted()).toBe(2)
    })

    it('the page has not told of it: the earlier words, nothing is written, and the next press is refused so too', async () => {
      await opensAfterIt({ said: false })
      for (const prepares of [1, 2]) {
        await refused(CHECKING, prepares)
        expect(words()).not.toMatch(SENT)
        await runs(2_000)
        await press(leave())
        await runs(2_000)
      }
      expect(count('savedTips:seen')).toBe(0)
      expect((await savedRow()).seenAt).toBeUndefined()
      expect(await accepted()).toBe(1)
    })

    it.each([120, 300])(
      'two quick presses, %s ms after the refusal and as long after each other: no tip, and one press after them is one',
      async (gap) => {
        await opensAfterIt({ said: true })
        await refused(SENT)
        for (let i = 0; i < 2; i++) {
          await runs(gap, 20)
          await pressThere()
        }
        await runs(5_000)
        expect(await accepted()).toBe(1)
        if (leave()) await press(leave())
        await nextIsOneTip()
        expect(await accepted()).toBe(2)
      }
    )

    it.each([120, 300])(
      'a second press %s ms after the one on "Keep reading": no tip, and one press after them is one',
      async (gap) => {
        await opensAfterIt({ said: true })
        await refused(SENT)
        await runs(2_000)
        await press(leave())
        await runs(gap, 20)
        // The button that sends stands there again.
        expect(tipButton()).toBeDefined()
        await press(tipButton())
        await runs(5_000)
        expect(await accepted()).toBe(1)
        await nextIsOneTip()
        expect(await accepted()).toBe(2)
      }
    )

    /** The server hears that the reader has read of it. */
    const serverHears = async () => {
      const { api } = await import('../../convex/_generated/api')
      const { requestId } = await savedRow()
      await page.send!.mutation(
        api.savedTips.seen as never,
        { requestId } as never
      )
      expect((await savedRow()).seenAt).toBeTypeOf('number')
      return requestId
    }
    /** The press that is on its way ends with no tip: it was asked for once,
     * and nothing was signed. The word of the saved tip made the number that
     * stopped it, so the reader is told of that tip, and leaves it. */
    const isNoTip = async (before: number[], ms: number) => {
      await runs(ms)
      expect(asks()).toEqual([before[0]! + 1, before[1], before[2]])
      expect(words()).toMatch(SENT)
      expect(words()).not.toMatch(NOT_CHARGED)
      expect(words()).not.toContain(PRESS_SENT_NOTHING)
      expect(tipButton()).toBeUndefined()
      expect(await accepted()).toBe(1)
      await press(leave())
    }

    it.each(['another page', 'this page'])(
      '%s says it while a press is on its way: that press is no tip and names the earlier one, and the next one is one tip',
      async (who) => {
        await opensAfterIt({ said: false })
        page.late['tabs:prepareTip'] = 2_000
        const before = asks()
        await tap()
        await runs(1_000)
        const requestId = await serverHears()
        if (who === 'this page') {
          noteResult(pair.split('|')[0]!, [requestId])
          saidSavedTips.add(requestId)
        }
        await isNoTip(before, 3_000)
        page.late['tabs:prepareTip'] = 100
        await nextIsOneTip()
        expect(await accepted()).toBe(2)
      }
    )

    it('a press after the page has said it, before its new number is here: refused once, and the next one is one tip, also without that number', async () => {
      await opensAfterIt({ said: true })
      page.unread.add('balance:tipRevision')
      await serverHears()
      const before = asks()
      await tap()
      await isNoTip(before, 3_000)
      // The refusal brought the number.
      await nextIsOneTip()
      expect(await accepted()).toBe(2)
    })

    it('a press that the server has before that word, and a new number that takes longer than the button rests: refused once more, and then one tip', async () => {
      await opensAfterIt({ said: true })
      page.unread.add('balance:tipRevision')
      // Its word comes later than the prepare. In the same millisecond the two
      // could not be told apart, and nothing would be proved.
      page.late['savedTips:seen'] = 100
      await refused(SENT)
      await runs(2_000)
      expect((await savedRow()).seenAt).toBeTypeOf('number')
      await press(leave())
      await runs(2_000)
      const before = asks()
      await tap()
      await isNoTip(before, 3_000)
      await nextIsOneTip()
      expect(await accepted()).toBe(2)
    })
  }
)
