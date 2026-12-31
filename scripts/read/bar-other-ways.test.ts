// @vitest-environment happy-dom
/**
 * Ways, other than a second check of the session, in which the bar shows
 * the usual tip button while a tip of the reader has no result: a press then
 * is no tip. The real payments shell, engine, live part and bar, with a
 * stand-in server and signer.
 */
import { Suspense, act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetEngineMemory } from '../../components/payments/PaymentsEngine'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { ColdFine } from '../../components/read/ColdFine'
import { FIRST_TIP_EARLIER as EARLIER_SAID } from '../../components/read/FirstTipView'
import { firstTipKit } from '../../components/read/firstTipKit'
import { TipBar } from '../../components/read/TipBar'
import {
  PrivateView,
  VisiblePair,
  type Visibility,
} from '../../lib/auth/privateView'
import { earlierEnds } from '../../lib/payments/earlierEnds'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { holdFigures } from '../../lib/payments/sameReader'
import { paymentsStore } from '../../lib/payments/store'
import { OUTBOX_KEY } from '../../lib/payments/storedTips'
import { BalanceSourceContext } from '../../shell/balance'
import { useLiveBalance } from '../../shell/liveBalance'
import { EARLY_TIP_ATTRIBUTE } from '../../shell/earlyTip'
import { EARLY_TIP_SCRIPT } from '../../shell/earlyTipScript'
import { FIRST_TIP_RECORD } from '../../shell/earlyTipShared'
import { firstTipWriter } from '../../shell/firstTip'
import { SESSION_ATTR } from '../../shell/prePaint'
import { hearSavedTip } from '../../shell/savedTip'
import { sheetStack } from '../../shell/sheetStack'
import { TIP_LOST_WORDS } from '../../system/money/tipNote'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from '../payments/freshLocks'
import { tokenNames } from '../payments/sessionToken'
import { lineActsFirst, noKeep } from './lineActsFirst'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()
lineActsFirst()

// The build the site runs: the first-tip path on, so the bar has its state
// for a session that is not known yet (`data-cold="auto"`).
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
const server = vi.hoisted(() => ({
  user: '',
  /** Whether the server's reads have an answer yet. */
  answers: true,
  /** What the reader can spend, in cents. */
  cents: 2000,
  /** Each tip the signer was given: the one place a send is counted. */
  sends: [] as { requestId: string; cents: number; passage: unknown }[],
  /** The reader's session, the one the token names. */
  session: '',
  /** The vouchers that have left, and what answers each. */
  open: [] as { requestId: string; accept: () => void }[],
  /** The requests the server took: its session answer lists them. */
  accepted: [] as string[],
  /** A payments read that throws, as during a deploy. */
  throws: false,
}))
const reads = vi.hoisted(() => {
  const at = Date.now()
  const session = (user: string, cents: number) => ({
    userId: user,
    sessionId: server.session,
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: 0.125, at }],
    ledger: { sequence: 100, closedAt: at },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'open',
    tokens: [
      {
        token: 'xlm',
        contractId: 'C',
        confirmed: `${cents * 800_000}`,
        outstanding: '0',
        available: `${cents * 800_000}`,
        availableCents: cents,
      },
    ],
    availableCents: cents,
    pendingCents: 0,
    limits: {
      perTipCents: 500,
      dailyCents: 2000,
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
    recentRequestIds: [...server.accepted],
    onChain: true,
  })
  const cache = new Map<string, unknown>()
  return {
    of(name: string, user: string, cents: number): unknown {
      const key = `${name}:${user}:${cents}:${server.session}:${server.accepted.join()}`
      if (!cache.has(key))
        cache.set(
          key,
          name === 'balance:session'
            ? session(user, cents)
            : name === 'balance:acceptedRequests'
              ? []
              : name === 'balance:tipContext'
                ? { tippable: true, reason: null, ownArticle: false }
                : undefined
        )
      return cache.get(key)
    },
    page: { results: [], status: 'Exhausted', loadMore: () => {} },
    /** What the Convex client says of the session. */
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
      args === 'skip' || !server.answers
        ? undefined
        : reads.of(getFunctionName(fn as never), server.user, server.cents),
    usePaginatedQuery: () => {
      if (server.throws) throw new Error('a read failed')
      return reads.page
    },
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: {
        prepareId?: string
        requestIds?: string[]
        prepareIds?: string[]
      }) => {
        if (name === 'tabs:submitTip') {
          const requestId = args.prepareId!.replace('prepare-', '')
          return new Promise((done) => {
            server.open.push({
              requestId,
              accept: () => {
                if (!server.accepted.includes(requestId))
                  server.accepted.push(requestId)
                done({ receiptId: `receipt-${requestId}` })
              },
            })
          })
        }
        if (name !== 'tabs:checkTipRequests') return new Promise(() => {})
        // The server's word on each tip it is asked about, as it is then.
        await new Promise((done) => setTimeout(done, 200))
        return [
          ...args.requestIds!,
          ...(args.prepareIds ?? []).map((id) => `prepare:${id}`),
        ].map((asked) => {
          const id = asked.replace('prepare:prepare-', '')
          return server.accepted.includes(id)
            ? { requestId: asked, state: 'accepted', receipt: receiptOf(id) }
            : { requestId: asked, state: 'open' }
        })
      }
    },
  })
)
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    send: async (
      entry: OutboxEntry,
      _keyId: number,
      deps: {
        saveSubmit(id: string, submit: never): boolean
        submitTip(args: never): Promise<{ receiptId: string }>
      }
    ) => {
      const { requestId, amountCents, passage } = entry
      server.sends.push({ requestId, cents: amountCents, passage })
      const voucher = {
        prepareId: `prepare-${requestId}`,
        receipt: {},
        signature: 'signature',
      }
      deps.saveSubmit(requestId, voucher as never)
      const { receiptId } = await deps.submitTip(voucher as never)
      return { kind: 'accepted', receiptId }
    },
  }),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
