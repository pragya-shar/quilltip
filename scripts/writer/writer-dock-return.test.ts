// @vitest-environment happy-dom
/**
 * The writer page's dock around a sign-in. A signed-out reader presses the
 * tip, signs in to an account they have, and is back on the same page: the
 * amount they pressed is offered again, for the same article and once, and
 * nothing is sent before a new press. And the dock's wait for its own code:
 * it ends after three seconds, with one bar that works, whoever reads.
 */
import { act, createElement as h, useEffect, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveTipProps } from '@/components/read/LiveTip'
import { formatMoney } from '@/lib/payments/money'
import { effectiveChoice } from '@/lib/payments/views'
import {
  INTENT_KEY,
  markIntentSignedIn,
  readIntent,
  saveIntent,
  tipIntent,
} from '@/lib/auth/intent'
import { intentTokenKey } from '@/lib/auth/intentStore'

type Code = typeof import('@/components/writer/dockCode')
/** The store of the dock under test: each case has its own modules. */
let paymentsStore: (typeof import('@/lib/payments/store'))['paymentsStore']

const world = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
  process.env.NEXT_PUBLIC_CONVEX_URL = 'http://127.0.0.1:4610'
  const listeners = new Set<() => void>()
  const state = {
    auth: 'signed-out' as 'signed-out' | 'signed-in',
    /** Whose page this is, once a signed-in reader's answer is here. */
    own: false as boolean | undefined,
    /** The default and the choices of the signed-in reader's balance. */
    usual: 500,
    choices: [100, 200, 500],
    chosen: null as number | null,
    /** This phone has no key: what its button does (`devicePress`). */
    device: undefined as true | undefined,
    /** Whether this browser can hold that key. */
    holds: 'yes' as 'yes' | 'no',
    /** No money to tip with, and what the server says of practice money. */
    empty: false,
    practice: undefined as { started: boolean } | undefined,
  }
  return {
    state,
    set(next: Partial<typeof state>) {
      Object.assign(state, next)
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    version: () => JSON.stringify(state),
    sent: [] as { articleId: string; cents: number | null }[],
    signIn: [] as unknown[],
    /** False: no sign-in sheet on this page, its own page opens. */
    signInSheet: true,
    sheets: [] as unknown[],
    pushed: [] as string[],
    setAmounts: [] as number[],
    /** The account this page is bound to, as its session says. */
    bound: (() => null) as () => string | null,
    /** What the server says of an article now, by its id. */
    server: {} as Record<
      string,
      { row: Record<string, unknown> | null; tippable: boolean }
    >,
    /** The smallest and the largest tip now; null: no price. */
    terms: null as Record<string, unknown> | null,
    /** How the server answers: by default at once. */
    answer: (async () => {}) as () => Promise<void>,
    asked: [] as string[],
    status: (() => {}) as (status: string) => void,
  }
})
const useWorld = () => {
  useSyncExternalStore(world.subscribe, world.version, world.version)
  return world.state
}

vi.mock('next/navigation', () => ({
  usePathname: () => '/noor',
  useRouter: () => ({
    push: (href: string) => world.pushed.push(href),
    prefetch: () => {},
  }),
}))
vi.mock('next/dynamic', async () => {
  const { createElement } = await import('react')
  return { default: () => () => createElement('span') }
})
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: useWorld().auth,
    available: null,
    status: 'ready',
  }),
}))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => useWorld().auth,
}))
vi.mock('@/hooks/auth/useBoundAccount', () => ({
  useBoundAccount: () => {
    useWorld()
    return world.bound()
  },
}))
// The bar takes no press in a page's first moments (pageShown.ts has its own
// tests); the presses here come later.
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: () => false,
  showingArticle: () => {},
}))
vi.mock('@/components/newcomer/live/passkeyHttp', () => ({
  convexHttp: async (
    _url: string,
    _kind: string,
    fn: Record<symbol, string>,
    args: { id?: string; articleId?: string },
    token: unknown
  ) => {
    const name = fn[Symbol.for('functionName')]!
    world.asked.push(name)
    if (token !== null) throw new Error('asked as somebody')
    await world.answer()
    const now = world.server[(args.id ?? args.articleId)!]
    if (name === 'articles:getArticleById') return now?.row ?? null
    if (name === 'balance:tipContext')
      return { tippable: now?.tippable ?? false, reason: null }
    if (name === 'balance:publicTipTerms') return world.terms
    throw new Error(name)
  },
}))
vi.mock('@/components/writer/useOwnPage', () => ({
  useOwnPage: () => {
    const { auth, own } = useWorld()
    return auth === 'signed-in' ? own : false
  },
}))
vi.mock('@/shell/signIn', () => ({
  openSignIn: (intent: unknown) => {
    if (!world.signInSheet) return false
    world.signIn.push(intent)
    return true
  },
  signInHref: () => '/signin',
}))
vi.mock('@/components/read/LiveReads', () => ({
  ArticleViewRead: ({ onStatus }: { onStatus: (status: string) => void }) => {
    world.status = onStatus
    return null
  },
  KeptLinesRead: () => null,
}))
vi.mock('@/hooks/read/tippedLines', () => ({
  useTippedLines: () => ({ lines: [] }),
}))
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => ({ keep: async () => null }),
}))
vi.mock('@/shell/firstTipBar', () => ({
  openFirstTip: (...asked: unknown[]) => {
    world.sheets.push(asked)
    return true
  },
}))
vi.mock('@/components/read/firstTipParts', () => ({
  keepReady: () => () => {},
  warmWhenIdle: () => () => {},
  openPress: (
    bar: typeof import('@/shell/firstTipBar'),
    intent: never,
    _passage: unknown,
    article: { title: string; from?: string }
  ) => bar.openFirstTip(intent, { from: article.from }),
  barParts: () => ({
    line: (shown: unknown) => shown,
    sending: () => null,
    opening: () => null,
    handoff: () => null,
  }),
  stopWait: () => {},
}))
vi.mock('@/components/read/liveTipLoader', () => ({
  loadLiveTip: async () => ({ LiveTip }),
}))

