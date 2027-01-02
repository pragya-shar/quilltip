// @vitest-environment happy-dom
/**
 * The article's bar while the page asks again who is here: a reader whose
 * session is stored in this browser, on the page as it is wired. The real
 * payments shell and engine, the bar's live part (`LiveTip`), the live
 * balance reading and the bar, with a stand-in Convex client and signer.
 *
 * The amounts beside the tip button keep their places through the wait, so
 * a tap meant for an amount never lands on the button, and a press on the
 * button that came to stand there a moment ago is not a tip.
 */
import {
  Suspense,
  act,
  createElement as h,
  startTransition,
  use,
  useEffect,
  useRef,
  useState,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import {
  afterAll,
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
import { ColdFine } from '../../components/read/ColdFine'
import { PRESS_SENT_NOTHING } from '../../components/read/refusalWords'
import { TipBar } from '../../components/read/TipBar'
import { EARLY_PRESS_LIMIT_MS } from '../../hooks/read/useEarlyPress'
import {
  PrivateView,
  VisiblePair,
  type Visibility,
} from '../../lib/auth/privateView'
import { earlierEnds } from '../../lib/payments/earlierEnds'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { pageLoad } from '../../lib/payments/pageLoad'
import { forgetResults } from '../../lib/payments/pressAfterResult'
import { OUTBOX_KEY } from '../../lib/payments/storedTips'
import { EARLY_TIP_DOWN_PROPERTY } from '../../shell/earlyTip'
import { EARLY_TIP_SCRIPT } from '../../shell/earlyTipScript'
import { paymentsStore } from '../../lib/payments/store'
import { BalanceSourceContext } from '../../shell/balance'
import { sheetStack } from '../../shell/sheetStack'
import { useLiveBalance } from '../../shell/liveBalance'
import { SheetLayer } from '../../shell/SheetLayer'
import { SHEET_DECLARATIONS } from '../../shell/sheets'
import { forgetSheet, preloadSheet } from '../../shell/sheets/loadSheet'
import { useSheets } from '../../shell/useSheets'
import { SESSION_ATTR } from '../../shell/prePaint'
import {
  SELF_CLOSE_HOLD_MS,
  holdPresses,
  resetPresses,
} from '../../system/pressGuard'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from '../payments/freshLocks'
import { tokenNames, writeToken } from '../payments/sessionToken'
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
/** Each commit React makes, seen before the next one: what a browser may
 * paint, also between two that follow each other in one `act`. */
const commits = vi.hoisted(() => {
  const watch = { on: null as (() => void) | null }
  Object.assign(globalThis, {
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      isDisabled: false,
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberRoot: () => watch.on?.(),
      onPostCommitFiberRoot() {},
      onCommitFiberUnmount() {},
    },
  })
  return watch
})
const server = vi.hoisted(() => ({
  user: '',
  /** Whether the server's reads have an answer yet. */
  answers: true,
  /** What the reader can spend, in cents. */
  cents: 2000,
  /** Each tip the signer was given: the one place a send is counted. */
  sends: [] as {
    requestId: string
    pressId: string | undefined
    cents: number
    passage: unknown
  }[],
  /** The sends that wait for the server's answer: each takes it once. */
  waiting: [] as ((answer?: unknown) => void)[],
  /** The requests the server accepted: its reads list them from then on. */
  accepted: [] as string[],
}))
/** This device's key, as the chain lists it. */
const device = vi.hoisted(() => ({ keyId: 1 }))
const reads = vi.hoisted(() => {
  const at = Date.now()
  const session = (user: string, cents: number, accepted: string[]) => ({
    userId: user,
    sessionId: `session-${user}`,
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
        keyId: device.keyId,
        publicKey: `PUBLIC-${device.keyId}`,
        validUntilLedger: 1_000_000,
        revoked: false,
      },
    ],
    comparesTips: true,
    recentRequestIds: accepted,
    onChain: true,
  })
  const cache = new Map<string, unknown>()
  return {
    of(name: string, user: string, cents: number, accepted: string[]): unknown {
      const key = `${name}:${user}:${cents}:${accepted}:${device.keyId}`
      if (!cache.has(key))
        cache.set(
          key,
          name === 'balance:session'
            ? session(user, cents, accepted)
            : name === 'balance:acceptedRequests'
              ? accepted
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
        : reads.of(
            getFunctionName(fn as never),
            server.user,
            server.cents,
            server.accepted
          ),
    usePaginatedQuery: () => reads.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: { requestIds: string[]; prepareIds?: string[] }) => {
        if (name !== 'tabs:checkTipRequests') return new Promise(() => {})
        // The server's word on each tip it is asked about, as it is then: a
        // tip that its list names as accepted is accepted here too.
        return [
          ...args.requestIds,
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
    deviceState: async () => ({
      state: 'ready',
      keyId: device.keyId,
      view: 'ready',
    }),
    retireAfterBind: async () => [],
    send: async (entry: OutboxEntry) => {
      const { requestId, amountCents: cents, passage } = entry
      server.sends.push({ requestId, pressId: entry.press?.id, cents, passage })
      return new Promise((done) =>
        server.waiting.push((answer) => {
          if (!answer) server.accepted = [...server.accepted, requestId]
          done(
            answer ?? { kind: 'accepted', receiptId: `receipt-${requestId}` }
          )
        })
      )
    },
  }),
}))
// The receipt of an accepted tip. It only says when it is on the screen, as
// in the app about 0.9 s after it begins to rise: the bar lets the tip go
// a moment after that.
const RECEIPT_SHOWN_MS = 900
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
      useEffect(() => {
        const shown = setTimeout(onShown, RECEIPT_SHOWN_MS)
        return () => clearTimeout(shown)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [receipt.requestId])
      return createElement(
        'p',
        { 'data-receipt': receipt.requestId },
        'Receipt'
      )
    },
  }
})
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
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
/** Whether the reader's account was made with a passkey. One made with a
 * wallet can add money and can set this device up from the bar. */
const account = vi.hoisted(() => ({ passkey: true }))
vi.mock('@/hooks/profile/useProfile', () => {
  const saved = { username: 'reader', name: 'Reader', bio: '', avatar: null }
  const profile = {
    status: 'ready',
    saved,
    profile: saved,
    get passkeyAccount() {
      return account.passkey
    },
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
/** Another line of the article. */
const OTHER_LINE = { text: 'Line B', startOffset: 20, endOffset: 26 }
/** The words at the first line's place in the article's next edition. */
const LINE_REWRITTEN = { text: 'Line Z', startOffset: 4, endOffset: 10 }
/** What the server knows of an accepted tip: the amount and the line it was
 * sent with. A tip that no page here sent is $1 on the first line. */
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

/** Another first paint, which no page here ever draws. */
const NEVER_DRAWN = {
  ...FIRST,
  offer: { amount: { cents: 300, display: '$3.00' }, short: short(300) },
  picks: [300, 400].map(short),
}
const never = new Promise<never>(() => {})
/** A part of the page that is not ready: React throws the render away. */
function NotReady({ on }: { on: boolean }) {
  if (on) use(never)
  return null
}

/** The page's own sheets, where a case needs the real ones. */
const withSheets = { on: false }
function Sheets() {
  return h(SheetLayer, { entries: useSheets(), wide: false })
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
  edition,
  rereads,
  bar,
  thrownAway,
}: {
  visibility: Visibility
  pair: string | null
  liveCode: boolean
  library: boolean
  /** Whether the payments shell is on the page yet. */
  shell: boolean
  /** The server's first paint. */
  first: unknown
  /** The line the reader chose last; null for the whole article. The page
   * keeps the line of a tip on its way (the bar's lock). */
  line: typeof LINE | null
  /** The article's edition. */
  edition: number
  /** The page gives the bar its line as the text has it now, also while
   * the bar locks it. The article's island does not; a page that did must
   * not get a tip for other words either. */
  rereads: boolean
  /** Which bar of this article it is: another one is drawn anew, as when
   * the reader leaves the article and comes back to it in the app. */
  bar: number
  /** A render that is never drawn, with what its bar is given. */
  thrownAway?: { first?: typeof FIRST; noLive?: boolean }
}) {
  const [live, setLive] = useState<LiveTipValue | null>(null)
  const [locked, setLocked] = useState(false)
  const shown = useRef(line)
  // As the article's island does: the line cannot change while the bar
  // locks it.
  const passage = locked && !rereads ? shown.current : line
  useEffect(() => {
    shown.current = passage
  })
  const article = {
    ...(library ? LIBRARY_TEXT : ARTICLE),
    version: { contentVersion: edition },
  }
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
                passage: passage as never,
                onLive: setLive,
              })
            : null,
          h(TipBar, {
            key: `bar-${bar}`,
            article: article as never,
            firstPaint: (thrownAway?.first ?? first) as never,
            live: thrownAway?.noLive ? null : live,
            passage: passage as never,
            keep: noKeep,
            onLockChange: setLocked,
            onSent: () => {},
            // As the article page passes it
            // (components/read/ArticleIsland.tsx).
            fine: h(ColdFine),
          }),
          h(NotReady, { key: 'not-ready', on: thrownAway !== undefined }),
          withSheets.on ? h(Sheets, { key: 'sheets' }) : null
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
  line: LINE as typeof LINE | null,
  edition: 1,
  rereads: false,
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
/** A render React begins and throws away, since a part of the page was not
 * ready: nothing of it is drawn. */
async function rendersAndThrowsAway(
  next: Partial<typeof page>,
  thrownAway: { first?: typeof FIRST; noLive?: boolean } = {}
) {
  let drawn = 0
  commits.on = () => void drawn++
  await act(async () =>
    startTransition(() =>
      root.render(h(Page, { ...page, ...next, thrownAway }))
    )
  )
  commits.on = null
  expect(drawn).toBe(0)
}
/** The provider asks again about a session the client calls current. */
const asksAgain = () => draw({ visibility: 'checking' })
const answersSame = () => {
  reads.auth = { isAuthenticated: true, isLoading: false }
  return draw({ visibility: 'current' })
}
const answersSignedOut = () => {
  reads.auth = { isAuthenticated: false, isLoading: false }
  tokenNames(null)
  return draw({ visibility: 'signed-out', pair: null })
}
const answersOther = () => {
  reads.auth = { isAuthenticated: true, isLoading: false }
  server.user = `${server.user}-other`
  const pair = `${server.user}|session-${server.user}`
  tokenNames(pair)
  return draw({ visibility: 'current', pair })
}

const dock = () => host.querySelector<HTMLElement>('[data-dock]')!
const bar = () => host.querySelector<HTMLElement>('[data-when="held"]')!
/** Whether the amounts take a press. */
const choosable = () =>
  !bar().querySelector<HTMLFieldSetElement>('.qt-tip__picks')!.disabled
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
/** A tap at the place where an amount stands, or stood: on that amount
 * while it is there. With fewer amounts beside it, or none, the button
 * reaches over their places (read.css), so the same tap lands on the
 * button. */
const tapWhere = (words: string) =>
  act(async () => {
    const amount = pick(words)
    if (amount) amount.click()
    else button().click()
  })
/** What each draw shows from now on: the amounts beside the button, and
 * whether the rows are a signed-in reader's. */
function draws() {
  const seen: { amounts: string; own: boolean }[] = []
  commits.on = () => {
    const held = host.querySelector('[data-when="held"]')
    if (!held) return
    seen.push({
      amounts: [...held.querySelectorAll('.qt-tip__picks label')]
        .map((label) => label.textContent ?? '')
        .join(' '),
      own: !dock().hasAttribute('data-cold'),
    })
  }
  return seen
}
/** The longest a press can wait before it is sent or dropped. */
const PAST_EVERY_WAIT = EARLY_PRESS_LIMIT_MS + 2_000
/** How long after a change in the bar a tap lands. */
const AFTER = [0, 100, 300, 600, 900]

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.user = `reader-k${++users}`
  server.answers = true
  server.cents = 2000
  server.sends = []
  reads.auth = { isAuthenticated: true, isLoading: false }
  page.visibility = 'current'
  page.pair = `${server.user}|session-${server.user}`
  page.liveCode = true
  page.library = false
  page.shell = true
  page.first = FIRST
  page.line = LINE
  page.edition = 1
  page.rereads = false
  page.bar = 1
  server.waiting = []
  server.accepted = []
  forgetResults()
  document.documentElement.setAttribute(SESSION_ATTR, 'held')
  tokenNames(page.pair)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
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
  commits.on = null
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

describe('a load of the page with a stored session', () => {
  it('the amounts and the button stay as the first paint has them, to the answer', async () => {
    await loads()
    await liveCodeComes()
    await tick(1_200)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(button().textContent).toBe('Tip this line $1')
    await answersSame()
    await tick(2_000)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(chosen()).toBe('$1')
    expect(server.sends).toEqual([])
  })

  for (const after of AFTER)
    it(`a tap where "$2" stands in the first paint, ${after} ms after the live part came, sends nothing, then or later`, async () => {
      await loads()
      await liveCodeComes()
      await tick(after)
      await tapWhere('$2')
      await tick(1_200 - after)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(server.sends).toEqual([])
    })

  // A slow phone, as one was recorded: the live part comes 2.7 s after the
  // first paint, and the session's answer 5.2 s after it.
  for (const at of [2_600, 2_800, 3_500, 4_800])
    it(`on a slow phone, a tap where "$2" stands ${at} ms after the first paint sends nothing in the first 10 s`, async () => {
      const LIVE = 2_700
      const ANSWER = 5_200
      await loads()
      if (at < LIVE) {
        await tick(at)
        await tapWhere('$2')
        await tick(LIVE - at)
        await liveCodeComes()
        await tick(ANSWER - LIVE)
      } else {
        await tick(LIVE)
        await liveCodeComes()
        await tick(at - LIVE)
        await tapWhere('$2')
        await tick(ANSWER - at)
      }
      await answersSame()
      await tick(10_000 - ANSWER)
      expect(server.sends).toEqual([])
      expect(picks()).toEqual(['$1', '$2', '$5'])
    })

  it('a tap on "$2" in the first paint marks no other amount, and the button then sends the amount it states', async () => {
    await loads()
    expect(choosable()).toBe(false)
    await act(async () => pick('$2')!.click())
    expect(chosen()).toBe('$1')
    await liveCodeComes()
    await tick(500)
    expect(choosable()).toBe(false)
    await act(async () => pick('$2')!.click())
    expect(chosen()).toBe('$1')
    await answersSame()
    await tick(2_000)
    expect(choosable()).toBe(true)
    expect(chosen()).toBe('$1')
    expect(button().textContent).toBe('Tip this line $1')
    await press()
    await tick(2_000)
    expect(server.sends.map(({ cents }) => cents)).toEqual([100])
  })

  for (const after of AFTER)
    it(`in a text of the Library, a tap where "$2" stands in the first paint, ${after} ms after the live part came, sends nothing`, async () => {
      page.library = true
      // Its button names the article's tip for a line too.
      await loads('Tip Tomás $1')
      await liveCodeComes()
      expect(picks()).toEqual(['$1', '$2', '$5'])
      expect(button().textContent).toBe('Tip Tomás $1')
      await tick(after)
      await tapWhere('$2')
      await tick(1_200 - after)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(server.sends).toEqual([])
    })

  // 40 cents: "$0.10" and "$0.25" beside a button for "$0.10", where the
  // first paint has "$1", "$2" and "$5" beside a button for "$1".
  for (const where of ['$2', '$5', 'the button'])
    for (const after of AFTER)
      it(`the reader has too little for the first paint's amounts: a tap where ${where} stood, ${after} ms after the layer's own came, sends nothing`, async () => {
        server.cents = 40
        await loads()
        await liveCodeComes()
        await tick(500)
        expect(picks()).toEqual(['$1', '$2', '$5'])
        await answersSame()
        for (let step = 0; step < 200 && pick('$5'); step++) await tick(10)
        expect(picks()).toEqual(['$0.10', '$0.25'])
        expect(button().textContent).toBe('Tip this line $0.10')
        await tick(after)
        await tapWhere(where)
        await tick(PAST_EVERY_WAIT)
        expect(server.sends).toEqual([])
      })

  for (const after of AFTER)
    it(`the server answers a second after the session does: a tap where "$2" stands, ${after} ms into that second, sends nothing`, async () => {
      await loads()
      await liveCodeComes()
      await tick(500)
      server.answers = false
      await answersSame()
      await tick(after)
      await tapWhere('$2')
      await tick(1_200 - after)
      server.answers = true
      await draw()
      await tick(PAST_EVERY_WAIT)
      expect(server.sends).toEqual([])
    })

  for (const after of AFTER)
    it(`the reader can spend less than the first paint shows: a tap where "$5" stood, ${after} ms after it went, sends nothing`, async () => {
      server.cents = 254
      await loads()
      await liveCodeComes()
      await tick(500)
      await answersSame()
      // The layer's own amounts are in: no "$5" for this reader.
      for (let step = 0; step < 200 && pick('$5'); step++) await tick(10)
      expect(picks()).toEqual(['$1', '$2'])
      await tick(after)
      await tapWhere('$5')
      await tick(PAST_EVERY_WAIT)
      expect(server.sends).toEqual([])
    })
})

describe('the page asks again who is here, for the session it holds', () => {
  it("the amounts, the button and the reader's rows stay through the wait, with no balance figure in them", async () => {
    await settled()
    const before = dock().textContent
    expect(before).toContain('$20.00')
    expect(dock().hasAttribute('data-cold')).toBe(false)
    await asksAgain()
    await tick(1_200)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(chosen()).toBe('$1')
    expect(button().textContent).toBe('Tip this line $1')
    // The rows of a signed-in reader, not the bar of one not known yet.
    expect(dock().hasAttribute('data-cold')).toBe(false)
    expect(dock().textContent).toContain('By Tomás Reyes')
    // Who is here is not known while the page asks.
    expect(dock().textContent).not.toContain('$20.00')
    await answersSame()
    await tick(2_000)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(dock().textContent).toBe(before)
    expect(server.sends).toEqual([])
  })

  it('a tap on an amount during the wait marks no other amount, then or after the answer', async () => {
    await settled()
    await asksAgain()
    await tick(300)
    expect(choosable()).toBe(false)
    await act(async () => pick('$2')!.click())
    await tick(100)
    expect(chosen()).toBe('$1')
    expect(button().textContent).toBe('Tip this line $1')
    await answersSame()
    await tick(2_000)
    expect(choosable()).toBe(true)
    expect(chosen()).toBe('$1')
    expect(button().textContent).toBe('Tip this line $1')
    expect(server.sends).toEqual([])
  })

  it('an amount the reader chooses is ready at once: one press right after it is one tip of that amount', async () => {
    await settled()
    await act(async () => pick('$2')!.click())
    await tick(100)
    expect(button().textContent).toBe('Tip this line $2')
    await press()
    await tick(2_000)
    expect(server.sends.map(({ cents }) => cents)).toEqual([200])
  })

  it("the answer is another account: the first reader's figure is in no frame from the question on, and a press made in the wait is dropped", async () => {
    await settled()
    expect(dock().textContent).toContain('$20.00')
    const frames: string[] = []
    commits.on = () => void frames.push(dock()?.textContent ?? '')
    await asksAgain()
    await tick(300)
    await press()
    await tick(900)
    // The other account has $7.
    server.cents = 700
    await answersOther()
    await tick(PAST_EVERY_WAIT)
    commits.on = null
    expect(frames.length).toBeGreaterThan(2)
    expect(frames.filter((frame) => frame.includes('$20.00'))).toEqual([])
    expect(dock().textContent).toContain('$7.00')
    expect(server.sends).toEqual([])
  })

  it('an amount the reader chose stays on the button through the wait', async () => {
    await settled()
    await act(async () => pick('$2')!.click())
    await tick(100)
    expect(button().textContent).toBe('Tip this line $2')
    await asksAgain()
    await tick(1_200)
    expect(chosen()).toBe('$2')
    expect(button().textContent).toBe('Tip this line $2')
    await answersSame()
    await tick(2_000)
    expect(server.sends).toEqual([])
  })

  for (const into of AFTER)
    it(`a tap where "$2" stands, ${into} ms into the wait, sends nothing, then or later`, async () => {
      await settled()
      await asksAgain()
      await tick(into)
      await tapWhere('$2')
      await tick(1_200 - into)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(server.sends).toEqual([])
    })

  it('a second wait after the first: a tap where "$2" stands sends nothing', async () => {
    await settled()
    await asksAgain()
    await tick(1_200)
    await answersSame()
    await tick(1_500)
    await asksAgain()
    await tick(300)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    await tapWhere('$2')
    await tick(900)
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends).toEqual([])
  })

  it('one press on the button, which stood there, is one tip of $1 once the same session answers', async () => {
    await settled()
    await asksAgain()
    await tick(300)
    await press()
    await tick(900)
    expect(server.sends).toEqual([])
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends.map(({ cents }) => cents)).toEqual([100])
  })

  it('a press on the button is not sent when the answer takes longer than a press may wait', async () => {
    await settled()
    await asksAgain()
    await tick(300)
    await press()
    await tick(EARLY_PRESS_LIMIT_MS + 200)
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends).toEqual([])
  })

  it('a press on the button is not sent when the answer is that nobody is signed in', async () => {
    await settled()
    await asksAgain()
    await tick(300)
    await press()
    await tick(900)
    await answersSignedOut()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends).toEqual([])
  })

  it('a press on the button is not sent when the answer is another account', async () => {
    await settled()
    await asksAgain()
    await tick(300)
    await press()
    await tick(900)
    await answersOther()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends).toEqual([])
  })
})

