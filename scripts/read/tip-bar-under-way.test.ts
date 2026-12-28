// @vitest-environment happy-dom
// A tip on its way keeps its own words to its end. What stops the next tip
// can be read meanwhile: tipping is paused for everybody, the balance has
// nothing left for another tip (the server may list this tip before it
// answers), a limit is reached, or this phone's key is gone. The bar says
// that after the tip, never in its place.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
// The receipt's code never comes here.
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
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))

import { TipBar } from '@/components/read/TipBar'
import { heldWays } from '@/components/read/heldWays'
import type { LiveTipValue } from '@/components/read/LiveTip'
import { sentWords } from '@/components/read/sentWords'
import { tipOutcome } from '@/components/read/tipOutcome'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { lineActsFirst, noKeep } from './lineActsFirst'

lineActsFirst()

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
} as never
const money = (cents: number) => ({ cents, display: formatMoney(cents) })
const short = (m: { cents: number; display: string }) => ({
  ...m,
  display: formatMoney(m.cents, { short: true }),
})
const amount = money(100)
const FIRST = {
  control: true,
  known: true,
  offer: { amount, short: { cents: 100, display: '$1' } },
}

function controller(over: Partial<TipController> = {}): TipController {
  return {
    state: { phase: 'idle' },
    amount,
    blocked: null,
    amounts: [100, 200, 500].map(money),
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
function live(tip: TipController): LiveTipValue {
  return {
    tip,
    balance: { status: 'ready', limits: null } as never,
    short,
    outcome: tip.state.phase === 'failed' ? tipOutcome(tip.state.code) : null,
    refusal: null,
    keyHold: 'unknown',
    keyCause: null,
    ways: heldWays,
    words: {
      closing: 'Your balance is closing',
      'settlement-off': 'Tipping is paused',
      cap: 'Above your limit for one tip',
      daily: 'You have reached today’s tipping limit',
    },
    sent: (m, writer) => sentWords(short(m), writer),
  }
}

let root: Root
let host: HTMLElement
const render = (tip: TipController) =>
  act(() =>
    root.render(
      createElement(TipBar, {
        article: ARTICLE,
        firstPaint: FIRST as never,
        keep: noKeep,
        onLockChange: () => {},
        onSent: () => {},
        live: live(tip),
        passage: null,
      })
    )
  )
const slot = () => host.querySelector('[data-when="held"]')!
const button = () =>
  slot().querySelector<HTMLButtonElement>('button.qt-tip__button')

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  render(controller())
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const TIPS = [
  ['on its way', { phase: 'sending', requestId: 'r1', amount }, 'Sending'],
  [
    'being checked',
    { phase: 'checking', requestId: 'r1', amount },
    'Checking this tip',
  ],
  [
    'with no known outcome',
    { phase: 'failed', code: 'FIXTURE', amount },
    'Checking this tip',
  ],
  [
    'that could not be confirmed',
    { phase: 'unconfirmed', requestId: 'r1', amount },
    'Open Balance',
  ],
  ['just accepted', { phase: 'sent', requestId: 'r1', amount }, 'Sent'],
] as const
const NEXT_IS_OFF: [string, Partial<TipController>, string][] = [
  ['tipping is paused', { unavailable: 'settlement-off' }, 'Tipping is paused'],
  [
    'the balance is closing',
    { unavailable: 'closing' },
    'Your balance is closing',
  ],
  [
    'nothing is left for another tip',
    { blocked: 'balance', amount: null, amounts: [] },
    'Add money',
  ],
  ['there is no balance', { unavailable: 'no-balance' }, 'Add money'],
  ['this phone has no key', { unavailable: 'device' }, 'Set up'],
  [
    'today’s limit is reached',
    { blocked: 'daily', amount: null },
    'You have reached today’s tipping limit',
  ],
  [
    'no price is known',
    { blocked: 'price', amount: null, amounts: [] },
    'Dollar amounts are not available right now',
  ],
]

describe.each(TIPS)('a tip %s', (_, state, words) => {
  it.each(NEXT_IS_OFF)(
    'keeps its words when %s; the bar says that after it',
    (_reason, off, after) => {
      render(controller({ state }))
      const before = button()?.textContent
      expect(before).toContain(words)
      const same = button()

      render(controller({ state, ...off }))
      expect(button()?.textContent).toBe(before)
      // The same button, so focus stays on it.
      expect(button()).toBe(same)
      expect(slot().textContent).not.toContain(after)

      render(controller(off))
      expect(slot().textContent).toContain(after)
      expect(slot().textContent).not.toContain(words)
    }
  )
})

// A tip on its way counts as spent, so the amounts for the next tip change at
// once. The bar shows them after the tip: until then nothing in it moves.
const picks = () =>
  [...slot().querySelectorAll('.qt-tip__picks label')].map((each) =>
    each.textContent?.trim()
  )
const room = () =>
  slot().querySelector('.qt-tip')!.hasAttribute('data-picks-room')
it.each([
  ['nothing', { blocked: 'balance', amount: null, amounts: [] }],
  ['less', { amounts: [25, 50, 100].map(money) }],
] as [string, Partial<TipController>][])(
  'a tip that leaves %s to tip keeps the amounts of its press, and their room while it is checked',
  (_left, off) => {
    const atPress = picks()
    expect(atPress).toHaveLength(3)
    render(controller({ state: TIPS[0][1] }))
    expect(picks()).toEqual(atPress)
    render(controller({ state: TIPS[0][1], ...off }))
    expect(picks()).toEqual(atPress)
    render(controller({ state: TIPS[1][1], ...off }))
    expect(room()).toBe(true)
    render(controller({ state: TIPS[4][1], ...off }))
    expect(picks()).toEqual(atPress)
    // After it, the amounts of now.
    render(controller(off))
    expect(picks()).not.toEqual(atPress)
  }
)

it('a tip that was refused is over: what stops the next one is said', () => {
  const state = { phase: 'failed', code: 'TAB_NOT_READY', amount } as const
  render(controller({ state }))
  expect(button()?.textContent).toContain('Try again')
  render(controller({ state, unavailable: 'settlement-off' }))
  expect(button()?.textContent).toContain('Tipping is paused')
  expect(button()?.getAttribute('aria-disabled')).toBe('true')
})