const money = (cents: number) => ({
  cents,
  display: formatMoney(cents),
  short: formatMoney(cents, { short: true }),
})

/** The money layer: one reader's balance, and a tip that is recorded. */
function LiveTip({ article, onLive }: LiveTipProps) {
  const { auth, usual, choices, chosen, device, holds, empty, practice } =
    useWorld()
  const version = world.version()
  useEffect(() => {
    const signedOut = auth === 'signed-out'
    const cents = effectiveChoice(
      chosen ?? (choices.includes(usual) ? usual : null),
      choices as never
    )
    onLive({
      tip: {
        state: { phase: 'idle' },
        amount: signedOut || cents === null ? null : money(cents),
        blocked: null,
        amounts: signedOut ? [] : choices.map(money),
        setAmount: (next: number) => {
          world.setAmounts.push(next)
          world.set({ chosen: next })
        },
        tip: async () => {
          world.sent.push({ articleId: article.id, cents })
        },
        reset: () => {},
        ready: true,
        warming: false,
        queued: false,
        missed: false,
        unavailable: signedOut
          ? 'signed-out'
          : device
            ? 'device'
            : empty
              ? 'no-balance'
              : null,
        signedOut: signedOut
          ? { signedOut: true, amount: money(100), amounts: [money(100)] }
          : null,
        target: signedOut
          ? null
          : ({ kind: 'article', articleId: article.id } as never),
      } as never,
      balance: { status: 'ready', limits: null, practice } as never,
      short: (m: { cents: number }) => ({
        ...m,
        display: formatMoney(m.cents, { short: true }),
      }),
      outcome: null,
      keyHold: holds,
      keyCause: null,
      devicePress: () => device,
      ways: heldWays,
    } as never)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article.id, onLive, version])
  return null
}

import { dockArticle, toWriterPage } from '@/components/writer/writerModel'
import { heldWays } from '../../components/read/heldWays'

const PAGE = toWriterPage({
  userId: 'user-noor' as never,
  username: 'noor',
  name: 'Noor Writer',
  bio: null,
  avatar: null,
  payTo: 'GNOORPAYOUT',
})
const piece = (id: string, slug: string, title: string) =>
  dockArticle(PAGE, {
    id: id as never,
    slug,
    title,
    href: `/noor/${slug}`,
    first: null,
    minutes: '3 min',
    published: 'Nov 19',
    publishedIso: '2026-11-19T00:00:00.000Z',
    version: {},
  })
const PIECE = piece('k17a8bcd9efgh0jkmnpqrstvwxyz1234a', 'one', 'One')
const NEWER = piece('k17a8bcd9efgh0jkmnpqrstvwxyz1234b', 'two', 'Two')
/** An article as the server gives it to anyone. */
const onServer = (
  article: typeof PIECE,
  over: Record<string, unknown> = {}
) => ({
  slug: article.slug,
  title: article.title,
  updatedAt: 1,
  contentVersion: 3,
  author: {
    id: PAGE.userId,
    name: 'Noor Writer',
    username: 'noor',
    stellarAddress: 'GNOORPAYOUT',
  },
  ...over,
})
const TERMS = { minTipCents: 10, perTipCents: 500, quickTipMaxCents: 500 }
const PROPS = {
  userId: PAGE.userId,
  firstName: 'Noor',
  newest: true,
  tip: {
    control: true,
    known: true,
    offer: {
      amount: { cents: 100, display: '$1.00' },
      short: { cents: 100, display: '$1' },
    },
  } as never,
  article: PIECE,
}

let root: Root
let host: HTMLElement
/** How the dock's own code answers in this case. */
let code: () => Promise<Code>
const real = () =>
  vi.importActual<Code>('@/components/writer/dockCode') as Promise<Code>
const never = () => new Promise<Code>(() => {})
const fails = () => Promise.reject(new Error('no code'))

async function show(props: Partial<typeof PROPS> = {}) {
  const { WriterDock } = await import('@/components/writer/WriterDock')
  const draw = (more: Partial<typeof PROPS> = {}) =>
    act(async () =>
      root.render(h(WriterDock, { ...PROPS, ...props, ...more } as never))
    )
  await draw()
  return draw
}
const settle = () =>
  act(async () => {
    // However slow this machine is, the dock's code is here first.
    await real()
    for (let i = 0; i < 3; i++) {
      await vi.dynamicImportSettled()
      await new Promise((r) => setTimeout(r, 0))
    }
  })
const link = () => host.querySelector<HTMLAnchorElement>('a.qt-read__signin')
const tipButton = () =>
  [...host.querySelectorAll('button')].find((b) =>
    /^Tip /.test(b.textContent ?? '')
  )
/** Whose session this browser holds (`user|session`), as its token says. */
const holds = (session: string | null) =>
  session
    ? localStorage.setItem(
        intentTokenKey()!,
        `h.${btoa(JSON.stringify({ sub: session }))}.s`
      )
    : localStorage.removeItem(intentTokenKey()!)