describe('another session comes to this browser while the page asks', () => {
  // 40 cents: "$0.10" and "$0.25", amounts no first paint has. They say
  // what this reader can spend.
  const OWN = '$0.10 $0.25'
  async function settledWithLittle() {
    server.cents = 40
    await draw()
    await tick(2_000)
    expect(picks().join(' ')).toBe(OWN)
    expect(dock().hasAttribute('data-cold')).toBe(false)
    await asksAgain()
    await tick(300)
    expect(picks().join(' ')).toBe(OWN)
    expect(dock().hasAttribute('data-cold')).toBe(false)
  }
  const other = () => `${server.user}-other|session-${server.user}-other`
  /** How the other session is heard of. Another tab writes the token: the
   * store reads it, and the page still shows the first pair. A sign-in in
   * this tab: the page shows the new pair, and no event tells the store. */
  const WAYS = [
    {
      name: "another tab's token, which the store reads first",
      comes: (pair: string | null) => act(async () => tokenNames(pair)),
    },
    {
      name: "this tab's token, which the page shows first",
      comes: (pair: string | null) => {
        writeToken(pair)
        return draw({ pair })
      },
    },
  ]

  for (const way of WAYS)
    for (const who of ['another account', 'nobody'])
      it(`${way.name}, names ${who}: from that draw on, the first reader's amounts and rows are in none`, async () => {
        await settledWithLittle()
        const seen = draws()
        await way.comes(who === 'nobody' ? null : other())
        await tick(600)
        commits.on = null
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.filter((draw) => draw.amounts === OWN || draw.own)).toEqual(
          []
        )
        expect(server.sends).toEqual([])
      })

  for (const way of WAYS)
    for (const after of AFTER)
      it(`${way.name}, names another account: a tap where "$0.25" stood, ${after} ms after it, sends nothing from either account`, async () => {
        await settledWithLittle()
        await way.comes(other())
        await tick(after)
        await tapWhere('$0.25')
        await tick(900 - after)
        server.cents = 2000
        await answersOther()
        await tick(PAST_EVERY_WAIT)
        expect(server.sends).toEqual([])
      })

  it('once the other account is known, one press on its button is one tip', async () => {
    await settledWithLittle()
    await act(async () => tokenNames(other()))
    await tick(600)
    server.cents = 2000
    await answersOther()
    await tick(2_000)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(button().textContent).toBe('Tip this line $1')
    await press()
    await tick(2_000)
    expect(server.sends.map(({ cents }) => cents)).toEqual([100])
  })
})

describe('a render that React throws away', () => {
  it('is not what the bar showed last: the wait keeps the amounts that were drawn', async () => {
    await loads()
    await liveCodeComes()
    await tick(300)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    await rendersAndThrowsAway({}, { first: NEVER_DRAWN, noLive: true })
    await draw()
    await tick(300)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(button().textContent).toBe('Tip this line $1')
  })

  it("does not end what the bar keeps for the reader's session: the rows stay through a wait that follows", async () => {
    await settled()
    await rendersAndThrowsAway({ visibility: 'signed-out' })
    await asksAgain()
    await tick(300)
    expect(dock().hasAttribute('data-cold')).toBe(false)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(button().textContent).toBe('Tip this line $1')
  })
})

describe('a press that waited too long: the button says that nothing was sent, in the place of the amounts', () => {
  const missed = () => (button().textContent ?? '').startsWith('Nothing sent')
  async function untilMissed(words = 'Nothing sent. Tap to tip $1') {
    for (let step = 0; step < 100 && !missed(); step++) await tick(50)
    expect(button().textContent).toBe(words)
    // The button has the whole row now.
    expect(picks()).toEqual([])
  }
  const sent = () => server.sends.map(({ cents }) => cents)
  /** Inside the second in which the grown button takes no press, and after it. */
  const TAPS = [
    ...AFTER.map((after) => ({ after, tips: [] as number[] })),
    { after: 1_100, tips: [100] },
  ]

  for (const { after, tips } of TAPS)
    it(`a load with the live part in: a tap where "$2" stood, ${after} ms after those words came, sends ${tips.length ? 'one tip of $1, which the button states' : 'nothing'}`, async () => {
      await loads()
      await liveCodeComes()
      await tick(300)
      await press()
      await untilMissed()
      await tick(after)
      await tapWhere('$2')
      await tick(1_200)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(sent()).toEqual(tips)
    })

  for (const { after, tips } of TAPS)
    it(`a load before the live part: a tap where "$2" stood, ${after} ms after those words came, sends ${tips.length ? 'one tip of $1, which the button states' : 'nothing'}`, async () => {
      await loads()
      await tick(300)
      await press()
      await untilMissed()
      await tick(after)
      await tapWhere('$2')
      await tick(500)
      await liveCodeComes()
      await tick(600)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(sent()).toEqual(tips)
    })

  for (const { after, tips } of TAPS)
    it(`a second check of the session: a tap where "$2" stood, ${after} ms after those words came, sends ${tips.length ? 'one tip of $1, which the button states' : 'nothing'}`, async () => {
      await settled()
      await asksAgain()
      await tick(300)
      await press()
      await untilMissed()
      await tick(after)
      await tapWhere('$2')
      await tick(1_200)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(sent()).toEqual(tips)
    })

  for (const { after, tips } of TAPS)
    it(`with "$2" chosen the words name $2, and a press on them ${after} ms after they came sends ${tips.length ? 'one tip of $2' : 'nothing'}`, async () => {
      await settled()
      await act(async () => pick('$2')!.click())
      await tick(100)
      await asksAgain()
      await tick(300)
      expect(button().textContent).toBe('Tip this line $2')
      await press()
      await untilMissed('Nothing sent. Tap to tip $2')
      await tick(after)
      await press()
      await tick(1_200)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(sent()).toEqual(tips.map(() => 200))
    })
})

describe('the payments shell comes to the page after the live part', () => {
  for (const after of [...AFTER, 1_500])
    it(`a tap where "$2" stands, ${after} ms after the shell came, sends nothing`, async () => {
      page.shell = false
      await loads()
      await liveCodeComes()
      await tick(500)
      expect(picks()).toEqual(['$1', '$2', '$5'])
      await draw({ shell: true })
      expect(picks()).toEqual(['$1', '$2', '$5'])
      expect(button().textContent).toBe('Tip this line $1')
      await tick(after)
      await tapWhere('$2')
      await tick(1_600 - after)
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(server.sends).toEqual([])
    })
})

describe('the first paint has no amount', () => {
  /** The public terms were not read in time. */
  const NOT_READ = { control: true, known: false, offer: null, picks: null }
  /** They were read, and have no price: the first paint says that tipping
   * is paused, with no button. */
  const NO_PRICE = { control: true, known: true, offer: null, picks: null }
  async function loadsWith(first: unknown, at: number) {
    page.first = first
    reads.auth = { isAuthenticated: false, isLoading: true }
    await draw({ visibility: 'checking', liveCode: false })
    expect(picks()).toEqual([])
    await liveCodeComes()
    await tick(at)
    // Never words that ask for a choice with nothing to choose.
    expect(picks()).toEqual([])
    expect(button().textContent).toBe('Tip this line $1')
    await press()
    await tick(900)
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    return server.sends.map(({ cents }) => cents)
  }

  it('the terms were not read in time: in the wait the button states an amount and keeps one press, which is one tip', async () => {
    expect(await loadsWith(NOT_READ, 300)).toEqual([100])
  })

  it('the terms have no price: the button that comes in the place of the pause takes no press for a second', async () => {
    expect(await loadsWith(NO_PRICE, 300)).toEqual([])
  })

  it('the terms have no price: a press on that button after its second is kept, and is one tip', async () => {
    expect(await loadsWith(NO_PRICE, 1_100)).toEqual([100])
  })
})

describe('presses on the button in the wait', () => {
  it('three presses are one tip', async () => {
    await settled()
    await asksAgain()
    await tick(300)
    await press()
    await tick(200)
    await press()
    await tick(700)
    await press()
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends.map(({ cents }) => cents)).toEqual([100])
  })

  it('with "$2" chosen before the wait, a press is one tip of $2 once the same session answers', async () => {
    await settled()
    await act(async () => pick('$2')!.click())
    await tick(100)
    await asksAgain()
    await tick(300)
    expect(button().textContent).toBe('Tip this line $2')
    await press()
    await tick(900)
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends.map(({ cents }) => cents)).toEqual([200])
  })

  it('with "$5" chosen, and less than $5 left when the session answers: nothing is sent, and no smaller amount in its place', async () => {
    await settled()
    await act(async () => pick('$5')!.click())
    await tick(100)
    await asksAgain()
    await tick(300)
    expect(button().textContent).toBe('Tip this line $5')
    await press()
    await tick(900)
    server.cents = 254
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(server.sends).toEqual([])
    expect(button().textContent).toBe('Nothing sent. Tap to tip $2')
  })
})

// A tip is on its way. No press made before its result is known ever
// becomes a tip, whatever the page does meanwhile; after the result the
// reader presses anew, and that press is one more tip.
type How = 'tap' | 'finger' | 'mouse' | 'Enter' | 'Space'
type Plan = {
  amount?: '$2'
  /** The page asks again who is here, from then to then. */
  check?: readonly [number, number]
  /** A second press: when it goes down, and when it comes up. */
  press?: { how: How; down: number; up: number }
  /** The server's answer for the first tip: accepted, where none is named. */
  answer?: { at: number; with?: unknown }
  /** The reader taps another line of the article then. */
  otherLine?: number
}
/** The signer refused: nothing was charged, and the button offers the tip
 * again. */
