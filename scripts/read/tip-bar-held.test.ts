// @vitest-environment happy-dom
// The tip bar's held states: signed out with a phase left over, the device
// mark, and a tip on its way through a throw and a reload of its code, wired
// as the reader island wires the bar.
import { act, createElement } from 'react'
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
import { useTip } from '@/hooks/payments/useTip'
import { paymentsStore } from '@/lib/payments/store'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { useHeldTip } from '@/components/read/useHeldTip'
import { targetKey } from '@/lib/payments/target'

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
    target: lineTarget(LINE),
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
})

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props
let locks: boolean[] = []

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
const held = () =>
  (host.querySelector('[data-when="held"]') as HTMLElement).textContent ?? ''

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  locks = []
  reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: null,
    passage: LINE,
    kept: false,
    keepPending: false,
    onKeepChange: () => {},
    onLockChange: (on) => void locks.push(on),
    onSent: () => {},
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('a signed-out reader is not held by a tip in flight', () => {
  it('signed out with a sending phase left over: lines are free', () => {
    reading.value = { auth: 'signed-out', available: null, status: 'ready' }
    render({
      live: live(
        controller({
          state: { phase: 'sending', requestId: 'r1', amount: money(100) },
          unavailable: 'signed-out',
          amount: null,
          signedOut: {
            signedOut: true,
            amount: money(100),
            amounts: [money(100)],
          } as never,
        })
      ),
    })
    expect(locks.at(-1)).toBe(false)
  })
})

describe('the device mark and the checking chip', () => {
  it('the device mark is set by an accepted tip only', () => {
    localStorage.removeItem('quilltip:tip-accepted-here')
    const seen: string[] = []
    const step = (state: TipController['state']) => {
      render({ live: live(controller({ state })) })
      seen.push(
        `${state.phase}:${localStorage.getItem('quilltip:tip-accepted-here')}`
      )
    }
    step({ phase: 'sending', requestId: 'r5', amount: money(100) })
    step({ phase: 'failed', code: 'UNCONFIRMED', amount: money(100) })
    step({ phase: 'failed', code: 'TAB_OVER_BALANCE', amount: money(100) })
    step({ phase: 'sent', requestId: 'r6', amount: money(100) })
    expect(seen).toEqual([
      'sending:null',
      'failed:null',
      'failed:null',
      'sent:1',
    ])
    localStorage.removeItem('quilltip:tip-accepted-here')
  })

  it('a signed-out visitor is not offered In Balance for an earlier reader’s tip', () => {
    reading.value = { auth: 'signed-out', available: null, status: 'ready' }
    render({
      live: live(
        controller({
          state: { phase: 'failed', code: 'UNCONFIRMED', amount: money(100) },
          unavailable: 'signed-out',
          amount: null,
          signedOut: {
            signedOut: true,
            amount: money(100),
            amounts: [money(100)],
          } as never,
        })
      ),
    })
    const chip = [...host.querySelectorAll('button')].some(
      (b) => b.textContent === 'In Balance'
    )
    expect(chip).toBe(false)
  })
})

// The bar wired as ReaderIsland wires it: the held phase from useHeldTip,
// and LiveTip's control id (`read:` and the target's key).

describe('a throw and a reload, wired as the island wires the bar', () => {
  let api: ReturnType<typeof useHeldTip>
  function Held() {
    api = useHeldTip(() => {})
    return null
  }
  const held2 = (state: TipController['state']) => {
    const r = createRoot(document.createElement('div'))
    act(() => r.render(createElement(Held)))
    act(() => api.onLive(live(controller({ state }))))
    act(() => api.threw())
    return r
  }
  for (const [name, state] of [
    ['sending', { phase: 'sending', requestId: 'r1', amount: money(100) }],
    ['checking', { phase: 'failed', code: 'UNCONFIRMED', amount: money(100) }],
  ] as const)
    it(`${name} after the throw and a reload of its code, the same target is never sent`, () => {
      const r = held2(state)
      render({ live: null, liveFailed: true, heldPhase: api.phase })
      const afterThrow = held()
      // Reload tip details: the code is drawn again; the control is ready and idle,
      // for the same line.
      const again = controller({ state: { phase: 'idle' } })
      act(() => api.onLive(live(again)))
      render({ live: live(again), liveFailed: false, heldPhase: api.phase })
      const afterReload = held()
      const buttons = [...host.querySelectorAll('[data-when="held"] button')]
      // No press is offered for it: nothing to click, and nothing sent.
      expect(buttons).toHaveLength(0)
      act(() => vi.advanceTimersByTime(5000))
      expect(afterThrow).toContain('Checking your tip')
      expect(afterReload).toContain('Checking your tip')
      expect(again.tip).not.toHaveBeenCalled()
      act(() => r.unmount())
    })

  it('LiveTip keeps one control id across two mounts', () => {
    const target = lineTarget(LINE)
    const meta = { articleTitle: 'T', writerName: 'W', href: null }
    const id = `read:${targetKey(target)}`
    function Probe() {
      useTip(target, meta, id)
      return null
    }
    const r = createRoot(document.createElement('div'))
    const seen: string[][] = []
    act(() => r.render(createElement(Probe, { key: 1 })))
    seen.push(Object.keys(paymentsStore.get().registrations))
    act(() => r.render(createElement(Probe, { key: 2 })))
    seen.push(Object.keys(paymentsStore.get().registrations))
    act(() => r.unmount())
    seen.push(Object.keys(paymentsStore.get().registrations))
    expect(seen).toEqual([[id], [id], []])
  })
})
