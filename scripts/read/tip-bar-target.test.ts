// @vitest-environment happy-dom
// A press is sent only through the controller made for what the bar shows.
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
import { lineActsFirst, noKeep } from './lineActsFirst'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { targetKey } from '@/lib/payments/target'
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

const at = (startOffset: number, endOffset: number): ChosenLine =>
  ({ ...LINE, startOffset, endOffset }) as ChosenLine
const A = at(10, 17)
const B = at(20, 30)
const forArticle = { kind: 'article', articleId: ARTICLE_ID } as never

describe("a press and the controller's target", () => {
  it("a line, then the article: held until the article's controller", () => {
    const old = controller({ target: lineTarget(A) })
    render({ live: live(old), passage: null })
    press()
    expect(old.tip).not.toHaveBeenCalled()
    const article = controller({ target: forArticle })
    render({ live: live(article), passage: null })
    expect(article.tip).toHaveBeenCalledTimes(1)
    expect(old.tip).not.toHaveBeenCalled()
  })

  it('a fast second choice: held through the article and the old line, sent for the new one', () => {
    const forA = controller({ target: lineTarget(A) })
    render({ live: live(forA), passage: B })
    press()
    const article = controller({ target: forArticle })
    render({ live: live(article), passage: B })
    const forB = controller({ target: lineTarget(B) })
    render({ live: live(forB), passage: B })
    render({
      live: live(
        controller({
          target: lineTarget(B),
          state: { phase: 'sent', requestId: 'rB', amount: money(100) },
        })
      ),
      passage: B,
    })
    expect(forA.tip).not.toHaveBeenCalled()
    expect(article.tip).not.toHaveBeenCalled()
    expect(forB.tip).toHaveBeenCalledTimes(1)
    expect(sent[0]?.passage?.startOffset).toBe(20)
  })

  it('more presses during the hold send one tip', () => {
    const old = controller({ target: forArticle })
    render({ live: live(old), passage: A })
    press()
    act(() => vi.advanceTimersByTime(450))
    press()
    act(() => vi.advanceTimersByTime(450))
    press()
    const now = controller({ target: lineTarget(A) })
    render({ live: live(now), passage: A })
    render({ live: live({ ...now }), passage: A })
    expect(now.tip).toHaveBeenCalledTimes(1)
    expect(old.tip).not.toHaveBeenCalled()
  })

  it('a hold that never matches is dropped after 3 s and never sent later', () => {
    const old = controller({ target: forArticle })
    render({ live: live(old), passage: A })
    press()
    act(() => vi.advanceTimersByTime(3100))
    const late = controller({ target: lineTarget(A) })
    render({ live: live(late), passage: A })
    expect(late.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })

  it('does not pay for old words when an edit leaves both offsets alone', () => {
    const edited = { ...LINE, text: 'A wish.' }
    const old = controller({ target: lineTarget(LINE) })
    const now = controller({ target: lineTarget(edited) })
    render({ live: live(old), passage: edited })
    press()
    expect(old.tip).not.toHaveBeenCalled()
    render({ live: live(now), passage: edited })
    expect(old.tip).not.toHaveBeenCalled()
    expect(now.tip).toHaveBeenCalledTimes(1)
    expect(targetKey(lineTarget(LINE))).not.toBe(targetKey(lineTarget(edited)))
  })

  it('a controller that names no target never sends for a line', () => {
    const noTarget = controller()
    render({ live: live(noTarget), passage: A })
    press()
    expect(noTarget.tip).not.toHaveBeenCalled()
  })

  it('a controller that names no target may send for the article', () => {
    const noTarget = controller()
    render({ live: live(noTarget), passage: null })
    press()
    expect(noTarget.tip).toHaveBeenCalledTimes(1)
  })
})

describe('the target key', () => {
  it('differs for a line widened to more sentences from the same start', () => {
    expect(targetKey(lineTarget(at(10, 17)))).not.toBe(
      targetKey(lineTarget(at(10, 40)))
    )
    expect(targetKey(lineTarget(A))).not.toBe(targetKey(forArticle))
  })
})

describe('a tip that could not be confirmed here', () => {
  it('offers Balance alone: no second tip beside one that may have gone', () => {
    const c = controller({
      target: forArticle,
      state: { phase: 'unconfirmed', amount: money(100) },
    })
    render({ live: live(c), passage: null })
    // The hold after the state came.
    act(() => vi.advanceTimersByTime(600))
    const buttons = [
      ...host.querySelectorAll<HTMLElement>('[data-when="held"] button'),
    ]
    expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Open Balance'])
    act(() => buttons[0]!.click())
    expect(c.tip).not.toHaveBeenCalled()
  })
})