const REFUSED = { kind: 'stopped', reason: 'above_limit', message: '' }
/** No answer came for a tip that left: its result is not known. */
const NO_ANSWER = { kind: 'unconfirmed' }
/** The tips that left this browser, in cents: one for each request. The
 * engine gives the signer a request again when it comes back to it. */
const tips = () => [
  ...new Map(
    server.sends.map(({ requestId, pressId, cents }) => [
      pressId ?? requestId,
      cents,
    ])
  ).values(),
]
const answers = (answer?: unknown) =>
  act(async () => server.waiting.splice(0).forEach((take) => take(answer)))
const key = (how: How) => (how === 'Enter' ? 'Enter' : ' ')
/** A mouse's events name their pointer, and its button. */
const MOUSE = {
  bubbles: true,
  cancelable: true,
  pointerType: 'mouse',
  button: 0,
} as const
/** A press begins: the finger or the key goes down. Enter presses as it
 * goes down. */
const goesDown = (how: How) =>
  act(async () => {
    const on = button()
    if (how === 'mouse') {
      on.dispatchEvent(
        new PointerEvent('pointerdown', { ...MOUSE, isPrimary: true })
      )
      on.dispatchEvent(new MouseEvent('mousedown', MOUSE))
    } else if (how === 'tap' || how === 'finger')
      on.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
      )
    else {
      on.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: key(how) })
      )
      if (how === 'Enter') on.click()
    }
  })
/** It ends: the finger comes up, Space comes up, a held Enter repeats. A
 * finger's click says that it is one (`detail`), as in a browser. */
const comesUp = (how: How) =>
  act(async () => {
    const on = button()
    if (how === 'mouse') {
      on.dispatchEvent(
        new PointerEvent('pointerup', { ...MOUSE, isPrimary: true })
      )
      on.dispatchEvent(new MouseEvent('mouseup', MOUSE))
      on.dispatchEvent(new PointerEvent('click', { ...MOUSE, detail: 1 }))
      return
    }
    if (how === 'tap' || how === 'finger') {
      on.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
      )
      on.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
      return
    }
    on.dispatchEvent(
      new KeyboardEvent(how === 'Enter' ? 'keydown' : 'keyup', {
        bubbles: true,
        key: key(how),
        repeat: how === 'Enter',
      })
    )
    on.click()
  })
/** One press on the settled bar at 0 ms, then the plan, to its end: the
 * tips that left, in cents. Times are in steps of 50 ms. */
async function plays(plan: Plan) {
  await settled()
  if (plan.amount) {
    await act(async () => pick(plan.amount!)!.click())
    await tick(100)
  }
  await press()
  for (let at = 0; at <= 12_000; at += 50) {
    if (at === plan.check?.[0]) await asksAgain()
    if (at === plan.otherLine) await draw({ line: OTHER_LINE })
    if (at === plan.press?.down) await goesDown(plan.press.how)
    if (at === plan.press?.up) await comesUp(plan.press.how)
    if (at === plan.answer?.at) await answers(plan.answer.with)
    if (at === plan.check?.[1]) await answersSame()
    await tick(50)
    // A tip that leaves after the first has its answer is accepted at once.
    if (plan.answer && at > plan.answer.at) await answers()
  }
  return tips()
}
const tap = (at: number) => ({ how: 'tap' as const, down: at, up: at })
const cents = (plan: Plan) => (plan.amount ? 200 : 100)
const AMOUNTS = [undefined, '$2'] as const
const named = (amount: Plan['amount']) => amount ?? '$1'

describe('a tip is on its way, and the button is pressed again before its result', () => {
  // The question, the second press, the first tip's answer and the session's
  // answer, in ms after the first press.
  for (const amount of AMOUNTS)
    for (const asks of [100, 700])
      for (const second of [asks + 350, asks + 900, asks + 1_500])
        for (const accepted of [50, 300, 1_000])
          for (const session of [100, 500, 1_500])
            it(`${named(amount)}, the page asks at ${asks}, second press at ${second}, accepted at ${second + accepted}, the session answers at ${second + session}: one tip`, async () => {
              const plan = {
                amount,
                check: [asks, second + session],
                press: tap(second),
                answer: { at: second + accepted },
              } as const
              expect(await plays(plan)).toEqual([cents(plan)])
            })

  for (const amount of AMOUNTS)
    for (const second of [450, 1_000, 1_600, 2_200])
      for (const accepted of [50, 300, 1_000])
        it(`${named(amount)}, no session check, second press at ${second}, accepted at ${second + accepted}: one tip`, async () => {
          const plan = {
            amount,
            press: tap(second),
            answer: { at: second + accepted },
          }
          expect(await plays(plan)).toEqual([cents(plan)])
        })

  for (const amount of AMOUNTS)
    for (const asks of [100, 700])
      for (const accepted of [950, 1_200, 1_900])
        for (const session of [1_000, 1_400, 2_400])
          it(`${named(amount)}, the page asks at ${asks}, no second press, accepted at ${asks + accepted}, the session answers at ${asks + session}: one tip`, async () => {
            const plan = {
              amount,
              check: [asks, asks + session],
              answer: { at: asks + accepted },
            } as const
            expect(await plays(plan)).toEqual([cents(plan)])
          })

  for (const check of [[700, 1_550], undefined] as const)
    for (const amount of AMOUNTS)
      for (const how of ['finger', 'Enter', 'Space'] as const)
        it(`${named(amount)}, ${check ? 'the page asks at 700' : 'no session check'}: ${how} down at 650 and up at 1050, accepted at 1350: one tip`, async () => {
          const plan = {
            amount,
            check,
            press: { how, down: 650, up: 1_050 },
            answer: { at: 1_350 },
          }
          expect(await plays(plan)).toEqual([cents(plan)])
        })

  for (const check of [[700, 2_200], undefined] as const)
    for (const amount of AMOUNTS)
      it(`${named(amount)}, ${check ? 'the page asks at 700' : 'no session check'}: the reader taps another line at 1000 and the button at 1300, accepted at 1600: one tip`, async () => {
        const plan = {
          amount,
          check,
          otherLine: 1_000,
          press: tap(1_300),
          answer: { at: 1_600 },
        }
        expect(await plays(plan)).toEqual([cents(plan)])
      })

  it('through the check the button says that the tip is on its way, and takes no press', async () => {
    await settled()
    await press()
    await tick(300)
    expect(button().textContent).toBe('Sending $1')
    await asksAgain()
    for (let at = 0; at < 1_500; at += 50) {
      expect(button().textContent).toBe('Sending $1')
      expect(button().getAttribute('aria-disabled')).toBe('true')
      await tick(50)
    }
    // The layer is back while the tip is still on its way.
    await answersSame()
    for (let at = 0; at < 1_500; at += 50) {
      expect(button().textContent).toBe('Sending $1')
      expect(button().getAttribute('aria-disabled')).toBe('true')
      await tick(50)
    }
    await press()
    await tick(PAST_EVERY_WAIT)
    expect(tips()).toEqual([100])
  })
})

describe('the result of a tip, and a press before it or after it', () => {
  for (const check of [[500, 2_500], undefined] as const)
    for (const amount of AMOUNTS)
      it(`${named(amount)}, accepted at 300, ${check ? 'the page asks from 500 to 2500, the receipt comes in that time' : 'no session check'}, a press at 1500: one tip`, async () => {
        const plan = { amount, check, press: tap(1_500), answer: { at: 300 } }
        expect(await plays(plan)).toEqual([cents(plan)])
      })

  for (const [words, answer] of [
    ['refused', REFUSED],
    ['not known', NO_ANSWER],
  ] as const)
    for (const check of [[700, 2_200], undefined] as const)
      for (const amount of AMOUNTS)
        it(`${named(amount)}, the result is ${words} at 1500, ${check ? 'the page asks from 700 to 2200' : 'no session check'}, a press at 1300: one request, and no tip from that press`, async () => {
          const plan = {
            amount,
            check,
            press: tap(1_300),
            answer: { at: 1_500, with: answer },
          }
          expect(await plays(plan)).toEqual([cents(plan)])
        })

  // Accepted at 300. The receipt rises, is on the screen, and the bar lets
  // the tip go: 2,050 ms after the press its button offers a tip again, by
  // itself.
  const LET_GO = 2_050
  it('the button offers a tip again 2,050 ms after the press', async () => {
    await settled()
    await press()
    await tick(300)
    await answers()
    await tick(LET_GO - 300 - 50)
    expect(button().textContent).toBe('Sent $1')
    await tick(50)
    expect(button().textContent).toBe('Tip this line $1')
  })

  for (const after of AFTER)
    it(`a press ${after} ms after the button offers a tip again is no tip: one tip`, async () => {
      expect(
        await plays({ press: tap(LET_GO + after), answer: { at: 300 } })
      ).toEqual([100])
    })

  for (const how of ['finger', 'Enter', 'Space'] as const)
    it(`${how} down before the result and up 1,300 ms after the button offers a tip again is no tip: one tip`, async () => {
      expect(
        await plays({
          press: { how, down: 250, up: LET_GO + 1_300 },
          answer: { at: 300 },
        })
      ).toEqual([100])
    })

  for (const check of [[LET_GO + 100, LET_GO + 600], undefined] as const)
    for (const amount of AMOUNTS)
      for (const how of ['tap', 'finger', 'Enter', 'Space'] as const)
        it(`${named(amount)}, ${check ? 'a session check after the result' : 'no session check'}: one new ${how}, 1,300 ms after the button offers a tip again, is one more tip, for the same line and amount: two tips`, async () => {
          const at = LET_GO + 1_300
          const plan = {
            amount,
            check,
            press: { how, down: at, up: how === 'tap' ? at : at + 100 },
            answer: { at: 300 },
          }
          expect(await plays(plan)).toEqual([cents(plan), cents(plan)])
        })

  for (const amount of AMOUNTS)
    it(`${named(amount)}, accepted at 300, the page asks from 3150 to 4150, a new press at 3350 in that time: two tips, as with no session check`, async () => {
      const plan = {
        amount,
        check: [LET_GO + 1_100, LET_GO + 2_100],
        press: tap(LET_GO + 1_300),
        answer: { at: 300 },
      } as const
      expect(await plays(plan)).toEqual([cents(plan), cents(plan)])
    })
})

describe('a press that waits for the page is for the words and the edition it was made on', () => {
  /** A press on the first paint, kept; then the page as `next` has it, the
   * live part, and the session's answer. */
  async function waits(next: Partial<typeof page>, words: string) {
    await loads(words)
    await tick(300)
    await press()
    await tick(300)
    await draw(next)
    await liveCodeComes()
    await tick(600)
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    return tips()
  }

  it('the same edition: the press on a line is one tip', async () => {
    expect(await waits({}, 'Tip this line $1')).toEqual([100])
  })

  it('the same edition: the press for the whole article is one tip', async () => {
    page.line = null
    expect(await waits({}, 'Tip Tomás $1')).toEqual([100])
  })

  it('a new edition with other words at the same place: nothing is sent, and the bar says so', async () => {
    expect(
      await waits({ edition: 2, line: LINE_REWRITTEN }, 'Tip this line $1')
    ).toEqual([])
    expect(button().textContent).toBe('Nothing sent. Tap to tip $1')
  })

  it('other words at the same place in the same edition, on a page that reads the line again: nothing is sent, and the bar says so', async () => {
    expect(
      await waits({ line: LINE_REWRITTEN, rereads: true }, 'Tip this line $1')
    ).toEqual([])
    expect(button().textContent).toBe('Nothing sent. Tap to tip $1')
  })

  it('a new edition while a press for the whole article waits: nothing is sent, and the bar says so', async () => {
    page.line = null
    expect(await waits({ edition: 2 }, 'Tip Tomás $1')).toEqual([])
    expect(button().textContent).toBe('Nothing sent. Tap to tip $1')
  })
})

describe('a press soon after an ordinary load is one tip or has words, never silent', () => {
  /** The terms were not read in time for the first paint: its button
   * states no amount, and no amounts stand beside it, until the live part
   * brings them. */
  const NO_AMOUNTS = { control: true, known: false, offer: null, picks: null }
  const ONE_TIP = { tips: [100], sent: true, last: 'Tip this line $1' }
  // A press on a button that stated no amount is for no amount.
  const WORDS = {
    tips: [],
    sent: false,
    last: 'Nothing sent. Tap to tip $1',
  }
  for (const [paint, first] of [
    ['the first paint has the amounts', FIRST],
    ['the first paint has no amounts', NO_AMOUNTS],
  ] as const)
    for (const comes of [0, 2_000])
      for (const at of [200, 700, 1_200, 1_700, 2_200, 2_700]) {
        const end = first === NO_AMOUNTS && at < comes ? WORDS : ONE_TIP
        it(`${paint}, the live part and the session's answer come at ${comes} ms, a press at ${at} ms: ${end === ONE_TIP ? 'one tip' : 'no tip, and the button says so'}`, async () => {
          page.first = first
          reads.auth = { isAuthenticated: false, isLoading: true }
          await draw({ visibility: 'checking', liveCode: false })
          const words: string[] = []
          for (let now = 0; now <= 8_000; now += STEP_MS) {
            if (now === comes) {
              await liveCodeComes()
              await answersSame()
            }
            if (now === at) await press()
            await answers()
            await tick(STEP_MS)
            const said = button().textContent ?? ''
            if (words.at(-1) !== said) words.push(said)
          }
          expect({
            tips: tips(),
            sent: words.includes('Sent $1'),
            last: words.at(-1),
          }).toEqual(end)
        })
      }
})

describe('a double tap whose first tap the hold took', () => {
  /** A tip at 0 ms, accepted at 300: its button offers a tip again at
   * 2,050 ms and takes no press until 3,050. A tap at `first`, which the
   * hold takes; then the later taps, each so long after the first. The
   * tips that left, with their lines. */
  async function taps(first: number, later: number[], line?: typeof LINE) {
    await settled()
    await press()
    await tick(300)
    await answers()
    await tick(first - 300)
    expect(button().textContent).toBe('Tip this line $1')
    await press()
    let since = 0
    if (line) {
      // The line the reader chose comes between the two taps.
      await tick((since = 60))
      await draw({ line })
    }
    for (const at of later) {
      await tick(at - since)
      since = at
      await press()
    }
    for (let left = 0; left < 4; left++) {
      await tick(300)
      await answers()
    }
    await tick(PAST_EVERY_WAIT)
    return [
      ...new Map(
        server.sends.map(({ requestId, passage }) => [
          requestId,
          (passage as typeof LINE).text,
        ])
      ).values(),
    ]
  }

  for (const gap of [120, 300])
    it(`another line comes between the taps, the second ${gap} ms after the first: no tip for the new line`, async () => {
      expect(await taps(2_250, [gap], OTHER_LINE)).toEqual(['Line A'])
    })

  it('another line comes between the taps, the second 600 ms after the first: one tip for the new line', async () => {
    expect(await taps(2_250, [600], OTHER_LINE)).toEqual(['Line A', 'Line B'])
  })

  // The first tap 50 ms before the hold ends: the second is after it.
  for (const gap of [120, 300])
    it(`the same line, the second tap ${gap} ms after the first and after the hold: no tip`, async () => {
      expect(await taps(3_000, [gap])).toEqual(['Line A'])
    })

  it('the same line, the second tap 600 ms after the first: one more tip', async () => {
    expect(await taps(3_000, [600])).toEqual(['Line A', 'Line A'])
  })

  it('a tap that the guard dropped starts no guard of its own: taps 300 and 600 ms after the first are one more tip', async () => {
    expect(await taps(3_000, [300, 600])).toEqual(['Line A', 'Line A'])
  })
})

