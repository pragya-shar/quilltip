// @vitest-environment happy-dom
/**
 * The writer page's dock, rendered with the article view's island and tip
 * bar, and a stand-in money layer that records the article each tip is
 * for: a press tips the dock's article, a press held for one writer's
 * article is never sent for another's, and signed out the press opens
 * sign-in with no intent (nothing on this page resumes one). No line
 * engine runs here, and the note under the bar says where the tip goes.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveTipProps, LiveTipValue } from '@/components/read/LiveTip'
import { setUpOf } from '@/components/read/setUpWords'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'

const world = vi.hoisted(() => ({
  reading: { auth: 'signed-in', available: null, status: 'ready' } as {
    auth: string
    available: null
    status: string
  },
  /** Article ids, one per tip sent. */
  tips: [] as string[],
  /** The payout address each sent tip was signed to. */
  paidTo: [] as string[],
  engineRenders: 0,
  /** Resolves the money layer's code; pending until a test lets it. */
  release: (() => {}) as () => void,
  held: false,
  signIn: [] as unknown[],
  /** Per article: this device is not set up, and the key check's answer. */
  device: {} as Record<string, 'checking' | 'yes'>,
  /** Article ids of each set-up the bar started. */
  setUps: [] as string[],
  /** The page's own clock (pageShown.ts), in the cases about a press that
   * comes with the bar; null: no press comes with it. */
  clock: null as null | {
    showing(): void
    cameWithPage(madeAt: number): boolean
  },
}))

vi.mock('next/navigation', () => ({
  usePathname: () => '/noor',
  useRouter: () => ({ push: () => {}, prefetch: () => {} }),
}))
vi.mock('next/dynamic', async () => {
  const { createElement } = await import('react')
  return {
    default: (loader: () => unknown) => {
      const name = String(loader)
      return function Dynamic() {
        if (name.includes('LineEngine')) world.engineRenders++
        return createElement('span', { 'data-dynamic': '' })
      }
    },
  }
})
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
// The bar takes no press in a page's first moments (pageShown.ts has its own
// tests); the presses here come later.
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: (madeAt: number) => world.clock?.cameWithPage(madeAt) ?? false,
  showingArticle: () => world.clock?.showing(),
}))
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => world.reading,
}))
vi.mock('@/shell/signIn', () => ({
  openSignIn: (intent: unknown) => {
    world.signIn.push(intent)
    return true
  },
  signInHref: () => '/signin',
}))
vi.mock('@/components/read/LiveReads', () => ({
  ArticleViewRead: () => null,
  KeptLinesRead: () => null,
}))
vi.mock('@/hooks/read/tippedLines', () => ({
  useTippedLines: () => ({ lines: [] }),
}))
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => ({ keep: async () => null }),
}))
vi.mock('@/components/read/signInIntent', async (actual) => ({
  ...(await actual<object>()),
  tipIntent: (intent: { articleId: string }) => {
    world.setUps.push(intent.articleId)
    return null
  },
  saveIntent: () => false,
  markIntentSignedIn: () => {},
}))
vi.mock('@/components/writer/useOwnPage', () => ({ useOwnPage: () => false }))
vi.mock('@/components/read/liveTipLoader', async () => {
  const { useEffect } = await import('react')
  const money = (cents: number) => ({
    cents,
    display: formatMoney(cents),
    short: formatMoney(cents, { short: true }),
  })
  /** The money layer: its tip records the article it is for. */
  function LiveTip({ article, onLive }: LiveTipProps) {
    useEffect(() => {
      const tip: TipController = {
        state: { phase: 'idle' },
        amount: money(100),
        blocked: null,
        amounts: [100, 200, 300, 500].map(money),
        setAmount: () => {},
        tip: async () => {
          // As the balance signer: no payout address, no tip (wrong_writer).
          if (!article.writer.payTo) return
          world.tips.push(article.id)
          world.paidTo.push(article.writer.payTo)
        },
        reset: () => {},
        ready: true,
        warming: false,
        queued: false,
        missed: false,
        unavailable: world.device[article.id] ? 'device' : null,
        signedOut: null,
        target: { kind: 'article', articleId: article.id } as never,
      }
      const value: LiveTipValue = {
        tip,
        balance: { status: 'ready', limits: null } as never,
        short: (m) => ({
          ...m,
          display: formatMoney(m.cents, { short: true }),
        }),
        outcome: null,
        keyHold: world.device[article.id] ?? 'yes',
        keyCause: null,
        ways: heldWays,
        setUp: setUpOf(null),
      }
      onLive(value)
      return () => onLive(null)
    }, [article.id, article.writer.payTo, onLive])
    return null
  }
  return {
    loadLiveTip: () =>
      new Promise((resolve) => {
        const go = () => resolve({ LiveTip })
        if (!world.held) go()
        else world.release = go
      }),
  }
})

import { WriterDock } from '@/components/writer/WriterDock'
import { dockArticle, toWriterPage } from '@/components/writer/writerModel'
import { heldWays } from '../../components/read/heldWays'