// The receipt of the first tip, on the screen as it is drawn: from then on
// the bar lets the tip go, as in the app.
vi.mock('@/components/read/DockReceipt', async () => {
  const { createElement, useEffect } = await import('react')
  return {
    DockReceipt: ({
      onShown,
      receipt,
    }: {
      onShown: () => void
      receipt: { requestId: string }
    }) => {
      useEffect(() => onShown(), [receipt.requestId])
      return createElement(
        'p',
        { 'data-receipt': receipt.requestId },
        'Receipt'
      )
    },
  }
})
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/firstTipNote.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children, ...rest }: { children: unknown }) =>
      createElement(
        'div',
        {
          'data-dock': '',
          'data-cold': (rest as { 'data-cold'?: string })['data-cold'],
        },
        children as never
      ),
  }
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

const ARTICLE = {
  id: 'jh7777s11fpgcd26ntb8fzy45s8k1jkb',
  slug: 'ledger',
  title: 'The ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
}
/** A text Quilltip put up itself, in the public domain. */
const LIBRARY_TEXT = {
  ...ARTICLE,
  credit: {
    kind: 'library',
    author: 'Joseph Conrad',
    work: 'The Mirror of the Sea',
    book: 'The Mirror of the Sea',
    year: 1906,
    sourceName: 'Project Gutenberg',
    sourceUrl: 'https://www.gutenberg.org/ebooks/1058',
    shortened: true,
  },
}
const LINE = { text: 'Line A', startOffset: 4, endOffset: 10 }
const OTHER_LINE = { text: 'Line B', startOffset: 20, endOffset: 26 }
// The receipt names what was sent, as the server's does: with another amount
// or another line the engine would call it a different tip. A tip of an
// earlier load was not sent here; those are all $1 on the first line.
function receiptOf(requestId: string) {
  const sent = server.sends.find((send) => send.requestId === requestId)
  const line = (sent ? sent.passage : LINE) as typeof LINE | null
  return {
    receiptId: `receipt-${requestId}`,
    articleId: ARTICLE.id,
    amountCents: sent?.cents ?? 100,
    passage: line && {
      startOffset: line.startOffset,
      endOffset: line.endOffset,
    },
    writerName: ARTICLE.writer.name,
    articleTitle: ARTICLE.title,
  }
}
const short = (cents: number) => ({
  cents,
  display: `$${cents / 100}`,
})
/** The server's first paint: "$1" on the button, "$1", "$2" and "$5" beside
 * it (components/read/tipFirstPaint.ts). */
const FIRST = {
  control: true,
  known: true,
  offer: { amount: { cents: 100, display: '$1.00' }, short: short(100) },
  picks: [100, 200, 500].map(short),
}

/** The page: the session's provider as it answers, the payments shell, the
 * live balance, the bar's live part once its code has loaded, and the bar. */
function Page({
  visibility,
  pair,
  liveCode,
  library,
  shell,
  first,
  line,
  bar,
  kit,
}: {
  line: unknown
  /** The first-tip kit, as the article page passes it; none: its code is not
   * there. */
  kit: typeof firstTipKit
  /** Which bar of this article it is: another one is drawn anew. */
  bar: number
  visibility: Visibility
  pair: string | null
  liveCode: boolean
  library: boolean
  /** Whether the payments shell is on the page yet. */
  shell: boolean
  /** The server's first paint. */
  first: unknown
}) {
  const [live, setLive] = useState<LiveTipValue | null>(null)
  const article = library ? LIBRARY_TEXT : ARTICLE
  return h(
    Suspense,
    { fallback: null },
    h(
      VisiblePair.Provider,
      { value: pair },
      h(
        PrivateView.Provider,
        { value: visibility },
        h(
          BalanceSourceContext.Provider,
          { value: useLiveBalance },
          shell ? h(PaymentsShell, { key: 'shell' }) : null,
          liveCode
            ? h(LiveTip, {
                key: `live-${bar}`,
                article: article as never,
                passage: line as never,
                onLive: setLive,
              })
            : null,
          h(TipBar, {
            key: `bar-${bar}`,
            article: article as never,
            firstPaint: first as never,
            live,
            passage: line as never,
            newcomerKit: kit,
            keep: noKeep,
            onLockChange: () => {},
            onSent: () => {},
            // As the article page passes it
            // (components/read/ArticleIsland.tsx).
            fine: h(ColdFine),
          })
        )
      )
    )
  )
}

let root: Root
let host: HTMLElement
let users = 0
const page = {
  visibility: 'current' as Visibility,
  pair: null as string | null,
  liveCode: true,
  library: false,
  shell: true,
  first: FIRST as unknown,
  line: LINE as unknown,
  bar: 1,
  kit: undefined as typeof firstTipKit,
}
/** The clock, in small steps, each in its own `act`: what one step's draw
 * starts runs before the next step. One long step would run every timer
 * first, the limit of a kept press too, and draw only then. */
const STEP_MS = 50
async function tick(ms: number) {
  for (let left = ms; ; left -= STEP_MS) {
    const step = Math.min(STEP_MS, left)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(step)
    })
    if (left <= STEP_MS) return
  }
}
async function draw(next: Partial<typeof page> = {}) {
  Object.assign(page, next)
  await act(async () => root.render(h(Page, { ...page })))
  await tick(0)
}
/** The provider asks again about a session the client calls current. */
const asksAgain = () => draw({ visibility: 'checking' })
const answersSame = () => {
  reads.auth = { isAuthenticated: true, isLoading: false }
  return draw({ visibility: 'current' })
}
const bar = () => host.querySelector<HTMLElement>('[data-when="held"]')!
const button = () => bar().querySelector<HTMLElement>('.qt-tip__button')!
/** The amounts beside the button, as they read, in their order. */
const picks = () =>
  [...bar().querySelectorAll('.qt-tip__picks label')].map(
    (label) => label.textContent ?? ''
  )
const chosen = () =>
  [...bar().querySelectorAll<HTMLInputElement>('.qt-tip__picks input')].find(
    (input) => input.checked
  )?.parentElement?.textContent ?? null