const signIn = async (session: string, own: boolean | 'asked' = false) => {
  holds(session)
  await act(async () => {
    paymentsStore.setSession(session)
    world.set({ auth: 'signed-in', own: own === 'asked' ? undefined : own })
  })
  await settle()
}
const money1 = { cents: 100, display: '$1.00', short: '$1' }
/** What the press leaves, as the sheet keeps it, followed by its sign-in. */
const pressed = (
  over: Partial<Parameters<typeof tipIntent>[0]> = {},
  { signedIn = true, at = Date.now(), by = 'reader-a|s1' } = {}
) => {
  saveIntent(
    tipIntent({
      path: '/noor',
      articleId: PIECE.id,
      passage: null,
      amount: money1,
      writer: 'Noor Writer',
      ...over,
    }),
    at
  )
  if (!signedIn) return
  holds(by)
  markIntentSignedIn(by.split('|')[0]!, at)
}
/** The press on this page, the sheet it opens, and the sign-in there: what
 * the sheet was given is kept, as the sheet keeps it. */
const throughSignIn = async (session = 'reader-a|s1') => {
  await act(async () => link()!.click())
  await vi.waitFor(() => expect(world.signIn).toHaveLength(1))
  expect(saveIntent(world.signIn.pop())).toBe(true)
  holds(session)
  markIntentSignedIn(session.split('|')[0]!)
  await act(async () => {
    paymentsStore.setSession(session)
    world.set({ auth: 'signed-in', own: false })
  })
}
/** Nothing went out, and nothing opened by itself. */
const quiet = () =>
  expect({
    sent: world.sent,
    signIn: world.signIn,
    sheets: world.sheets,
    pushed: world.pushed,
  }).toEqual({ sent: [], signIn: [], sheets: [], pushed: [] })
const said = () =>
  [...host.querySelectorAll('[role=status]')]
    .map((e) => e.textContent?.trim())
    .filter(Boolean)

const GONE = 'You can no longer tip the article you chose.'
const HIGHER = 'The article you chose no longer takes a tip that small.'
const CHECKING = 'Checking the article you wanted to tip.'
const FAILED = 'Quilltip could not check that article just now.'
const OTHER =
  'Another account is signed in now. Check the amount before you tip.'

beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.resetModules()
  // Asked for anew in each case.
  vi.doMock('@/components/writer/dockCode', () => code())
  vi.doUnmock('@/components/read/signInPress')
  ;({ paymentsStore } = await import('@/lib/payments/store'))
  world.bound = () => paymentsStore.get().session?.split('|')[0] ?? null
  world.server = {
    [PIECE.id]: { row: onServer(PIECE), tippable: true },
    [NEWER.id]: { row: onServer(NEWER), tippable: true },
  }
  world.terms = TERMS
  world.answer = async () => {}
  world.asked = []
  window.history.replaceState(null, '', '/noor')
  sessionStorage.clear()
  localStorage.clear()
  Object.assign(world, { sent: [], signIn: [], sheets: [], pushed: [] })
  world.setAmounts = []
  world.signInSheet = true
  world.set({
    auth: 'signed-out',
    own: false,
    usual: 500,
    choices: [100, 200, 500],
    chosen: null,
    device: undefined,
    holds: 'yes',
    empty: false,
    practice: undefined,
  })
  code = real
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('data-gift-unasked')
})

describe('the press on the writer page', () => {
  it('opens the first tip for the article, and says which page it was made on', async () => {
    await show()
    await settle()
    await act(async () => link()!.click())
    await vi.waitFor(() => expect(world.sheets).toHaveLength(1))
    expect(world.sheets[0]).toMatchObject([
      { kind: 'tip', path: '/noor/one', articleId: PIECE.id, passage: null },
      { from: '/noor' },
    ])
    expect(world.signIn).toEqual([])
  })

  it('with no first tip here, opens sign-in with this page’s own offer', async () => {
    code = fails
    await show()
    await settle()
    await act(async () => link()!.click())
    await vi.waitFor(() => expect(world.signIn).toHaveLength(1))
    expect(world.signIn[0]).toEqual({
      kind: 'tip',
      path: '/noor',
      articleId: PIECE.id,
      passage: null,
      amount: money1,
      writer: 'Noor Writer',
    })
    expect(world.sheets).toEqual([])
  })

  it('where sign-in is a page of its own, that page returns to the article', async () => {
    code = fails
    world.signInSheet = false
    await show()
    await settle()
    await act(async () => link()!.click())
    await vi.waitFor(() => expect(world.pushed).toHaveLength(1))
    expect(new URL(world.pushed[0]!).searchParams.get('returnTo')).toBe(
      '/noor/one'
    )
    expect(readIntent()).toMatchObject({
      kind: 'tip',
      path: '/noor/one',
      articleId: PIECE.id,
      amount: money1,
    })
  })
})

