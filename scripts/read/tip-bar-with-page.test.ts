// @vitest-environment happy-dom
// A press that comes with the page (components/read/pageShown.ts), in the
// bar: it sends nothing, it is not kept for later, and the bar says so
// once; a press after the limit is a tip with one press. The page's own
// clock, not a stand-in: here the page comes up when the bar mounts. The
// system's control is a plain button, so its latch cannot hide a press.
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

import { TipBar, type SentTip } from '@/components/read/TipBar'
import { noKeep } from './lineActsFirst'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { heldWays } from '@/components/read/heldWays'
import { WITH_PAGE_MS } from '@/components/read/pageShown'
import type { ChosenLine } from '@/components/read/LineEngine'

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

const LINE = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine
const NOT_SENT = 'Nothing was sent. Tap to tip again.'
/** A controller made for a line: the bar sends a line's tip only by one. */
const lineTarget = (line: ChosenLine) =>
  ({ kind: 'passage', articleId: ARTICLE_ID, passage: line }) as never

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
/** Every change the bar made to the page since the last call. */
let changes: MutationObserver
const changed = () => changes.takeRecords().length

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
  changes = new MutationObserver(() => {})
  changes.observe(host, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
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
  changes.disconnect()
  act(() => root.unmount())
  host.remove()
  ;(globalThis as Record<string, unknown>).__qtEarlyTip = null
  vi.useRealTimers()
})

for (const [target, passage] of [
  ['the article', null],
  ['a line', LINE],
] as const)
  describe(`a press that comes with the page, for ${target}`, () => {
    it('sends nothing, is not kept, and is said; one press after the limit is the tip', () => {
      const tip = controller(passage ? { target: lineTarget(passage) } : {})
      render({ live: live(tip), passage })
      wait(250)
      press()
      expect(tip.tip).not.toHaveBeenCalled()
      expect(kept()).toBe(false)
      expect(said()).toBe(NOT_SENT)
      // Not sent later either, however long the reader waits.
      wait(10_000)
      expect(tip.tip).not.toHaveBeenCalled()
      press()
      expect(tip.tip).toHaveBeenCalledTimes(1)
      expect(said()).not.toBe(NOT_SENT)
    })

    it('is a tip at the limit, with one press and no words', () => {
      const tip = controller(passage ? { target: lineTarget(passage) } : {})
      render({ live: live(tip), passage })
      wait(WITH_PAGE_MS)
      press()
      expect(tip.tip).toHaveBeenCalledTimes(1)
      expect(said()).not.toBe(NOT_SENT)
    })
  })

describe('more presses with the page', () => {
  it('three presses 120 and 250 ms apart send nothing; the bar says it once and does not change again', () => {
    const tip = controller()
    render({ live: live(tip) })
    wait(200)
    changed()
    press()
    expect(said()).toBe(NOT_SENT)
    expect(changed()).toBeGreaterThan(0)
    wait(120)
    press()
    wait(250)
    press()
    expect(tip.tip).not.toHaveBeenCalled()
    // Nothing was drawn again: no flicker, and nothing said a second time.
    expect(changed()).toBe(0)
    expect(said()).toBe(NOT_SENT)
    expect(kept()).toBe(false)
  })
})

describe('a press that was not sent, and the presses after it', () => {
  it('a second press inside the limit, a third after it: one tip, and the words are said once', () => {
    const tip = controller()
    render({ live: live(tip) })
    wait(200)
    press()
    expect(said()).toBe(NOT_SENT)
    changed()
    wait(600)
    press()
    // Still inside the limit: nothing sent, nothing drawn or said again.
    expect(tip.tip).not.toHaveBeenCalled()
    expect(changed()).toBe(0)
    expect(host.querySelectorAll('.qt-read__said')).toHaveLength(1)
    wait(900)
    press()
    expect(tip.tip).toHaveBeenCalledTimes(1)
    expect(said()).not.toBe(NOT_SENT)
    wait(5000)
    expect(tip.tip).toHaveBeenCalledTimes(1)
  })

  it('the reader picks another amount in between: the tip is the one the button says at the good press', () => {
    const one = controller()
    render({ live: live(one) })
    wait(250)
    press()
    expect(one.tip).not.toHaveBeenCalled()
    // The reader's own choice: $2.
    const two = controller({ amount: money(200) })
    render({ live: live(two) })
    wait(WITH_PAGE_MS)
    press()
    expect(two.tip).toHaveBeenCalledTimes(1)
    expect(one.tip).not.toHaveBeenCalled()
  })

  it('the reader picks a line in between: the tip is for that line, not for the article', () => {
    const forArticle = controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
    })
    render({ live: live(forArticle) })
    wait(250)
    press()
    expect(forArticle.tip).not.toHaveBeenCalled()
    const forLine = controller({ target: lineTarget(LINE) })
    render({ live: live(forLine), passage: LINE })
    wait(WITH_PAGE_MS)
    press()
    expect(forLine.tip).toHaveBeenCalledTimes(1)
    expect(forArticle.tip).not.toHaveBeenCalled()
  })
})