const press = () => act(async () => button().click())
/** A page of a reader who was never here before. */
async function opens() {
  server.user = `reader-k${++users}`
  server.session = `session-${server.user}`
  server.answers = true
  server.throws = false
  server.cents = 2000
  server.sends = []
  server.open = []
  server.accepted = []
  reads.auth = { isAuthenticated: true, isLoading: false }
  page.visibility = 'current'
  page.pair = `${server.user}|${server.session}`
  page.liveCode = true
  page.library = false
  page.shell = true
  page.first = FIRST
  page.line = LINE
  page.bar = 1
  page.kit = undefined
  document.documentElement.setAttribute(SESSION_ATTR, 'held')
  tokenNames(page.pair)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
}
async function closes() {
  await act(async () => root.unmount())
  host.remove()
  forgetEngineMemory()
  earlierEnds.keepOnly(null)
  paymentsStore.setAuth('loading')
  paymentsStore.set({ engine: 'idle' })
  tokenNames(null)
  document.documentElement.removeAttribute(SESSION_ATTR)
  localStorage.clear()
  freshWebLocks()
}
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
})

/** The bar of a reader with a balance, settled: what a wait must keep. */
async function settled() {
  await draw()
  await tick(2_000)
  expect(picks()).toEqual(['$1', '$2', '$5'])
  expect(chosen()).toBe('$1')
  expect(button().textContent).toBe('Tip this line $1')
}
/** A load of the page by a reader whose session is stored: the first paint,
 * with no answer of who is here and no live part yet. */
async function loads(words = 'Tip this line $1') {
  reads.auth = { isAuthenticated: false, isLoading: true }
  await draw({ visibility: 'checking', liveCode: false })
  expect(picks()).toEqual(['$1', '$2', '$5'])
  expect(button().textContent).toBe(words)
}
const liveCodeComes = () => draw({ liveCode: true })
/** A press on the drawn button before the page's scripts ran: the shell's
 * inline script holds it, and the bar takes it as it is drawn. */
async function pressedBeforeScripts(presses: (on: HTMLElement) => void) {
  vi.useFakeTimers({ now: Date.now(), shouldAdvanceTime: true })
  window.history.replaceState(null, '', ARTICLE.href)
  Object.defineProperty(performance, 'timeOrigin', {
    configurable: true,
    value: Date.now() - 60_000,
  })
  // The script listens for this press alone: the page's next load has its own.
  const early = new AbortController()
  const listens = [window, document].map((on) => {
    const add = on.addEventListener.bind(on) as typeof window.addEventListener
    return vi
      .spyOn(on as Window, 'addEventListener')
      .mockImplementation((type, listener, options) =>
        add(type, listener as EventListener, {
          capture: options === true,
          signal: early.signal,
        })
      )
  })
  new Function(EARLY_TIP_SCRIPT)()
  for (const each of listens) each.mockRestore()
  await tick(2_000)
  const painted = document.createElement('button')
  painted.setAttribute(EARLY_TIP_ATTRIBUTE, '100')
  document.body.append(painted)
  presses(painted)
  painted.remove()
  early.abort()
}

/** What happens, and when, in ms from the first press. */
type Event = [at: number, what: () => Promise<unknown> | unknown]
/** Steps the clock through `events`, to `until`. Every later voucher is
 * accepted 300 ms after it left, so each tip comes to its end. */
async function runs(events: Event[], until: number) {
  const faces: string[] = []
  const left = new Map<string, number>()
  const [first] = server.open
  for (let t = 0; t <= until; t += STEP_MS) {
    for (const [at, what] of events) if (at === t) await what()
    for (const each of server.open) {
      if (each === server.open[0]) continue
      const since = left.get(each.requestId) ?? t
      left.set(each.requestId, since)
      if (t - since === 300) await act(async () => each.accept())
    }
    await tick(STEP_MS)
    const face = `${button()?.textContent ?? '(no button)'}${button()?.getAttribute('aria-busy') === 'true' ? '…' : ''}`
    if (faces.at(-1)?.replace(/^\d+ /, '') !== face) faces.push(`${t} ${face}`)
  }
  void first
  return faces.join(' > ')
}
const firstResult = () => act(async () => server.open[0]?.accept())
const tipsOn = (line: { text: string }) =>
  new Set(
    server.sends
      .filter((s) => (s.passage as { text: string }).text === line.text)
      .map((s) => s.requestId)
  ).size
const say = (words: string) => process.stdout.write(`\n## ${words}\n`)

/** The reader's new session, as the browser's token names it from now on:
 * the same account signed in again in another tab. */
async function newSession() {
  server.session = `${server.session}-second`
  server.answers = false
  const pair = `${server.user}|${server.session}`
  tokenNames(pair)
  await draw({ pair })
}
async function serverAnswers() {
  server.answers = true
  await draw()
}
/** A payments read throws: the engine goes. The page loads it again by
 * itself after five seconds, when no earlier answer is kept, and the
 * server's answers take a while. */
async function engineFails() {
  server.throws = true
  await draw()
  server.throws = false
  server.answers = false
}

/** The result and the session's answer after the press, in both orders. */
const ORDERS: [string, number, number][] = [
  ['the result comes first', 400, 1_000],
  ['the result comes last', 1_200, 600],
]