describe('back on the writer page after a sign-in', () => {
  it('offers the amount that was pressed, not the larger usual one, and sends only at a new press', async () => {
    await show()
    await settle()
    pressed()
    await signIn('reader-a|s1')
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    expect(world.setAmounts).toEqual([100])
    // Taken once.
    expect(readIntent()).toBeNull()
    expect(said()).toEqual([])
    quiet()
    // The bar changed by itself: it takes a press after a moment.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_050))
    })
    await act(async () => tipButton()!.click())
    expect(world.sent).toEqual([{ articleId: PIECE.id, cents: 100 }])
  })

  it('waits for whose page this is, and still offers it', async () => {
    await show()
    await settle()
    pressed()
    await signIn('reader-a|s1', 'asked')
    expect(host.textContent).toBe('')
    await act(async () => world.set({ own: false }))
    await settle()
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    quiet()
  })

  it('the sign-in is known to the tab before the page: the offer waits for the page', async () => {
    pressed()
    await show()
    await settle()
    expect(readIntent()).not.toBeNull()
    expect(said()).toEqual([])
    await signIn('reader-a|s1')
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    expect(said()).toEqual([])
    quiet()
  })

  it('signed in, and not yet known as whom: waits, and draws no tip button', async () => {
    await show()
    await settle()
    pressed()
    world.bound = () => null
    await signIn('reader-a|s1')
    expect(said()).toEqual([CHECKING])
    expect(tipButton()).toBeUndefined()
    expect(readIntent()).not.toBeNull()
    world.bound = () => 'reader-a'
    await act(async () => world.set({ usual: 200 }))
    await settle()
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    expect(said()).toEqual([])
    quiet()
  })

  it('another writer’s page, opened from here: nothing of that offer', async () => {
    const draw = await show()
    await settle()
    pressed()
    await signIn('reader-a|s1')
    world.state.chosen = null
    await draw({ userId: 'user-ama' as never, article: NEWER })
    await settle()
    expect(said()).toEqual([])
    expect(world.setAmounts).toEqual([100])
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    quiet()
  })

  it('after a page load too', async () => {
    pressed()
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in' })
    await show()
    await settle()
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    quiet()
  })

  it('never offers more than was pressed, when the reader’s own amounts are larger', async () => {
    world.set({ choices: [200, 500] })
    await show()
    await settle()
    pressed()
    await signIn('reader-a|s1')
    expect(world.setAmounts).toEqual([100])
    expect(host.textContent).not.toMatch(/Tip Noor \$[25]/)
    quiet()
  })

  it('the same article, and larger amounts are offered to everyone now: still the pressed one', async () => {
    await show()
    await settle()
    pressed({ amount: money(50) })
    world.set({ choices: [50, 100, 200, 500] })
    await signIn('reader-a|s1')
    expect(world.setAmounts).toEqual([50])
    expect(tipButton()?.textContent).toBe('Tip Noor $0.50')
    expect(host.textContent).toContain('Goes to One')
    quiet()
  })

  it('a newer article: the bar tips the one that was pressed, by name, and sends only that', async () => {
    const draw = await show()
    await settle()
    pressed()
    await draw({ article: NEWER })
    await signIn('reader-a|s1')
    expect(said()).toEqual([])
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    expect(host.textContent).toContain('Goes to One.')
    expect(host.textContent).not.toContain('newest')
    expect(host.textContent).not.toContain('Two')
    expect(host.querySelector('a.qt-link')?.getAttribute('href')).toBe(
      '/noor/one'
    )
    expect(readIntent()).toBeNull()
    quiet()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_050))
    })
    await act(async () => tipButton()!.click())
    expect(world.sent).toEqual([{ articleId: PIECE.id, cents: 100 }])
  })

  it('has its title and address as they are now', async () => {
    const draw = await show()
    await settle()
    pressed()
    world.server[PIECE.id]!.row = onServer(PIECE, {
      slug: 'one-again',
      title: 'One,  again',
    })
    await draw({ article: NEWER })
    await signIn('reader-a|s1')
    expect(host.textContent).toContain('Goes to One, again.')
    expect(host.querySelector('a.qt-link')?.getAttribute('href')).toBe(
      '/noor/one-again'
    )
    quiet()
  })

  it.each([
    [
      'is not public any more',
      () => (world.server[PIECE.id]!.row = null),
      GONE,
    ],
    [
      'has its tips off',
      () => (world.server[PIECE.id]!.tippable = false),
      GONE,
    ],
    [
      'is another writer’s now',
      () =>
        (world.server[PIECE.id]!.row = onServer(PIECE, {
          author: { ...onServer(PIECE).author, id: 'user-ama' },
        })),
      GONE,
    ],
    [
      'takes no tip that small',
      () => (world.terms = { ...TERMS, minTipCents: 200 }),
      HIGHER,
    ],
  ])(
    'the pressed article %s: says so, once, with no button for another one',
    async (_name, change, words) => {
      const draw = await show()
      await settle()
      pressed()
      change()
      await draw({ article: NEWER })
      await signIn('reader-a|s1')
      expect(said()).toEqual([words])
      expect(host.textContent).toBe(words)
      expect(host.querySelectorAll('a, button')).toHaveLength(0)
      expect(world.setAmounts).toEqual([])
      expect(readIntent()).toBeNull()
      quiet()
    }
  )

  describe('no answer about the pressed article', () => {
    const again = () =>
      [...host.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Try again'
      )
    it.each([
      ['refused', () => (world.answer = () => Promise.reject(new Error('no')))],
      ['without a price', () => (world.terms = null)],
    ])(
      '%s: says so, keeps the tip, and Try again asks once more',
      async (_name, fail) => {
        await show()
        await settle()
        pressed()
        fail()
        await signIn('reader-a|s1')
        expect(said()).toEqual([FAILED])
        expect(tipButton()).toBeUndefined()
        // The pressed amount is not used up.
        expect(readIntent()).toMatchObject({ amount: money1 })
        world.answer = async () => {}
        world.terms = TERMS
        world.asked = []
        await act(async () => again()!.click())
        await settle()
        expect(world.asked).toHaveLength(3)
        expect(said()).toEqual([])
        expect(tipButton()?.textContent).toBe('Tip Noor $1')
        expect(readIntent()).toBeNull()
        quiet()
      }
    )

    it('and a new load of the page asks again, also with a newer article', async () => {
      await show()
      await settle()
      pressed()
      world.answer = () => Promise.reject(new Error('no'))
      await signIn('reader-a|s1')
      expect(said()).toEqual([FAILED])
      act(() => root.unmount())
      root = createRoot(host)
      world.answer = async () => {}
      await show({ article: NEWER })
      await settle()
      expect(tipButton()?.textContent).toBe('Tip Noor $1')
      expect(host.textContent).toContain('Goes to One.')
      quiet()
    })

    it('while it is awaited: words, no button; and an answer to an earlier ask changes nothing', async () => {
      const waits: (() => void)[] = []
      world.answer = () => new Promise((done) => waits.push(done))
      await show()
      await settle()
      pressed()
      await signIn('reader-a|s1')
      expect(said()).toEqual([CHECKING])
      expect(tipButton()).toBeUndefined()
      expect(readIntent()).not.toBeNull()
      // The reader signs out in between, and another one signs in.
      const first = waits.splice(0)
      await act(async () => {
        paymentsStore.setSession(null)
        world.set({ auth: 'signed-out' })
      })
      expect(link()?.textContent).toMatch(/^Tip Noor/)
      world.answer = async () => {}
      await signIn('reader-b|s9')
      expect(tipButton()?.textContent).toBe('Tip Noor $5')
      expect(readIntent()).toBeNull()
      await act(async () => first.forEach((done) => done()))
      await settle()
      expect(tipButton()?.textContent).toBe('Tip Noor $5')
      expect(world.setAmounts).toEqual([])
      quiet()
    })
  })

  it('with nothing pressed, asks the server nothing', async () => {
    await show()
    await settle()
    await signIn('reader-a|s1')
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    expect(world.asked).toEqual([])
  })

  it('no article to tip any more: says so in the bar’s place, once', async () => {
    const { NoDock } = await import('@/components/writer/NoDock')
    const draw = () => act(async () => root.render(h(NoDock, PROPS)))
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in' })
    // Nothing pressed: nothing is loaded, and nothing is said.
    let loads = 0
    code = () => (loads++, real())
    await draw()
    await settle()
    expect({ text: host.textContent, loads }).toEqual({ text: '', loads: 0 })
    act(() => root.unmount())
    root = createRoot(host)
    pressed()
    world.server[PIECE.id]!.tippable = false
    await draw()
    await settle()
    expect(said()).toEqual([GONE])
    expect(readIntent()).toBeNull()
    quiet()
  })

  it('no article to tip as this page was made, and the pressed one takes tips: that one', async () => {
    const { NoDock } = await import('@/components/writer/NoDock')
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in' })
    pressed()
    await act(async () => root.render(h(NoDock, PROPS)))
    await settle()
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    expect(host.textContent).toContain('Goes to One.')
    quiet()
  })

  it('the article goes while the page is open: says so in the bar’s place', async () => {
    await show()
    await settle()
    pressed()
    await signIn('reader-a|s1')
    await act(async () => world.status('gone'))
    expect(said()).toEqual([GONE])
    expect(tipButton()).toBeUndefined()
    quiet()
  })

  it('an article that goes with no tip pressed: no bar, and no words', async () => {
    await show()
    await settle()
    await signIn('reader-a|s1')
    await act(async () => world.status('gone'))
    expect(host.textContent).toBe('')
  })

  it('on the writer’s own page: no bar and nothing kept', async () => {
    await show()
    await settle()
    pressed({}, { by: 'user-noor|s1' })
    await signIn('user-noor|s1', true)
    expect(host.textContent).toBe('')
    expect(readIntent()).toBeNull()
    expect(world.setAmounts).toEqual([])
    quiet()
  })

  it('another account since: says so, and that account keeps its own amount', async () => {
    await show()
    await settle()
    pressed()
    await signIn('reader-a|s1')
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    // The money layer forgets the last reader's choice (its own rule).
    world.state.chosen = null
    await signIn('reader-b|s9')
    expect(said()).toEqual([OTHER])
    expect(world.setAmounts).toEqual([100])
    quiet()
  })

  it('the same reader signed in again: nothing is kept, and nothing is said', async () => {
    await show()
    await settle()
    pressed()
    await signIn('reader-a|s1')
    await act(async () => {
      paymentsStore.setSession(null)
      world.set({ auth: 'signed-out', chosen: null })
    })
    await settle()
    expect(said()).toEqual([])
    await signIn('reader-a|s2')
    expect(said()).toEqual([])
    expect(world.setAmounts).toEqual([100])
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    quiet()
  })

  it('a sign-in that did not follow the press takes nothing', async () => {
    await show()
    await settle()
    // Pressed, then the sheet was closed; the reader is signed in later.
    pressed({}, { signedIn: false })
    await signIn('reader-a|s1')
    expect(world.setAmounts).toEqual([])
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    quiet()
  })

  it('an old press takes nothing', async () => {
    await show()
    await settle()
    pressed({}, { at: Date.now() - 31 * 60_000 })
    await signIn('reader-a|s1')
    expect(world.setAmounts).toEqual([])
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    quiet()
  })

  it('a chosen line is never offered here, where none can be chosen', async () => {
    await show()
    await settle()
    pressed({ passage: { text: 'A line.', startOffset: 0, endOffset: 7 } })
    await signIn('reader-a|s1')
    expect(world.setAmounts).toEqual([])
    expect(said()).toEqual([])
    quiet()
  })

  it('a line pressed on the article stays for the article', async () => {
    await show()
    await settle()
    pressed({
      path: '/noor/one',
      passage: { text: 'A line.', startOffset: 0, endOffset: 7 },
    })
    await signIn('reader-a|s1')
    expect(world.setAmounts).toEqual([])
    expect(sessionStorage.getItem(INTENT_KEY)).not.toBeNull()
    quiet()
  })
})

