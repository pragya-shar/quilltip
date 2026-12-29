// @vitest-environment happy-dom
// The band under the pressed line: held while its tip is on its way,
// flooded once on Sent, released on every other end.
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
import { tipStops } from '@/components/read/tipStops'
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
let holds: {
  line: ChosenLine
  flood: ReturnType<typeof vi.fn>
  release: ReturnType<typeof vi.fn>
}[]
const holdBand = (line: ChosenLine) => {
  const hold = { line, flood: vi.fn(), release: vi.fn() }
  holds.push(hold)
  return { flood: hold.flood, release: hold.release }
}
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
  holds = []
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
    holdBand,
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  // Today's limit, met in one test, is not the next one's.
  tipStops.follow('another reader')
  tipStops.follow(null)
})

const sending = (requestId = 'r1') =>
  controller({
    target: lineTarget(LINE),
    state: { phase: 'sending', requestId, amount: money(100) },
  })
const pressLine = () => {
  const ready = controller({ target: lineTarget(LINE) })
  render({ live: live(ready), passage: LINE })
  press()
  expect(ready.tip).toHaveBeenCalledTimes(1)
}

describe('the band under the pressed line', () => {
  it('one hold for the whole wait, flooded once on Sent', () => {
    pressLine()
    render({ live: live(sending()) })
    // The bar draws again while it sends: still the one hold.
    render({ live: live(sending()) })
    expect(holds).toHaveLength(1)
    expect(holds[0]!.release).not.toHaveBeenCalled()
    expect(holds[0]!.line).toEqual(LINE)
    render({
      live: live(
        controller({
          target: lineTarget(LINE),
          state: { phase: 'sent', requestId: 'r1', amount: money(100) },
        })
      ),
    })
    expect(holds[0]!.flood).toHaveBeenCalledTimes(1)
    expect(holds[0]!.release).not.toHaveBeenCalled()
  })

  for (const [name, state] of [
    [
      'refused',
      { phase: 'failed', code: 'TAB_DAILY_LIMIT', amount: money(100) },
    ],
    ['idle again', { phase: 'idle' }],
  ] as const)
    it(`${name}: released, never flooded`, () => {
      pressLine()
      render({ live: live(sending()) })
      render({
        live: live(
          controller({ target: lineTarget(LINE), state: state as never })
        ),
      })
      act(() => vi.advanceTimersByTime(500))
      expect(holds).toHaveLength(1)
      expect(holds[0]!.release).toHaveBeenCalled()
      expect(holds[0]!.flood).not.toHaveBeenCalled()
    })

  it('not known yet: the ink stays, neither flooded nor lifted', () => {
    pressLine()
    render({ live: live(sending()) })
    render({
      live: live(
        controller({
          target: lineTarget(LINE),
          state: { phase: 'failed', code: 'UNCONFIRMED', amount: money(100) },
        })
      ),
    })
    act(() => vi.advanceTimersByTime(500))
    expect(holds).toHaveLength(1)
    expect(holds[0]!.release).not.toHaveBeenCalled()
    expect(holds[0]!.flood).not.toHaveBeenCalled()
  })

  it('the ink answers the finger, before the press is made; a press that sends takes it over', () => {
    const ready = controller({ target: lineTarget(LINE) })
    render({ live: live(ready), passage: LINE })
    const down = () =>
      act(
        () =>
          void button().dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, button: 0 })
          )
      )
    const up = () =>
      act(() => void window.dispatchEvent(new PointerEvent('pointerup')))
    down()
    expect(holds).toHaveLength(1)
    up()
    press()
    render({ live: live(sending()) })
    act(() => vi.advanceTimersByTime(1000))
    expect(holds).toHaveLength(1)
    expect(holds[0]!.release).not.toHaveBeenCalled()
  })

  it('a finger that slides off: the ink lifts and nothing is sent', () => {
    const ready = controller({ target: lineTarget(LINE) })
    render({ live: live(ready), passage: LINE })
    act(
      () =>
        void button().dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0 })
        )
    )
    act(() => void window.dispatchEvent(new PointerEvent('pointerup')))
    act(() => vi.advanceTimersByTime(1000))
    expect(holds[0]!.release).toHaveBeenCalledTimes(1)
    expect(ready.tip).not.toHaveBeenCalled()
  })

  it('signed out while it sends: released', () => {
    pressLine()
    render({ live: live(sending()) })
    reading.value = {
      auth: 'signed-out',
      available: null,
      status: 'signed-out',
    }
    render({
      live: live(
        controller({
          target: lineTarget(LINE),
          state: { phase: 'sending', requestId: 'r1', amount: money(100) },
          unavailable: 'signed-out',
        })
      ),
    })
    expect(holds[0]!.release).toHaveBeenCalled()
    expect(holds[0]!.flood).not.toHaveBeenCalled()
  })

  it('a press made before the bar could send, then dropped: released, and Nothing sent', () => {
    render({ live: null, passage: LINE })
    press()
    expect(holds).toHaveLength(1)
    act(() => vi.advanceTimersByTime(3100))
    expect(holds[0]!.release).toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })

  it('the bar leaves while it sends: released', () => {
    pressLine()
    render({ live: live(sending()) })
    act(() => root.unmount())
    expect(holds[0]!.release).toHaveBeenCalled()
    // The test's own unmount runs on a fresh root.
    root = createRoot(host)
  })
})
