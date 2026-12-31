// @vitest-environment happy-dom
// Focus when the tip bar's button is replaced: a sheet opened from "Add
// money to tip $1" closes after the money is in, and the bar now shows the
// Tip button in its place. Focus goes to that button, not to the page
// content; and a replacement while the old button has focus keeps focus on
// the bar. Focus the reader moved elsewhere is never taken back. The watch
// that does so loads with the money code (`useSlotWatch`); while that code is
// not here, or did not load, the bar does it.
import { act, createElement, Fragment } from 'react'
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
import { useSlotWatch } from '@/components/read/slotWatch'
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

/** What `LiveTip` does for the slot, for as long as it is on the page. */
function MoneyCode() {
  useSlotWatch()
  return null
}
/** The bar as the island draws it: with the money code here (`code`), or
 * from the server's first paint. */
function draw(next: Partial<Props>, code = !!next.live) {
  props = { ...props, ...next }
  act(() =>
    bar.render(
      createElement(
        Fragment,
        null,
        code ? createElement(MoneyCode, { key: 'code' }) : null,
        createElement(TipBar, { key: 'bar', ...props })
      )
    )
  )
}
const renderBar = (value: LiveTipValue) => draw({ live: value })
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
  // happy-dom lays nothing out: every element counts as shown but the bar's
  // other copy (shell/shell.css), which takes no focus, as in a browser.
  const hidden = (el: HTMLElement) => !!el.closest('[data-when="signed-out"]')
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(
    function (this: HTMLElement) {
      return (hidden(this) ? [] : [{}]) as unknown as DOMRectList
    }
  )
  const focus = HTMLElement.prototype.focus
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions
  ) {
    if (!hidden(this)) focus.call(this, options)
  })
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

  it('of two controls in the place, focus goes to the main one', async () => {
    renderBar(READY)
    tipButton()!.focus()
    const two = () =>
      createElement(
        Fragment,
        null,
        createElement('button', null, 'Another way'),
        createElement('button', { 'data-focus-main': '' }, 'The main one')
      )
    renderBar({ ...SHORT, ways: { ...heldWays, funds: two } as never })
    await act(async () => {})
    expect(document.activeElement).toBe(buttonNamed('The main one'))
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

describe('focus on the tip bar while the money code is not here', () => {
  const tryAgain = () => buttonNamed('Try again')
  const failed = { live: null, liveFailed: true, onRetryLive: () => {} }
  /** The links and buttons the slot shows. */
  const shown = () =>
    [...main.querySelectorAll('[data-when="held"] :is(a, button)')].map(
      (el) => el.textContent
    )

  it('the money code comes and replaces the button: focus is on the new one', async () => {
    draw({})
    const first = tipButton()!
    first.focus()
    // The code is here first, then its report.
    draw({}, true)
    draw({ live: SHORT })
    await act(async () => {})
    expect(first.isConnected).toBe(false)
    expect(document.activeElement).toBe(buttonNamed('Add money to tip'))
  })

  it('it did not load, tried again, failed again: focus stays on the one control', () => {
    draw({})
    tipButton()!.focus()
    draw(failed)
    expect(shown()).toEqual(['Try again'])
    expect(document.activeElement).toBe(tryAgain())
    draw({ liveFailed: false })
    expect(shown()).toHaveLength(1)
    expect(document.activeElement).toBe(tipButton())
    draw(failed)
    expect(document.activeElement).toBe(tryAgain())
  })

  it('focus on an amount goes on too, and never comes back to an amount', () => {
    const picks = [100, 200, 500].map((cents) => ({
      cents,
      display: `$${cents / 100}`,
    }))
    draw({ firstPaint: { ...FIRST, picks } as never })
    const pick = main.querySelector<HTMLInputElement>(
      '[data-when="held"] input'
    )!
    expect(pick).not.toBeNull()
    pick.focus()
    draw(failed)
    expect(document.activeElement).toBe(tryAgain())
    draw({ liveFailed: false })
    expect(main.querySelector('[data-when="held"] input')).not.toBeNull()
    expect(document.activeElement).toBe(tipButton())
  })

  it('a draw that replaces nothing leaves focus on the amount', () => {
    const picks = [100, 200].map((cents) => ({
      cents,
      display: `$${cents / 100}`,
    }))
    draw({ firstPaint: { ...FIRST, picks } as never })
    const pick = main.querySelector<HTMLInputElement>(
      '[data-when="held"] input'
    )!
    pick.focus()
    draw({ passage: null })
    draw({ passage: LINE })
    expect(pick.isConnected).toBe(true)
    expect(document.activeElement).toBe(pick)
  })

  it('it threw with its button in use: focus goes to the line that took its place', () => {
    draw({ live: SHORT })
    buttonNamed('Add money to tip').focus()
    draw(failed)
    expect(document.activeElement).toBe(tryAgain())
  })

  it('it threw with a tip on its way: focus goes to the reload of its code', () => {
    draw({ live: READY })
    tipButton()!.focus()
    draw({
      ...failed,
      heldPhase: {
        phase: 'sending',
        amount: { cents: 100, display: '$1' },
      } as never,
    })
    expect(document.activeElement).toBe(buttonNamed('Reload tip details'))
  })

  it('a control that nothing replaces is not looked for later', () => {
    draw({})
    tipButton()!.focus()
    draw({ closed: true })
    expect(shown()).toEqual([])
    expect(document.activeElement).toBe(document.body)
    draw({ closed: false })
    expect(document.activeElement).toBe(document.body)
  })

  it.each(['a key', 'a press'] as const)(
    'never takes focus back once the reader moved it by %s',
    async (by) => {
      const elsewhere = document.createElement('button')
      document.body.append(elsewhere)
      draw({})
      tipButton()!.focus()
      if (by === 'a key') elsewhere.focus()
      else (document.activeElement as HTMLElement).blur()
      const there = document.activeElement
      draw(failed)
      expect(document.activeElement).toBe(there)
      draw({ liveFailed: false })
      expect(document.activeElement).toBe(there)
      draw({}, true)
      draw({ live: SHORT })
      await act(async () => {})
      expect(document.activeElement).toBe(there)
    }
  )
})