describe('the dock’s wait for its own code', () => {
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  /** Ways to a tip on screen now: the link, the button, the way out. */
  const controls = () =>
    [
      ...host.querySelectorAll<HTMLElement>(
        'a.qt-read__signin, .qt-read__control button, .qt-read__control a'
      ),
    ].filter((e) => !e.closest('[hidden]'))

  it.each([
    ['a guest', 'signed-out' as const],
    ['a reader with money', 'signed-in' as const],
  ])(
    '%s: code that never comes leaves one bar after three seconds',
    async (_who, auth) => {
      vi.useFakeTimers()
      code = never
      if (auth === 'signed-in') paymentsStore.setSession('reader-a|s1')
      world.set({ auth })
      await show()
      await pass(2_900)
      expect(host.textContent).toBe('')
      await pass(200)
      const control = auth === 'signed-in' ? tipButton() : link()
      expect(control?.textContent).toMatch(/^Tip Noor/)
      await pass(30_000)
      expect(auth === 'signed-in' ? tipButton() : link()).toBe(control)
      quiet()
      await act(async () => control!.click())
      await pass(100)
      expect(world.sent).toEqual(
        auth === 'signed-in' ? [{ articleId: PIECE.id, cents: 500 }] : []
      )
      expect(world.signIn).toHaveLength(auth === 'signed-in' ? 0 : 1)
      expect(world.sheets).toEqual([])
    }
  )

  it('code that comes late changes no control, and a press under way ends as it began', async () => {
    vi.useFakeTimers()
    const whole = await real()
    let come = (_code: Code) => {}
    const late = new Promise<Code>((resolve) => (come = resolve))
    code = () => late
    await show()
    await pass(3_100)
    const control = link()
    expect(control).not.toBeNull()
    await act(async () => {
      control!.click()
      come(whole)
    })
    await pass(200)
    expect(link()).toBe(control)
    expect(world.sheets).toEqual([])
    expect(world.signIn).toHaveLength(1)
    // It still takes back what that sign-in left.
    vi.useRealTimers()
    pressed()
    world.signIn = []
    await signIn('reader-a|s1')
    expect(tipButton()?.textContent).toBe('Tip Noor $1')
    quiet()
  })

  const toArticle = () =>
    [...host.querySelectorAll('a')].find(
      (a) => a.textContent?.trim() === 'Open the article to tip'
    )
  /** The one way on without that code: a new load, and the tip waits on. */
  const asksAgain = async () => {
    expect(toArticle()).toBeUndefined()
    expect(said()).toEqual([FAILED])
    const again = [...host.querySelectorAll('button')]
    expect(again.map((b) => b.textContent?.trim())).toEqual(['Try again'])
    const reload = vi
      .spyOn(window.location, 'reload')
      .mockImplementation(() => {})
    await act(async () => again[0]!.click())
    expect(reload).toHaveBeenCalledTimes(1)
    expect(tipButton()).toBeUndefined()
  }
  const ways: [string, () => () => Promise<Code>][] = [
    ['refused', () => fails],
    ['never here', () => never],
  ]

  // The reader pressed $1. Without the code that takes the offer back, the
  // bar would start at an amount of its own.
  it.each(ways)(
    'code that is %s, through the sign-in: no tip button, and a new load asks again',
    async (_name, load) => {
      vi.useFakeTimers()
      code = load()
      world.set({ choices: [200, 500] })
      await show()
      await pass(3_100)
      await throughSignIn()
      await pass(100)
      // Not a link to the article: that page would state $5, and the reader
      // pressed $1 here.
      await asksAgain()
      await pass(30_000)
      expect(tipButton()).toBeUndefined()
      expect(world.setAmounts).toEqual([])
      expect(readIntent()).toMatchObject({ amount: money1 })
      quiet()
    }
  )

  it.each(ways)(
    'code that is %s, and a newer article since: no button for that one either',
    async (_name, load) => {
      vi.useFakeTimers()
      code = load()
      const draw = await show()
      await pass(3_100)
      await throughSignIn()
      await draw({ article: NEWER })
      await pass(100)
      // Not that one: the pressed article, asked about again by a new load.
      await asksAgain()
      expect(readIntent()).toMatchObject({ articleId: PIECE.id })
      quiet()
    }
  )

  it('code that is not here, after a page load too', async () => {
    vi.useFakeTimers()
    code = never
    pressed()
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in' })
    await show()
    await pass(2_900)
    expect(host.textContent).toBe('')
    await pass(200)
    await asksAgain()
    quiet()
  })

  it.each([
    ['the same article', PIECE],
    ['a newer one', NEWER],
  ] as const)(
    'code that comes after the sign-in, and %s: the pressed tip first, then the button',
    async (_name, article) => {
      vi.useFakeTimers()
      const whole = await real()
      let come = (_code: Code) => {}
      const late = new Promise<Code>((resolve) => (come = resolve))
      code = () => late
      const draw = await show()
      await pass(3_100)
      await throughSignIn()
      await draw({ article })
      await pass(5_000)
      expect(tipButton()).toBeUndefined()
      await act(async () => come(whole))
      await pass(100)
      expect(toArticle()).toBeUndefined()
      expect(tipButton()?.textContent).toBe('Tip Noor $1')
      expect(host.textContent).toContain('Goes to One')
      expect(said()).toEqual([])
      expect(world.setAmounts).toEqual([100])
      expect(readIntent()).toBeNull()
      quiet()
    }
  )

  it('code that comes after the reader chose an amount leaves that amount', async () => {
    vi.useFakeTimers()
    const whole = await real()
    let come = (_code: Code) => {}
    const late = new Promise<Code>((resolve) => (come = resolve))
    code = () => late
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in' })
    await show()
    await pass(3_100)
    await act(async () => world.set({ chosen: 200 }))
    const control = tipButton()
    expect(control?.textContent).toBe('Tip Noor $2')
    await act(async () => come(whole))
    await pass(100)
    expect(tipButton()).toBe(control)
    expect(control?.textContent).toBe('Tip Noor $2')
    expect(world.setAmounts).toEqual([])
    quiet()
  })

  it.each([
    ['no sign-in followed it', () => pressed({}, { signedIn: false })],
    ['it is old', () => pressed({}, { at: Date.now() - 31 * 60_000 })],
    ['it was pressed on the article', () => pressed({ path: '/noor/one' })],
    ['it cannot be read', () => sessionStorage.setItem(INTENT_KEY, '{"v":1')],
  ])(
    'a press that is not for this bar, because %s: the usual button',
    async (_name, keep) => {
      vi.useFakeTimers()
      code = never
      paymentsStore.setSession('reader-a|s1')
      world.set({ auth: 'signed-in' })
      keep()
      await show()
      await pass(3_100)
      expect(tipButton()?.textContent).toBe('Tip Noor $5')
      expect(toArticle()).toBeUndefined()
      quiet()
    }
  )

  it('code that fails draws the bar at once', async () => {
    vi.useFakeTimers()
    code = fails
    await show()
    await pass(50)
    expect(link()?.textContent).toMatch(/^Tip Noor/)
  })

  it('code that came keeps its first tip: the end of the wait changes nothing', async () => {
    vi.useFakeTimers()
    const whole = await real()
    code = async () => whole
    await show()
    await pass(100)
    const control = link()
    expect(control).not.toBeNull()
    await pass(5_000)
    expect(link()).toBe(control)
    await act(async () => control!.click())
    await pass(100)
    expect(world.sheets).toHaveLength(1)
  })

  it('a phone that needs its key: a way to the article, not a button that sends nothing', async () => {
    vi.useFakeTimers()
    code = never
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in', device: true })
    await show()
    await pass(3_100)
    const way = [...host.querySelectorAll('a')].find(
      (a) => a.textContent?.trim() === 'Open the article to tip'
    )
    expect(way?.getAttribute('href')).toBe('/noor/one')
    expect(tipButton()).toBeUndefined()
    expect(controls()).toHaveLength(2)
    quiet()
  })

  it('a browser that cannot hold that key: its usual choices, not the article', async () => {
    vi.useFakeTimers()
    code = never
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in', device: true, holds: 'no' })
    await show()
    await pass(3_100)
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    expect(host.textContent).not.toContain('Open the article')
    quiet()
  })

  // The practice money of an account that a reload left half made is asked for
  // in the first tip's own steps. Without them here, the article has them.
  it.each([
    ['not asked for yet', true, undefined, 'Open the article to tip'],
    ['on its way', true, { started: true }, 'Add money to tip $5'],
    ['no part of this account', false, undefined, 'Add money to tip $5'],
  ])(
    'no money to tip with, and the practice money is %s',
    async (_name, left, practice, words) => {
      vi.useFakeTimers()
      code = never
      if (left) document.documentElement.setAttribute('data-gift-unasked', '')
      try {
        paymentsStore.setSession('reader-a|s1')
        world.set({ auth: 'signed-in', empty: true, practice })
        await show()
        await pass(3_100)
        const said = controls().map((c) => c.textContent?.trim())
        expect(said).toContain(words)
        expect(said).toHaveLength(2)
        quiet()
      } finally {
        document.documentElement.removeAttribute('data-gift-unasked')
      }
    }
  )

  it('that phone with the first tip here: the usual button', async () => {
    paymentsStore.setSession('reader-a|s1')
    world.set({ auth: 'signed-in', device: true })
    await show()
    await settle()
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    expect(host.textContent).not.toContain('Open the article')
  })

  it('a page left before that starts nothing', async () => {
    vi.useFakeTimers()
    code = never
    await show()
    act(() => root.unmount())
    expect(vi.getTimerCount()).toBe(0)
    root = createRoot(host)
  })
})