describe('a press that is not sent, and the tip the bar shows since', () => {
  const NOT_SENT = 'Nothing sent. Tap to tip $1'
  // The press was made while an earlier tip of the reader had no result.
  const NO_NEW_TIP = 'No new tip. Tap to tip $1'
  const NO_NEW_TIP_SAID =
    'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
  /** What happens, and when, in ms from the first press. */
  type Step = [at: number, what: () => Promise<unknown> | unknown]
  /** What the bar said for a screen reader in the last `shows`, as it
   * changed. */
  let said: string[] = []
  /** One press on the settled bar at 0 ms, then the steps: the button's
   * words as they change, to `until`. */
  async function shows(steps: Step[], until: number) {
    await settled()
    await press()
    const words: string[] = []
    said = []
    for (let at = 0; at <= until; at += STEP_MS) {
      for (const [when, what] of steps) if (when === at) await what()
      await tick(STEP_MS)
      const now = button().textContent ?? ''
      if (words.at(-1) !== now) words.push(now)
      const says = host.querySelector('.qt-read__said')?.textContent ?? ''
      if (says && said.at(-1) !== says) said.push(says)
    }
    return words
  }
  /** The reader leaves the article and comes back to it in the app: the
   * bar is another one, the payments engine is the same. */
  const drawnAnew = (next: Partial<typeof page> = {}) =>
    draw({ bar: 2, ...next })

  for (const [order, result] of [
    ['before the live part comes', 1_950],
    ['after it', 2_600],
  ] as const)
    it(`the bar is drawn anew, pressed, and the first tip's result comes ${order}: the button says how that tip ended, never that nothing was sent, and takes one new press`, async () => {
      const words = await shows(
        [
          [200, () => drawnAnew({ liveCode: false })],
          [1_800, press],
          [2_300, liveCodeComes],
          [result, answers],
          [6_000, press],
          [6_300, answers],
        ],
        9_000
      )
      expect(words).not.toContain(NOT_SENT)
      expect(words).not.toContain(NO_NEW_TIP)
      expect(words.filter((now) => now === 'Sent $1')).toHaveLength(2)
      expect(words.at(-1)).toBe('Tip this line $1')
      expect(tips()).toEqual([100, 100])
    })

  it('the bar is drawn anew while the page asks who is here, and pressed: it says that no new tip was sent until it shows the first tip, and not after "Sent"', async () => {
    const words = await shows(
      [
        [
          200,
          async () => {
            await asksAgain()
            await drawnAnew()
          },
        ],
        [1_800, press],
        [2_300, answersSame],
        [2_600, answers],
      ],
      7_000
    )
    expect(tips()).toEqual([100])
    expect(words).not.toContain(NOT_SENT)
    expect(words.slice(words.indexOf(NO_NEW_TIP))).toEqual([
      NO_NEW_TIP,
      'Sending $1',
      'Sent $1',
      'Tip this line $1',
    ])
    // The sentence goes when the bar shows that tip, and does not come
    // back after its "Sent".
    expect(said).toEqual([NO_NEW_TIP_SAID, 'Sent $1. You tipped Tomás.'])
  })

  for (const [where, line, offer] of [
    ['another line', OTHER_LINE, 'Tip this line $1'],
    ['the whole article', null, 'Tip Tomás $1'],
  ] as const)
    it(`the bar is drawn anew on ${where} and pressed: no tip of that press, and the button keeps saying that no new tip was sent`, async () => {
      const words = await shows(
        [
          [200, () => drawnAnew({ liveCode: false, line })],
          [1_800, press],
          [2_300, liveCodeComes],
          [2_600, answers],
        ],
        7_000
      )
      expect(tips()).toEqual([100])
      expect(words).toEqual(['Sending $1', offer, NO_NEW_TIP])
      expect(said.at(-1)).toBe(NO_NEW_TIP_SAID)
    })
})

describe('the end of a tip is shown once', () => {
  /** One press at 0 ms, accepted at 300, to 7 s: how often "Sent $1" came
   * to the button, its receipt rose, and it was said. */
  async function ends(check?: readonly [number, number]) {
    await settled()
    await press()
    const seen = { button: [''], receipt: [''], said: [''] }
    const notes = (list: string[], now: string) =>
      void (list.at(-1) !== now && list.push(now))
    for (let at = 0; at <= 7_000; at += STEP_MS) {
      if (at === check?.[0]) await asksAgain()
      // The engine gives the signer the request again when it is back:
      // each one is answered.
      if (at >= 300) await answers()
      if (at === check?.[1]) await answersSame()
      await tick(STEP_MS)
      notes(seen.button, button().textContent ?? '')
      notes(
        seen.receipt,
        host.querySelector<HTMLElement>('[data-receipt]')?.dataset.receipt ?? ''
      )
      notes(seen.said, host.querySelector('.qt-read__said')?.textContent ?? '')
    }
    return {
      button: seen.button.filter((now) => now === 'Sent $1').length,
      receipt: seen.receipt.filter(Boolean).length,
      said: seen.said.filter(Boolean),
      tips: tips(),
    }
  }
  const ONCE = {
    button: 1,
    receipt: 1,
    said: ['Sent $1. You tipped Tomás.'],
    tips: [100],
  }

  it('with no session check', async () => {
    expect(await ends()).toEqual(ONCE)
  })

  for (const check of [
    [100, 150],
    [100, 200],
    [100, 250],
    [100, 300],
    [100, 1_000],
    [500, 2_500],
    [500, 700],
    [1_000, 1_100],
    [1_900, 2_400],
    [2_100, 2_600],
  ] as const)
    it(`the page asks who is here from ${check[0]} to ${check[1]}`, async () => {
      expect(await ends(check)).toEqual(ONCE)
    })

  // While the page asks, the money layer has nothing to say of the tip, and
  // the bar keeps its "Sent". The bar itself ends those words when the
  // receipt has covered it: the layer cannot be told then.
  it('the page asks who is here from 500 to 6,500, longer than "Sent" stands: the button stops saying "Sent $1" as with no check, long before the answer, and nothing more is sent', async () => {
    /** When the button said "Sent $1" last, in ms after the press, and its
     * words 4 s after the press. */
    async function sentUntil(check?: readonly [number, number]) {
      await settled()
      await press()
      let last = -1
      let later = ''
      for (let at = 0; at <= 8_000; at += STEP_MS) {
        if (at === check?.[0]) await asksAgain()
        if (at >= 300) await answers()
        if (at === check?.[1]) await answersSame()
        await tick(STEP_MS)
        if (button().textContent === 'Sent $1') last = at + STEP_MS
        if (at === 4_000) later = button().textContent ?? ''
      }
      return { last, later, end: button().textContent, tips: tips() }
    }
    const asked = await sentUntil([500, 6_500])
    expect(asked.last).toBeGreaterThan(300)
    expect(asked.last).toBeLessThanOrEqual(3_500)
    expect(asked).toMatchObject({
      later: 'Tip this line $1',
      end: 'Tip this line $1',
      tips: [100],
    })
  })
})

describe('a press is judged by its own beginning', () => {
  /** A first press at 0 ms, accepted at 300, then the steps, to 8 s. */
  async function walks(
    first: () => Promise<unknown>,
    steps: [at: number, what: () => Promise<unknown> | unknown][]
  ) {
    await settled()
    await first()
    for (let at = 0; at <= 8_000; at += STEP_MS) {
      if (at === 300) await answers()
      for (const [when, what] of steps) if (when === at) await what()
      await tick(STEP_MS)
    }
    return tips()
  }
  // The button offers a tip again 2,050 ms after the press, and takes a
  // press 1 s after that.
  const NEW_PRESS = 2_050 + 1_300

  // The shell's guard gives a pointer's click the time of the last finger
  // that came up, for 5 s (system/pressGuard.ts): this click comes later.
  const LATER = 6_000
  it('a tip by finger, then 6 s later a click with no pointer of its own (an assistive tool): a new press, two tips', async () => {
    expect(
      await walks(async () => {
        await goesDown('finger')
        await comesUp('finger')
      }, [
        [
          LATER,
          () =>
            act(async () =>
              button().dispatchEvent(
                new MouseEvent('click', {
                  bubbles: true,
                  cancelable: true,
                  detail: 1,
                })
              )
            ),
        ],
        [LATER + 300, answers],
      ])
    ).toEqual([100, 100])
  })

  it('a key went down on an amount before the result and did not come up; a click on the button with no key of its own: a new press, two tips', async () => {
    expect(
      await walks(press, [
        [
          250,
          () =>
            act(async () =>
              pick('$1')!.dispatchEvent(
                new KeyboardEvent('keydown', { bubbles: true, key: ' ' })
              )
            ),
        ],
        [NEW_PRESS, press],
        [NEW_PRESS + 300, answers],
      ])
    ).toEqual([100, 100])
  })

  for (const [after, sent] of [
    [300, [100]],
    [1_300, [100, 100]],
  ] as const)
    it(`the page lets the tipped line go with the result, and the button for the whole article is pressed ${after} ms later: ${sent.length === 1 ? 'no tip, the button came by itself' : 'a new press, two tips'}`, async () => {
      expect(
        await walks(press, [
          [2_050, () => draw({ line: null })],
          [2_050 + after, press],
          [2_050 + after + 300, answers],
        ])
      ).toEqual(sent)
    })
})

/** The shell's script, as the browser runs it: once for the page, before
 * the dock is parsed. A second copy would take each click a second time. */
let shellScriptRan = false
function shellScriptRuns() {
  if (shellScriptRan) return
  shellScriptRan = true
  new Function(EARLY_TIP_SCRIPT)()
}

// Another page shares storage but has its own outbox and engine memory.
function inOtherTab(userId: string, more: Partial<OutboxEntry> = {}) {
  const other = createOutbox()
  other.put(
    {
      requestId: 'first',
      userId,
      articleId: ARTICLE.id,
      passage: null,
      amountCents: 100,
      estimate: '1',
      pressedFor: `${userId}|session-${userId}`,
      createdAt: Date.now(),
      load: 'other-tab',
      meta: { articleTitle: ARTICLE.title, writerName: 'Tomás', href: null },
      ...more,
    },
    true
  )
  expect(other.list(userId)).toHaveLength(1)
  return () => {
    other.remove('first')
    expect(other.list(userId)).toHaveLength(0)
  }
}

describe('a press in a second tab before its payments code loads', () => {
  beforeAll(() => {
    shellScriptRuns()
  })

  for (const time of ['before hydration', 'after hydration']) {
    const inline = time === 'before hydration'

    // A line is selected only after hydration. Before that, the article's
    // button belongs to the shell until the bar takes its record.
    async function open() {
      if (inline) {
        page.line = null
        window.history.replaceState(null, '', ARTICLE.href)
        Object.defineProperty(performance, 'timeOrigin', {
          configurable: true,
          value: Date.now() - 60_000,
        })
        host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
      } else {
        await loads()
      }
      await tick(300)
    }

    async function click() {
      if (!inline) return press()
      const b = host.querySelector('button')!
      b.click()
      expect(b.getAttribute('aria-busy')).toBe('true')
      host.replaceChildren()
    }

    async function finish() {
      await tick(200)
      if (inline) await draw({ liveCode: false })
      await liveCodeComes()
      await answersSame()
      await tick(PAST_EVERY_WAIT)
    }

    async function expectOneTip() {
      expect(tips()).toEqual([100])
      const [sent] = server.sends
      if (!sent) throw new Error('The signer received no request')
      expect(sent.passage).toEqual(inline ? null : LINE)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(server.accepted).toEqual([sent.requestId])
    }

    it(`${time}: drops a press made during a tip even if it ends before the code arrives, then takes one fresh press`, async () => {
      await open()
      const end = inOtherTab(server.user)
      await click()
      end()
      await finish()
      expect(tips()).toEqual([])
      expect(button().textContent).toBe('No new tip. Tap to tip $1')
      expect(host.querySelector('.qt-read__said')?.textContent).toBe(
        'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
      )
      await press()
      await tick(PAST_EVERY_WAIT)
      await expectOneTip()
    })

    it(`${time}: drops a press if storage refused the read at the press`, async () => {
      await open()
      const read = localStorage.getItem.bind(localStorage)
      const refused = vi
        .spyOn(window.localStorage, 'getItem')
        .mockImplementation((key) => {
          if (key === OUTBOX_KEY)
            throw new DOMException('Unavailable', 'SecurityError')
          return read(key)
        })
      try {
        expect(() => localStorage.getItem(OUTBOX_KEY)).toThrow('Unavailable')
        await click()
      } finally {
        refused.mockRestore()
      }
      await finish()
      expect(tips()).toEqual([])
      expect(button().textContent).toBe('Nothing sent. Tap to tip $1')
      await press()
      await tick(PAST_EVERY_WAIT)
      await expectOneTip()
    })

    it(`${time}: a different reader’s tip does not block this press`, async () => {
      await open()
      const end = inOtherTab('another-reader')
      await click()
      end()
      await finish()
      await expectOneTip()
    })

    it(`${time}: a press after the other tab has a result sends once`, async () => {
      await open()
      const end = inOtherTab(server.user)
      end()
      await click()
      await finish()
      await expectOneTip()
    })
  }
})

describe('a press that waited too long says whether an earlier tip stood', () => {
  const MISSED = 'Nothing sent. Tap to tip $1'
  const MISSED_SAID = 'Nothing was sent. Tap to tip again.'
  const EARLIER = 'No new tip. Tap to tip $1'
  const EARLIER_SAID =
    'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
  const says = () => host.querySelector('.qt-read__said')?.textContent ?? ''
  /** A press on the first paint, 300 ms after the load, with the session
   * not answered: it waits 3 seconds and is dropped. `code`: when the
   * payments code comes, in ms after the press. The button's words, and
   * what the bar said, when the press was dropped. */
  async function dropped(stands: string | null, code: number | null) {
    await loads()
    await tick(300)
    const end = stands === null ? null : inOtherTab(stands)
    await press()
    for (let at = 0; at <= EARLY_PRESS_LIMIT_MS + 500; at += STEP_MS) {
      if (at === code) await liveCodeComes()
      await tick(STEP_MS)
    }
    expect(tips()).toEqual([])
    // The button has the whole row.
    expect(picks()).toEqual([])
    const shown = { button: button().textContent, said: says() }
    // The other tab's tip has its result. The words stay until the next
    // press, which is one tip.
    end?.()
    await tick(1_100)
    expect(button().textContent).toBe(shown.button)
    await press()
    await tick(500)
    if (code === null) await liveCodeComes()
    await tick(600)
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(tips()).toEqual([100])
    expect(button().textContent).not.toBe(shown.button)
    return shown
  }

  for (const [when, code] of [
    ['the payments code never came before the drop', null],
    ['the payments code came 500 ms after the press', 500],
  ] as const) {
    it(`a tip of this reader stood in another tab at the press, ${when}: "No new tip", and the next press is one tip`, async () => {
      expect(await dropped(server.user, code)).toEqual({
        button: EARLIER,
        said: EARLIER_SAID,
      })
    })

    it(`a tip of another reader stood in this browser at the press, ${when}: "Nothing sent", and the next press is one tip`, async () => {
      expect(await dropped('another-reader', code)).toEqual({
        button: MISSED,
        said: MISSED_SAID,
      })
    })

    it(`no tip stood at the press, ${when}: "Nothing sent", and the next press is one tip`, async () => {
      expect(await dropped(null, code)).toEqual({
        button: MISSED,
        said: MISSED_SAID,
      })
    })
  }
})

