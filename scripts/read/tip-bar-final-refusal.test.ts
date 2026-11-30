// @vitest-environment happy-dom
// A refusal no retry can change (`final`): one way on, Keep reading; then,
// for this page view, the bar says tips here are not working and its
// button, with its usual words, takes no press.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

import { TipBar } from '@/components/read/TipBar'
import { paymentsStore } from '@/lib/payments/store'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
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
    kept: false,
    keepPending: false,
    onKeepChange: () => {},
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
const target = () => targets.at(-1)
const press = () =>
  act(() =>
    (
      host.querySelector('[data-when="held"] .qt-tip__button') as HTMLElement
    ).click()
  )
const lineState = (state: TipController['state']) =>
  live(controller({ target: lineTarget(LINE), state }))
const articleState = (state: TipController['state']) =>
  live(
    controller({
      target: { kind: 'article', articleId: ARTICLE_ID } as never,
      state,
    })
  )

const SHORT = 'Tips on this article are not working right now.'
const FINAL = {
  phase: 'failed',
  code: 'STOPPED_wrong_tab',
  amount: money(100),
  final: 'mismatch',
} as const
const ORDINARY = {
  phase: 'failed',
  code: 'TAB_DAILY_LIMIT',
  amount: money(100),
} as const
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === name)
const tipButton = () =>
  host.querySelector('[data-when="held"] .qt-tip__button') as HTMLElement
const stoppedLine = () => host.querySelector('[data-row="stopped"]')

beforeEach(() => {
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

  it('an ordinary refusal does not stop tipping: Not now, then the button tips', () => {
    const failed = controller({ target: lineTarget(LINE), state: ORDINARY })
    render({ chosen: LINE, live: live(failed) })
    act(() => vi.advanceTimersByTime(600))
    act(() => button('Not now')!.click())
    expect(failed.reset).toHaveBeenCalledTimes(1)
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