const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
// Built as the page builds it, from the server read through the model.
const writer = (
  name: string,
  id: string,
  payTo: string | null = `G${name.toUpperCase()}PAYOUT`
) => {
  const page = toWriterPage({
    userId: `user-${name}` as never,
    username: name.toLowerCase(),
    name: `${name} Writer`,
    bio: null,
    avatar: null,
    payTo,
  })
  const slug = `${name.toLowerCase()}-piece`
  return {
    userId: page.userId,
    firstName: name,
    newest: true,
    tip: FIRST as never,
    article: dockArticle(page, {
      id: id as never,
      slug,
      title: `${name}'s piece`,
      href: `/${name.toLowerCase()}/${slug}`,
      first: null,
      minutes: '3 min',
      published: 'Nov 19',
      publishedIso: '2026-11-19T00:00:00.000Z',
      version: {},
    }),
  }
}
const A = writer('Noor', 'k17a8bcd9efgh0jkmnpqrstvwxyz1234a')
const B = writer('Ama', 'k17a8bcd9efgh0jkmnpqrstvwxyz1234b')

let root: Root
let host: HTMLElement
const render = (props: typeof A) =>
  act(() => root.render(createElement(WriterDock, props)))
const flush = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 0))
  })
const tipButton = () =>
  [...host.querySelectorAll('button')].find((b) =>
    /^Tip /.test(b.textContent ?? '')
  ) as HTMLButtonElement | undefined

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  world.reading = { auth: 'signed-in', available: null, status: 'ready' }
  world.tips = []
  world.paidTo = []
  world.engineRenders = 0
  world.held = false
  world.signIn = []
  world.device = {}
  world.setUps = []
  world.clock = null
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the writer page's dock", () => {
  it('tips the dock’s article, runs no line engine, and says where the tip goes', async () => {
    render(A)
    await flush()
    expect(world.engineRenders).toBe(0)
    expect(host.textContent).toContain(
      "Goes to Noor's piece, Noor’s newest article."
    )
    expect(host.textContent).toContain('Stellar testnet. No cash value.')
    const button = tipButton()
    expect(button, host.innerHTML).toBeDefined()
    await act(async () => button!.click())
    await flush()
    expect(world.tips).toEqual([A.article.id])
    // Signed to the writer's verified payout address, from the server read.
    expect(world.paidTo).toEqual(['GNOORPAYOUT'])
  })

  it.each([
    ['comes with the bar', 0, []],
    ['comes 1.6 seconds after it', 1_600, [A.article.id]],
  ])(
    'a bar drawn long after the page: a press that %s',
    async (_, ago, sent) => {
      const { pageClock } = await vi.importActual<
        typeof import('../../components/read/pageShown')
      >('@/components/read/pageShown')
      // The page's clock runs ten seconds ahead of this process: the page
      // was painted long before the bar came.
      const now = () => performance.now() + 10_000
      const clock = pageClock({
        addEventListener: () => {},
        document: { visibilityState: 'visible', addEventListener: () => {} },
        location: { pathname: '/noor' },
        performance: {
          // The bar was drawn this long before the press below.
          now: () => now() - ago,
          getEntriesByName: () => [{ startTime: 100 }] as never,
          getEntriesByType: (type) =>
            (type === 'navigation'
              ? [{ name: 'https://quilltip.example/noor', activationStart: 0 }]
              : []) as never,
        },
      })
      world.clock = {
        showing: clock.showing,
        cameWithPage: (madeAt) => clock.cameWithPage(madeAt + 10_000),
      }
      render(A)
      await flush()
      await act(async () => tipButton()!.click())
      await flush()
      expect(world.tips).toEqual(sent)
      expect(/Nothing sent/.test(host.textContent ?? '')).toBe(!sent.length)
    }
  )

  it('offers no tip for a writer with no verified payout address', async () => {
    const C = writer('Lin', 'k17a8bcd9efgh0jkmnpqrstvwxyz1234c', null)
    render(C)
    await flush()
    expect(tipButton()).toBeUndefined()
    expect(world.tips).toEqual([])
  })

  it('never sends a press held for one writer’s article for another’s', async () => {
    world.held = true
    render(A)
    await flush()
    // Pressed before the money layer loaded: the press is held.
    await act(async () => tipButton()!.click())
    // The page moves to another writer before the layer arrives.
    render(B)
    await flush()
    await act(async () => world.release())
    await flush()
    expect(world.tips).not.toContain(B.article.id)
    expect(world.tips).not.toContain(A.article.id)
  })

  it('never takes a set-up press for one writer’s article to another’s', async () => {
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    // This device is not set up; A's key check is still running.
    world.device = { [A.article.id]: 'checking', [B.article.id]: 'yes' }
    render(A)
    await flush()
    const setUp = [...host.querySelectorAll('button')].find((b) =>
      /^Set up to tip/.test(b.textContent ?? '')
    )
    expect(setUp, host.innerHTML).toBeDefined()
    // Pressed while the check runs: the press waits for its answer.
    await act(async () => setUp!.click())
    // The page moves to another writer, whose check has answered.
    render(B)
    await flush()
    await flush()
    expect(world.setUps).toEqual([])
    expect(assign).not.toHaveBeenCalled()
    assign.mockRestore()
  })

  it('signed out, opens sign-in with no intent', async () => {
    world.reading = { auth: 'signed-out', available: null, status: 'ready' }
    render(A)
    await flush()
    const link = host.querySelector('a.qt-read__signin') as HTMLAnchorElement
    expect(link, host.innerHTML).not.toBeNull()
    await act(async () => link.click())
    // Sign-in opens once its code has loaded.
    await vi.waitFor(() => expect(world.signIn).toEqual([undefined]))
    expect(world.tips).toEqual([])
  })
})
