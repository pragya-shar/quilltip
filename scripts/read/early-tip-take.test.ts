// @vitest-environment happy-dom
// A tip pressed before the page scripts ran, held by the shell (shell/earlyTip.ts), taken by the bar on mount: sent once, or the bar says nothing was sent.
import { act, createElement } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The page has been in front of the reader a while: no press here comes
// with it. That rule has its own cases (tip-bar-with-page.test.ts).
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: () => false,
  showingArticle: () => {},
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
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
const reading = vi.hoisted(() => ({
  value: { auth: 'signed-in', available: null, status: 'ready' } as {
    auth: string
    available: null
    status: string
  },
}))
vi.mock('@/shell/balance', () => ({ useBalanceReading: () => reading.value }))

import { TipBar, type SentTip } from '@/components/read/TipBar'
import { lineActsFirst, noKeep } from './lineActsFirst'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { TipController } from '@/hooks/read/payments'
import { paymentsStore } from '@/lib/payments/store'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { heldWays } from '@/components/read/heldWays'

// A chosen line's Keep and Share load after the page: here before any
// test draws a line.
lineActsFirst()

const ARTICLE_ID = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345' as never
const ARTICLE = {
  id: ARTICLE_ID,
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
} as never
const money = (cents: number) => ({
  cents,
  display: formatMoney(cents),
  short: formatMoney(cents, { short: true }),
})
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
function controller(over: Partial<TipController> = {}): TipController {
  return {
    state: { phase: 'idle' },
    amount: money(100),
    blocked: null,
    amounts: [100, 200, 300, 500].map(money),
    setAmount: vi.fn(),
    tip: vi.fn(async () => {}),
    reset: vi.fn(),
    ready: true,
    warming: false,
    queued: false,
    missed: false,
    unavailable: null,
    signedOut: null,
    ...over,
  }
}
const live = (tip: TipController): LiveTipValue => ({
  tip,
  balance: { status: 'ready', limits: null } as never,
  short: (m) => ({ ...m, display: formatMoney(m.cents, { short: true }) }),
  // As LiveTip works it out.
  outcome: tip.state.phase === 'failed' ? tipOutcome(tip.state.code) : null,
  keyHold: 'unknown',
  keyCause: null,
  ways: heldWays,
})

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props
const sent: SentTip[] = []

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
const text = () =>
  (host.querySelector('[data-when="held"]') as HTMLElement).textContent

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  sent.length = 0
  reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: null,
    passage: null,
    keep: noKeep,
    onLockChange: () => {},
    onSent: (tip) => void sent.push(tip),
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const KEY = '__convexAuthJWT_httpsxconvexcloud'
const token = (sub: string) =>
  `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
const held = (
  over: Partial<{ at: number; made: number; cents: number; path: string }> = {}
) => {
  ;(globalThis as Record<string, unknown>).__qtEarlyTip = {
    at: Date.now(),
    // On the page's clock: when the page began (the rule that reads it has
    // its own cases, tip-bar-held-press-clock.test.ts).
    made: 0,
    cents: 100,
    path: window.location.pathname,
    ...over,
  }
}

describe('a tip pressed before the page scripts ran', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
    localStorage.setItem(KEY, token('u1|s1'))
    act(() => paymentsStore.setSession(null))
    // The article's own page, opened a minute ago.
    window.history.replaceState(null, '', '/tomas/ledger')
    Object.defineProperty(performance, 'timeOrigin', {
      configurable: true,
      value: Date.now() - 60_000,
    })
  })
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).__qtEarlyTip = null
    localStorage.removeItem(KEY)
    act(() => paymentsStore.readSession())
    delete process.env.NEXT_PUBLIC_CONVEX_URL
  })

  it('is taken on mount, shown as taken, and sent once when the layer is ready', () => {
    held()
    render({ live: null })
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    expect(text()).not.toContain('Nothing sent')
    const tip = controller()
    render({ live: live(tip) })
    render({ live: live({ ...tip }) })
    expect(tip.tip).toHaveBeenCalledTimes(1)
    // Taken once: the shell's record is gone.
    expect((globalThis as Record<string, unknown>).__qtEarlyTip).toBeNull()
  })

  it('counts its limit from the real press: past it, nothing is sent and the bar says so', () => {
    held({ at: Date.now() - 3001 })
    render({ live: null })
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })

  it('with no time on the page’s own clock: nothing is sent, and the button says so, as for every press that was not sent', () => {
    held({ made: undefined })
    render({ live: null })
    expect(host.querySelector('[data-taken]')).toBeNull()
    expect(text()).toContain('Nothing sent. Tap to tip $1')
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent. Tap to tip $1')
  })

  it('older than 10 s: let go without a word; at 9 s it still says Nothing sent', () => {
    held({ at: Date.now() - 9_000 })
    render({ live: null })
    expect(text()).toContain('Nothing sent')
    act(() => root.unmount())
    root = createRoot(host)
    ;(globalThis as Record<string, unknown>).__qtEarlyTip = null
    held({ at: Date.now() - 11_000 })
    render({ live: null })
    expect(text()).not.toContain('Nothing sent')
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
  })

  it('is dropped with words when the layer is ready only after the limit', () => {
    held({ at: Date.now() - 2500 })
    render({ live: null })
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    act(() => vi.advanceTimersByTime(600))
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })

  it('is not sent when the amount differs at the hand-over', () => {
    held({ cents: 100 })
    render({ live: null })
    const tip = controller({ amount: money(200) })
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })

  for (const [name, over] of [
    ['pressed on another page', { path: '/someone/else' }],
    ['made in the future', { at: Date.now() + 5000 }],
    ['made before this document began', { at: Date.now() - 120_000 }],
  ] as const)
    it(`is let go without a word when it was ${name}`, () => {
      held(over)
      render({ live: null })
      expect(host.querySelector('[data-taken]')).toBeNull()
      const tip = controller()
      render({ live: live(tip) })
      expect(tip.tip).not.toHaveBeenCalled()
      expect(text()).not.toContain('Nothing sent')
      expect((globalThis as Record<string, unknown>).__qtEarlyTip).toBeNull()
    })

  it("is let go without a word when this page is not the bar's article", () => {
    window.history.replaceState(null, '', '/someone/else')
    held({ path: '/someone/else' })
    render({ live: null })
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).not.toContain('Nothing sent')
  })

  it("is let go without a word when its path is the article's but this page is not", () => {
    window.history.replaceState(null, '', '/someone/else')
    held({ path: '/tomas/ledger' })
    render({ live: null })
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).not.toContain('Nothing sent')
  })

  it("away from the article (the writer page's dock), the server render carries no amount", () => {
    expect(
      renderToString(createElement(TipBar, { ...props, away: true }))
    ).not.toContain('data-early-tip')
    expect(renderToString(createElement(TipBar, props))).toContain(
      'data-early-tip="100"'
    )
  })

  it('once mounted, the button never carries an amount again, even a new one', () => {
    render({ live: null })
    render({
      firstPaint: {
        ...FIRST,
        offer: {
          amount: { cents: 200, display: '$2.00' },
          short: { cents: 200, display: '$2' },
        },
      } as never,
    })
    expect(
      host.querySelector('.qt-tip__button')?.hasAttribute('data-early-tip')
    ).toBe(false)
  })

  for (const [name, over] of [
    ['the article cannot be tipped', { tippable: false }],
    ['the reader is signed out', null],
  ] as const)
    it(`is taken on mount also when ${name}, and never sent`, () => {
      if (over === null)
        reading.value = {
          auth: 'signed-out',
          available: null,
          status: 'signed-out',
        }
      held()
      render({
        live: null,
        ...(over
          ? { article: { ...(ARTICLE as object), ...over } as never }
          : {}),
      })
      // The shell's record is taken (its button is given back), whatever
      // the bar shows.
      expect((globalThis as Record<string, unknown>).__qtEarlyTip).toBeNull()
      const tip = controller(
        over === null ? { unavailable: 'signed-out' as never } : {}
      )
      render({ live: live(tip) })
      expect(tip.tip).not.toHaveBeenCalled()
    })

  it('the server and the hydration render carry the same amount: no mismatch', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const element = createElement(TipBar, props)
    const html = renderToString(element)
    expect(html).toContain('data-early-tip="100"')
    const box = document.createElement('div')
    box.innerHTML = html
    document.body.append(box)
    let hydrated!: Root
    act(() => {
      hydrated = hydrateRoot(box, element)
    })
    expect(errors).not.toHaveBeenCalled()
    // Mounted: the button no longer carries it.
    expect(
      box.querySelector('.qt-tip__button')?.hasAttribute('data-early-tip')
    ).toBe(false)
    act(() => hydrated.unmount())
    box.remove()
    errors.mockRestore()
  })

  it('the server render carries no amount for a signed-out reader, or for an amount that is not a positive whole number of cents', () => {
    reading.value = {
      auth: 'signed-out',
      available: null,
      status: 'signed-out',
    }
    expect(renderToString(createElement(TipBar, props))).not.toContain(
      'data-early-tip'
    )
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const odd = {
      ...FIRST,
      offer: {
        amount: { cents: 0, display: '$0.00' },
        short: { cents: 0, display: '$0' },
      },
    }
    expect(
      renderToString(
        createElement(TipBar, { ...props, firstPaint: odd as never })
      )
    ).not.toContain('data-early-tip')
  })

  it('is an article tip: a line chosen by the hand-over ends it in words', () => {
    held()
    render({ live: null })
    const tip = controller()
    render({
      live: live(tip),
      passage: {
        text: 'A line.',
        startOffset: 10,
        endOffset: 17,
        startContainerPath: 'text.10',
        endContainerPath: 'text.17',
        anchor: null,
      } as never,
    })
    expect(tip.tip).not.toHaveBeenCalled()
    // Never sent for the line: at its limit, the bar says nothing was sent.
    act(() => vi.advanceTimersByTime(3000))
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })

  it('the first paint states the amount for the shell, and stops once mounted', () => {
    // Rendered on the server, the button carries the amount; once the bar
    // has mounted it does not.
    render({ live: null })
    expect(
      host.querySelector('.qt-tip__button')?.hasAttribute('data-early-tip')
    ).toBe(false)
  })
})
