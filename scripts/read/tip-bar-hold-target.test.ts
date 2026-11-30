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
const lockReports: boolean[] = []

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

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  targets.length = 0
  lockReports.length = 0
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

  it('while the tip is being checked: the target stays the line, the lines stay free', () => {
    render({
      live: lineState({
        phase: 'failed',
        code: 'UNCONFIRMED',
        amount: money(100),
      }),
    })
    expect(lockReports.at(-1)).toBe(false)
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

describe('an end that followed a wait stays until the reader acts', () => {
  const peek = () => host.querySelector('.qt-read__peek')
  const sentLine = () =>
    lineState({ phase: 'sent', requestId: 'r1', amount: money(100) })

  it('sending, then checking, then Sent: the line stays the target, and the receipt stays past 10 s', () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    render({
      live: lineState({
        phase: 'failed',
        code: 'UNCONFIRMED',
        amount: money(100),
      }),
    })
    expect(target()).toEqual(LINE)
    render({ live: sentLine() })
    // The island clears the chosen line on Sent.
    render({ chosen: null })
    expect(target()).toEqual(LINE)
    act(() => vi.advanceTimersByTime(10_000))
    render({ live: lineState({ phase: 'idle' }) })
    expect(peek()).not.toBeNull()
    expect(peek()!.textContent).toContain('Receipt')
  })

  it('a tip that sent for longer than 15 s: its receipt stays too', () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    act(() => vi.advanceTimersByTime(15_100))
    render({ live: sentLine() })
    render({ chosen: null })
    act(() => vi.advanceTimersByTime(20_000))
    render({ live: lineState({ phase: 'idle' }) })
    expect(peek()).not.toBeNull()
  })

  it('the tab hidden when it ends and shown later: the receipt is still there', () => {
    render({
      live: lineState({
        phase: 'failed',
        code: 'UNCONFIRMED',
        amount: money(100),
      }),
    })
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })
    document.dispatchEvent(new Event('visibilitychange'))
    render({ live: sentLine() })
    render({ chosen: null })
    act(() => vi.advanceTimersByTime(60_000))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
    document.dispatchEvent(new Event('visibilitychange'))
    render({ live: lineState({ phase: 'idle' }) })
    expect(peek()).not.toBeNull()
  })

  it('it goes when the reader chooses another line', () => {
    render({
      live: lineState({
        phase: 'failed',
        code: 'UNCONFIRMED',
        amount: money(100),
      }),
    })
    render({ live: sentLine() })
    render({ chosen: null })
    act(() => vi.advanceTimersByTime(2000))
    render({ live: lineState({ phase: 'idle' }) })
    expect(peek()).not.toBeNull()
    render({
      chosen: { ...LINE, startOffset: 40, endOffset: 50 } as ChosenLine,
    })
    render({ chosen: null })
    expect(peek()).toBeNull()
  })

  it('a quick Sent clears as today: the receipt goes after 6 s', () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    render({ live: sentLine() })
    render({ chosen: null })
    act(() => vi.advanceTimersByTime(3100))
    render({ live: lineState({ phase: 'idle' }) })
    expect(peek()).not.toBeNull()
    act(() => vi.advanceTimersByTime(6100))
    expect(peek()).toBeNull()
  })
})

describe("the money layer's check of a late answer", () => {
  it('locks the line like sending, keeps it the target, and a late Sent stays', () => {
    render({
      live: lineState({
        phase: 'checking',
        requestId: 'r1',
        amount: money(100),
      } as never),
    })
    expect(lockReports.at(-1)).toBe(true)
    render({ chosen: null })
    expect(target()).toEqual(LINE)
    render({
      live: lineState({ phase: 'sent', requestId: 'r1', amount: money(100) }),
    })
    act(() => vi.advanceTimersByTime(3100))
    render({ live: lineState({ phase: 'idle' }) })
    expect(host.querySelector('.qt-read__peek')).not.toBeNull()
  })

  it('a tap anywhere but on the receipt lets a staying peek go; a scroll does not', () => {
    render({
      live: lineState({
        phase: 'checking',
        requestId: 'r1',
        amount: money(100),
      } as never),
    })
    render({
      live: lineState({ phase: 'sent', requestId: 'r1', amount: money(100) }),
    })
    render({ chosen: null })
    act(() => vi.advanceTimersByTime(3100))
    render({ live: lineState({ phase: 'idle' }) })
    act(() => void window.dispatchEvent(new Event('scroll')))
    expect(host.querySelector('.qt-read__peek')).not.toBeNull()
    act(
      () =>
        void document.body.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true })
        )
    )
    expect(host.querySelector('.qt-read__peek')).toBeNull()
  })
})

describe('while a tip is not known, Balance is one tap away', () => {
  let opened: string[]
  beforeEach(async () => {
    opened = []
    const { sheetStack } = await import('@/shell/sheetStack')
    vi.spyOn(sheetStack, 'open').mockImplementation(((id: string) => {
      opened.push(id)
      return true
    }) as never)
  })
  afterEach(() => vi.restoreAllMocks())
  const inBalance = () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'In Balance'
    )

  it('sending: not at once, and after 4 s it is offered', () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    expect(inBalance()).toBeUndefined()
    act(() => vi.advanceTimersByTime(4100))
    expect(inBalance()).toBeDefined()
    act(() => inBalance()!.click())
    expect(opened).toEqual(['pocket'])
  })

  for (const [name, state] of [
    [
      "the money layer's check",
      { phase: 'checking', requestId: 'r1', amount: money(100) },
    ],
    [
      'a failure that proves nothing',
      { phase: 'failed', code: 'UNCONFIRMED', amount: money(100) },
    ],
  ] as const)
    it(`${name}: offered, and it opens Balance`, () => {
      render({ live: lineState(state as never) })
      expect(inBalance()).toBeDefined()
      // A tap target at least the size of the shared hit.
      expect(inBalance()!.className).toContain('qt-read__chip')
      act(() => inBalance()!.click())
      expect(opened).toEqual(['pocket'])
    })
})