describe('a press taken before the payment code is ready', () => {
  const absent = () => controller({ unavailable: 'absent' as never })

  it('that came with the page is not sent when the code is ready, by the time it was made', () => {
    render({ live: live(absent()) })
    wait(250)
    press()
    // The code is ready two seconds on: the page is past its limit by
    // then, the press was not.
    wait(2000)
    const ready = controller()
    render({ live: live(ready) })
    render({ live: live({ ...ready }) })
    expect(ready.tip).not.toHaveBeenCalled()
    expect(said()).toBe(NOT_SENT)
    wait(5000)
    expect(ready.tip).not.toHaveBeenCalled()
    // The next press is the tip.
    press()
    expect(ready.tip).toHaveBeenCalledTimes(1)
  })

  it("on a line, while the controller is still the article's: not sent when the line's is ready", () => {
    const forArticle = controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
    })
    render({ live: live(forArticle), passage: LINE })
    wait(250)
    press()
    expect(forArticle.tip).not.toHaveBeenCalled()
    wait(400)
    const forLine = controller({ target: lineTarget(LINE) })
    render({ live: live(forLine), passage: LINE })
    render({ live: live({ ...forLine }), passage: LINE })
    expect(forLine.tip).not.toHaveBeenCalled()
    expect(forArticle.tip).not.toHaveBeenCalled()
    expect(said()).toBe(NOT_SENT)
  })

  it('that was made after the limit is kept and sent once, as before', () => {
    render({ live: live(absent()) })
    wait(WITH_PAGE_MS + 100)
    press()
    expect(kept()).toBe(true)
    wait(900)
    const ready = controller()
    render({ live: live(ready) })
    render({ live: live({ ...ready }) })
    expect(ready.tip).toHaveBeenCalledTimes(1)
  })

  it('held by the shell before the page scripts ran, with the page: not sent, and said', () => {
    window.history.replaceState(null, '', '/tomas/ledger')
    Object.defineProperty(performance, 'timeOrigin', {
      configurable: true,
      value: Date.now() - 60_000,
    })
    ;(globalThis as Record<string, unknown>).__qtEarlyTip = {
      at: Date.now() - 400,
      cents: 100,
      path: window.location.pathname,
    }
    render({ live: null })
    const ready = controller()
    render({ live: live(ready) })
    render({ live: live({ ...ready }) })
    expect(ready.tip).not.toHaveBeenCalled()
    expect(said()).toBe(NOT_SENT)
  })
})

// The wall clock is set back while a press waits (a time correction): the
// press must not seem later than it was.
describe('a wall clock set back between a press and its hand-over', () => {
  const absent = () => controller({ unavailable: 'absent' as never })
  const handOver = () => {
    const ready = controller()
    render({ live: live(ready) })
    render({ live: live({ ...ready }) })
    return ready
  }

  for (const [back, label] of [
    [2000, 'by more than the wait'],
    [300, 'by less than the wait'],
  ] as const)
    it(`${label}: a press that came with the page is not sent`, () => {
      render({ live: live(absent()) })
      // 1.2 s on the page: with it.
      wait(1200)
      press()
      wait(500)
      vi.setSystemTime(Date.now() - back)
      const ready = handOver()
      expect(ready.tip).not.toHaveBeenCalled()
      expect(said()).toBe(NOT_SENT)
      wait(5000)
      expect(ready.tip).not.toHaveBeenCalled()
    })

  it('a press made after the limit is still sent once', () => {
    render({ live: live(absent()) })
    wait(WITH_PAGE_MS + 100)
    press()
    wait(500)
    vi.setSystemTime(Date.now() - 300)
    const ready = handOver()
    expect(ready.tip).toHaveBeenCalledTimes(1)
  })

  it('a press the shell held, with a time ahead of the wall clock at the hand-over, is not sent', () => {
    window.history.replaceState(null, '', '/tomas/ledger')
    Object.defineProperty(performance, 'timeOrigin', {
      configurable: true,
      value: Date.now() - 60_000,
    })
    ;(globalThis as Record<string, unknown>).__qtEarlyTip = {
      at: Date.now() - 400,
      cents: 100,
      path: window.location.pathname,
    }
    render({ live: null })
    wait(200)
    vi.setSystemTime(Date.now() - 2000)
    const ready = handOver()
    expect(ready.tip).not.toHaveBeenCalled()
    wait(5000)
    expect(ready.tip).not.toHaveBeenCalled()
  })
})

// The wall clock is no part of the rule: a computer that slept, or whose
// time was set, has a wall clock far from the page's own.
describe('a wall clock an hour ahead of the page clock', () => {
  beforeEach(() => {
    vi.setSystemTime(Date.now() + 3_600_000)
  })

  it('a press at 5 s is a tip with one press; a press at 300 ms is not', () => {
    const tip = controller()
    render({ live: live(tip) })
    wait(300)
    press()
    expect(tip.tip).not.toHaveBeenCalled()
    wait(4700)
    press()
    expect(tip.tip).toHaveBeenCalledTimes(1)
  })

  it('a press at 5 s, before the payment code is ready, is taken and sent once; one at 300 ms is not', () => {
    const absent = controller({ unavailable: 'absent' as never })
    render({ live: live(absent) })
    wait(5000)
    press()
    expect(kept()).toBe(true)
    expect(said()).not.toBe(NOT_SENT)
    wait(500)
    const ready = controller()
    render({ live: live(ready) })
    render({ live: live({ ...ready }) })
    expect(ready.tip).toHaveBeenCalledTimes(1)

    // Another article in its place: the page comes up again.
    act(() => root.unmount())
    root = createRoot(host)
    const again = controller({ unavailable: 'absent' as never })
    render({ live: live(again) })
    wait(300)
    press()
    wait(500)
    const then = controller()
    render({ live: live(then) })
    render({ live: live({ ...then }) })
    expect(then.tip).not.toHaveBeenCalled()
    expect(said()).toBe(NOT_SENT)
  })
})
