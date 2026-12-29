// @vitest-environment happy-dom
// A press the shell held before the page scripts (shell/earlyTip.ts), at
// the bar's hand-over: it is judged by the time it was made on the page's
// own clock, which the early script recorded, and by nothing else. The wall
// clock can be set back or forward between the press and the hand-over
// without making a press that came with the page a tip. The rule itself is
// stood in here (the page came up at 0 on its clock), so that each case
// states which time the bar asked it about; the rule has its own cases
// (page-shown.test.ts) and the bar under the real rule too
// (tip-bar-with-page.test.ts).
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/system/components/TipControl', async () => {
  const { createElement } = await import('react')
  return {
    TipControl: ({
      onTip,
      amount,
    }: {
      onTip: (amount: unknown) => void
      amount: unknown
    }) =>
      createElement(
        'button',
        { className: 'qt-tip__button', onClick: () => onTip(amount) },
        'Tip'
      ),
  }
})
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
const rule = vi.hoisted(() => ({ asked: [] as number[] }))
vi.mock('@/components/read/pageShown', () => ({
  WITH_PAGE_MS: 1500,
  showingArticle: () => {},
  cameWithPage: (made: number) => {
    rule.asked.push(made)
    return made < 1500
  },
}))

import { TipBar, type SentTip } from '@/components/read/TipBar'
import { noKeep } from './lineActsFirst'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { TipController } from '@/hooks/read/payments'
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

const NOT_SENT = 'Nothing was sent. Tap to tip again.'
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
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const said = () => host.querySelector('.qt-read__said')?.textContent ?? ''
const kept = () => host.querySelector('[data-taken]') !== null
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  // The wall clock and the page's clock, both moved by the test.
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
  })
  sent.length = 0
  reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  rule.asked.length = 0
  // The article's own page, opened a minute ago.
  window.history.replaceState(null, '', '/tomas/ledger')
  Object.defineProperty(performance, 'timeOrigin', {
    configurable: true,
    value: Date.now() - 60_000,
  })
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
  ;(globalThis as Record<string, unknown>).__qtEarlyTip = null
  vi.useRealTimers()
})

/** The record the early script leaves: a press `age` ms ago by the wall
 * clock, at `made` on the page's clock. */
const hold = (made: number | undefined, age = 500) => {
  ;(globalThis as Record<string, unknown>).__qtEarlyTip = {
    at: Date.now() - age,
    ...(made === undefined ? {} : { made }),
    cents: 100,
    path: window.location.pathname,
  }
}
/** The payment code is ready: the bar hands a kept press over. */
const handOver = () => {
  const ready = controller()
  render({ live: live(ready) })
  render({ live: live({ ...ready }) })
  return ready
}
/** The wall clock alone moves; the page's clock does not. */
const wallClock = (by: number) => vi.setSystemTime(Date.now() + by)

describe('a held press that came with the page (1.3 s on the page’s clock)', () => {
  for (const [by, label] of [
    [0, 'the wall clock as it was'],
    [-300, 'the wall clock set back by less than the press’s age'],
    [1000, 'the wall clock set forward'],
  ] as const)
    it(`${label}: not sent, and the bar says so`, () => {
      wait(1800)
      hold(1300)
      render({ live: null })
      expect(kept()).toBe(true)
      wallClock(by)
      const ready = handOver()
      expect(ready.tip).not.toHaveBeenCalled()
      expect(said()).toBe(NOT_SENT)
      // Judged by the time the script recorded, once.
      expect(rule.asked).toEqual([1300])
      wait(10_000)
      expect(ready.tip).not.toHaveBeenCalled()
      // The next press is the reader's own: a tip.
      press()
      expect(ready.tip).toHaveBeenCalledTimes(1)
    })
})

describe('a held press made after the limit (2 s on the page’s clock)', () => {
  for (const [by, label] of [
    [0, 'the wall clock as it was'],
    [-300, 'the wall clock set back by less than the press’s age'],
    [500, 'the wall clock set forward'],
  ] as const)
    it(`${label}: sent once`, () => {
      wait(2500)
      hold(2000)
      render({ live: null })
      wallClock(by)
      const ready = handOver()
      expect(ready.tip).toHaveBeenCalledTimes(1)
      expect(rule.asked).toEqual([2000])
      wait(10_000)
      expect(ready.tip).toHaveBeenCalledTimes(1)
    })

  it('at the limit itself: sent once', () => {
    wait(2000)
    hold(1500)
    render({ live: null })
    expect(handOver().tip).toHaveBeenCalledTimes(1)
  })
})

describe('a held press with no time the page’s clock could have given', () => {
  for (const [label, made] of [
    ['none in the record', undefined],
    ['one ahead of the clock', 60_000],
    ['one below zero', -1],
  ] as const)
    it(`${label}: nothing is sent or kept, the rule is not asked, and the bar says so`, () => {
      wait(2500)
      hold(made)
      render({ live: null })
      // Said at once, as for every press that was not sent; never silence.
      expect(said()).toBe(NOT_SENT)
      expect(kept()).toBe(false)
      const ready = handOver()
      wait(10_000)
      expect(ready.tip).not.toHaveBeenCalled()
      expect(rule.asked).toEqual([])
    })

  it('an event time of 0 is a time: the press came with the page, is not sent, and the bar says so', () => {
    wait(2500)
    hold(0)
    render({ live: null })
    const ready = handOver()
    expect(ready.tip).not.toHaveBeenCalled()
    expect(said()).toBe(NOT_SENT)
    expect(rule.asked).toEqual([0])
  })
})
