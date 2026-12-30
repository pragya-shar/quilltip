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
  useState,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetEngineMemory } from '../../components/payments/PaymentsEngine'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { ColdFine } from '../../components/read/ColdFine'
import { TipBar } from '../../components/read/TipBar'
import { EARLY_PRESS_LIMIT_MS } from '../../hooks/read/useEarlyPress'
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
  sends: [] as { requestId: string; cents: number; passage: unknown }[],
}))
const reads = vi.hoisted(() => {
  const at = Date.now()
  const session = (user: string, cents: number) => ({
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
        keyId: 1,
        publicKey: 'PUBLIC',
        validUntilLedger: 1_000_000,
        revoked: false,
      },
    ],
    recentRequestIds: [],
    onChain: true,
  })
  const cache = new Map<string, unknown>()
  return {
    of(name: string, user: string, cents: number): unknown {
      const key = `${name}:${user}:${cents}`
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
    usePaginatedQuery: () => reads.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      return async (args: { requestIds: string[]; prepareIds?: string[] }) => {
        if (name !== 'tabs:checkTipRequests') return new Promise(() => {})
        return [
          ...args.requestIds,
          ...(args.prepareIds ?? []).map((id) => `prepare:${id}`),
        ].map((requestId) => ({ requestId, state: 'none' }))
      }
    },
  })
)
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    send: async (entry: OutboxEntry) => {
      const { requestId, amountCents, passage } = entry
      server.sends.push({ requestId, cents: amountCents, passage })
      return new Promise(() => {})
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

/** The page: the session's provider as it answers, the payments shell, the
 * live balance, the bar's live part once its code has loaded, and the bar. */
function Page({
  visibility,
  pair,
  liveCode,
  library,
  shell,
  first,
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
  /** A render that is never drawn, with what its bar is given. */
  thrownAway?: { first?: typeof FIRST; noLive?: boolean }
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
                key: 'live',
                article: article as never,
                passage: LINE as never,
                onLive: setLive,
              })
            : null,
          h(TipBar, {
            key: 'bar',
            article: article as never,
            firstPaint: (thrownAway?.first ?? first) as never,
            live: thrownAway?.noLive ? null : live,
            passage: LINE as never,
            keep: noKeep,
            onLockChange: () => {},
            onSent: () => {},
            // As the article page passes it
            // (components/read/ArticleIsland.tsx).
            fine: h(ColdFine),
          }),
          h(NotReady, { key: 'not-ready', on: thrownAway !== undefined })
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