/** Another tab changes who is signed in: this page hears of the token, and
 * then its own money layer reads it. */
const otherTab = async (session: string | null) => {
  holds(session)
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: intentTokenKey() }))
    paymentsStore.setSession(session)
    world.set({ auth: session ? 'signed-in' : 'signed-out', chosen: null })
  })
}

// The reader who signed in for the tip is not the one who is here when the
// dock's code comes: nothing of that tip is theirs.
describe('another account before the tip is offered again', () => {
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  const amount = () => tipButton()?.textContent
  /** The dock's code, held until `come`. */
  const held = async () => {
    const whole = await real()
    let come = () => {}
    const late = new Promise<Code>((done) => (come = () => done(whole)))
    code = () => late
    return () => act(async () => come())
  }

  beforeEach(() => void vi.useFakeTimers())

  it('in another tab, while the code is on its way', async () => {
    const come = await held()
    await show()
    await pass(3_100)
    await throughSignIn('reader-a|s1')
    await otherTab('reader-b|s9')
    await pass(100)
    expect(readIntent()).toBeNull()
    expect(amount()).toBeUndefined()
    await come()
    await pass(100)
    expect(said()).toEqual([OTHER])
    expect(amount()).toBe('Tip Noor $5')
    expect(world.setAmounts).toEqual([])
    quiet()
  })

  it('in another tab, and the code never comes: still no tip button', async () => {
    code = never
    await show()
    await pass(3_100)
    await throughSignIn('reader-a|s1')
    await otherTab('reader-b|s9')
    await pass(30_000)
    expect(amount()).toBeUndefined()
    expect(said()).toEqual([FAILED])
    expect(world.setAmounts).toEqual([])
    quiet()
  })

  it('before this page was loaded', async () => {
    vi.useRealTimers()
    pressed({}, { by: 'reader-a|s1' })
    holds('reader-b|s9')
    paymentsStore.setSession('reader-b|s9')
    world.set({ auth: 'signed-in' })
    await show()
    await settle()
    expect(said()).toEqual([OTHER])
    expect(amount()).toBe('Tip Noor $5')
    expect(world.setAmounts).toEqual([])
    expect(readIntent()).toBeNull()
    quiet()
  })

  it('and this page is loaded again after that: a plain bar', async () => {
    code = never
    await show()
    await pass(3_100)
    await throughSignIn('reader-a|s1')
    await otherTab('reader-b|s9')
    act(() => root.unmount())
    root = createRoot(host)
    vi.useRealTimers()
    code = real
    vi.resetModules()
    ;({ paymentsStore } = await import('@/lib/payments/store'))
    paymentsStore.setSession('reader-b|s9')
    await show()
    await settle()
    expect(said()).toEqual([])
    expect(amount()).toBe('Tip Noor $5')
    expect(world.setAmounts).toEqual([])
    quiet()
  })

  it('signed out in between, and the same reader is back: nothing is said', async () => {
    const come = await held()
    await show()
    await pass(3_100)
    await throughSignIn('reader-a|s1')
    await otherTab(null)
    await pass(100)
    expect(link()?.textContent).toMatch(/^Tip Noor/)
    await otherTab('reader-a|s2')
    await come()
    await pass(100)
    expect(said()).toEqual([])
    expect(world.setAmounts).toEqual([])
    expect(amount()).toBe('Tip Noor $5')
    quiet()
  })

  it('on another writer’s page: nothing is said there', async () => {
    const come = await held()
    const draw = await show()
    await pass(3_100)
    await throughSignIn('reader-a|s1')
    await otherTab('reader-b|s9')
    window.history.replaceState(null, '', '/ama')
    await draw({ userId: 'user-ama' as never, article: NEWER })
    await pass(100)
    expect(amount()).toBe('Tip Noor $5')
    await come()
    await pass(100)
    expect(said()).toEqual([])
    expect(world.setAmounts).toEqual([])
    quiet()
  })

  it('with no article to tip: nothing is said', async () => {
    vi.useRealTimers()
    const { NoDock } = await import('@/components/writer/NoDock')
    pressed({}, { by: 'reader-a|s1' })
    holds('reader-b|s9')
    paymentsStore.setSession('reader-b|s9')
    world.set({ auth: 'signed-in' })
    await act(async () => root.render(h(NoDock, PROPS)))
    await settle()
    expect(host.textContent).toBe('')
    expect(readIntent()).toBeNull()
    quiet()
  })
})

