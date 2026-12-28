// @vitest-environment happy-dom
// Focus when the tip bar's button is replaced: a sheet opened from "Add
// money to tip $1" closes after the money is in, and the bar now shows the
// Tip button in its place. Focus goes to that button, not to the page
// content; and a replacement while the old button has focus keeps focus on
// the bar. Focus the reader moved elsewhere is never taken back.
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
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))

import { TipBar } from '@/components/read/TipBar'
import { lineActsFirst, noKeep } from './lineActsFirst'
import { Sheet } from '@/system/components/Sheet'
import { resetPresses } from '@/system/pressGuard'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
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
const LINE = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine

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
    target: { kind: 'passage', articleId: ARTICLE_ID, passage: LINE } as never,
    ...over,
  }
}
const live = (tip: TipController): LiveTipValue => ({
  tip,
  balance: { status: 'ready', limits: null } as never,
  short: (m) => ({ ...m, display: formatMoney(m.cents, { short: true }) }),
  outcome: null,
  keyHold: 'unknown',
  keyCause: null,
  ways: heldWays,
})
const SHORT = live(controller({ unavailable: 'no-balance' }))
const READY = live(controller())

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let bar: Root
let sheetRoot: Root
let main: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props

function renderBar(value: LiveTipValue) {
  props = { ...props, live: value }
  act(() => bar.render(createElement(TipBar, props)))
}
const sheet = (open: boolean) =>
  createElement(Sheet, { open, onClose: () => {}, title: 'Add money' })
const buttonNamed = (start: string) =>
  [...main.querySelectorAll('button')].find((b) =>
    b.textContent?.startsWith(start)
  ) as HTMLButtonElement
const tipButton = () =>
  main.querySelector<HTMLButtonElement>('button.qt-tip__button')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  // happy-dom lays nothing out: every element counts as shown.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    {},
  ] as unknown as DOMRectList)
  main = document.createElement('main')
  main.id = 'content'
  const sheetHost = document.createElement('div')
  document.body.append(main, sheetHost)
  bar = createRoot(main)
  sheetRoot = createRoot(sheetHost)
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: null,
    passage: LINE,
    keep: noKeep,
    onLockChange: () => {},
    onSent: () => {},
  }
})
afterEach(() => {
  act(() => sheetRoot.unmount())
  act(() => bar.unmount())
  act(() => vi.runAllTimers())
  vi.useRealTimers()
  document.body.replaceChildren()
  resetPresses()
  vi.restoreAllMocks()
})

describe('focus when the tip bar’s button is replaced', () => {
  it('a sheet opened from Add money returns focus to the Tip button that replaced it', () => {
    renderBar(SHORT)
    const opener = buttonNamed('Add money to tip')
    expect(opener).toBeTruthy()
    opener.focus()
    act(() => sheetRoot.render(sheet(true)))
    expect(document.activeElement).not.toBe(opener)
    // The money is in: the bar shows the Tip button, then the sheet closes.
    renderBar(READY)
    expect(opener.isConnected).toBe(false)
    act(() => sheetRoot.render(sheet(false)))
    act(() => vi.runAllTimers())
    expect(tipButton()).not.toBeNull()
    expect(document.activeElement).toBe(tipButton())
    expect(document.activeElement).not.toBe(main)
  })

  it('a replacement while the old button has focus keeps focus on the bar', async () => {
    renderBar(SHORT)
    buttonNamed('Add money to tip').focus()
    renderBar(READY)
    // The bar's watch runs after the change, as a microtask.
    await act(async () => {})
    expect(document.activeElement).toBe(tipButton())
  })

  it('never takes focus back once the reader pressed elsewhere', async () => {
    renderBar(SHORT)
    buttonNamed('Add money to tip').focus()
    const elsewhere = document.createElement('p')
    document.body.append(elsewhere)
    elsewhere.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    ;(document.activeElement as HTMLElement).blur()
    renderBar(READY)
    await act(async () => {})
    expect(document.activeElement).not.toBe(tipButton())
  })
})
