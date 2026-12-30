// @vitest-environment happy-dom
// A refusal no retry can change (`final`): one way on, Keep reading; then,
// for this page view, the bar says tips here are not working and its
// button, with its usual words, takes no press.
import { act, createElement, useState } from 'react'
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
// The receipt's code never comes here: the bar says it itself.
vi.mock('@/components/read/receiptLoader', () => ({
  loadReceipt: () => new Promise(() => {}),
}))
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

import {
  PAUSE_MET_MS,
  SENT_IN_PLACE_MS,
  TipBar,
} from '@/components/read/TipBar'
import { lineActsFirst, noKeep } from './lineActsFirst'
import { paymentsStore } from '@/lib/payments/store'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import {
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_BALANCE_WORDS,
  PRICE_PAUSE_FIGURE,
  PRICE_PAUSE_WORDS,
} from '@/lib/payments/pricePause'
import { tipStops } from '@/components/read/tipStops'
import { tipOutcome } from '@/components/read/tipOutcome'
import { sentWords } from '@/components/read/sentWords'
import { heldWays } from '@/components/read/heldWays'

/** A tap that a hold took and the next one are one gesture for this long:
 * the second is no tip either (the bar's double-press guard). */
const DOUBLE_TAP_MS = 400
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
const LINE: ChosenLine = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine

const lineTarget = (line: ChosenLine) =>
  ({ kind: 'passage', articleId: ARTICLE_ID, passage: line }) as never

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
  sent: (m, writer) =>
    sentWords({ ...m, display: formatMoney(m.cents, { short: true }) }, writer),
  pause: {
    before: PRICE_PAUSE_WORDS,
    atPress: PRICE_PAUSE_AT_PRESS,
    figure: PRICE_PAUSE_FIGURE,
  },
})

let root: Root
let host: HTMLElement
const targets: (ChosenLine | null)[] = []
const lockReports: boolean[] = []

type HarnessProps = {
  chosen: ChosenLine | null
  live: LiveTipValue | null
  article?: unknown
}
/** The bar wired as the island wires it: the chosen line, or the line the
 * bar holds while its tip is in flight. */
function Harness({ chosen, live: value, article = ARTICLE }: HarnessProps) {
  const [held, setHeld] = useState<ChosenLine | null>(null)
  const target = chosen ?? held
  targets.push(target)
  return createElement(TipBar, {
    article: article as never,
    firstPaint: FIRST as never,
    live: value,
    passage: target,
    keep: noKeep,
    onLockChange: (on: boolean) => void lockReports.push(on),
    onSent: () => {},
    onHoldLine: setHeld,
  })
}
let current: HarnessProps
function render(over: Partial<HarnessProps>) {
  current = { ...current, ...over }
  act(() => root.render(createElement(Harness, current)))
}
const lineState = (state: TipController['state']) =>
  live(controller({ target: lineTarget(LINE), state }))
const articleState = (state: TipController['state']) =>
  live(
    controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
      state,
    })
  )

const SHORT = 'Tips on this article are not working.'
const FINAL = {
  phase: 'failed',
  code: 'STOPPED_wrong_tab',
  amount: money(100),
  final: 'mismatch',
} as const
const ORDINARY = {
  phase: 'failed',
  code: 'TAB_CLOSING',
  amount: money(100),
} as const
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === name)
const tipButton = () =>
  host.querySelector('[data-when="held"] .qt-tip__button') as HTMLElement
const stoppedLine = () => host.querySelector('[data-row="stopped"]')