describe('a press whose sign-in code comes after the reader left', () => {
  type Press = typeof import('@/components/read/signInPress')
  let come: (code: Press) => void
  let refuse: (error: Error) => void
  let press: Press
  beforeEach(async () => {
    press = await vi.importActual<Press>('@/components/read/signInPress')
    const late = new Promise<Press>((resolve, reject) => {
      come = resolve
      refuse = reject
    })
    // The bar asks for it once as it is drawn, and again at a press. Two
    // askers of one refused mock would not both be refused, so the first
    // gets a refusal of its own.
    let asked = 0
    vi.doMock('@/components/read/signInPress', () =>
      asked++ ? late : Promise.reject(new Error('no code yet'))
    )
    code = fails
  })
  const answers = {
    comes: () => come(press),
    'is refused': () => refuse(new Error('no code')),
  }
  const leave = {
    'to another writer’s page': async (
      draw: Awaited<ReturnType<typeof show>>
    ) => {
      window.history.replaceState(null, '', '/ama')
      await draw({ userId: 'user-ama' as never, article: NEWER })
    },
    'to another writer’s page, with this bar still drawn': async () =>
      window.history.replaceState(null, '', '/ama'),
    'to a page with no bar': async () => {
      window.history.replaceState(null, '', '/pocket')
      act(() => root.render(null))
    },
    'and came back to a new bar': async () => {
      act(() => root.render(null))
      await show()
    },
  }

  it.each(
    Object.keys(leave).flatMap((way) =>
      Object.keys(answers).map((answer) => [way, answer] as const)
    )
  )(
    '%s, and the code %s: no sheet, no page, nothing kept',
    async (way, answer) => {
      const draw = await show()
      await settle()
      await act(async () => link()!.click())
      await leave[way as keyof typeof leave](draw)
      const at = window.location.pathname
      await act(async () => answers[answer as keyof typeof answers]())
      await settle()
      quiet()
      expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
      expect(window.location.pathname).toBe(at)
    }
  )

  it('still on the page: the sheet, with the address of the press', async () => {
    await show()
    await settle()
    await act(async () => link()!.click())
    await act(async () => come(press))
    await settle()
    expect(world.signIn).toMatchObject([{ kind: 'tip', path: '/noor' }])
  })

  it('still on the page, and the code is refused: the sign-in page', async () => {
    await show()
    await settle()
    await act(async () => link()!.click())
    await act(async () => refuse(new Error('no code')))
    await settle()
    expect(world.pushed).toHaveLength(1)
    expect(world.signIn).toEqual([])
  })
})
