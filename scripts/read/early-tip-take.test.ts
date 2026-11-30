// @vitest-environment happy-dom
// A tip pressed before the page scripts ran, held by the shell (shell/earlyTip.ts), taken by the bar on mount: sent once, or the bar says nothing was sent.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/tomas/ledger' }))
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
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { TipController } from '@/hooks/read/payments'
import { paymentsStore } from '@/lib/payments/store'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'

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
    kept: false,
    keepPending: false,
    onKeepChange: () => {},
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
  over: Partial<{ at: number; cents: number; path: string }> = {}
) => {
  ;(globalThis as Record<string, unknown>).__qtEarlyTip = {
    at: Date.now(),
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

  it('is not sent when it was pressed on another page', () => {
    held({ path: '/someone/else' })
    render({ live: null })
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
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