describe('a second press that spans the end of the double-press guard', () => {
  // The edge is exact to the millisecond: the clock stands still between
  // two events.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
  })

  /** A tip at 0 ms, accepted at 300: its button offers a tip again at
   * 2,050 ms and takes no press until 3,050. A tap at `first`, which the
   * hold takes; then a second press that goes down `gap` ms after it and
   * comes up `duration` ms later. The tips that left, with their lines. */
  async function taps(
    first: number,
    gap: number,
    duration: number,
    how: How,
    line?: typeof LINE
  ) {
    await settled()
    await press()
    await tick(300)
    await answers()
    await tick(first - 300)
    expect(button().textContent).toBe('Tip this line $1')
    await goesDown('finger')
    await comesUp('finger')
    let since = 0
    if (line) {
      // The line the reader chose comes between the two presses.
      await tick((since = 60))
      await draw({ line })
    }
    await tick(gap - since)
    await goesDown(how)
    await tick(duration)
    await comesUp(how)
    for (let left = 0; left < 4; left++) {
      await tick(300)
      await answers()
    }
    await tick(PAST_EVERY_WAIT)
    return [
      ...new Map(
        server.sends.map(({ requestId, passage }) => [
          requestId,
          (passage as typeof LINE).text,
        ])
      ).values(),
    ]
  }

  for (const how of ['finger', 'Space'] as const)
    for (const [where, first, line] of [
      ['the same line', 3_000, undefined],
      ['a new line between the two', 2_250, OTHER_LINE],
    ] as const)
      for (const [gap, duration] of [
        [300, 30],
        [300, 140],
        [390, 30],
        [399, 140],
        [400, 140],
        [600, 140],
      ] as const)
        it(`${where}, ${how}: down ${gap} ms after the tap the hold took, up at ${gap + duration}: ${gap < 400 ? 'no tip' : 'one more tip'}`, async () => {
          expect(await taps(first, gap, duration, how, line)).toEqual(
            gap < 400 ? ['Line A'] : ['Line A', line ? 'Line B' : 'Line A']
          )
        })

  // The older guard, after a press that was sent: the button is busy, and
  // then takes no press for a second after the result.
  for (const how of ['finger', 'Space'] as const)
    for (const [result, answer] of [
      ['accepted', undefined],
      ['refused', REFUSED],
      ['left with no answer', NO_ANSWER],
    ] as const)
      it(`a tip that was sent, ${how} down 300 ms after it and up at 440, the tip ${result} at 350: no second tip`, async () => {
        await settled()
        await press()
        await tick(300)
        await goesDown(how)
        await tick(50)
        await answers(answer)
        await tick(90)
        await comesUp(how)
        for (let left = 0; left < 4; left++) {
          await tick(300)
          await answers()
        }
        await tick(PAST_EVERY_WAIT)
        expect(tips()).toEqual([100])
      })
})

// A finger or a key that goes down while a tip of the same reader stands in
// another tab, and comes up after that tip has ended there: the reader has
// not seen that end, so the press is no tip, and the next press is one.
// Another reader's tip, or none, leaves the press its one tip. On a bar that
// is ready, on one whose payments code still loads, and on the server's own
// HTML before any script of the page has run.
describe('when another tab finishes between down and up', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  for (const mode of ['ready', 'still loading'] as const)
    for (const who of ['same', 'other', 'none'] as const)
      for (const how of ['finger', 'Space'] as const)
        for (const held of [50, 150, 900])
          it(`${mode}, ${how} for ${held}ms, ${who} reader, allows only fresh tips`, async () => {
            if (mode === 'ready') await settled()
            else {
              await loads()
              await tick(300)
            }
            const end =
              who === 'none'
                ? () => {}
                : inOtherTab(who === 'same' ? server.user : 'elsewhere')
            await goesDown(how)
            await tick(held - 15)
            end()
            await tick(15)
            await comesUp(how)
            if (mode === 'still loading') {
              await tick(200)
              await liveCodeComes()
              await answersSame()
            }
            await tick(400)
            await answers()
            await tick(PAST_EVERY_WAIT)
            const expected = who === 'same' ? [] : [100]
            expect(tips()).toEqual(expected)
            expect(server.accepted).toHaveLength(expected.length)
            if (who === 'same') {
              await press()
              await tick(400)
              await answers()
              await tick(PAST_EVERY_WAIT)
              expect(tips()).toEqual([100])
              expect(server.accepted).toHaveLength(1)
            }
          })
})

describe('when another tab finishes between down and up, and the release comes later', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  for (const mode of ['ready', 'still loading'] as const)
    for (const who of ['same', 'other', 'none'] as const)
      for (const how of ['finger', 'Space'] as const)
        for (const held of [65, 650, 1150])
          it(`${mode}, ${how} for ${held}ms, ${who} reader, allows only fresh tips after a later release`, async () => {
            if (mode === 'ready') await settled()
            else {
              await loads()
              await tick(300)
            }
            const end =
              who === 'none'
                ? () => {}
                : inOtherTab(who === 'same' ? server.user : 'elsewhere')
            await goesDown(how)
            await tick(50)
            end()
            await tick(held - 50)
            await comesUp(how)
            if (mode === 'still loading') {
              await tick(200)
              await liveCodeComes()
              await answersSame()
            }
            await tick(400)
            await answers()
            await tick(PAST_EVERY_WAIT)
            const expected = who === 'same' ? [] : [100]
            expect(tips()).toEqual(expected)
            expect(server.accepted).toHaveLength(expected.length)
            if (who === 'same') {
              await press()
              await tick(400)
              await answers()
              await tick(PAST_EVERY_WAIT)
              expect(tips()).toEqual([100])
              expect(server.accepted).toHaveLength(1)
            }
          })
})

describe('when another tab finishes between down and up on the original html', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  beforeAll(() => {
    shellScriptRuns()
  })
  for (const who of ['same', 'other', 'none'] as const)
    for (const delay of [15, 600, 1100])
      for (const how of ['finger', 'Space'] as const)
        it(`original ${how} release ${delay}ms after other tab finishes for ${who} reader`, async () => {
          page.line = null
          window.history.replaceState(null, '', ARTICLE.href)
          Object.defineProperty(performance, 'timeOrigin', {
            configurable: true,
            value: Date.now() - 60_000,
          })
          host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
          await tick(300)
          const b = host.querySelector('button')!
          const end =
            who === 'none'
              ? () => {}
              : inOtherTab(who === 'same' ? server.user : 'elsewhere')
          const input = (down: boolean) =>
            b.dispatchEvent(
              how === 'finger'
                ? new PointerEvent(down ? 'pointerdown' : 'pointerup', {
                    bubbles: true,
                    isPrimary: true,
                  })
                : new KeyboardEvent(down ? 'keydown' : 'keyup', {
                    bubbles: true,
                    key: ' ',
                  })
            )
          input(true)
          await tick(50)
          end()
          await tick(delay)
          input(false)
          b.dispatchEvent(
            new MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              detail: how === 'finger' ? 1 : 0,
            })
          )
          expect(b.getAttribute('aria-busy')).toBe('true')
          host.replaceChildren()
          await tick(200)
          await draw({ liveCode: false })
          await liveCodeComes()
          await answersSame()
          await tick(PAST_EVERY_WAIT)
          expect(tips()).toEqual(who === 'same' ? [] : [100])
          await answers()
          await tick(PAST_EVERY_WAIT)
          expect(server.accepted).toHaveLength(who === 'same' ? 0 : 1)
        })

  // The same with the click late, as a busy phone hands it over: the script
  // alone is on the page when it comes.
  for (const who of ['same', 'none'] as const)
    it(`original finger release, and its click 1200ms later, after other tab finishes for ${who} reader`, async () => {
      page.line = null
      window.history.replaceState(null, '', ARTICLE.href)
      Object.defineProperty(performance, 'timeOrigin', {
        configurable: true,
        value: Date.now() - 60_000,
      })
      host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
      await tick(300)
      const b = host.querySelector('button')!
      const end = who === 'none' ? () => {} : inOtherTab(server.user)
      b.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
      )
      await tick(50)
      end()
      await tick(60)
      b.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
      )
      await tick(1_200)
      b.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
      expect(b.getAttribute('aria-busy')).toBe('true')
      host.replaceChildren()
      await tick(200)
      await draw({ liveCode: false })
      await liveCodeComes()
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual(who === 'same' ? [] : [100])
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(server.accepted).toHaveLength(who === 'same' ? 0 : 1)
      if (who === 'none') return
      await press()
      await tick(400)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual([100])
      expect(server.accepted).toHaveLength(1)
    })

  // The press is as old as its finger. The limit for a press that waits
  // counts from there, as for a press that the bar keeps itself.
  for (const [held, sent] of [
    [1_500, [100]],
    [3_200, []],
  ] as const)
    it(`a finger is held on the original button for ${held} ms with no tip standing, and the bar comes 300 ms after its click: ${sent.length ? 'one tip' : 'past the limit for a press that waits, nothing is sent, the button says so, and the next press is one tip'}`, async () => {
      page.line = null
      window.history.replaceState(null, '', ARTICLE.href)
      Object.defineProperty(performance, 'timeOrigin', {
        configurable: true,
        value: Date.now() - 60_000,
      })
      host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
      await tick(300)
      const b = host.querySelector('button')!
      b.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
      )
      await tick(held)
      b.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
      )
      b.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
      expect(b.getAttribute('aria-busy')).toBe('true')
      host.replaceChildren()
      await tick(300)
      await draw({ liveCode: false })
      await liveCodeComes()
      await answersSame()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual(sent)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(server.accepted).toHaveLength(sent.length)
      if (sent.length) return
      expect(button().textContent).toBe('Nothing sent. Tap to tip $1')
      await press()
      await tick(400)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual([100])
      expect(server.accepted).toHaveLength(1)
    })
})

/** The browser refuses to give the tips with no answer, until the call this
 * returns: a read that throws, not one that finds nothing. */
function refusesTheRead() {
  const read = localStorage.getItem.bind(localStorage)
  const refused = vi
    .spyOn(window.localStorage, 'getItem')
    .mockImplementation((key) => {
      if (key === OUTBOX_KEY)
        throw new DOMException('Unavailable', 'SecurityError')
      return read(key)
    })
  expect(() => localStorage.getItem(OUTBOX_KEY)).toThrow('Unavailable')
  return () => refused.mockRestore()
}
/** Another reader's session comes to this browser's storage, as a sign-in
 * in another tab writes it: the page has not asked about it yet. */
function otherReaderComes() {
  const other = `${server.user}-other`
  tokenNames(`${other}|session-${other}`)
}
const MISSED_WORDS = 'Nothing sent. Tap to tip $1'
const EARLIER_WORDS = 'No new tip. Tap to tip $1'

// A press has two ends: the finger or the key goes down, and the click comes.
// What stood in this browser's stored tips is read at each of them, and each
// read is given on as it was.
describe('a press on a ready button, by what stood at its two ends', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  /** To the end of every wait: the tips that left, each accepted. */
  async function toTheEnd() {
    await tick(400)
    await answers()
    await tick(PAST_EVERY_WAIT)
    return tips()
  }
  /** The next press, made afresh, is exactly one tip. */
  async function nextPressIsOneTip() {
    await press()
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  }

  // Nothing stored is not a refused read: the first tip of a reader.
  for (const how of ['finger', 'Enter', 'Space'] as const)
    it(`a reader who never tipped, with no stored tips at all, presses by ${how}: exactly one tip`, async () => {
      await settled()
      expect(localStorage.getItem(OUTBOX_KEY)).toBeNull()
      await goesDown(how)
      await tick(100)
      await comesUp(how)
      expect(await toTheEnd()).toEqual([100])
      expect(server.accepted).toHaveLength(1)
    })

  for (const refused of [
    'as the finger goes down',
    'at the click',
    'at both ends, and gives it again right after the click',
  ] as const)
    it(`the browser refuses the read ${refused}: no tip, the button says that nothing was sent, and the next press is one tip`, async () => {
      await settled()
      let gives = refused === 'at the click' ? () => {} : refusesTheRead()
      await goesDown('finger')
      if (refused === 'as the finger goes down') gives()
      await tick(100)
      if (refused === 'at the click') gives = refusesTheRead()
      await comesUp('finger')
      if (refused !== 'as the finger goes down') gives()
      await tick(400)
      expect(tips()).toEqual([])
      expect(button().textContent).toBe(MISSED_WORDS)
      expect(await toTheEnd()).toEqual([])
      expect(server.accepted).toHaveLength(0)
      await nextPressIsOneTip()
    })

  // A tip that waits for its reader's own press on Send is not on its way.
  // Only the page it was pressed on can tell: to another page it is a tip
  // that is being checked.
  it('a tip of this reader that waits for its reader in another tab stands there at both ends: the press is its own tip', async () => {
    await settled()
    inOtherTab(server.user, { waiting: true })
    await goesDown('finger')
    await tick(100)
    await comesUp('finger')
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  })

  it('a tip of this reader that waits for its reader on this page is given up while the button is held: it was not on its way, the press is its own tip', async () => {
    await settled()
    const givenUp = inOtherTab(server.user, {
      waiting: true,
      load: pageLoad.mark(),
    })
    await goesDown('finger')
    await tick(50)
    givenUp()
    await tick(50)
    await comesUp('finger')
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  })

  it('a tip of this reader that waits for its reader in another tab leaves there while the button is held: this page cannot tell it from one on its way, no tip, and the next press is one', async () => {
    await settled()
    const givenUp = inOtherTab(server.user, { waiting: true })
    await goesDown('finger')
    await tick(50)
    givenUp()
    await tick(50)
    await comesUp('finger')
    expect(await toTheEnd()).toEqual([])
    expect(server.accepted).toHaveLength(0)
    await nextPressIsOneTip()
  })

  it('a finger goes down while a tip of this reader stands in another tab, and the browser takes that press back; the tip ends, and a later click is judged by its own beginning: one tip', async () => {
    await settled()
    const end = inOtherTab(server.user)
    await act(async () => {
      button().dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
      )
    })
    await tick(50)
    await act(async () => {
      button().dispatchEvent(
        new PointerEvent('pointercancel', { bubbles: true, isPrimary: true })
      )
    })
    end()
    await tick(200)
    await act(async () => {
      button().dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
    })
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  })

  it('Space goes down on the button while a tip of this reader stands in another tab and never comes up there; the tip ends, and a finger then presses: its own beginning, one tip', async () => {
    await settled()
    const end = inOtherTab(server.user)
    await goesDown('Space')
    await tick(50)
    end()
    await tick(200)
    await goesDown('finger')
    await tick(50)
    await comesUp('finger')
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  })

  it('a finger goes down on the button while a tip of this reader stands in another tab and leaves it with no click; the tip ends, and Enter then presses: its own beginning, one tip', async () => {
    await settled()
    const end = inOtherTab(server.user)
    await act(async () => {
      button().dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
      )
    })
    await tick(50)
    end()
    await tick(200)
    await goesDown('Enter')
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  })

  // A button that waits (the page asks again who is here) keeps a press for
  // later. Not this one: its answer is known at the click.
  it('the page asks again who is here, and a tip of this reader ends in another tab while the button is held: the press is not kept, the button says at once that no new tip was sent, and the next press is one tip', async () => {
    await settled()
    const end = inOtherTab(server.user)
    await asksAgain()
    await goesDown('finger')
    await tick(50)
    end()
    await tick(50)
    await comesUp('finger')
    await tick(100)
    expect(button().textContent).toBe(EARLIER_WORDS)
    await answersSame()
    expect(await toTheEnd()).toEqual([])
    expect(server.accepted).toHaveLength(0)
    await nextPressIsOneTip()
  })

  // The press was made by whoever saw the first reader's bar. It is no tip
  // of the reader who comes, also once the page has learned who that is.
  for (const how of ['finger', 'Space'] as const)
    it(`another reader's session comes to this browser while the button is held by ${how}: the press was made for the first reader, the button says that nothing was sent, no tip then or when the page learns of the new reader, and that reader's next press is one tip`, async () => {
      await settled()
      await goesDown(how)
      await tick(100)
      otherReaderComes()
      await comesUp(how)
      await tick(100)
      expect(tips()).toEqual([])
      expect(button().textContent).toBe(MISSED_WORDS)
      await answersOther()
      expect(await toTheEnd()).toEqual([])
      expect(server.accepted).toHaveLength(0)
      await nextPressIsOneTip()
    })
})

