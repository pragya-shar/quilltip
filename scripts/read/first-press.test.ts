// @vitest-environment happy-dom
// A tip pressed at the first frame, before the money layer is ready: sent once, or the bar says nothing was sent; never lost in silence.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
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
import { noKeep } from './lineActsFirst'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { TipController } from '@/hooks/read/payments'
import { paymentsStore } from '@/lib/payments/store'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { heldWays } from '@/components/read/heldWays'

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
const button = () =>
  host.querySelector<HTMLElement>(
    '[data-when="held"] .qt-tip__button'
  ) as HTMLElement
const press = () => act(() => button().click())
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

// A press at the first frame, before the money layer has loaded and before
// anything on the page has read the session token. The press must be sent
// once the layer is ready.
const KEY = '__convexAuthJWT_httpsxconvexcloud'
const token = (sub: string) =>
  `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`

describe('a tip pressed at the first frame', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
    localStorage.setItem(KEY, token('u1|s1'))
    // Nothing has read the token yet: the store's session is unknown.
    act(() => paymentsStore.setSession(null))
  })
  afterEach(() => {
    localStorage.removeItem(KEY)
    act(() => paymentsStore.readSession())
    delete process.env.NEXT_PUBLIC_CONVEX_URL
  })

  it('is not dropped by the press reading the token for the first time', () => {
    render({ live: null })
    press()
    expect(text()).not.toContain('Nothing sent')
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).toHaveBeenCalledTimes(1)
  })

  it('the store held another reader before the press: a change of reader after it still drops it', () => {
    // Another reader's pair was in the store; the press reads this tab's.
    localStorage.setItem(KEY, token('u2|s2'))
    act(() => paymentsStore.readSession())
    localStorage.setItem(KEY, token('u1|s1'))
    render({ live: null })
    press()
    expect(text()).not.toContain('Nothing sent')
    // Before the hand-over, the token names someone else again.
    localStorage.setItem(KEY, token('u2|s2'))
    act(() => paymentsStore.readSession())
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
  })

  it('a press that meets "this device is not set up" gets that button\'s one end', async () => {
    const { sheetStack } = await import('@/shell/sheetStack')
    const opened: string[] = []
    vi.spyOn(sheetStack, 'open').mockImplementation(((id: string) => {
      opened.push(id)
      return true
    }) as never)
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    act(() => paymentsStore.readSession())
    render({ live: null })
    press()
    // The key check still runs: the press waits for it (its own limit).
    render({
      live: {
        ...live(controller({ unavailable: 'device' })),
        keyHold: 'checking',
      },
    })
    expect(opened).toEqual([])
    // It answers "cannot": the choices, once.
    render({
      live: { ...live(controller({ unavailable: 'device' })), keyHold: 'no' },
    })
    act(() => vi.advanceTimersByTime(6000))
    expect(opened).toEqual(['read-no-key-tip'])
    expect(assign).not.toHaveBeenCalled()
    expect(text()).not.toContain('Nothing sent')
    vi.restoreAllMocks()
  })

  it('waits, and is sent, when the layer is ready before its answers are', () => {
    act(() => paymentsStore.readSession())
    render({ live: null })
    press()
    // Ready, but the balance is still being read: nothing to send yet.
    const loading = controller({ unavailable: 'no-balance' as never })
    render({ live: live(loading) })
    expect(loading.tip).not.toHaveBeenCalled()
    // A press must never vanish in silence: it waits or says so.
    const waiting = host.querySelector('[data-taken]') !== null
    const said = text().includes('Nothing sent')
    expect(waiting || said).toBe(true)
  })
})

describe('a tip pressed at the first frame, once the layer can send', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
    localStorage.setItem(KEY, token('u1|s1'))
    act(() => paymentsStore.readSession())
  })
  afterEach(() => {
    localStorage.removeItem(KEY)
    act(() => paymentsStore.readSession())
    delete process.env.NEXT_PUBLIC_CONVEX_URL
  })

  it('is sent once the answers settle', () => {
    render({ live: null })
    press()
    render({
      live: live(controller({ unavailable: 'device-checking' as never })),
    })
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).toHaveBeenCalledTimes(1)
  })

  it('says nothing was sent if it cannot be sent within the limit', () => {
    render({ live: null })
    press()
    render({
      live: live(controller({ unavailable: 'device-checking' as never })),
    })
    act(() => vi.advanceTimersByTime(3000))
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })
})
