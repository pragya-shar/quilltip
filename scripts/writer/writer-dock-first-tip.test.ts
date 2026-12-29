// @vitest-environment happy-dom
/**
 * The writer page's dock in a build with the first-tip path on: signed
 * out, "Tip {first name} $1" opens the same first-tip sheet as the
 * article's bar, for the article the dock names, and not sign-in. The
 * first tip's code is loaded after the page, never with it.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveTipProps } from '@/components/read/LiveTip'
import { formatMoney } from '@/lib/payments/money'

const world = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
  return {
    signIn: [] as unknown[],
    pushed: [] as string[],
    opened: [] as {
      articleId: string
      path: string
      title?: string
      payTo?: string | null
    }[],
  }
})

vi.mock('next/navigation', () => ({
  usePathname: () => '/noor',
  useRouter: () => ({
    push: (href: string) => world.pushed.push(href),
    prefetch: () => {},
  }),
}))
vi.mock('next/dynamic', async () => {
  const { createElement } = await import('react')
  return {
    default: () =>
      function Dynamic() {
        return createElement('span', { 'data-dynamic': '' })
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
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-out',
    available: null,
    status: 'ready',
  }),
}))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => 'signed-out',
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
vi.mock('@/components/writer/useOwnPage', () => ({ useOwnPage: () => false }))
// The first tip's code, loaded by the press: the sheet's opener records
// the tip it opens for.
vi.mock('@/shell/firstTipBar', () => ({
  openFirstTip: (
    intent: { articleId: string; path: string },
    options: { articleTitle?: string; payTo?: string | null }
  ) => {
    world.opened.push({
      articleId: intent.articleId,
      path: intent.path,
      title: options.articleTitle,
      payTo: options.payTo,
    })
    return true
  },
}))
vi.mock('@/components/read/firstTipParts', () => ({
  openPress: (
    bar: typeof import('@/shell/firstTipBar'),
    intent: Parameters<typeof bar.openFirstTip>[0],
    _passage: unknown,
    article: { title: string; payTo: string | null }
  ) =>
    bar.openFirstTip(intent, {
      anchor: null,
      articleTitle: article.title,
      payTo: article.payTo,
    }),
  barParts: () => ({
    line: (shown: unknown) => shown,
    sending: () => null,
    opening: () => null,
    handoff: () => null,
  }),
  stopWait: () => {},
}))
vi.mock('@/components/read/liveTipLoader', async () => {
  const { useEffect } = await import('react')
  const money = (cents: number) => ({
    cents,
    display: formatMoney(cents),
    short: formatMoney(cents, { short: true }),
  })
  /** Signed out: the public offer, and nothing to send. */
  function LiveTip({ onLive }: LiveTipProps) {
    useEffect(() => {
      onLive({
        tip: {
          state: { phase: 'idle' },
          amount: money(100),
          blocked: null,
          amounts: [money(100)],
          setAmount: () => {},
          tip: async () => {},
          reset: () => {},
          ready: true,
          warming: false,
          queued: false,
          missed: false,
          unavailable: null,
          signedOut: { amount: money(100), amounts: [money(100)] },
          target: null,
        } as never,
        balance: { status: 'ready', limits: null } as never,
        short: (m) => ({
          ...m,
          display: formatMoney(m.cents, { short: true }),
        }),
        outcome: null,
        keyHold: 'yes',
        keyCause: null,
        ways: heldWays,
      })
      return () => onLive(null)
    }, [onLive])
    return null
  }
  return { loadLiveTip: async () => ({ LiveTip }) }
})

import { WriterDock } from '@/components/writer/WriterDock'
import { dockArticle, toWriterPage } from '@/components/writer/writerModel'
import { heldWays } from '../../components/read/heldWays'

const page = toWriterPage({
  userId: 'user-noor' as never,
  username: 'noor',
  name: 'Noor Writer',
  bio: null,
  avatar: null,
  payTo: 'GNOORPAYOUT',
})
const PROPS = {
  userId: page.userId,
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
  article: dockArticle(page, {
    id: 'k17a8bcd9efgh0jkmnpqrstvwxyz1234a' as never,
    slug: 'noor-piece',
    title: "Noor's piece",
    href: '/noor/noor-piece',
    first: null,
    minutes: '3 min',
    published: 'Nov 19',
    publishedIso: '2026-11-19T00:00:00.000Z',
    version: {},
  }),
}

let root: Root
let host: HTMLElement
const flush = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 0))
  })

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  world.signIn = []
  world.pushed = []
  world.opened = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the writer page's dock, signed out, with the first-tip path on", () => {
  it('the tip control is drawn once: the kit’s arrival never draws it again', async () => {
    act(() => root.render(createElement(WriterDock, PROPS)))
    // The first control drawn, whenever it is drawn.
    let first: Element | null = host.querySelector('a.qt-read__signin')
    await act(async () => {
      await import('@/components/writer/dockCode')
    })
    await flush()
    first ??= host.querySelector('a.qt-read__signin')
    expect(first, host.innerHTML).not.toBeNull()
    await flush()
    await flush()
    expect(host.querySelector('a.qt-read__signin')).toBe(first)
  })

  it('opens the first-tip sheet for the dock’s article, not sign-in', async () => {
    act(() => root.render(createElement(WriterDock, PROPS)))
    // The kit arrives after the page (the dock's own import of its code).
    await act(async () => {
      await import('@/components/writer/dockCode')
    })
    await flush()
    await flush()
    const link = host.querySelector('a.qt-read__signin') as HTMLAnchorElement
    expect(link, host.innerHTML).not.toBeNull()
    expect(link.textContent).toContain('Tip Noor')
    await act(async () => link.click())
    await vi.waitFor(() =>
      expect(world.opened.length + world.signIn.length).toBeGreaterThan(0)
    )
    await flush()
    expect(world.opened).toEqual([
      {
        articleId: PROPS.article.id,
        path: '/noor/noor-piece',
        title: "Noor's piece",
        // The payee the page shows goes with the press.
        payTo: 'GNOORPAYOUT',
      },
    ])
    expect(world.signIn).toEqual([])
    expect(world.pushed).toEqual([])
  })
})