// A key or a finger can go down on the server's own HTML, before the bar's
// code is here, and come up on the bar: the shell's script kept what stood
// as it went down.
describe('a press that goes down before the bar is here and comes up on the bar', () => {
  beforeAll(() => {
    shellScriptRuns()
  })
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  const kept = () =>
    (window as unknown as Record<string, unknown>)[EARLY_TIP_DOWN_PROPERTY] as
      | [Element, string | undefined, boolean, number, number]
      | null
      | undefined
  /** It goes down on the server's button, and the bar comes. React keeps
   * that button when it takes the page over; this file draws a new one, so
   * the script's record is pointed at it. What the script read stays. */
  async function downThenTheBar(
    how: 'finger' | 'Space' | 'Enter',
    /** It comes up somewhere else on the page: no click follows. */
    upElsewhere = false
  ) {
    host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
    const first = host.querySelector('button')!
    first.dispatchEvent(
      how === 'finger'
        ? new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
        : new KeyboardEvent('keydown', {
            bubbles: true,
            key: how === 'Enter' ? 'Enter' : ' ',
          })
    )
    const began = kept()
    expect(began?.[0]).toBe(first)
    if (upElsewhere)
      document.body.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
      )
    host.replaceChildren()
    await settled()
    if (began) began[0] = button()
    return began?.[1]
  }
  /** The click that ends it, on the bar, with no beginning the bar saw. */
  const clickComes = (how: 'finger' | 'Space' | 'Enter') =>
    act(async () => {
      button().dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          detail: how === 'finger' ? 1 : 0,
        })
      )
    })
  async function toTheEnd() {
    await tick(400)
    await answers()
    await tick(PAST_EVERY_WAIT)
    return tips()
  }

  for (const how of ['finger', 'Space', 'Enter'] as const) {
    it(`${how} goes down while a tip of this reader stands in another tab, the tip ends, the bar comes, and the click comes on the bar: no tip, and the next press is one`, async () => {
      const end = inOtherTab(server.user)
      expect(await downThenTheBar(how)).toContain(`"userId":"${server.user}"`)
      end()
      await tick(100)
      await clickComes(how)
      await tick(400)
      expect(tips()).toEqual([])
      expect(button().textContent).toBe(EARLIER_WORDS)
      expect(kept()).toBeNull()
      expect(await toTheEnd()).toEqual([])
      await press()
      expect(await toTheEnd()).toEqual([100])
      expect(server.accepted).toHaveLength(1)
    })

    it(`${how} goes down with no tip standing, the bar comes, and the click comes on the bar: one tip`, async () => {
      expect(await downThenTheBar(how)).toBe('')
      await tick(100)
      await clickComes(how)
      expect(await toTheEnd()).toEqual([100])
      expect(server.accepted).toHaveLength(1)
    })
  }

  // The press is as old as that beginning. A tip that the page learns the
  // end of while the finger or the key is still down ended under the press,
  // though the click comes after it.
  const serverNamesItAccepted = async () => {
    server.accepted = ['first']
    await draw()
  }
  for (const how of ['finger', 'Space', 'Enter'] as const) {
    for (const leaves of [true, false])
      it(`${how} goes down on the server’s button while a tip of this reader stands in another tab, the bar comes, the server names that tip accepted${leaves ? ' and the other tab takes it out' : ''}, and the click comes on the bar: no tip, and the next press is one`, async () => {
        const end = inOtherTab(server.user)
        expect(await downThenTheBar(how)).toContain(`"userId":"${server.user}"`)
        await tick(300)
        await serverNamesItAccepted()
        await tick(100)
        if (leaves) end()
        await tick(100)
        await clickComes(how)
        await tick(400)
        expect(tips()).toEqual([])
        expect(button().textContent).toBe(EARLIER_WORDS)
        expect(await toTheEnd()).toEqual([])
        await press()
        expect(await toTheEnd()).toEqual([100])
      })

    // The wall clock can be set back while the page is open. The time of
    // the beginning on the page's own clock still says how old the press is.
    it(`${how} goes down on the server’s button while a tip of this reader stands in another tab, the bar comes, the wall clock is set back by two hours, the server names that tip accepted, and the click comes on the bar: no tip, and the next press is one`, async () => {
      inOtherTab(server.user)
      expect(await downThenTheBar(how)).toContain(`"userId":"${server.user}"`)
      vi.setSystemTime(Date.now() - 7_200_000)
      await tick(300)
      await serverNamesItAccepted()
      await tick(200)
      await clickComes(how)
      await tick(400)
      expect(tips()).toEqual([])
      expect(await toTheEnd()).toEqual([])
      await press()
      expect(await toTheEnd()).toEqual([100])
    })

    // The page keeps what it knows while the bar goes and comes again (the
    // reader opens another page of the site and comes back).
    it(`a tip of this page has its result, the bar goes, and ${how} goes down before the bar is here again: a press after that end, one more tip`, async () => {
      await settled()
      await press()
      expect(await toTheEnd()).toEqual([100])
      await act(async () => root.unmount())
      root = createRoot(host)
      await tick(1_500)
      // The list is there, with nothing in it.
      expect(await downThenTheBar(how)).toBe('[]')
      await tick(100)
      await clickComes(how)
      expect(await toTheEnd()).toEqual([100, 100])
      expect(server.accepted).toHaveLength(2)
    })
  }

  // A busy phone can hand the click over long after the finger came up. It
  // is still the click of that press: judged by its beginning, and a tip
  // when nothing stood.
  const fingerComesUp = () =>
    act(async () => {
      button().dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
      )
    })
  for (const late of [1_100, 2_600]) {
    it(`a finger goes down on the server’s button while a tip of this reader stands in another tab, the tip ends, the finger comes up, and its click comes ${late} ms later: no tip, and the next press is one`, async () => {
      const end = inOtherTab(server.user)
      expect(await downThenTheBar('finger')).toContain(
        `"userId":"${server.user}"`
      )
      end()
      await tick(60)
      await fingerComesUp()
      await tick(late)
      expect(kept()?.[0]).toBe(button())
      await clickComes('finger')
      await tick(400)
      expect(tips()).toEqual([])
      expect(button().textContent).toBe(EARLIER_WORDS)
      expect(kept()).toBeNull()
      expect(await toTheEnd()).toEqual([])
      expect(server.accepted).toHaveLength(0)
      await press()
      expect(await toTheEnd()).toEqual([100])
      expect(server.accepted).toHaveLength(1)
    })

    it(`a finger goes down on the server’s button with no tip standing, the finger comes up, and its click comes ${late} ms later: one tip`, async () => {
      expect(await downThenTheBar('finger')).toBe('')
      await tick(60)
      await fingerComesUp()
      await tick(late)
      await clickComes('finger')
      expect(await toTheEnd()).toEqual([100])
      expect(server.accepted).toHaveLength(1)
    })
  }

  // A click is not judged by what stood when another kind of press, which
  // came to nothing, went down.
  it('a finger goes down on the server’s button while a tip of this reader stands in another tab and comes up somewhere else, the bar comes, the tip ends, and a click with no pointer comes on the bar: a press of its own, one tip', async () => {
    const end = inOtherTab(server.user)
    expect(await downThenTheBar('finger', true)).toContain(
      `"userId":"${server.user}"`
    )
    end()
    await tick(100)
    await clickComes('Space')
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
    expect(kept()).toBeNull()
  })

  it('Space goes down on the server’s button while a tip of this reader stands in another tab, the bar comes, the tip ends, and a click of a pointer with no beginning comes on the bar: a press of its own, one tip', async () => {
    const end = inOtherTab(server.user)
    expect(await downThenTheBar('Space')).toContain(`"userId":"${server.user}"`)
    end()
    await tick(100)
    await clickComes('finger')
    expect(await toTheEnd()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
    expect(kept()).toBeNull()
  })

  it('the browser refuses the read as the key goes down, the bar comes, and the click comes on the bar: no tip, and the next press is one', async () => {
    const gives = refusesTheRead()
    const stood = await downThenTheBar('Space').finally(gives)
    expect(stood).toBeUndefined()
    await tick(100)
    await clickComes('Space')
    await tick(400)
    expect(tips()).toEqual([])
    expect(button().textContent).toBe(MISSED_WORDS)
    expect(await toTheEnd()).toEqual([])
    await press()
    expect(await toTheEnd()).toEqual([100])
  })

  it('a beginning on another button is not this click’s: one tip', async () => {
    const end = inOtherTab(server.user)
    host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
    host
      .querySelector('button')!
      .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }))
    expect(kept()?.[1]).toContain(`"userId":"${server.user}"`)
    host.replaceChildren()
    await settled()
    end()
    await tick(100)
    await clickComes('Space')
    expect(await toTheEnd()).toEqual([100])
    expect(kept()).toBeNull()
  })

  for (const [what, key, repeat] of [
    ['a key that repeats', ' ', true],
    ['a key that presses nothing', 'a', false],
  ] as const)
    it(`${what} is no beginning for the script`, () => {
      host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
      const before = kept()
      host
        .querySelector('button')!
        .dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, key, repeat })
        )
      expect(kept()).toBe(before)
    })

  it('a press the browser takes back is no beginning for the script', () => {
    host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
    const first = host.querySelector('button')!
    first.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
    )
    expect(kept()?.[0]).toBe(first)
    first.dispatchEvent(
      new PointerEvent('pointercancel', { bubbles: true, isPrimary: true })
    )
    expect(kept()).toBeNull()
  })
})

// Before the payments code is here nobody decodes the stored tips. The words
// of a dropped press then go by whether either text names the reader of
// either end of the press. No send depends on these words.
describe('the words of a dropped press before the payments code is here, by both ends of the press', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  const EARLIER_SAID =
    'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
  const MISSED_SAID = 'Nothing was sent. Tap to tip again.'
  const says = () => host.querySelector('.qt-read__said')?.textContent ?? ''
  /** The first paint, 300 ms after the load, with no payments code. */
  async function waits() {
    await loads()
    await tick(300)
  }
  /** The press is dropped with no send: the button's words, and what the
   * bar said. */
  async function droppedWith() {
    await tick(EARLY_PRESS_LIMIT_MS + 500)
    expect(tips()).toEqual([])
    return { button: button().textContent, said: says() }
  }
  /** Then one press, the code and the session's answer: one tip. */
  async function nextPressIsOneTip() {
    await tick(1_100)
    await press()
    await tick(500)
    await liveCodeComes()
    await tick(600)
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    expect(tips()).toEqual([100])
  }
  const CAREFUL = { button: EARLIER_WORDS, said: EARLIER_SAID }
  const PLAIN = { button: MISSED_WORDS, said: MISSED_SAID }

  it('a tip of this reader stood as the finger went down and is gone at the click: "No new tip", and the next press is one tip', async () => {
    await waits()
    const end = inOtherTab(server.user)
    await goesDown('finger')
    await tick(100)
    end()
    await comesUp('finger')
    expect(await droppedWith()).toEqual(CAREFUL)
    await nextPressIsOneTip()
  })

  it('no tip stood as the finger went down, and a tip of this reader stands at the click: "No new tip", and the next press is one tip', async () => {
    await waits()
    await goesDown('finger')
    await tick(100)
    const end = inOtherTab(server.user)
    await comesUp('finger')
    expect(await droppedWith()).toEqual(CAREFUL)
    end()
    await nextPressIsOneTip()
  })

  it('another reader\'s tip stood as the finger went down and is gone at the click: "Nothing sent", and the next press is one tip', async () => {
    await waits()
    const end = inOtherTab('another-reader')
    await goesDown('finger')
    await tick(100)
    end()
    await comesUp('finger')
    expect(await droppedWith()).toEqual(PLAIN)
    await nextPressIsOneTip()
  })

  it('nothing is stored at either end: "Nothing sent", and the next press is one tip', async () => {
    await waits()
    expect(localStorage.getItem(OUTBOX_KEY)).toBeNull()
    await goesDown('finger')
    await tick(100)
    await comesUp('finger')
    expect(localStorage.getItem(OUTBOX_KEY)).toBeNull()
    expect(await droppedWith()).toEqual(PLAIN)
    await nextPressIsOneTip()
  })

  for (const [whose, words] of [
    ['of the first reader', CAREFUL],
    ['of a third reader', PLAIN],
  ] as const)
    it(`another reader's session comes while the button is held, and a tip ${whose} stood as it went down: no send, "${words === CAREFUL ? 'No new tip' : 'Nothing sent'}"`, async () => {
      await waits()
      inOtherTab(whose === 'of the first reader' ? server.user : 'a-third')
      await goesDown('finger')
      await tick(100)
      otherReaderComes()
      await comesUp('finger')
      await tick(400)
      expect(tips()).toEqual([])
      expect({ button: button().textContent, said: says() }).toEqual(words)
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual([])
    })

  it('the browser refuses the read as the finger goes down: no send, "Nothing sent", and the next press is one tip', async () => {
    await waits()
    const gives = refusesTheRead()
    await goesDown('finger')
    gives()
    await tick(100)
    await comesUp('finger')
    expect(await droppedWith()).toEqual(PLAIN)
    await nextPressIsOneTip()
  })
})

// A reader presses on the server's HTML, goes to another tab, and can tip
// there. The press here is forgotten, as the bar forgets one of its own.
describe('a press on the server’s HTML, and the page becomes hidden before the bar is here', () => {
  beforeAll(() => {
    shellScriptRuns()
  })
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  afterEach(() => void Reflect.deleteProperty(document, 'visibilityState'))
  const becomes = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: state,
    })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  /** The press on the server's button, 300 ms after the load. */
  async function pressesTheFirstPaint() {
    page.line = null
    window.history.replaceState(null, '', ARTICLE.href)
    Object.defineProperty(performance, 'timeOrigin', {
      configurable: true,
      value: Date.now() - 60_000,
    })
    host.innerHTML = '<button data-early-tip="100">Tip Tomás $1</button>'
    await tick(300)
    const first = host.querySelector('button')!
    first.click()
    expect(first.getAttribute('aria-busy')).toBe('true')
    return first
  }
  /** The bar comes, then the payments code and the session's answer. */
  async function theBarComes() {
    host.replaceChildren()
    await tick(200)
    await draw({ liveCode: false })
    await liveCodeComes()
    await answersSame()
    await tick(PAST_EVERY_WAIT)
    await answers()
    await tick(PAST_EVERY_WAIT)
  }

  it('the reader goes to another tab and comes back: the button no longer looks pressed, no tip, and the next press is one tip', async () => {
    const first = await pressesTheFirstPaint()
    becomes('hidden')
    expect(first.getAttribute('aria-busy')).toBeNull()
    await tick(200)
    becomes('visible')
    await theBarComes()
    expect(tips()).toEqual([])
    expect(server.accepted).toHaveLength(0)
    await press()
    await tick(400)
    await answers()
    await tick(PAST_EVERY_WAIT)
    expect(tips()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  })

  it('the page stays in front: the press is one tip', async () => {
    await pressesTheFirstPaint()
    becomes('visible')
    await theBarComes()
    expect(tips()).toEqual([100])
    expect(server.accepted).toHaveLength(1)
  })
})