let reader = 0
beforeEach(() => {
  // Stops last for the page session: each case is a page session of its own.
  tipStops.follow(`reader-${++reader}`)
  paymentsStore.setSession(null)
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  targets.length = 0
  lockReports.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  current = { chosen: null, live: articleState({ phase: 'idle' }) }
  render({})
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

/** The bar after a final refusal and Keep reading: the engine back at idle. */
function keepReading(tip: TipController) {
  render({ live: live(tip) })
  act(() => vi.advanceTimersByTime(600))
  expect(tipButton().textContent).toContain('Keep reading')
  act(() => tipButton().click())
  expect(tip.reset).toHaveBeenCalledTimes(1)
  expect(tip.tip).not.toHaveBeenCalled()
}

describe('a refusal no retry can change', () => {
  it('offers Keep reading alone; after it, the short sentence and a button that takes no press', () => {
    const failed = controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
      state: FINAL,
    })
    render({ live: live(failed) })
    expect(button('Not now')).toBeUndefined()
    expect(host.textContent).not.toContain('Try again')
    keepReading(failed)
    const idle = controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
    })
    render({ live: live(idle) })
    expect(stoppedLine()?.textContent).toBe(SHORT)
    expect(tipButton().textContent).toContain('Tip Tomás')
    expect(tipButton().getAttribute('aria-disabled')).toBe('true')
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).not.toHaveBeenCalled()
  })

  it('stays for the page view: on another line too', () => {
    const failed = controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
      state: FINAL,
    })
    keepReading(failed)
    const idle = controller({ target: lineTarget(LINE) })
    render({ chosen: LINE, live: live(idle) })
    expect(stoppedLine()?.textContent).toBe(SHORT)
    expect(tipButton().textContent).toContain('Tip this line')
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).not.toHaveBeenCalled()
  })

  it('an ordinary refusal does not stop tipping: Try again sends the same tip', () => {
    const failed = controller({ target: lineTarget(LINE), state: ORDINARY })
    render({ chosen: LINE, live: live(failed) })
    act(() => vi.advanceTimersByTime(600))
    expect(button('Not now')).toBeUndefined()
    expect(tipButton().textContent).toContain('Try again')
    act(() => tipButton().click())
    expect(failed.tip).toHaveBeenCalledTimes(1)
    const idle = controller({ target: lineTarget(LINE) })
    render({ live: live(idle) })
    expect(stoppedLine()).toBeNull()
    expect(tipButton().getAttribute('aria-disabled')).toBeNull()
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).toHaveBeenCalledTimes(1)
  })

  it("is this article's: another article's bar tips", () => {
    const failed = controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
      state: FINAL,
    })
    keepReading(failed)
    const OTHER_ID = 'k27a8bcd9efgh0jkmnpqrstvwxyz12345'
    const idle = controller({
      target: { kind: 'article', articleId: OTHER_ID } as never,
    })
    render({
      article: { ...(ARTICLE as object), id: OTHER_ID, slug: 'other' },
      live: live(idle),
    })
    expect(stoppedLine()).toBeNull()
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).toHaveBeenCalledTimes(1)
  })
})

describe('the price pause', () => {
  const ARTICLE_TARGET = {
    kind: 'article',
    articleId: ARTICLE_ID,
  } as never
  const said = () => host.querySelector('.qt-read__said')!.textContent

  it('before a press: why, in the first row, said once; the button says the pause, names no amount and takes no press; at its end it comes back with nothing said', () => {
    const paused = controller({
      target: ARTICLE_TARGET,
      unavailable: 'price-paused' as never,
    })
    render({ live: live(paused) })
    // The bar's figure is at the remembered price: said as Balance says it.
    expect(stoppedLine()?.textContent).toBe(PRICE_PAUSE_BALANCE_WORDS)
    expect(said()).toBe(PRICE_PAUSE_WORDS)
    expect(tipButton().textContent?.trim()).toBe('Tipping is paused')
    expect(tipButton().getAttribute('aria-disabled')).toBe('true')
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(paused.tip).not.toHaveBeenCalled()
    // The pause ends: the button comes back, and nothing new is said.
    const back = controller({ target: ARTICLE_TARGET })
    render({ live: live(back) })
    expect(stoppedLine()).toBeNull()
    expect(said()).toBe('')
    expect(tipButton().getAttribute('aria-disabled')).toBeNull()
    // A press at that moment was meant for what stood there.
    act(() => tipButton().click())
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
    act(() => tipButton().click())
    expect(back.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
    act(() => tipButton().click())
    expect(back.tip).toHaveBeenCalledTimes(1)
  })

  it('met only at a press: the pause, not a refusal to try again, with no press to make; both end together', () => {
    const refused = controller({
      target: ARTICLE_TARGET,
      state: {
        phase: 'failed',
        code: 'STOPPED_price_out_of_bounds',
        amount: money(100),
      },
    })
    render({ live: live(refused) })
    expect(refused.reset).toHaveBeenCalledTimes(1)
    expect(host.textContent).not.toContain('Try again')
    expect(host.textContent).not.toContain('That tip did not go through')
    expect(stoppedLine()?.textContent).toBe(PRICE_PAUSE_AT_PRESS)
    expect(said()).toBe(PRICE_PAUSE_AT_PRESS)
    // The engine is back at idle; the price is within bounds again.
    const idle = controller({ target: ARTICLE_TARGET })
    render({ live: live(idle) })
    expect(stoppedLine()?.textContent).toBe(PRICE_PAUSE_AT_PRESS)
    expect(tipButton().textContent?.trim()).toBe('Tipping is paused')
    expect(tipButton().getAttribute('aria-disabled')).toBe('true')
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(PAUSE_MET_MS))
    expect(stoppedLine()).toBeNull()
    expect(said()).toBe('')
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
    act(() => tipButton().click())
    expect(idle.tip).toHaveBeenCalledTimes(1)
  })

  it('a pause met at a press goes when a pause that followed it ends', () => {
    const refused = controller({
      target: ARTICLE_TARGET,
      state: {
        phase: 'failed',
        code: 'STOPPED_price_out_of_bounds',
        amount: money(100),
      },
    })
    render({ live: live(refused) })
    render({
      live: live(
        controller({
          target: ARTICLE_TARGET,
          unavailable: 'price-paused' as never,
        })
      ),
    })
    expect(stoppedLine()?.textContent).toBe(
      `${PRICE_PAUSE_AT_PRESS} ${PRICE_PAUSE_FIGURE}`
    )
    render({ live: live(controller({ target: ARTICLE_TARGET })) })
    expect(stoppedLine()).toBeNull()
  })
})

