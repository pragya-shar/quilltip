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

type Code = typeof import('@/components/writer/dockCode')
/** The store of the dock under test: each case has its own modules. */
let paymentsStore: (typeof import('@/lib/payments/store'))['paymentsStore']

const world = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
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
const signIn = async (session: string, own: boolean | 'asked' = false) => {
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
  { signedIn = true, at = Date.now() } = {}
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
  if (signedIn) markIntentSignedIn(at)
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

const GONE = 'The article you wanted to tip is no longer here.'
const OTHER =
  'Another account is signed in now. Check the amount before you tip.'

beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.resetModules()
  // Asked for anew in each case.
  vi.doMock('@/components/writer/dockCode', () => code())
  ;({ paymentsStore } = await import('@/lib/payments/store'))
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  window.history.replaceState(null, '', '/noor')
  sessionStorage.clear()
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

  it('reads who signed in before it decides whose offer it is', async () => {
    vi.mocked(paymentsStore.readSession).mockImplementation(() =>
      paymentsStore.setSession('reader-a|s1')
    )
    await show()
    await settle()
    pressed()
    await act(async () => world.set({ auth: 'signed-in' }))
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

  it('never offers more than was pressed, when no amount is that small', async () => {
    world.set({ choices: [200, 500] })
    await show()
    await settle()
    pressed()
    await signIn('reader-a|s1')
    expect(world.setAmounts).toEqual([100])
    expect(host.textContent).not.toMatch(/Tip Noor \$[25]/)
    quiet()
  })

  it('a newer article: says that the one pressed is not here, and keeps nothing', async () => {
    const draw = await show()
    await settle()
    pressed()
    await draw({ article: NEWER })
    await signIn('reader-a|s1')
    expect(said()).toEqual([GONE])
    expect(host.textContent).toContain('Goes to Two')
    expect(world.setAmounts).toEqual([])
    expect(tipButton()?.textContent).toBe('Tip Noor $5')
    expect(readIntent()).toBeNull()
    quiet()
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
    await draw()
    await settle()
    expect(said()).toEqual([GONE])
    expect(readIntent()).toBeNull()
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
    pressed()
    await signIn('user-noor|s1', true)
    expect(host.textContent).toBe('')
    expect(readIntent()).toBeNull()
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