// After a tip's result its button takes no press for a full second: it may
// send again or open a way to money, and a tap meant for the old button must
// not do that. A button that only leaves the refusal sends nothing and opens
// nothing, so it waits only as long as the control itself holds it. The tip
// button that then comes back under the same finger waits the full second.
describe('a refusal with a button that only leaves it, and the tip button that comes back', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  const KEEP = 'Keep reading'
  const ANOTHER = 'Choose another amount'
  const TIP = 'Tip this line $1'
  const AGAIN = 'Try again $1'
  const says = () => button()?.textContent?.trim() ?? ''
  /** A tip of $1, refused with this code 300 ms after its press. */
  async function refusedWith(code: string, words: string) {
    await settled()
    await press()
    await tick(300)
    await answers({ kind: 'refused', code })
    await tick(0)
    expect(says()).toBe(words)
    expect(server.sends).toHaveLength(1)
  }
  /** One press: down, held for `held` ms, up. */
  async function presses(how: How, held = 0) {
    await goesDown(how)
    if (held) await tick(held)
    await comesUp(how)
    await tick(0)
  }
  /** To the end of every wait: how many tips left in all. The first one
   * was refused; any other is accepted. */
  async function sendsInAll() {
    await tick(400)
    await answers()
    await tick(PAST_EVERY_WAIT)
    return server.sends.length
  }
  const LEAVES = [
    ['TAB_TIP_PENDING', KEEP],
    ['TAB_GIFT_TOPPING_UP', KEEP],
    ['TAB_DAILY_LIMIT', KEEP],
    ['TAB_ABOVE_TIP_MAX', ANOTHER],
    ['TAB_OVER_KEY_LIMIT', ANOTHER],
    ['NOT_SENT', KEEP],
  ] as const

  describe('the button that only leaves is judged by when the press went down', () => {
    for (const [code, words] of LEAVES)
      for (const how of ['finger', 'Space'] as const) {
        for (const [down, up] of [
          [150, 200],
          [485, 1_040],
          [499, 560],
        ] as const)
          it(`${code}, "${words}", ${how} down ${down} ms after the result and up at ${up}: it stays, and nothing more is sent`, async () => {
            await refusedWith(code, words)
            await tick(down)
            await presses(how, up - down)
            expect(says()).toBe(words)
            expect(await sendsInAll()).toBe(1)
          })
        for (const [down, up] of [
          [500, 560],
          [600, 650],
          [950, 1_000],
          [1_100, 1_150],
        ] as const)
          it(`${code}, "${words}", ${how} down ${down} ms after the result and up at ${up}: it leaves, and nothing more is sent`, async () => {
            await refusedWith(code, words)
            await tick(down)
            await presses(how, up - down)
            expect(says()).not.toBe(words)
            expect(await sendsInAll()).toBe(1)
            expect(server.accepted).toEqual([])
          })
      }
  })

  // The tip button is back where "Keep reading" was. The second tap of a
  // double tap, or a key that is still down, is no tip.
  describe('after the leave the tip button takes no press for a full second', () => {
    const BACK = [
      ['TAB_TIP_PENDING', KEEP],
      ['TAB_GIFT_TOPPING_UP', KEEP],
      ['NOT_SENT', KEEP],
    ] as const
    // Today's limit is the control: tipping stays closed after the leave.
    for (const [code, words] of [...BACK, LEAVES[2]])
      for (const leave of [500, 600, 950, 1_100])
        for (const how of ['finger', 'mouse', 'Enter', 'Space'] as const)
          for (const after of [120, 200, 300, 600, 900, 999])
            it(`${code}, left ${leave} ms after the result by ${how}, pressed again ${after} ms later: no tip`, async () => {
              await refusedWith(code, words)
              await tick(leave)
              await presses(how)
              expect(says()).not.toBe(words)
              if (code !== 'TAB_DAILY_LIMIT') expect(says()).toBe(TIP)
              await tick(after)
              await presses(how)
              expect(await sendsInAll()).toBe(1)
              expect(server.accepted).toEqual([])
            })

    // The same by the requests that left: a second one would be of a press of
    // its own, and the stand-in accepts it. It asks for the same tip under the
    // same id, so the server cannot take both.
    const ids = () => new Set(server.sends.map((sent) => sent.requestId)).size
    const by = () => new Set(server.sends.map((sent) => sent.pressId)).size
    for (const [code, words] of [...BACK, LEAVES[3]])
      for (const how of ['finger', 'Space'] as const) {
        for (const after of [100, 200, 399, 600, 950])
          it(`${code}, "${words}" left 1,100 ms after the result by ${how}, pressed again ${after} ms later: one request in all, none accepted`, async () => {
            await refusedWith(code, words)
            await tick(1_100)
            await presses(how)
            expect(says()).not.toBe(words)
            await tick(after)
            await presses(how)
            expect(await sendsInAll()).toBe(1)
            expect(by()).toBe(1)
            expect(server.accepted).toEqual([])
          })

        it(`${code}, "${words}" left 1,100 ms after the result by ${how}, pressed again 1,105 ms later: exactly one more request, of its own press and under the same id, accepted`, async () => {
          await refusedWith(code, words)
          await tick(1_100)
          await presses(how)
          expect(says()).not.toBe(words)
          await tick(1_105)
          await presses(how)
          expect(await sendsInAll()).toBe(2)
          expect([ids(), by()]).toEqual([1, 2])
          expect(server.accepted).toEqual([server.sends[1]?.requestId])
        })
      }

    for (const [code, words] of BACK)
      for (const how of ['finger', 'mouse', 'Enter', 'Space'] as const) {
        it(`${code}, left 1,100 ms after the result by ${how}, pressed again 1,000 ms later: exactly one tip`, async () => {
          await refusedWith(code, words)
          await tick(1_100)
          await presses(how)
          expect(says()).toBe(TIP)
          await tick(1_000)
          await presses(how)
          expect(await sendsInAll()).toBe(2)
          expect(server.accepted).toHaveLength(1)
        })

        it(`${code}, left 600 ms after the result by ${how}, a press that goes down 990 ms later and comes up at 1,100: no tip, and the next press is one`, async () => {
          await refusedWith(code, words)
          await tick(600)
          await presses(how)
          expect(says()).toBe(TIP)
          await tick(990)
          await presses(how, 110)
          expect(await sendsInAll()).toBe(1)
          await presses(how)
          expect(await sendsInAll()).toBe(2)
          expect(server.accepted).toHaveLength(1)
        })
      }

    for (const [code, words] of BACK)
      it(`${code}, Enter goes down on "${words}" 600 ms after the result and stays down: it leaves, and the key that repeats is no tip`, async () => {
        await refusedWith(code, words)
        await tick(600)
        await goesDown('Enter')
        await tick(0)
        expect(says()).toBe(TIP)
        for (const at of [30, 60, 120, 300, 600]) {
          await tick(at)
          await comesUp('Enter')
        }
        expect(await sendsInAll()).toBe(1)
        expect(server.accepted).toEqual([])
      })

    for (const after of [120, 200, 300])
      it(`TAB_ABOVE_TIP_MAX, "${ANOTHER}" left 600 ms after the result, pressed again ${after} ms later: no tip`, async () => {
        await refusedWith('TAB_ABOVE_TIP_MAX', ANOTHER)
        await tick(600)
        await presses('finger')
        expect(says()).not.toBe(ANOTHER)
        await tick(after)
        await presses('finger')
        expect(await sendsInAll()).toBe(1)
        expect(server.accepted).toEqual([])
      })

    for (const after of [120, 300, 1_200])
      it(`TAB_DAILY_LIMIT, "${KEEP}" left 600 ms after the result, pressed again ${after} ms later: tipping stays closed, no tip`, async () => {
        await refusedWith('TAB_DAILY_LIMIT', KEEP)
        await tick(600)
        await presses('finger')
        await tick(after)
        await presses('finger')
        expect(await sendsInAll()).toBe(1)
        expect(server.accepted).toEqual([])
      })
  })

  // The same tip may have gone out by another press, so nothing here sends it
  // again at once.
  for (const how of ['finger', 'Space'] as const)
    it(`NOT_SENT, "${KEEP}" by ${how}: too early it stays, then it leaves, a second quick press sends nothing, and a press after that is one tip`, async () => {
      await refusedWith('NOT_SENT', KEEP)
      expect(host.textContent).toContain(PRESS_SENT_NOTHING)
      expect(host.textContent).not.toMatch(/charged|try again/i)
      await tick(300)
      await presses(how)
      expect(says()).toBe(KEEP)
      await tick(800)
      await presses(how)
      expect(says()).toBe(TIP)
      await tick(120)
      await presses(how)
      expect(await sendsInAll()).toBe(1)
      expect(server.accepted).toEqual([])
      await presses(how)
      expect(await sendsInAll()).toBe(2)
      expect(server.accepted).toHaveLength(1)
    })

  // So does a button that opens a way to money: a reader whose account
  // was made with a wallet can add money, or set this device up.
  describe('a button that opens a way to money keeps the full second', () => {
    // The sheets a press asked for, by name.
    let asked: string[] = []
    let opens: { mockRestore: () => void }
    beforeEach(() => {
      account.passkey = false
      asked = []
      opens = vi.spyOn(sheetStack, 'open').mockImplementation((id) => {
        asked.push(id)
        return true
      })
    })
    afterEach(() => {
      account.passkey = true
      opens.mockRestore()
    })
    for (const [code, words, sheet] of [
      ['TAB_OVER_BALANCE', 'Add money', 'add-money'],
      ['TAB_KEY_EXPIRED', 'Set it up', 'quick-tips'],
      ['TAB_OVER_KEY_LIMIT', 'Set it up', 'quick-tips'],
    ] as const)
      for (const how of ['finger', 'Space'] as const) {
        for (const [down, up] of [
          [505, 575],
          [608, 1_110],
          [990, 1_100],
        ] as const)
          it(`"${words}", ${how} down ${down} ms after the result and up at ${up}: it stays, no sheet opens, and nothing is sent`, async () => {
            await refusedWith(code, words)
            await tick(down)
            await presses(how, up - down)
            expect(says()).toBe(words)
            expect(asked).toEqual([])
            expect(await sendsInAll()).toBe(1)
            expect(asked).toEqual([])
          })

        it(`"${words}", ${how} down 1,105 ms after the result: it is taken, its sheet opens once, and nothing is sent`, async () => {
          await refusedWith(code, words)
          await tick(1_105)
          expect(asked).toEqual([])
          await presses(how, 60)
          expect(says()).not.toBe(words)
          expect(asked).toEqual([sheet])
          expect(await sendsInAll()).toBe(1)
          expect(asked).toEqual([sheet])
        })

        for (const after of [120, 200, 300, 600, 900])
          it(`"${words}", taken by ${how} 1,105 ms after the result, pressed again ${after} ms later: no tip, and no second sheet`, async () => {
            await refusedWith(code, words)
            await tick(1_105)
            await presses(how)
            expect(says()).not.toBe(words)
            await tick(after)
            await presses(how)
            expect(await sendsInAll()).toBe(1)
            expect(server.accepted).toEqual([])
            expect(asked).toEqual([sheet])
          })
      }
  })

  // The server takes no tip from this page any more: only a load helps.
  describe('a page that is out of date', () => {
    const CODE = 'TAB_PAGE_OLD'
    let loads: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      loads = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    })
    afterEach(() => loads.mockRestore())

    for (const how of ['finger', 'Space'] as const)
      it(
        how +
          ' on changed words only reloads and says nothing about an earlier charge',
        async () => {
          await refusedWith('WORDS_CHANGED', 'Reload')
          const said = document.body.textContent
          expect(said).toContain(
            'This page is out of date. Load it again to tip.'
          )
          expect(said).not.toMatch(/charged|Try again|did not reach/i)
          await tick(1_105)
          expect(loads).not.toHaveBeenCalled()
          await presses(how)
          await tick(300)
          await presses(how)
          expect(loads).toHaveBeenCalledTimes(1)
          expect(await sendsInAll()).toBe(1)
          expect(server.accepted).toEqual([])
        }
      )

    it('says so, asks the server once, and offers no second try', async () => {
      await refusedWith(CODE, 'Reload')
      const said = document.body.textContent
      expect(said).toContain(
        'This page is out of date. Load it again to tip. You were not charged.'
      )
      expect(said).not.toMatch(/Try again|did not reach/)
      expect(await sendsInAll()).toBe(1)
      expect(loads).not.toHaveBeenCalled()
    })

    for (const how of ['finger', 'Space'] as const) {
      it(`${how} down 505 ms after the result: nothing is loaded`, async () => {
        await refusedWith(CODE, 'Reload')
        await tick(505)
        await presses(how, 70)
        expect(says()).toBe('Reload')
        expect(loads).not.toHaveBeenCalled()
      })

      for (const after of [120, 300])
        it(`${how} 1,105 ms after the result, and again ${after} ms later: one load, no tip`, async () => {
          await refusedWith(CODE, 'Reload')
          await tick(1_105)
          await presses(how)
          expect(loads).toHaveBeenCalledTimes(1)
          await tick(after)
          await presses(how)
          expect(await sendsInAll()).toBe(1)
          expect(server.accepted).toEqual([])
          expect(loads).toHaveBeenCalledTimes(1)
        })
    }
  })

  // A wallet's approval for this device has less left than the tip, or it
  // ended. The sheet asks the wallet for a new one, and sends no tip: the
  // tip is the reader's next press on the tip button, and nothing else.
  describe('a refusal that leads to a new approval, and the tip after it', () => {
    let asked: { id: string; props: unknown }[] = []
    let opens: { mockRestore: () => void }
    beforeEach(() => {
      account.passkey = false
      asked = []
      opens = vi.spyOn(sheetStack, 'open').mockImplementation((id, props) => {
        asked.push({ id, props })
        return true
      })
    })
    afterEach(() => {
      account.passkey = true
      device.keyId = 1
      resetPresses()
      opens.mockRestore()
    })
    /** The refused tip was $2, and its button was pressed. */
    async function opensTheSheet(code = 'TAB_OVER_KEY_LIMIT') {
      await settled()
      await act(async () => pick('$2')!.click())
      await tick(100)
      await press()
      await tick(300)
      await answers({ kind: 'refused', code })
      await tick(1_105)
      expect(says()).toBe('Set it up')
      await presses('finger', 60)
      expect(asked).toHaveLength(1)
    }
    /** The wallet approved: this device's new key is listed, and the sheet
     * closes by itself as the real one does (QuickTipsFlow). */
    async function approvedAndClosed() {
      device.keyId = 2
      await draw()
      holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
      await tick(0)
    }

    it.each([
      ['TAB_OVER_KEY_LIMIT', { verb: 'renew', limitReached: true }],
      ['TAB_KEY_EXPIRED', { verb: 'renew' }],
      ['TAB_KEY_REVOKED', { verb: 'set-up' }],
    ])('%s: the sheet gets the tip and why it opens', async (code, why) => {
      await opensTheSheet(code)
      expect(asked).toEqual([
        {
          id: 'quick-tips',
          props: { need: expect.objectContaining({ cents: 200 }), ...why },
        },
      ])
    })

    it('approved, and 11 seconds with no press: no tip. Then one press is one tip of the same amount', async () => {
      await opensTheSheet()
      await approvedAndClosed()
      await tick(11_000)
      expect(tips()).toEqual([200])
      expect(server.sends).toHaveLength(1)
      expect(server.accepted).toEqual([])
      expect(says()).toBe('Tip this line $2')
      await presses('finger', 60)
      await tick(400)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual([200, 200])
      // The second press goes on with the refused tip: one id, so one tip.
      expect(new Set(server.sends.map((sent) => sent.requestId)).size).toBe(1)
      expect(server.accepted).toHaveLength(1)
      expect(asked).toHaveLength(1)
    })

    for (const how of ['finger', 'Space', 'Enter'] as const)
      it(`the sheet closes under the same ${how}: pressed 0 to 900 ms later, no tip`, async () => {
        await opensTheSheet()
        await approvedAndClosed()
        let at = 0
        for (const ms of [0, 120, 300, 600, 900]) {
          await tick(ms - at)
          at = ms
          await presses(how)
        }
        await tick(11_000)
        expect(server.sends).toHaveLength(1)
        expect(server.accepted).toEqual([])
      })

    it('closed with no approval, and 11 seconds: no tip, and the amounts are there again', async () => {
      await opensTheSheet()
      await tick(11_000)
      expect(server.sends).toHaveLength(1)
      expect(picks()).toEqual(['$1', '$2', '$5'])
      expect(choosable()).toBe(true)
    })

    it('another amount is chosen after it: the next press is one tip of that amount, and none of the refused one', async () => {
      await opensTheSheet()
      await approvedAndClosed()
      await tick(1_100)
      await act(async () => pick('$1')!.click())
      await tick(11_000)
      expect(chosen()).toBe('$1')
      expect(server.sends).toHaveLength(1)
      await presses('finger', 60)
      await tick(400)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual([200, 100])
      expect(server.accepted).toHaveLength(1)
    })

    it('another account signs in while the sheet is open: nothing of the refused tip is left, and its first press is one tip of its own amount', async () => {
      await opensTheSheet()
      await answersOther()
      await approvedAndClosed()
      await tick(11_000)
      expect(server.sends).toHaveLength(1)
      expect(host.textContent).not.toContain('above your limit')
      expect(says()).toBe('Tip this line $1')
      await presses('finger', 60)
      await tick(400)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual([200, 100])
      expect(server.accepted).toHaveLength(1)
    })
  })

  // The page's own sheets over the bar, with a stand-in for what the sheet
  // says. It belongs to the reader it was opened by, and closes with them.
  describe('the account leaves while the sheet from a refused tip is open', () => {
    const FIGURE = 'You have $3.00 left of this approval'
    const declared = SHEET_DECLARATIONS['quick-tips']!
    let opened: string[] = []
    let opens: { mockRestore: () => void }
    beforeAll(async () => {
      SHEET_DECLARATIONS['quick-tips'] = {
        title: 'Set up quick tips',
        load: async () => ({ default: (() => h('p', null, FIGURE)) as never }),
      }
      await preloadSheet('quick-tips')
    }, 60_000)
    afterAll(() => {
      SHEET_DECLARATIONS['quick-tips'] = declared
      forgetSheet('quick-tips')
    })
    beforeEach(() => {
      account.passkey = false
      withSheets.on = true
      opened = []
      const open = sheetStack.open.bind(sheetStack)
      opens = vi.spyOn(sheetStack, 'open').mockImplementation((id, props) => {
        opened.push(id)
        return open(id, props)
      })
    })
    afterEach(async () => {
      await act(async () => sheetStack.closeAll())
      await tick(1_000)
      opens.mockRestore()
      withSheets.on = false
      account.passkey = true
      resetPresses()
    })
    async function openFromARefusedTip() {
      await settled()
      await act(async () => pick('$2')!.click())
      await tick(100)
      await press()
      await tick(300)
      await answers({ kind: 'refused', code: 'TAB_OVER_KEY_LIMIT' })
      await tick(1_105)
      expect(says()).toBe('Set it up')
      await presses('finger', 60)
      await tick(1_500)
      expect(opened).toEqual(['quick-tips'])
      expect(document.querySelector('dialog')?.open).toBe(true)
      expect(document.body.textContent).toContain(FIGURE)
    }

    for (const [why, leaves] of [
      ['a sign-out', answersSignedOut],
      ['another account signs in', answersOther],
    ] as const) {
      it(`${why}: the sheet closes with every word of it, and nothing of the refused tip is left in the bar`, async () => {
        await openFromARefusedTip()
        await leaves()
        expect(sheetStack.isOpen('quick-tips')).toBe(false)
        expect(document.body.textContent).not.toContain(FIGURE)
        await tick(11_000)
        expect(document.querySelector('dialog')).toBeNull()
        expect(host.textContent).not.toContain('above your limit')
        expect(says()).toBe('Tip this line $1')
        expect(tips()).toEqual([200])
        expect(server.accepted).toEqual([])
        expect(opened).toEqual(['quick-tips'])
      })

      for (const how of ['finger', 'Space', 'Enter'] as const)
        it(`${why}, and ${how} was on its way: pressed 0 to 900 ms later, no tip and no sheet`, async () => {
          await openFromARefusedTip()
          await leaves()
          let at = 0
          for (const ms of [0, 60, 120, 300, 390, 450, 600, 900]) {
            await tick(ms - at)
            at = ms
            await presses(how)
          }
          await tick(PAST_EVERY_WAIT)
          expect(tips()).toEqual([200])
          expect(opened).toEqual(['quick-tips'])
        })
    }

    it('another account signs in, and its first press after the full second is one tip of its own amount', async () => {
      await openFromARefusedTip()
      await answersOther()
      await tick(1_105)
      await presses('finger', 60)
      await tick(400)
      await answers()
      await tick(PAST_EVERY_WAIT)
      expect(tips()).toEqual([200, 100])
      expect(server.accepted).toHaveLength(1)
    })
  })

  // A button that sends again keeps the full second after the result.
  describe('a button that sends again keeps the full second', () => {
    const TOO_LATE = 'TAB_PREPARE_EXPIRED'
    for (const how of ['finger', 'Space'] as const) {
      for (const [down, up] of [
        [505, 575],
        [608, 1_110],
        [990, 1_100],
      ] as const)
        it(`"Try again", ${how} down ${down} ms after the result and up at ${up}: it stays, and nothing is sent`, async () => {
          await refusedWith(TOO_LATE, AGAIN)
          await tick(down)
          await presses(how, up - down)
          expect(says()).toBe(AGAIN)
          expect(await sendsInAll()).toBe(1)
        })

      it(`"Try again", ${how} down 1,105 ms after the result: the tip is sent again, once`, async () => {
        await refusedWith(TOO_LATE, AGAIN)
        await tick(1_105)
        await presses(how, 60)
        expect(await sendsInAll()).toBe(2)
      })

      // A tip can wait before it is known that it was not sent (the page
      // waits up to 3 s for its turn to send). The bar says "Sending" from
      // the press on and takes no press. Then it says that this took too
      // long, and the button that sends again keeps the full second.
      it(`a tip that waits 3 s and then was not sent, pressed again by ${how} in the wait and in the second after it: one request, and the words say that it was not sent`, async () => {
        await settled()
        await press()
        for (const at of [500, 1_500]) {
          await tick(at === 500 ? 500 : 1_000)
          expect(says()).toBe('Sending $1')
          await presses(how)
          expect({ at, sends: server.sends.length }).toEqual({ at, sends: 1 })
        }
        await tick(1_500)
        expect(says()).toBe('Sending $1')
        await answers({ kind: 'refused', code: TOO_LATE })
        await tick(0)
        expect(says()).toBe(AGAIN)
        expect(host.textContent).toContain(
          'Your tip took too long to send. You were not charged.'
        )
        let at = 0
        for (const ms of [0, 300, 999]) {
          await tick(ms - at)
          at = ms
          await presses(how)
          expect(says()).toBe(AGAIN)
          expect({ ms, sends: server.sends.length }).toEqual({ ms, sends: 1 })
        }
        expect(await sendsInAll()).toBe(1)
        expect(server.accepted).toEqual([])
      })

      it(`a tip that waits 3 s and then was not sent: ${how} goes down a full second after the words, and the tip is sent again, once`, async () => {
        await settled()
        await press()
        await tick(3_000)
        await answers({ kind: 'refused', code: TOO_LATE })
        await tick(0)
        expect(says()).toBe(AGAIN)
        await tick(1_105)
        await presses(how, 60)
        expect(await sendsInAll()).toBe(2)
        expect(server.accepted).toHaveLength(1)
      })

      // It sends through the tip button's own press, so it asks the same
      // question about a tip that ends while it is held.
      it(`"Try again", held by ${how} while a tip of this reader gets its result in another tab: not sent again, and a fresh press sends it once`, async () => {
        await refusedWith(TOO_LATE, AGAIN)
        const end = inOtherTab(server.user)
        await tick(1_105)
        await goesDown(how)
        await tick(85)
        end()
        await tick(15)
        await comesUp(how)
        await tick(0)
        expect(await sendsInAll()).toBe(1)
        await presses(how)
        expect(await sendsInAll()).toBe(2)
        expect(server.accepted).toHaveLength(1)
      })
    }
  })
})

