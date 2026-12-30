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
import { act, createElement as h, useState } from 'react'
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

/** The page: the session's provider as it answers, the payments shell, the
 * live balance, the bar's live part once its code has loaded, and the bar. */
function Page({
  visibility,
  pair,
  liveCode,
  library,
}: {
  visibility: Visibility
  pair: string | null
  liveCode: boolean
  library: boolean
}) {
  const [live, setLive] = useState<LiveTipValue | null>(null)
  const article = library ? LIBRARY_TEXT : ARTICLE
  return h(
    VisiblePair.Provider,
    { value: pair },
    h(
      PrivateView.Provider,
      { value: visibility },
      h(
        BalanceSourceContext.Provider,
        { value: useLiveBalance },
        h(PaymentsShell, { key: 'shell' }),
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
          firstPaint: FIRST as never,
          live,
          passage: LINE as never,
          keep: noKeep,
          onLockChange: () => {},
          onSent: () => {},
          // As the article page passes it (components/read/ArticleIsland.tsx).
          fine: h(ColdFine),
        })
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