describe('the first tip has no result, and the bar offers the tip again', () => {
  beforeEach(opens)
  afterEach(closes)

  it.each(ORDERS)(
    'the payments part failed and was loaded again; %s: a press meanwhile is no tip',
    async (order, result, answers) => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
      await settled()
      await press()
      await tick(0)
      const faces = await runs(
        [
          [200, engineFails],
          // The button takes no press in the first second after it came back.
          [6_400, press],
          [6_400 + result, firstResult],
          [6_400 + answers, serverAnswers],
        ],
        13_500
      )
      quiet.mockRestore()
      say(`engine loaded again, ${order}: tips ${tipsOn(LINE)} :: ${faces}`)
      expect(tipsOn(LINE)).toBe(1)
    }
  )

  it.each(ORDERS)(
    'the same account signed in again in another tab; %s: a press meanwhile is no tip',
    async (order, result, answers) => {
      await settled()
      await press()
      await tick(0)
      const faces = await runs(
        [
          [300, newSession],
          [700, press],
          [700 + result, firstResult],
          [700 + answers, serverAnswers],
        ],
        8_000
      )
      say(`new session, ${order}: tips ${tipsOn(LINE)} :: ${faces}`)
      expect(tipsOn(LINE)).toBe(1)
    }
  )

  // The page is loaded again while the tip has no result. Its code takes
  // longer than the time in which a press counts as one that came with the
  // page (1.5 s): the press on the first paint is the reader's own.
  it.each<[string, number, number]>([
    ['the server took it before it answers who is here', 1_900, 2_300],
    ['the server takes it as it is asked about it', 2_250, 2_200],
    ['the server takes it later', 2_500, 2_200],
  ])(
    'the page was loaded again; %s: a press on the first paint is no tip',
    async (order, result, answers) => {
      const requestId = `earlier-${server.user}`
      createOutbox().put({
        requestId,
        userId: server.user,
        pressedFor: page.pair,
        articleId: ARTICLE.id,
        passage: LINE,
        amountCents: 100,
        estimate: '7853700',
        createdAt: Date.now() - 1_000,
        load: 'an-earlier-load',
        submit: {
          prepareId: `prepare-${requestId}`,
          receipt: {},
          signature: 'signature',
        },
        meta: {
          articleTitle: ARTICLE.title,
          writerName: ARTICLE.writer.name,
          href: ARTICLE.href,
        },
      } as never)
      await loads()
      const faces = await runs(
        [
          [1_700, press],
          [result, () => void server.accepted.push(requestId)],
          [
            answers,
            async () => {
              await answersSame()
              await liveCodeComes()
            },
          ],
        ],
        10_000
      )
      say(`page loaded again, ${order}: new tips ${tipsOn(LINE)} :: ${faces}`)
      // The first one is on the earlier load: here it is not sent again.
      expect(tipsOn(LINE)).toBe(0)
    }
  )

  // The reader leaves the article and comes back to it in the app. The bar
  // is another one, and the engine is the same. Its live part comes late:
  // else a press counts as one that came with the page.
  it.each([
    ['before the live part comes', 1_950],
    ['after it', 2_600],
  ])(
    'the bar is drawn anew, and the result comes %s: a press on it is no tip',
    async (order, result) => {
      await settled()
      await press()
      await tick(0)
      const faces = await runs(
        [
          [200, () => draw({ bar: 2, liveCode: false })],
          [1_800, press],
          [result, firstResult],
          [2_300, liveCodeComes],
        ],
        8_000
      )
      say(`bar drawn anew, result ${order}: tips ${tipsOn(LINE)} :: ${faces}`)
      expect(tipsOn(LINE)).toBe(1)
    }
  )

  // Another tab: its tip stands in the outbox as this page is pressed. It
  // ends and is gone before this page has any payments code, so nothing here
  // ever hears of it but the press.
  const inAnotherTab = (more: object = {}) =>
    createOutbox().put({
      requestId: `other-tab-${server.user}`,
      userId: server.user,
      pressedFor: page.pair,
      articleId: ARTICLE.id,
      passage: LINE,
      amountCents: 100,
      estimate: '7853700',
      createdAt: Date.now() - 1_000,
      load: 'the-other-tab',
      meta: {
        articleTitle: ARTICLE.title,
        writerName: ARTICLE.writer.name,
        href: ARTICLE.href,
      },
      ...more,
    } as never)
  const goneThere = () => {
    localStorage.removeItem(OUTBOX_KEY)
    window.dispatchEvent(new StorageEvent('storage', { key: OUTBOX_KEY }))
  }
  const codeComes = async () => {
    await answersSame()
    await liveCodeComes()
  }

  it.each<[string, object, number, number]>([
    ['the reader’s own tip: the press is no tip, a new one is', {}, 0, 1],
    // It is on its way when the new press comes, so that one is no other tip.
    [
      'another reader’s tip: the press is a tip',
      { userId: 'somebody-else' },
      1,
      1,
    ],
  ])(
    'a second tab pressed on its first paint while the first tab’s tip runs, which is over before this page has its code; %s',
    async (words, more, atOnce, afterANewPress) => {
      inAnotherTab(more)
      await loads()
      let kept = -1
      const faces = await runs(
        [
          [1_700, press],
          [1_900, goneThere],
          [2_300, codeComes],
          [6_000, () => void (kept = tipsOn(LINE))],
          [6_000, press],
        ],
        10_000
      )
      say(
        `second tab, ${words}: tips ${kept}, then ${tipsOn(LINE)} :: ${faces}`
      )
      expect([kept, tipsOn(LINE)]).toEqual([atOnce, afterANewPress])
    }
  )

  // The same press before the page's scripts ran: the shell's inline script
  // holds it, and the bar takes it as it is drawn.
  it.each<[string, boolean, number]>([
    ['while the first tab’s tip runs: no tip', true, 0],
    ['with no tip on its way: one tip', false, 1],
  ])(
    'a second tab pressed before its scripts ran, %s',
    async (words, other, tips) => {
      if (other) inAnotherTab({ passage: null })
      await pressedBeforeScripts((on) => on.click())
      await tick(100)
      reads.auth = { isAuthenticated: false, isLoading: true }
      await draw({ visibility: 'checking', liveCode: false, line: null })
      if (other) goneThere()
      const faces = await runs([[300, codeComes]], 5_000)
      const sent = new Set(server.sends.map((s) => s.requestId)).size
      say(`second tab, before its scripts, ${words}: tips ${sent} :: ${faces}`)
      expect(sent).toBe(tips)
    }
  )

  it('a second tab whose browser refuses the read: the press is no tip', async () => {
    await loads()
    const real = globalThis.localStorage
    const faces = await runs(
      [
        [
          1_700,
          async () => {
            vi.stubGlobal('localStorage', {
              // Only the list of tips: a session that cannot be read ends
              // the press already, by its pair.
              getItem: (key: string) => {
                if (key === OUTBOX_KEY)
                  throw new DOMException('refused', 'SecurityError')
                return real.getItem(key)
              },
            })
            await press()
            vi.stubGlobal('localStorage', real)
          },
        ],
        [2_300, codeComes],
      ],
      8_000
    )
    say(`second tab, read refused: tips ${tipsOn(LINE)} :: ${faces}`)
    expect(tipsOn(LINE)).toBe(0)
  })

  // The reader leaves the page while the tip has no result and comes Back to
  // it as the browser kept it. The session is then checked again.
  it.each<[string, number, number]>([
    ['the result comes in the check', 2_000, 2_500],
    ['the result comes after the check', 3_000, 2_500],
  ])(
    'Back to the page as the browser kept it, and the session is checked again; %s: a press meanwhile is no tip',
    async (order, result, answers) => {
      const shown = (persisted: boolean) =>
        Object.assign(new Event('pageshow'), { persisted })
      await settled()
      await press()
      await tick(0)
      const faces = await runs(
        [
          [
            200,
            () => act(async () => void dispatchEvent(new Event('pagehide'))),
          ],
          [result, firstResult],
          [300, () => act(async () => void dispatchEvent(shown(true)))],
          [400, asksAgain],
          // Past the second in which a button that changed by itself takes no
          // press, and well before the answer.
          [1_600, press],
          [answers, answersSame],
        ],
        9_000
      )
      say(`Back, then a check, ${order}: tips ${tipsOn(LINE)} :: ${faces}`)
      expect(tipsOn(LINE)).toBe(1)
    }
  )

  it('with no tip on its way, a press on the first paint of a slow load is one tip', async () => {
    await loads()
    const faces = await runs(
      [
        [1_700, press],
        [
          2_300,
          async () => {
            await answersSame()
            await liveCodeComes()
          },
        ],
      ],
      8_000
    )
    say(`control, slow load: tips ${tipsOn(LINE)} :: ${faces}`)
    expect(tipsOn(LINE)).toBe(1)
  })

  // The page is busy: it works on the first tip's result before it gets to
  // the press. What counts is when the finger or the key went down, and the
  // reader did that without knowing the result. The bar shows another line,
  // held as it was through the reader's new session.
  type Went = { down: number; up: number; handled: number; how?: 'keys' }
  /** The press as the browser made it, for the page to get to later. On an
   * iPhone the click carries the time it is handled, not its own. */
  const made: Event_[] = []
  type Event_ = globalThis.Event
  const makes = (event: Event_, ownTime = true) => {
    const at = performance.now()
    if (ownTime) Object.defineProperty(event, 'timeStamp', { get: () => at })
    else
      Object.defineProperty(event, 'timeStamp', {
        get: () => performance.now(),
      })
    made.push(event)
  }
  const goesDown = ({ how }: Went) =>
    makes(
      how
        ? new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })
        : new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
    )
  const comesUp = ({ how }: Went, iPhone: boolean) => {
    if (!how)
      makes(new PointerEvent('pointerup', { bubbles: true, isPrimary: true }))
    makes(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: how ? 0 : 1,
      }),
      !iPhone
    )
  }
  const getsToIt = () =>
    act(async () => {
      for (const event of made.splice(0)) button().dispatchEvent(event)
    })

  for (const iPhone of [false, true])
    it.each<[string, Went, number]>([
      [
        'a tap before the result: no tip',
        { down: 1_900, up: 1_950, handled: 2_050 },
        0,
      ],
      [
        'a finger down before the result and up after it: no tip',
        { down: 1_900, up: 2_050, handled: 2_050 },
        0,
      ],
      [
        'a key down before the result: no tip',
        { down: 1_900, up: 1_900, handled: 2_050, how: 'keys' },
        0,
      ],
      [
        'a tap after the result: one tip',
        { down: 2_050, up: 2_050, handled: 2_150 },
        1,
      ],
      [
        'a key down after the result: one tip',
        { down: 2_050, up: 2_050, handled: 2_150, how: 'keys' },
        1,
      ],
    ])(
      `a busy page gets to a press on another line after the first tip’s result${iPhone ? ', as an iPhone times a click' : ''}; %s`,
      async (words, went, tips) => {
        made.length = 0
        let release = () => {}
        await settled()
        await press()
        await tick(0)
        const faces = await runs(
          [
            [200, () => draw({ line: OTHER_LINE })],
            // Past the second in which a button that changed by itself takes no
            // press.
            [
              1_400,
              () => {
                release = holdFigures(server.user)
                return newSession()
              },
            ],
            // A finger on the page long before, for the keyboard's press.
            [
              1_500,
              () => {
                for (const type of ['pointerdown', 'pointerup'])
                  document.body.dispatchEvent(
                    new PointerEvent(type, { bubbles: true, isPrimary: true })
                  )
              },
            ],
            [went.down, () => goesDown(went)],
            [went.up, () => comesUp(went, iPhone)],
            [2_000, firstResult],
            [went.handled, getsToIt],
            [2_600, serverAnswers],
          ],
          8_000
        )
        release()
        say(
          `late press, ${iPhone ? 'iPhone, ' : ''}${words}: tips ${tipsOn(LINE)} and ${tipsOn(OTHER_LINE)} :: ${faces}`
        )
        expect([tipsOn(LINE), tipsOn(OTHER_LINE)]).toEqual([1, tips])
      }
    )
})