describe('the amounts take no press for a second after they came, went or changed by themselves', () => {
  /** Inside that second. */
  const INSIDE = [0, 300, 700]
  /** A finger's tap on an amount. */
  const tap = (words: string) =>
    act(async () => {
      const on = pick(words)!
      const finger = { bubbles: true, isPrimary: true }
      on.dispatchEvent(new PointerEvent('pointerdown', finger))
      on.dispatchEvent(new PointerEvent('pointerup', finger))
      on.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
    })
  const sent = () => server.sends.map(({ cents }) => cents)

  // 40 cents: "$0.10" and "$0.25" come to stand where the first paint has
  // "$1", "$2" and "$5".
  async function othersCame() {
    server.cents = 40
    await loads()
    await liveCodeComes()
    await tick(500)
    await answersSame()
    for (let step = 0; step < 200 && pick('$5'); step++) await tick(10)
    expect(picks()).toEqual(['$0.10', '$0.25'])
    expect(chosen()).toBe('$0.10')
    expect(choosable()).toBe(true)
  }

  for (const after of INSIDE)
    it(`other amounts stand there: a tap on "$0.25" ${after} ms after they came chooses nothing, and the button then sends the amount it states`, async () => {
      await othersCame()
      await tick(after)
      await tap('$0.25')
      await tick(100)
      expect(chosen()).toBe('$0.10')
      expect(button().textContent).toBe('Tip this line $0.10')
      await tick(1_100)
      await press()
      await tick(2_000)
      expect(sent()).toEqual([10])
    })

  it('other amounts stand there: a tap on "$0.25" 1,500 ms after they came chooses it', async () => {
    await othersCame()
    await tick(1_500)
    await tap('$0.25')
    await tick(100)
    expect(chosen()).toBe('$0.25')
    expect(button().textContent).toBe('Tip this line $0.25')
    expect(sent()).toEqual([])
  })

  it('other amounts stand there: two taps on "$0.25", 120 and 300 ms after they came, choose nothing', async () => {
    await othersCame()
    await tick(120)
    await tap('$0.25')
    await tick(180)
    await tap('$0.25')
    await tick(100)
    expect(chosen()).toBe('$0.10')
    expect(button().textContent).toBe('Tip this line $0.10')
  })

  it('other amounts stand there: a finger that goes down on "$0.25" 900 ms after they came and comes up 300 ms later chooses nothing, since it began inside the second', async () => {
    await othersCame()
    await tick(900)
    const on = pick('$0.25')!
    const finger = { bubbles: true, isPrimary: true }
    await act(async () =>
      on.dispatchEvent(new PointerEvent('pointerdown', finger))
    )
    await tick(300)
    await act(async () => {
      on.dispatchEvent(new PointerEvent('pointerup', finger))
      on.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
    })
    await tick(100)
    expect(chosen()).toBe('$0.10')
    expect(button().textContent).toBe('Tip this line $0.10')
  })

  it('other amounts stand there: a key that chooses "$0.25" 300 ms after they came chooses it, since a key is not aimed at a place', async () => {
    await othersCame()
    await tick(300)
    // An arrow key in the group is a click on the amount's own input, with
    // no pointer.
    await act(async () => pick('$0.25')!.querySelector('input')!.click())
    await tick(100)
    expect(chosen()).toBe('$0.25')
    expect(button().textContent).toBe('Tip this line $0.25')
  })

  // $2.54: "$5" goes, and "$1" and "$2" share its room.
  for (const after of INSIDE)
    it(`an amount went: a tap on "$2" ${after} ms after that chooses nothing`, async () => {
      server.cents = 254
      await loads()
      await liveCodeComes()
      await tick(500)
      await answersSame()
      for (let step = 0; step < 200 && pick('$5'); step++) await tick(10)
      expect(picks()).toEqual(['$1', '$2'])
      expect(choosable()).toBe(true)
      await tick(after)
      await tap('$2')
      await tick(100)
      expect(chosen()).toBe('$1')
      expect(button().textContent).toBe('Tip this line $1')
    })

  // Ten cents: one amount, so none stands beside the button, which has the
  // whole row. Then the reader has $20 (money added in another tab), and
  // the amounts come to stand beside it by themselves.
  async function cameBeside() {
    server.cents = 10
    await loads()
    await liveCodeComes()
    await tick(500)
    await answersSame()
    for (let step = 0; step < 200 && picks().length; step++) await tick(10)
    expect(picks()).toEqual([])
    expect(button().textContent).toBe('Tip this line $0.10')
    await tick(2_000)
    server.cents = 2000
    await draw()
    for (let step = 0; step < 400 && !pick('$2'); step++) await tick(10)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    expect(choosable()).toBe(true)
  }

  for (const after of INSIDE)
    it(`the amounts came to stand where the button stood: a tap on "$2" ${after} ms after that chooses nothing`, async () => {
      await cameBeside()
      await tick(after)
      await tap('$2')
      await tick(100)
      expect(chosen()).toBe('$1')
      expect(button().textContent).not.toContain('$2')
      await tick(PAST_EVERY_WAIT)
      expect(sent()).toEqual([])
    })

  it('the amounts came to stand where the button stood: a tap on "$2" 1,500 ms after that chooses it', async () => {
    await cameBeside()
    await tick(1_500)
    await tap('$2')
    await tick(100)
    expect(chosen()).toBe('$2')
  })

  it('the amounts stood through the wait: a tap on "$2" right after the answer chooses it', async () => {
    await settled()
    await asksAgain()
    await tick(1_200)
    await answersSame()
    for (let step = 0; step < 200 && !choosable(); step++) await tick(10)
    expect(choosable()).toBe(true)
    await tap('$2')
    await tick(100)
    expect(chosen()).toBe('$2')
    expect(button().textContent).toBe('Tip this line $2')
  })

  it('the bar is drawn anew with its amounts, as when the reader comes back to the article: a tap on "$2" right after chooses it', async () => {
    await settled()
    await draw({ bar: 2 })
    for (let step = 0; step < 200 && !choosable(); step++) await tick(10)
    expect(picks()).toEqual(['$1', '$2', '$5'])
    await tap('$2')
    await tick(100)
    expect(chosen()).toBe('$2')
  })

  it('amounts the bar has not seen drawn (the control can draw them by itself): a tap on one chooses nothing, and one 1,100 ms later chooses it', async () => {
    await settled()
    // As the control's own draw would leave them: other words at a place.
    const words = pick('$5')!.lastChild as Text
    words.data = '$3'
    await tap('$2')
    await tick(100)
    expect(chosen()).toBe('$1')
    await tick(1_000)
    await tap('$2')
    await tick(100)
    expect(chosen()).toBe('$2')
    words.data = '$5'
  })

  it('a choice of the reader holds nothing: "$2", then "$5" 50 ms later, is "$5"', async () => {
    await settled()
    await tap('$2')
    await tick(50)
    await tap('$5')
    await tick(100)
    expect(chosen()).toBe('$5')
    expect(button().textContent).toBe('Tip this line $5')
  })
})
