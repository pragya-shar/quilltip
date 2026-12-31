// @vitest-environment happy-dom
/**
 * The same presses at the same times come to the same number of tips with a
 * second check of the reader's session as without one, and a press made
 * while the first tip has no result never becomes a tip. The real payments
 * shell, engine, live part and bar, with a stand-in server and signer.
 */
import { Suspense, act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetEngineMemory } from '../../components/payments/PaymentsEngine'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { ColdFine } from '../../components/read/ColdFine'
import { TipBar } from '../../components/read/TipBar'
import {
  PrivateView,
  VisiblePair,
  type Visibility,
} from '../../lib/auth/privateView'
import { earlierEnds } from '../../lib/payments/earlierEnds'
import type { OutboxEntry } from '../../lib/payments/outbox'
import { paymentsStore } from '../../lib/payments/store'
import { BalanceSourceContext } from '../../shell/balance'
import { useLiveBalance } from '../../shell/liveBalance'
import { SESSION_ATTR } from '../../shell/prePaint'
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
}: {
  line: unknown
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
const pick = (words: string) =>
  [...bar().querySelectorAll<HTMLElement>('.qt-tip__picks label')].find(
    (label) => label.textContent === words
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

/** What happens, and when, in ms from the first press. */
type Event = [at: number, what: () => Promise<unknown> | unknown]
/** Steps the clock through `events`, to `until`. Every later voucher is
 * accepted 300 ms after it left, so each tip comes to its end. `again`: one
 * more press, that long after the button offers a tip again after "Sent". */
async function runs(events: Event[], until: number, again?: number) {
  const faces: string[] = []
  let sent = false
  let offered = 0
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
    if (again === undefined || offered < 0) continue
    if (face.startsWith('Sent')) sent = true
    else if (sent && face.startsWith('Tip this line')) offered += STEP_MS
    if (offered < again) continue
    offered = -1
    faces.push(`${t} (pressed)`)
    await press()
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

/** One finger: where it went down and comes up, the button there. */
const down = () =>
  act(async () => {
    button().dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        isPrimary: true,
        pointerId: 7,
        pointerType: 'touch',
      })
    )
  })
const up = () =>
  act(async () => {
    button().dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        isPrimary: true,
        pointerId: 7,
        pointerType: 'touch',
      })
    )
    button().click()
  })

/** The same presses at the same times, once with no second check of the
 * session and once with one: how many tips each comes to. */
async function both(
  amount: string,
  check: { asks: number; answers: number },
  events: Event[],
  until: number,
  again?: number
) {
  const worlds: { tips: number; other: number; faces: string }[] = []
  for (const checks of [false, true]) {
    await opens()
    await settled()
    if (amount !== '$1') {
      await act(async () => pick(amount)!.click())
      await tick(100)
    }
    await press()
    await tick(0)
    const asked: Event[] = checks
      ? [
          [check.asks, asksAgain],
          [check.answers, answersSame],
        ]
      : []
    const faces = await runs([...asked, ...events], until, again)
    worlds.push({ tips: tipsOn(LINE), other: tipsOn(OTHER_LINE), faces })
    await closes()
  }
  const [without, withCheck] = worlds
  return { without: without!, withCheck: withCheck! }
}
const told = (name: string, w: Awaited<ReturnType<typeof both>>) =>
  say(
    `${name}: without ${w.without.tips}+${w.without.other}, with ${w.withCheck.tips}+${w.withCheck.other} :: without ${w.without.faces} :: with ${w.withCheck.faces}`
  )

describe.each(['$1', '$2'])(
  '%s, the same presses with a second check and without',
  (amount) => {
    for (const asks of [100, 700])
      for (const second of [asks + 350, asks + 900, asks + 1500])
        for (const result of [second + 50, second + 300, second + 1000])
          for (const answers of [second + 100, second + 500, second + 1500])
            it(`asks ${asks}, second press ${second}, result ${result}, answers ${answers}: one tip`, async () => {
              const w = await both(
                amount,
                { asks, answers },
                [
                  [second, press],
                  [result, firstResult],
                ],
                Math.max(result, answers) + 4_500
              )
              told(
                `${amount} ask ${asks} press ${second} result ${result} answer ${answers}`,
                w
              )
              expect(w.without.tips).toBe(1)
              expect(w.withCheck.tips).toBe(1)
            })

    for (const [goesDown, comesUp] of [
      [50, 300],
      [50, 800],
      [50, 1500],
    ] as const)
      for (const answers of [1000, 1900])
        it(`the finger down at ${goesDown}, before the check, and up at ${comesUp}; the check answers at ${answers}: one tip`, async () => {
          const w = await both(
            amount,
            { asks: 100, answers },
            [
              [goesDown, down],
              [comesUp, up],
              [1600, firstResult],
            ],
            6_500
          )
          told(
            `${amount} finger ${goesDown} to ${comesUp} answer ${answers}`,
            w
          )
          expect(w.without.tips).toBe(1)
          expect(w.withCheck.tips).toBe(1)
        })

    // A real repeat: the reader presses anew when the button offers a tip again
    // after "Sent". In the first second after that change it takes no press.
    for (const [result, answers] of [
      [300, 1_100],
      [300, 2_700],
      [1_500, 1_100],
      [2_000, 1_900],
    ] as const)
      for (const [after, tips] of [
        [600, 1],
        [1_200, 2],
        [3_000, 2],
      ] as const)
        it(`result ${result}, the check answers at ${answers}, a press ${after} after the button offers again: ${tips === 1 ? 'one tip' : 'one more tip'}`, async () => {
          const w = await both(
            amount,
            { asks: 200, answers },
            [[result, firstResult]],
            10_000,
            after
          )
          told(
            `${amount} real repeat result ${result} answer ${answers} after ${after}`,
            w
          )
          expect(w.without.tips).toBe(tips)
          expect(w.withCheck.tips).toBe(tips)
        })
  }
)

describe('another line is chosen and pressed while the session is checked', () => {
  // The press waits, and the first tip has no result as it is made: it is
  // not a tip. The first line is not tipped a second time either.
  for (const result of [1_100, 2_000])
    for (const answers of [1_000, 1_700])
      it(`result ${result}, answers ${answers}: no tip on the other line`, async () => {
        const w = await both(
          '$1',
          { asks: 100, answers },
          [
            [400, () => draw({ line: OTHER_LINE })],
            [700, press],
            [result, firstResult],
          ],
          7_000
        )
        told(`another line, result ${result} answer ${answers}`, w)
        expect(w.withCheck).toMatchObject({ tips: 1, other: 0 })
      })
})