// A first tip that is saved, not sent, is on its way as well: Quilltip sends
// it by itself, and the reader hears of it when the page can say so. Until
// then the usual button can stand there: drawn by the server, or by the bar
// before the first tip's code is here. A press on it was made by a reader who
// could not know, so it is no tip, whatever comes after. The bar says how the
// saved tip ended; the first press made after that is one ordinary tip.
describe('a first tip of this reader is saved, and the tip button still stands', () => {
  beforeEach(opens)
  afterEach(async () => {
    await act(async () => firstTipWriter.set({ phase: 'idle' }))
    await closes()
    act(() => sheetStack.closeAll())
  })

  const OTHER_ARTICLE = 'jh7othertheother6ntb8fzy45s8k1jkb'
  const amount = { cents: 100, display: '$1.00', short: '$1' }
  const about = { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' }
  const id = () => `saved-${server.user}`
  const endsAt = () => Date.now() + 7 * 24 * 3_600_000
  /** This browser's record of it, as shell/firstTip.ts writes it, before
   * this page has any code that reads it. */
  const stored = (more: object = {}, articleId: string = ARTICLE.id) =>
    localStorage.setItem(
      FIRST_TIP_RECORD,
      JSON.stringify({
        ...{ id: id(), articleId, at: Date.now() - 60_000 },
        ...{ user: server.user, amount, passage: null, about },
        saved: { endsAt: endsAt(), path: '/tomas/ledger' },
        ...more,
      })
    )
  const saving = (request: string | true) => ({
    saved: undefined,
    ...{ id: 'the-press', saving: request, savingSince: Date.now() - 60_000 },
  })
  /** The first tip's code has come and read the record: the bar says it. */
  const isShown = (articleId: string = ARTICLE.id) =>
    act(async () => {
      await vi.dynamicImportSettled()
      firstTipWriter.set({
        phase: 'saved',
        ...{ id: id(), reader: server.user, articleId, amount, about },
        ...{ path: '/tomas/ledger', passage: null, endsAt: endsAt() },
      })
    })
  /** The server's word of it. */
  const word = (
    state: 'saved' | 'sent' | 'ended',
    articleId: string = ARTICLE.id
  ) =>
    act(async () =>
      hearSavedTip({
        ...{ requestId: id(), state, articleId, path: '/tomas/ledger' },
        ...(state === 'ended' && { reason: 'expired' as const }),
        ...{ title: about.title, writer: about.writer, highlight: null },
        ...{ amountCents: 100, endsAt: endsAt(), reader: server.user },
        sentAt: state === 'sent' ? Date.now() - 1_000 : null,
        here: true,
      })
    )
  /** The server has none any more, and says nothing of how it ended: it was
   * told on another page of this reader. */
  const none = () => act(async () => hearSavedTip(null))
  const ENDS = [
    ['"was sent" is said', () => word('sent')],
    ['it is let go with no words', none],
  ] as const
  const tips = () => new Set(server.sends.map((s) => s.requestId)).size
  const saidNow = () => host.querySelector('.qt-read__said')?.textContent ?? ''
  /** All that the bar says of a press that was not sent. */
  const words = () => `${bar().textContent} ${saidNow()}`
  const ANY_WORDS = /No new tip|Nothing (was )?sent/
  const codeComes = async () => {
    await answersSame()
    await liveCodeComes()
  }

  type Way = 'finger' | 'Enter' | 'Space'
  /** One press, from its beginning to its click. */
  function presses(on: HTMLElement, way: Way, under: () => void = () => {}) {
    const key = { Enter: 'Enter', Space: ' ', finger: '' }[way]
    on.dispatchEvent(
      key
        ? new KeyboardEvent('keydown', { bubbles: true, key })
        : new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
    )
    under()
    if (!key)
      on.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
      )
    on.dispatchEvent(
      new MouseEvent('click', {
        ...{ bubbles: true, cancelable: true, detail: key ? 0 : 1 },
      })
    )
  }
  const pressNow = (way: Way = 'finger', under?: () => void) =>
    act(async () => presses(button(), way, under))
  /** The page is open, with its bar before the money layer. */
  const bareBar = async (more: object = {}) => {
    reads.auth = { isAuthenticated: false, isLoading: true }
    await draw({ visibility: 'checking', liveCode: false, ...more })
  }
  /** One press, made once the button has stood for more than a second. */
  const freshPress = async (way: Way = 'finger') => {
    const before = tips()
    await tick(1_500)
    await pressNow(way)
    await tick(500)
    return tips() - before
  }

  for (const [where, articleId] of [
    ['on its article', ARTICLE.id],
    ['on another article', OTHER_ARTICLE],
  ])
    for (const [end, ends] of ENDS)
      for (const order of ['before', 'after'] as const)
        it(`the drawn button pressed before the page's scripts, ${where}, and ${end} ${order} the balance comes: no tip, and the first press after it is one`, async () => {
          stored({}, articleId)
          await pressedBeforeScripts((on) => presses(on, 'finger'))
          await bareBar({ line: null, kit: firstTipKit })
          await isShown(articleId)
          await word('saved', articleId)
          await tick(100)
          expect(button().textContent).not.toMatch(/^Tip /)
          if (order === 'after') {
            await codeComes()
            await tick(600)
            expect(tips()).toBe(0)
            // No tip button is there to tap again: nothing asks for it.
            expect(words()).not.toMatch(ANY_WORDS)
          }
          await ends()
          if (order === 'before') await codeComes()
          await tick(600)
          expect(tips()).toBe(0)
          expect(button().textContent).toBe('No new tip. Tap to tip $1')
          expect(saidNow()).toBe(EARLIER_SAID)
          expect(await freshPress()).toBe(1)
        })

  for (const way of ['finger', 'Enter', 'Space'] as const) {
    it(`by ${way}, before the page's scripts and on a line while the money layer loads: no tip, then one`, async () => {
      stored()
      await pressedBeforeScripts((on) => presses(on, way))
      await bareBar({ line: null })
      await tick(100)
      await codeComes()
      await tick(600)
      expect(tips()).toBe(0)
      await word('sent')
      // The next page has the same saved tip still in its record.
      await draw({ bar: 2, liveCode: false, line: LINE })
      expect(await freshPress(way)).toBe(0)
      await liveCodeComes()
      await tick(600)
      expect(tips()).toBe(1)
    })

    it(`by ${way}, on a line of the ready bar before the first tip's code is here: no tip, and one after the word`, async () => {
      stored()
      await settled()
      await pressNow(way)
      await tick(500)
      expect(tips()).toBe(0)
      expect(button().textContent).toBe('No new tip. Tap to tip $1')
      expect(saidNow()).toBe(EARLIER_SAID)
      await word('sent')
      expect(await freshPress(way)).toBe(1)
    })
  }

  // The first tip's code can fail to load: nothing then reads the record.
  // Every press stays no tip until the page is loaded again.
  for (const [kind, more] of [
    ['a saved tip', () => ({})],
    ['one asked to be saved, with no answer', () => saving(id())],
    ['one of an earlier build, with no request', () => saving(true)],
  ] as const) {
    it(`${kind}, and the first tip's code never comes: a press before the scripts, a kept one and a ready one are no tips`, async () => {
      stored(more())
      await pressedBeforeScripts((on) => presses(on, 'finger'))
      await bareBar({ line: null })
      await tick(100)
      await codeComes()
      await tick(600)
      expect([tips(), button().textContent]).toEqual([
        0,
        'No new tip. Tap to tip $1',
      ])
      await draw({ bar: 2, liveCode: false })
      await tick(1_500)
      await pressNow()
      await liveCodeComes()
      await tick(600)
      expect([tips(), button().textContent]).toEqual([
        0,
        'No new tip. Tap to tip $1',
      ])
      expect(await freshPress()).toBe(0)
    })
  }

  it('asked to be saved, and the word "was sent" comes with no new load: the record stands on, and only a press from before the word is no tip', async () => {
    stored(saving(id()))
    await settled()
    await pressNow('finger', () => void word('sent'))
    await tick(500)
    expect(tips()).toBe(0)
    expect(localStorage.getItem(FIRST_TIP_RECORD)).toContain('"saving"')
    expect(await freshPress()).toBe(1)
  })

  it('ten minutes after its press, one asked to be saved with no answer stops nothing more', async () => {
    stored({ ...saving(id()), at: Date.now() - 10 * 60_000 + 1_000 })
    await settled()
    expect(await freshPress()).toBe(1)
  })

  it('the balance does not come in time: the bar says that no new tip was sent, never that nothing was', async () => {
    stored()
    await bareBar()
    await tick(1_500)
    await pressNow()
    await tick(3_200)
    expect(button().textContent).toBe('No new tip. Tap to tip $1')
    expect(saidNow()).toBe(EARLIER_SAID)
    await codeComes()
    await tick(600)
    expect(tips()).toBe(0)
  })

  it('its record comes under the finger, from another tab: a press that waits for the balance and a ready one are no tips, though it is gone again', async () => {
    await bareBar()
    await tick(1_500)
    await pressNow('finger', () => stored())
    await tick(200)
    localStorage.removeItem(FIRST_TIP_RECORD)
    await codeComes()
    await tick(600)
    expect([tips(), button().textContent]).toEqual([
      0,
      'No new tip. Tap to tip $1',
    ])
    await tick(1_500)
    await pressNow('finger', () => stored())
    localStorage.removeItem(FIRST_TIP_RECORD)
    await tick(500)
    expect(tips()).toBe(0)
    expect(await freshPress()).toBe(1)
  })

  it('no record here, and the word "was sent" comes while a press waits: no tip, then one', async () => {
    await bareBar()
    await tick(1_500)
    await pressNow()
    await tick(200)
    await word('sent')
    await codeComes()
    await tick(600)
    expect([tips(), button().textContent]).toEqual([
      0,
      'No new tip. Tap to tip $1',
    ])
    expect(await freshPress()).toBe(1)
  })

  it('no record here, and the word "was sent" comes under a finger on the ready button: no tip, then one', async () => {
    await settled()
    await pressNow('finger', () => void word('sent'))
    await tick(500)
    expect(tips()).toBe(0)
    expect(await freshPress()).toBe(1)
  })

  it('no record here, and the page learns of a tip saved on another phone while a press waits: no tip', async () => {
    await bareBar({ kit: firstTipKit })
    await tick(1_500)
    await pressNow()
    await isShown()
    await word('saved')
    await tick(100)
    expect(button().textContent).toContain('Saved, not sent')
    await codeComes()
    await tick(4_000)
    expect(tips()).toBe(0)
    expect(words()).not.toMatch(ANY_WORDS)
    await word('sent')
    expect(await freshPress()).toBe(1)
  })

  it('no record here, a tip saved on another phone is shown and then gone with no words, all before the first tip’s code: the press that waited is no tip, the next one is', async () => {
    await bareBar()
    await tick(1_500)
    await pressNow()
    await isShown()
    await word('saved')
    await tick(100)
    await none()
    await codeComes()
    await tick(600)
    expect([tips(), button().textContent]).toEqual([
      0,
      'No new tip. Tap to tip $1',
    ])
    expect(await freshPress()).toBe(1)
  })

  it('another reader’s record, and the balance does not come in time: the bar names no earlier tip', async () => {
    stored({ user: 'somebody-else' })
    await bareBar()
    await tick(1_500)
    await pressNow()
    await tick(3_200)
    expect(tips()).toBe(0)
    expect(words()).toMatch(ANY_WORDS)
    expect(saidNow()).not.toBe(EARLIER_SAID)
  })

  it('it ends unsent while a press waits: the bar says how that tip ended, not that an earlier tip may have gone through', async () => {
    stored()
    await bareBar({ kit: firstTipKit })
    await tick(1_500)
    await pressNow()
    await isShown()
    await word('saved')
    await codeComes()
    await tick(600)
    await word('ended')
    await tick(600)
    expect(tips()).toBe(0)
    expect(saidNow()).toBe(
      'Your saved $1 tip to Tomás Reyes was not sent. Its 7 days ended before Quilltip could send it.'
    )
    expect(await freshPress()).toBe(1)
  })

  it('past the end of its seven days, the record goes with no words: a press from before that is no tip, the next one is', async () => {
    stored({ saved: { endsAt: Date.now() - 1, path: '/tomas/ledger' } })
    await pressedBeforeScripts((on) => presses(on, 'finger'))
    localStorage.removeItem(FIRST_TIP_RECORD)
    await bareBar({ line: null })
    await tick(100)
    await codeComes()
    await tick(600)
    expect(tips()).toBe(0)
    expect(await freshPress()).toBe(1)
  })

  // A first tip that Quilltip holds signed is submitted by the server. Only the
  // first tip's code asks what became of it.
  describe('one that Quilltip holds signed', () => {
    afterEach(() => vi.unstubAllGlobals())
    const held = (until = Date.now() + 5 * 60_000) => ({
      saved: undefined,
      ...{ id: 'the-press', held: { requestId: id(), until } },
    })
    /** What the server says of the hold: null for no answer. Counts the asks. */
    function holdIs(first: string | null) {
      const hold = { status: first, asks: 0 }
      vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
        const { path } = JSON.parse(init.body) as { path: string }
        if (path !== 'firstTips:state') throw new Error('offline')
        hold.asks += 1
        if (!hold.status) throw new Error('offline')
        const value = { holdId: 'hold', status: hold.status, lifeMs: 300_000 }
        return {
          ...{ ok: true, status: 200, text: async () => '' },
          json: async () => ({ status: 'success', value }),
        }
      })
      return hold
    }
    const NO_TIP = [0, 'No new tip. Tap to tip $1']

    for (const [when, scripts] of [
      ["before the page's scripts", true],
      ['while the money layer loads', false],
    ] as const)
      it(`a press ${when}: no tip`, async () => {
        stored(held())
        if (scripts) await pressedBeforeScripts((on) => presses(on, 'finger'))
        await bareBar({ line: null })
        await tick(scripts ? 100 : 1_500)
        if (!scripts) await pressNow()
        await codeComes()
        await tick(600)
        expect([tips(), button().textContent]).toEqual(NO_TIP)
        expect(saidNow()).toBe(EARLIER_SAID)
      })

    for (const way of ['finger', 'Enter', 'Space'] as const)
      it(`a press on the ready button by ${way}, a day after the hold's end with no word of it: no tip`, async () => {
        stored({
          ...held(Date.now() - 24 * 3_600_000),
          at: Date.now() - 25 * 3_600_000,
        })
        await settled()
        expect(await freshPress(way)).toBe(0)
        expect(button().textContent).toBe('No new tip. Tap to tip $1')
        expect(saidNow()).toBe(EARLIER_SAID)
      })

    // This page was open before another tab began the tip, so nothing here has
    // read its record. The other tab was then closed.
    for (const end of ['accepted', 'failed'] as const)
      it(`begun in another tab after this page was open: the press that is no tip asks for its end, and once it is ${end} the next press is one`, async () => {
        const hold = holdIs('held')
        await draw({ kit: firstTipKit })
        await tick(2_000)
        stored(held())
        expect(await freshPress()).toBe(0)
        await act(() => vi.dynamicImportSettled())
        await tick(100)
        expect(hold.asks).toBeGreaterThan(0)
        expect(bar().textContent).toContain('Your first tip')
        // Nothing to tap is there now, and nothing asks for a tap.
        expect(words()).not.toMatch(ANY_WORDS)
        hold.status = end
        await tick(4_000)
        expect(button().textContent).toBe('No new tip. Tap to tip $1')
        expect(await freshPress()).toBe(1)
      })

    // The server's data was put back to a copy: it can never tell the end.
    it('begun in another tab, and nobody can tell its end any more: the press that is no tip asks once, the bar says that above the button, and the next press is one tip', async () => {
      const hold = holdIs('not-here')
      await draw({ kit: firstTipKit })
      await tick(2_000)
      stored(held())
      expect(await freshPress()).toBe(0)
      await act(() => vi.dynamicImportSettled())
      await tick(100)
      const note = host.querySelector('.qt-read__peek-words')
      expect([note?.textContent, saidNow()]).toEqual([
        TIP_LOST_WORDS,
        TIP_LOST_WORDS,
      ])
      expect(button().textContent).toBe('No new tip. Tap to tip $1')
      expect(host.textContent).not.toMatch(/not (sent|charged)/)
      expect(await freshPress()).toBe(1)
      expect(host.querySelector('.qt-read__peek-words')).toBeNull()
      expect(hold.asks).toBe(1)
    })

    it('saved in another tab after this page was open: the press that is no tip shows it', async () => {
      await draw({ kit: firstTipKit })
      await tick(2_000)
      stored()
      expect(await freshPress()).toBe(0)
      await act(() => vi.dynamicImportSettled())
      await tick(100)
      expect(bar().textContent).toContain('Saved, not sent')
      expect(words()).not.toMatch(ANY_WORDS)
      await word('sent')
      expect(await freshPress()).toBe(1)
    })

    it('let go unsigned, its request goes out as the reader’s first tip from this bar: once, and the next press is one more', async () => {
      await draw({ kit: firstTipKit })
      await tick(2_000)
      const run = {
        ...{ id: 'the-press', articleId: ARTICLE.id, passage: LINE },
        ...{ amount, about },
      }
      const pressedAt = Date.now()
      await act(async () => {
        const detail = 'Opening your account'
        firstTipWriter.set({ ...run, phase: 'opening', detail })
        firstTipWriter.accountOpened(run.id, server.user)
        firstTipWriter.heldTip(run.id, {
          ...{ requestId: id(), endsAt: Date.now() + 5 * 60_000 },
        })
        await vi.dynamicImportSettled()
      })
      await tick(1_000)
      expect(button().textContent).toContain('Sending $1')
      await act(async () => firstTipWriter.heldTip(run.id, null))
      await tick(1_000)
      expect(tips()).toBe(0)
      await act(async () =>
        firstTipWriter.set({
          ...{ ...run, phase: 'ready', account: server.user },
          ...{ pressedAt, priceUsd: 0.125 },
          first: {
            ...{ requestId: id(), articleId: ARTICLE.id as never },
            ...{ amountCents: 100, highlight: LINE },
            madeAt: { steady: null, wall: pressedAt },
          },
        })
      )
      await tick(2_000)
      expect(server.sends.map((s) => s.requestId)).toEqual([id()])
      await firstResult()
      await tick(3_000)
      expect(await freshPress()).toBe(1)
    })
  })

  for (const [whose, sets] of [
    ['another reader’s record', () => stored({ user: 'somebody-else' })],
    ['no record', () => {}],
    // "None" is also what every reader hears who never saved one.
    ['no record, and the server says that there is none', () => {}],
    [
      'a record of an account that is opening',
      () => stored({ saved: undefined }),
    ],
  ] as const)
    it(`${whose}: a press before the scripts, a kept one and a ready one are each one tip`, async () => {
      sets()
      await pressedBeforeScripts((on) => presses(on, 'finger'))
      await bareBar({ line: null })
      if (whose.includes('there is none')) await none()
      await codeComes()
      await tick(600)
      expect(tips()).toBe(1)
      await act(async () => server.open[0]!.accept())
      await tick(3_000)
      await draw({ bar: 2, liveCode: false, line: LINE })
      await tick(1_500)
      await pressNow()
      await liveCodeComes()
      await tick(600)
      expect(tips()).toBe(2)
      await act(async () => server.open[1]!.accept())
      await tick(3_000)
      await draw({ bar: 3, line: OTHER_LINE })
      expect(await freshPress()).toBe(1)
    })
})