describe('a tip button that turns on', () => {
  const target = { kind: 'article', articleId: ARTICLE_ID } as never
  for (const [why, off] of [
    ['tipping is not available', { unavailable: 'not-loaded' }],
    ['tipping is paused', { unavailable: 'settlement-off' }],
    ['today’s limit is met', { blocked: 'daily' }],
  ] as const)
    it(`by itself, after ${why}: a press within the hold sends nothing, one press after it sends one tip`, () => {
      const before = controller({ target, ...(off as object) })
      render({
        live: {
          ...live(before),
          words: { daily: 'You have reached today’s tipping limit' },
        },
      })
      expect(tipButton().getAttribute('aria-disabled')).toBe('true')
      act(() => vi.advanceTimersByTime(2000))
      const back = controller({ target })
      render({ live: live(back) })
      expect(tipButton().getAttribute('aria-disabled')).toBeNull()
      act(() => tipButton().click())
      act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
      act(() => tipButton().click())
      expect(back.tip).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
      act(() => tipButton().click())
      expect(back.tip).toHaveBeenCalledTimes(1)
    })

  // A tip for the same choice, made before: the button reads as that tip.
  const held = (tip: TipController, face: 'checking' | 'sent') => ({
    ...live(tip),
    heldChoice: { face, said: null },
  })
  for (const face of ['checking', 'sent'] as const)
    it(`by itself, after it read as an earlier tip (${face}): a press within the hold sends nothing, one press after it sends one tip`, () => {
      render({ live: held(controller({ target }), face) })
      expect(tipButton().getAttribute('aria-disabled')).toBe('true')
      act(() => vi.advanceTimersByTime(2000))
      const back = controller({ target })
      render({ live: live(back) })
      act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
      act(() => tipButton().click())
      expect(back.tip).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
      act(() => tipButton().click())
      expect(back.tip).toHaveBeenCalledTimes(1)
    })

  it('by itself, after its own tip was being checked: a press within the hold asks nothing', () => {
    const state = (code: string) => ({ ...ORDINARY, code })
    render({ live: live(controller({ target, state: state('UNKNOWN') })) })
    expect(tipButton().textContent).toContain('Checking this tip')
    const back = controller({ target, state: ORDINARY })
    render({ live: live(back) })
    act(() => tipButton().click())
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
    act(() => tipButton().click())
    expect(back.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
    act(() => tipButton().click())
    expect(back.tip).toHaveBeenCalledTimes(1)
  })

  // The engine's own phase, after a press here got no answer in time.
  for (const [end, state] of [
    ['it was refused', ORDINARY],
    [
      'it was found',
      {
        phase: 'found',
        receipt: { amount: money(100), writerName: 'Tomás', targetLabel: null },
      },
    ],
  ] as const)
    it(`by itself, after its own tip had no answer in time and ${end}: a press within the hold sends nothing, one press after it sends one tip`, () => {
      const late = { phase: 'checking', requestId: 'own', amount: money(100) }
      render({
        live: live(controller({ target, state: late as never })),
      })
      expect(tipButton().textContent).toContain('Checking this tip')
      act(() => vi.advanceTimersByTime(2000))
      const back = controller({ target, state: state as never })
      render({ live: live(back) })
      expect(tipButton().getAttribute('aria-disabled')).toBeNull()
      act(() => tipButton().click())
      act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
      act(() => tipButton().click())
      expect(back.tip).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
      act(() => tipButton().click())
      expect(back.tip).toHaveBeenCalledTimes(1)
    })

  it('by the reader’s own choice of another amount: the first press sends a tip', () => {
    const before = controller({ target })
    render({ live: held(before, 'checking') })
    const two = [
      ...host.querySelectorAll<HTMLInputElement>(
        '[data-when="held"] input[type="radio"]'
      ),
    ].find((radio) => radio.closest('label')?.textContent?.includes('$2'))!
    act(() => two.click())
    expect(before.setAmount).toHaveBeenCalledExactlyOnceWith(200)
    const other = controller({ target, amount: money(200) })
    render({ live: live(other) })
    act(() => tipButton().click())
    expect(other.tip).toHaveBeenCalledTimes(1)
  })

  // What is left to spend changed: the button states another amount.
  const holds = (tip: TipController) => {
    act(() => tipButton().click())
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
    act(() => tipButton().click())
    expect(tip.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
    act(() => tipButton().click())
    expect(tip.tip).toHaveBeenCalledTimes(1)
  }
  for (const [how, from, to] of [
    ['rises, when money lands', 10, 100],
    ['falls', 100, 10],
  ] as const)
    it(`with another amount, which ${how}: a press within the hold sends nothing, one press after it sends one tip`, () => {
      render({ live: live(controller({ target, amount: money(from) })) })
      act(() => vi.advanceTimersByTime(2000))
      const back = controller({ target, amount: money(to) })
      render({ live: live(back) })
      holds(back)
    })

  // A press sends the present amount there too.
  const FOUND = {
    phase: 'found',
    receipt: { amount: money(100), writerName: 'Tomás', targetLabel: null },
  }
  for (const [where, state] of [
    ['on Try again', ORDINARY],
    ['over a found receipt', FOUND],
  ] as const) {
    const show = (cents: number) => {
      const tip = controller({
        target,
        state: state as never,
        amount: money(cents),
      })
      render({ live: live(tip) })
      return tip
    }
    for (const [from, to] of [
      [10, 100],
      [100, 10],
    ] as const)
      it(`${where}, from ${from} to ${to} cents: the same`, () => {
        show(from)
        act(() => vi.advanceTimersByTime(2000))
        holds(show(to))
      })

    it(`${where}, with the same amount: the first press sends a tip`, () => {
      show(100)
      act(() => vi.advanceTimersByTime(2000))
      const same = show(100)
      act(() => tipButton().click())
      expect(same.tip).toHaveBeenCalledTimes(1)
    })
  }

  it('with a smaller amount, after the reader’s own tip left less to spend: the same', () => {
    render({ live: live(controller({ target })) })
    for (const phase of ['sending', 'sent'] as const) {
      const state = { phase, requestId: 'own', amount: money(100) }
      render({
        live: live(controller({ target, state, amount: money(10) })),
      })
      act(() => vi.advanceTimersByTime(2000))
    }
    const next = controller({ target, amount: money(10) })
    render({ live: live(next) })
    holds(next)
  })

  it('with an amount the reader picked before, back by itself: the same', () => {
    const before = controller({ target, amount: money(100) })
    render({ live: live(before) })
    const two = [
      ...host.querySelectorAll<HTMLInputElement>(
        '[data-when="held"] input[type="radio"]'
      ),
    ].find((radio) => radio.closest('label')?.textContent?.includes('$2'))!
    act(() => two.click())
    for (const cents of [200, 100])
      render({ live: live(controller({ target, amount: money(cents) })) })
    act(() => vi.advanceTimersByTime(2000))
    const again = controller({ target, amount: money(200) })
    render({ live: live(again) })
    holds(again)
  })

  /** A page just drawn: the button states the server's $1. */
  const firstPaint = () => {
    act(() => root.unmount())
    root = createRoot(host)
    render({ live: null })
    expect(tipButton().textContent).toContain('$1')
  }
  it('with the layer’s own amount, not the one of the first paint: the same', () => {
    firstPaint()
    const ready = controller({ target, amount: money(200) })
    render({ live: live(ready) })
    holds(ready)
  })

  /** A line chosen before the layer is here: the layer comes with the
   * article's controller, then the line's. */
  const lineFirst = (cents: number) => {
    firstPaint()
    render({ chosen: LINE })
    act(() => vi.advanceTimersByTime(2000))
    render({ live: live(controller({ target, amount: money(cents) })) })
    const line = controller({
      target: lineTarget(LINE),
      amount: money(cents),
    })
    render({ live: live(line) })
    return line
  }
  it('with the layer’s own amount, for a line chosen before the layer is here: the same', () => {
    holds(lineFirst(10))
  })

  it('with the amount of the first paint, for a line chosen before the layer is here: the first press sends a tip', () => {
    const line = lineFirst(100)
    act(() => tipButton().click())
    expect(line.tip).toHaveBeenCalledTimes(1)
  })

  it('with the amount of the first paint, when the layer is here: the first press sends a tip', () => {
    firstPaint()
    const ready = controller({ target })
    render({ live: live(ready) })
    act(() => tipButton().click())
    expect(ready.tip).toHaveBeenCalledTimes(1)
  })

  it('on another line, with another amount: the first press sends a tip', () => {
    const before = live(controller({ target }))
    render({ live: before })
    render({ chosen: LINE, live: before })
    const line = controller({
      target: lineTarget(LINE),
      amount: money(200),
    })
    render({ live: live(line) })
    act(() => tipButton().click())
    expect(line.tip).toHaveBeenCalledTimes(1)
  })

  it('by the reader’s own choice of a line, known a moment later: the first press sends a tip', () => {
    const before = held(controller({ target }), 'checking')
    render({ live: before })
    // The line is on the bar before the controller follows it.
    render({ chosen: LINE, live: before })
    const line = controller({ target: lineTarget(LINE) })
    render({ live: live(line) })
    act(() => tipButton().click())
    expect(line.tip).toHaveBeenCalledTimes(1)
  })

  // The button's own hold does not apply on the first draw. The page's age
  // does (tip-bar-with-page.test.ts); here the page has been up a while.
  it('on from the first draw, on a page that has been up: the first press sends a tip', () => {
    const ready = controller({ target })
    render({ live: live(ready) })
    act(() => tipButton().click())
    expect(ready.tip).toHaveBeenCalledTimes(1)
  })

  it('after the reader’s own tip: the next press sends the next tip', () => {
    render({ live: live(controller({ target })) })
    for (const phase of ['sending', 'sent'] as const) {
      const state = { phase, requestId: 'own', amount: money(100) }
      render({ live: live(controller({ target, state })) })
    }
    const next = controller({ target })
    render({ live: live(next) })
    // The button offers a tip again by itself: no press for a second.
    act(() => tipButton().click())
    expect(next.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
    act(() => tipButton().click())
    expect(next.tip).toHaveBeenCalledTimes(1)
  })
})

it('keeps an earlier failed line from retrying after Keep reading stops this article', () => {
  const failedLine = controller({ target: lineTarget(LINE), state: ORDINARY })
  render({ chosen: LINE, live: live(failedLine) })
  const failedArticle = controller({
    target: { kind: 'article', articleId: ARTICLE_ID } as never,
    state: FINAL,
  })
  render({ chosen: null, live: live(failedArticle) })
  keepReading(failedArticle)
  render({ chosen: LINE, live: live(failedLine) })
  act(() => vi.advanceTimersByTime(2000))
  act(() => tipButton().click())
  expect(failedLine.tip).not.toHaveBeenCalled()
})

it('updates the live region for a second pause after recovery on the same article', () => {
  const idle = controller({
    target: { kind: 'article', articleId: ARTICLE_ID } as never,
  })
  const paused = controller({ ...idle, unavailable: 'price-paused' as never })
  render({ live: live(paused) })
  const region = host.querySelector('.qt-read__said')!
  expect(region.textContent).toBe(PRICE_PAUSE_WORDS)
  render({ live: live(idle) })
  expect(stoppedLine()).toBeNull()
  const changes = new MutationObserver(() => {})
  changes.observe(region, {
    childList: true,
    characterData: true,
    subtree: true,
  })
  render({ live: live(paused) })
  expect(stoppedLine()?.textContent).toBe(PRICE_PAUSE_BALANCE_WORDS)
  expect(changes.takeRecords().length).toBeGreaterThan(0)
  changes.disconnect()
})

it('shows the found receipt but does not present a new tip as available on a stopped article', () => {
  const article = controller({
    target: { kind: 'article', articleId: ARTICLE_ID } as never,
    state: FINAL,
  })
  keepReading(article)
  const found = controller({
    target: lineTarget(LINE),
    state: {
      phase: 'found',
      receipt: {
        amount: money(200),
        writerName: 'Other Writer',
        targetLabel: null,
      },
    },
  })
  render({ chosen: LINE, live: live(found) })
  expect(host.textContent).toContain('Other Writer')
  act(() => vi.advanceTimersByTime(2000))
  act(() => tipButton().click())
  expect(found.tip).not.toHaveBeenCalled()
  expect(tipButton().getAttribute('aria-disabled')).toBe('true')
  expect(stoppedLine()?.textContent).toBe(SHORT)
})
it('announces consecutive stops found only on pressing the button', () => {
  const t = { kind: 'article', articleId: ARTICLE_ID } as never
  const refused = () =>
    controller({
      target: t,
      state: {
        phase: 'failed',
        code: 'STOPPED_price_out_of_bounds',
        amount: money(100),
      },
    })
  render({ live: live(refused()) })
  const region = host.querySelector('.qt-read__said')!
  expect(region.textContent).toBe(PRICE_PAUSE_AT_PRESS)
  const retry = controller({ target: t })
  render({ live: live(retry) })
  act(() => vi.advanceTimersByTime(PAUSE_MET_MS))
  act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
  act(() => tipButton().click())
  expect(retry.tip).toHaveBeenCalledTimes(1)
  expect(stoppedLine()).toBeNull()
  const changes = new MutationObserver(() => {})
  changes.observe(region, {
    childList: true,
    characterData: true,
    subtree: true,
  })
  render({ live: live(refused()) })
  expect(stoppedLine()?.textContent).toBe(PRICE_PAUSE_AT_PRESS)
  expect(changes.takeRecords().length).toBeGreaterThan(0)
  changes.disconnect()
})

describe('a final refusal stops tipping here from when it is shown', () => {
  const ARTICLE_TARGET = {
    kind: 'article',
    articleId: ARTICLE_ID,
  } as never
  const said = () => host.querySelector('.qt-read__said')!.textContent

  it('article first: a line chosen before Keep reading takes no press', () => {
    render({ live: articleState(FINAL) })
    act(() => vi.advanceTimersByTime(600))
    // Its own face still draws: Keep reading, no other way on.
    expect(tipButton().textContent).toContain('Keep reading')
    const line = controller({ target: lineTarget(LINE) })
    render({ chosen: LINE, live: live(line) })
    expect(stoppedLine()?.textContent).toBe(SHORT)
    expect(tipButton().textContent).toContain('Tip this line')
    expect(tipButton().getAttribute('aria-disabled')).toBe('true')
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(line.tip).not.toHaveBeenCalled()
  })

  it('line first: the article, after the line is let go, takes no press', () => {
    render({ chosen: LINE, live: lineState(FINAL) })
    act(() => vi.advanceTimersByTime(600))
    expect(tipButton().textContent).toContain('Keep reading')
    const article = controller({ target: ARTICLE_TARGET })
    render({ chosen: null, live: live(article) })
    expect(stoppedLine()?.textContent).toBe(SHORT)
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(article.tip).not.toHaveBeenCalled()
  })

  it('Keep reading still leaves the refusal', () => {
    const failed = controller({ target: ARTICLE_TARGET, state: FINAL })
    keepReading(failed)
  })

  it('holds for the page session: a bar mounted again stays stopped', () => {
    render({ live: articleState(FINAL) })
    act(() => root.unmount())
    root = createRoot(host)
    const idle = controller({ target: ARTICLE_TARGET })
    render({ live: live(idle) })
    expect(stoppedLine()?.textContent).toBe(SHORT)
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).not.toHaveBeenCalled()
  })

  it('goes at a sign-out: the same reader signed in again tips', () => {
    act(() => paymentsStore.setSession('u1|s1'))
    render({ live: articleState(FINAL) })
    const idle = controller({ target: ARTICLE_TARGET })
    render({ live: live(idle) })
    expect(stoppedLine()?.textContent).toBe(SHORT)
    // Signed out, then a new session of the same reader.
    act(() => paymentsStore.setSession(null))
    render({ live: live(idle) })
    expect(tipStops.has(ARTICLE_ID)).toBe(false)
    act(() => paymentsStore.setSession('u1|s3'))
    render({ live: live(idle) })
    expect(stoppedLine()).toBeNull()
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).toHaveBeenCalledTimes(1)
  })

  it('goes with another reader', () => {
    act(() => paymentsStore.setSession('u1|s1'))
    render({ live: articleState(FINAL) })
    const idle = controller({ target: ARTICLE_TARGET })
    render({ live: live(idle) })
    expect(stoppedLine()?.textContent).toBe(SHORT)
    act(() => paymentsStore.setSession('u2|s2'))
    render({ live: live(idle) })
    expect(stoppedLine()).toBeNull()
    act(() => vi.advanceTimersByTime(2000))
    act(() => tipButton().click())
    expect(idle.tip).toHaveBeenCalledTimes(1)
  })

  it('says the stop once, and the off row describes the button', () => {
    const failed = controller({ target: ARTICLE_TARGET, state: FINAL })
    keepReading(failed)
    render({ live: live(controller({ target: ARTICLE_TARGET })) })
    expect(said()).toBe(SHORT)
    const row = stoppedLine()!
    expect(row.id).not.toBe('')
    expect(tipButton().getAttribute('aria-describedby')).toBe(row.id)
  })

  it('keeps the no-price sentence while stopped, with no button', () => {
    keepReading(controller({ target: ARTICLE_TARGET, state: FINAL }))
    render({
      live: live(
        controller({ target: ARTICLE_TARGET, blocked: 'price' as never })
      ),
    })
    expect(host.textContent).toContain(
      'Dollar amounts are not available right now, so tipping is paused.'
    )
    expect(host.querySelector('[data-when="held"] .qt-tip__button')).toBeNull()
  })
})

describe('a pause that comes after this view sent a tip', () => {
  it('uses the before-press words, never "Nothing was sent", under the sent line', () => {
    const sent = controller({
      target: lineTarget(LINE),
      state: { phase: 'sent', requestId: 'r1', amount: money(100) } as never,
    })
    render({ chosen: LINE, live: live(sent) })
    act(() => vi.advanceTimersByTime(SENT_IN_PLACE_MS))
    act(() => vi.advanceTimersByTime(600))
    expect(host.querySelector('.qt-read__said')!.textContent).toContain(
      'Sent $1'
    )
    // The pause arrives while Sent shows, then the bar is back at idle.
    render({
      live: live({ ...sent, unavailable: 'price-paused' as never }),
    })
    expect(host.textContent).not.toContain('Nothing was sent')
    const after = controller({
      target: lineTarget(LINE),
      unavailable: 'price-paused' as never,
    })
    render({ live: live(after) })
    expect(stoppedLine()?.textContent).toBe(PRICE_PAUSE_BALANCE_WORDS)
    expect(host.textContent).not.toContain('Nothing was sent')
    expect(host.querySelector('.qt-read__said')!.textContent).not.toContain(
      'Nothing was sent'
    )
  })
})

describe('the pause before a press, with a tip of this reader in flight', () => {
  it('never says nothing was sent', () => {
    const checking = controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
      state: { phase: 'checking', amount: money(100) } as never,
    })
    render({ live: live(checking) })
    render({
      live: live({
        ...checking,
        unavailable: 'price-paused' as never,
      }),
    })
    expect(host.querySelector('.qt-read__said')!.textContent).toBe(
      PRICE_PAUSE_WORDS
    )
    expect(host.textContent).not.toContain('Nothing was sent')
  })
})
