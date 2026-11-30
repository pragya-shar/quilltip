// @vitest-environment happy-dom
// While a tip is in flight for a line, the bar keeps that line as its
// target even when the line stops being chosen (redrawn as tipped, or
// cleared): never the article's idle control mid-tip.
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

type HarnessProps = { chosen: ChosenLine | null; live: LiveTipValue | null }
/** The bar wired as the island wires it: the chosen line, or the line the
 * bar holds while its tip is in flight. */
function Harness({ chosen, live: value }: HarnessProps) {
  const [held, setHeld] = useState<ChosenLine | null>(null)
  const target = chosen ?? held
  targets.push(target)
  return createElement(TipBar, {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: value,
    passage: target,
    kept: false,
    keepPending: false,
    onKeepChange: () => {},
    onLockChange: () => {},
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

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  targets.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  current = { chosen: LINE, live: lineState({ phase: 'idle' }) }
  render({})
  press()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('the bar keeps the line its tip is in flight for', () => {
  it('the line stops being chosen while sending: the target stays the line', () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    // A tipped mark is drawn over it, and the line is no longer chosen.
    render({ chosen: null })
    expect(target()).toEqual(LINE)
  })

  it('while the tip is being checked: the target stays the line', () => {
    render({
      live: lineState({
        phase: 'failed',
        code: 'UNCONFIRMED',
        amount: money(100),
      }),
    })
    render({ chosen: null })
    expect(target()).toEqual(LINE)
  })

  it('after Sent, until the bar has shown it: the line; then the article', () => {
    render({
      live: lineState({ phase: 'sent', requestId: 'r1', amount: money(100) }),
    })
    render({ chosen: null })
    expect(target()).toEqual(LINE)
    // The Sent hold ends: the control is idle again, and the line goes.
    render({ live: lineState({ phase: 'idle' }) })
    expect(target()).toBeNull()
  })

  it('an end not known here lets the line go, with its words', () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    render({ chosen: null })
    render({
      live: lineState({ phase: 'unconfirmed', amount: money(100) } as never),
    })
    expect(target()).toBeNull()
  })

  it('a line the reader chooses is followed', () => {
    const other = { ...LINE, startOffset: 40, endOffset: 50 } as ChosenLine
    render({
      live: lineState({
        phase: 'failed',
        code: 'UNCONFIRMED',
        amount: money(100),
      }),
    })
    render({ chosen: other })
    expect(target()).toEqual(other)
  })
})
