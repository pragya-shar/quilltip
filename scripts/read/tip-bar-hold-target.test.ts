// @vitest-environment happy-dom
// While a tip is in flight for a line, the bar keeps that line as its
// target even when the line stops being chosen (redrawn as tipped, or
// cleared): never the article's idle control mid-tip.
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
vi.mock('@/components/read/dockReceipt.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useConvex: () => null,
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
  SENT_HOLD_MS,
  SENT_IN_PLACE_MS,
  TipBar,
} from '@/components/read/TipBar'
import { noKeep } from './lineActsFirst'
import { loadReceipt } from '@/components/read/receiptLoader'
import { paymentsStore } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { earlierWords } from '@/components/read/earlierWords'
import { heldWays } from '@/components/read/heldWays'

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
  earlier: earlierWords,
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
    // The control is idle again, and the bar still says Sent for that line.
    render({ live: lineState({ phase: 'idle' }) })
    expect(target()).toEqual(LINE)
    act(() => vi.advanceTimersByTime(SENT_HOLD_MS))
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

describe('the receipt is the sent state', () => {
  const receipt = () => host.querySelector('.qt-receipt')
  const row = () => host.querySelector('.qt-tipped')
  const sent = (requestId = 'r1') =>
    lineState({ phase: 'sent', requestId, amount: money(100) })
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
  /** The button has said Sent for its moment: the receipt rises. */
  const rise = async () => {
    await act(async () => {})
    wait(SENT_IN_PLACE_MS)
    await act(async () => {})
  }
  const idle = () => render({ live: lineState({ phase: 'idle' }) })
  const press = (type: string, over: EventTarget = document.body) =>
    act(() => void over.dispatchEvent(new Event(type, { bubbles: true })))
  beforeEach(async () => {
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      writable: true,
      value: 0,
    })
    await act(async () => void (await loadReceipt()))
  })

  for (const [name, waits] of [
    ['at once', []],
    [
      'after a check',
      [{ phase: 'failed', code: 'UNCONFIRMED', amount: money(100) }],
    ],
    [
      "after the money layer's check",
      [{ phase: 'checking', requestId: 'r1', amount: money(100) }],
    ],
  ] as const)
    it(`Sent ${name}: the receipt, and it stays until the reader acts`, async () => {
      for (const state of waits) render({ live: lineState(state as never) })
      render({ live: sent() })
      await rise()
      // The island clears the chosen line on Sent.
      render({ chosen: null })
      idle()
      expect(receipt()!.textContent).toContain('Sent $1 to Tomás Reyes')
      expect(receipt()!.textContent).toContain('97.5% goes to Tomás.')
      wait(60_000)
      expect(receipt()).not.toBeNull()
    })

  it('lets the tip go once it is on screen, so the line is free', async () => {
    const tip = controller({
      target: lineTarget(LINE),
      state: { phase: 'sent', requestId: 'r1', amount: money(100) },
    })
    render({ live: live(tip) })
    await rise()
    expect(receipt()).not.toBeNull()
    // Not before it has covered the button that says so.
    expect(tip.reset).not.toHaveBeenCalled()
    wait(400)
    expect(tip.reset).toHaveBeenCalled()
    idle()
    expect(lockReports.at(-1)).toBe(false)
  })

  it('the pressed button says Sent in its own place first', async () => {
    render({ live: sent() })
    await act(async () => {})
    wait(SENT_IN_PLACE_MS - 10)
    expect(receipt()).toBeNull()
    expect(
      host.querySelector('[data-when="held"] .qt-tip__button')!.textContent
    ).toContain('Sent')
    wait(10)
    expect(receipt()).not.toBeNull()
  })

  it('with reduced motion nothing is waited for', async () => {
    const all = window.matchMedia
    window.matchMedia = ((query: string) => ({
      ...all.call(window, query),
      matches: query.includes('reduced-motion'),
    })) as never
    render({ live: sent() })
    await act(async () => {})
    wait(0)
    expect(receipt()).not.toBeNull()
    window.matchMedia = all
  })

  it("stays through a balance update, and through the line's own release", async () => {
    render({ live: sent() })
    await rise()
    const first = receipt()
    reading.value = {
      auth: 'signed-in',
      available: { cents: 401, display: '$4.01' } as never,
      status: 'ready',
    }
    render({ live: sent() })
    idle()
    render({ chosen: null })
    expect(receipt()).toBe(first)
  })

  it('a tap on the page, Escape, or reading on folds it to one row; Receipt opens it again', async () => {
    render({ live: sent() })
    await rise()
    idle()
    render({ chosen: null })
    press('click')
    expect(receipt()).toBeNull()
    expect(row()!.textContent).toContain('You tipped this line $1')
    // The usual bar is back under it.
    expect(
      host.querySelector('[data-when="held"] .qt-tip__button')
    ).not.toBeNull()
    act(() => row()!.querySelector('button')!.click())
    expect(receipt()).not.toBeNull()

    act(
      () =>
        void window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape' })
        )
    )
    expect(receipt()).toBeNull()
    act(() => row()!.querySelector('button')!.click())

    // The page's own scroll is not the reader's.
    window.scrollY = 300
    press('scroll', window)
    expect(receipt()).not.toBeNull()
    press('touchmove')
    window.scrollY = 350
    press('scroll', window)
    expect(receipt()).not.toBeNull()
    window.scrollY = 420
    press('scroll', window)
    expect(receipt()).toBeNull()
    expect(row()).not.toBeNull()
  })

  it('a tap on the receipt itself keeps it', async () => {
    render({ live: sent() })
    await rise()
    press('click', receipt()!.querySelector('h2')!)
    expect(receipt()).not.toBeNull()
  })

  it('it goes when the reader chooses the next line, for good', async () => {
    render({ live: sent() })
    await rise()
    idle()
    render({ chosen: null })
    wait(400)
    render({
      chosen: { ...LINE, startOffset: 40, endOffset: 50 } as ChosenLine,
    })
    expect(receipt()).toBeNull()
    expect(row()).toBeNull()
    render({ chosen: null })
    expect(receipt()).toBeNull()
    expect(row()).toBeNull()
  })
})

describe("the money layer's check of a late answer", () => {
  it('locks the line like sending and keeps it the target', () => {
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

  it('a balance not read yet: the first row is held already, and In Balance comes into it', () => {
    reading.value = { auth: 'signed-in', available: null, status: 'loading' }
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    const before = host.querySelector('.qt-read__note-line')
    expect(before).not.toBeNull()
    act(() => vi.advanceTimersByTime(4100))
    expect(inBalance()!.closest('.qt-read__note-line')).toBe(before)
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  })

  it("it takes the balance's place in the dock's first row: no row of its own", () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    const line = () => host.querySelector('.qt-read__note-line')
    const before = line()
    act(() => vi.advanceTimersByTime(4100))
    expect(inBalance()!.closest('.qt-read__note-line')).toBe(line())
    expect(line()).toBe(before)
    expect(line()!.getAttribute('data-row')).toBe('in-balance')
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
      // A finger's height, drawn over the line under it (read.css).
      expect(inBalance()!.className).toContain('qt-read__note-act')
      act(() => inBalance()!.click())
      expect(opened).toEqual(['pocket'])
    })
})

describe('an earlier tip of this reader still being checked', () => {
  const KEY = '__convexAuthJWT_httpsxconvexcloud'
  const token = (sub: string) =>
    `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
  const row = () => host.querySelector('[data-row="earlier"]')
  const pendingFor = (tips: string[][]) => {
    act(() => paymentsStore.set({ pending: { [ARTICLE_ID as string]: tips } }))
    // A tip is listed a moment before the bar shows it as its own.
    act(() => vi.advanceTimersByTime(400))
  }
  let opened: string[]
  beforeEach(async () => {
    opened = []
    const { sheetStack } = await import('@/shell/sheetStack')
    vi.spyOn(sheetStack, 'open').mockImplementation(((id: string) => {
      opened.push(id)
      return true
    }) as never)
    // This reader's session, in the token as in the store.
    process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
    localStorage.setItem(KEY, token('u1|s1'))
    act(() => {
      paymentsStore.setAuth('signed-in')
      paymentsStore.readSession()
      paymentsActions.claim(paymentsStore.get().session!)
    })
    // The bar on the article, nothing chosen, idle.
    render({ chosen: null, live: lineState({ phase: 'idle' }) })
  })
  afterEach(() => {
    act(() => paymentsStore.set({ pending: {} }))
    localStorage.removeItem(KEY)
    act(() => paymentsStore.readSession())
    delete process.env.NEXT_PUBLIC_CONVEX_URL
    vi.restoreAllMocks()
  })

  it('after a line change, a tip not known yet is said quietly, with Balance one tap away', () => {
    pendingFor([['r1']])
    expect(row()?.textContent).toContain('Checking 1 earlier tip')
    // The whole row is the way there.
    const toBalance = row()!.querySelector('button')!
    expect(toBalance.textContent).toBe(row()!.textContent)
    act(() => toBalance.click())
    expect(opened).toEqual(['pocket'])
    // Display only: no amount and no id in its words.
    expect(row()!.textContent).not.toMatch(/\$|r1/)
  })

  it('two of them: the count', () => {
    pendingFor([['r1'], ['r2']])
    expect(row()?.textContent).toContain('Checking 2 earlier tips')
  })

  it("the bar's own tip is not an earlier one, by any of its ids", () => {
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r9',
        amount: money(100),
      }),
    })
    // The bar's tip, renamed once: listed under its first and current ids.
    pendingFor([['r8', 'r9']])
    render({ chosen: null })
    expect(row()).toBeNull()
  })

  it('it goes at zero, with nothing said', () => {
    pendingFor([['r1']])
    expect(row()).not.toBeNull()
    const said = host.querySelector('.qt-read__said')!.textContent
    pendingFor([])
    expect(row()).toBeNull()
    expect(host.querySelector('.qt-read__said')!.textContent).toBe(said)
  })

  it("it clears on a reader change: another reader's session clears the list", () => {
    pendingFor([['r1']])
    expect(row()).not.toBeNull()
    // Another reader's token in this browser.
    localStorage.setItem(KEY, token('u2|s2'))
    act(() => paymentsStore.readSession())
    render({})
    expect(row()).toBeNull()
  })

  it('a press that lists its tip first never draws it, not for a frame', () => {
    act(() =>
      paymentsStore.set({ pending: { [ARTICLE_ID as string]: [['r1']] } })
    )
    expect(row()).toBeNull()
    render({
      live: lineState({
        phase: 'sending',
        requestId: 'r1',
        amount: money(100),
      }),
    })
    act(() => vi.advanceTimersByTime(1000))
    expect(row()).toBeNull()
  })

  it('it stays while a line is chosen, beside Keep', () => {
    pendingFor([['r1']])
    render({ chosen: LINE })
    expect(row()).not.toBeNull()
    expect(host.querySelector('.qt-read__acts')).not.toBeNull()
  })
})

describe("the bar's own tip and its words", () => {
  const KEY = '__convexAuthJWT_httpsxconvexcloud'
  const token = (sub: string) =>
    `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
  const row = () => host.querySelector('[data-row="earlier"]')
  const toBalanceCount = () =>
    host.querySelectorAll('button.qt-read__note-act').length
  const articleState = (state: TipController['state']) =>
    live(
      controller({
        target: { kind: 'article', articleId: ARTICLE_ID } as never,
        state,
      })
    )
  let opened: string[]
  beforeEach(async () => {
    opened = []
    const { sheetStack } = await import('@/shell/sheetStack')
    vi.spyOn(sheetStack, 'open').mockImplementation(((id: string) => {
      opened.push(id)
      return true
    }) as never)
    process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
    localStorage.setItem(KEY, token('u1|s1'))
    act(() => {
      paymentsStore.setAuth('signed-in')
      paymentsStore.readSession()
      paymentsActions.claim(paymentsStore.get().session!)
    })
  })
  afterEach(() => {
    act(() => paymentsStore.set({ pending: {} }))
    localStorage.removeItem(KEY)
    act(() => paymentsStore.readSession())
    delete process.env.NEXT_PUBLIC_CONVEX_URL
    vi.restoreAllMocks()
  })

  for (const [name, end] of [
    [
      'checking (a failure that proves nothing)',
      { phase: 'failed', code: 'UNCONFIRMED', amount: money(100) },
    ],
    ['unconfirmed', { phase: 'unconfirmed', amount: money(100) }],
  ] as const)
    it(`an article tip ${name}, with no request id in its phase, is not an earlier tip`, () => {
      // An article tip: pressed with no line chosen.
      const idle = articleState({ phase: 'idle' })
      render({ chosen: null, live: idle })
      act(() => vi.advanceTimersByTime(2000))
      press()
      expect(idle.tip.tip).toHaveBeenCalledTimes(1)
      render({
        live: articleState({
          phase: 'sending',
          requestId: 'a1',
          amount: money(100),
        }),
      })
      act(() =>
        paymentsStore.set({
          pending: { [ARTICLE_ID as string]: [['a1']] },
        })
      )
      act(() => vi.advanceTimersByTime(400))
      render({ live: articleState(end as never) })
      expect(row()).toBeNull()
      // A real earlier tip beside it is counted once, not twice.
      act(() =>
        paymentsStore.set({
          pending: { [ARTICLE_ID as string]: [['a1'], ['b1']] },
        })
      )
      act(() => vi.advanceTimersByTime(400))
      expect(row()?.textContent).toContain('Checking 1 earlier tip')
    })

  for (const [name, end] of [
    [
      'checking (a failure that proves nothing)',
      { phase: 'failed', code: 'UNCONFIRMED', amount: money(100) },
    ],
    ['unconfirmed', { phase: 'unconfirmed', amount: money(100) }],
  ] as const)
    it(`a bar that mounts on an article tip ${name} knows it by the id in its phase`, () => {
      // A fresh bar has seen no earlier phase of this tip, so only the
      // phase's own id tells it the pending tip is its own.
      act(() => root.unmount())
      root = createRoot(host)
      act(() =>
        paymentsStore.set({ pending: { [ARTICLE_ID as string]: [['a1']] } })
      )
      render({
        chosen: null,
        live: articleState({ ...end, requestId: 'a1' } as never),
      })
      expect(row()).toBeNull()
    })

  it('a new press clears the remembered id: a refused next tip does not take an earlier one for its own', () => {
    // The bar's earlier tip is still being checked by the money layer.
    render({ chosen: null, live: articleState({ phase: 'idle' }) })
    act(() => vi.advanceTimersByTime(2000))
    press()
    render({
      live: articleState({
        phase: 'checking',
        requestId: 'b1',
        amount: money(100),
      } as never),
    })
    act(() =>
      paymentsStore.set({ pending: { [ARTICLE_ID as string]: [['b1']] } })
    )
    act(() => vi.advanceTimersByTime(400))
    // The bar moves on; a new tip is refused before it gets an id.
    render({ live: articleState({ phase: 'idle' }) })
    act(() => vi.advanceTimersByTime(2000))
    press()
    render({
      live: articleState({
        phase: 'failed',
        code: 'TAB_DAILY_LIMIT',
        amount: money(100),
      }),
    })
    expect(row()?.textContent).toContain('Checking 1 earlier tip')
  })

  it("Sent's 3 s timer is cleared when the bar leaves", () => {
    const tip = controller({
      state: { phase: 'sent', requestId: 'r6', amount: money(100) },
    })
    render({ chosen: null, live: live(tip) })
    vi.mocked(tip.reset).mockClear()
    act(() => root.unmount())
    act(() => vi.advanceTimersByTime(4000))
    expect(tip.reset).not.toHaveBeenCalled()
    root = createRoot(host)
  })

  it('one way to Balance at a time, while the money layer checks and another tip is pending', () => {
    render({
      chosen: null,
      live: articleState({
        phase: 'checking',
        requestId: 'a2',
        amount: money(100),
      } as never),
    })
    act(() =>
      paymentsStore.set({ pending: { [ARTICLE_ID as string]: [['b2']] } })
    )
    act(() => vi.advanceTimersByTime(400))
    expect(row()).not.toBeNull()
    expect(toBalanceCount()).toBe(1)
  })

  it('Sent holds 3 s for the tip, even when its state object is new', () => {
    const tip = controller({
      state: { phase: 'sent', requestId: 'r3', amount: money(100) },
    })
    render({ chosen: null, live: live(tip) })
    // The wait for when its receipt's code does not come.
    vi.mocked(tip.reset).mockClear()
    act(() => vi.advanceTimersByTime(1000))
    // The same tip, a new object.
    render({
      live: live({
        ...tip,
        state: { phase: 'sent', requestId: 'r3', amount: money(100) },
      }),
    })
    act(() => vi.advanceTimersByTime(2100))
    expect(tip.reset).toHaveBeenCalled()
  })

  it('the next tip ends the receipt of the last one', async () => {
    await act(async () => void (await loadReceipt()))
    render({
      chosen: null,
      live: lineState({ phase: 'sent', requestId: 'r4', amount: money(100) }),
    })
    act(() => vi.advanceTimersByTime(SENT_IN_PLACE_MS))
    await act(async () => {})
    expect(host.querySelector('.qt-receipt')).not.toBeNull()
    render({ live: articleState({ phase: 'idle' }) })
    act(() => vi.advanceTimersByTime(2000))
    press()
    expect(host.querySelector('.qt-receipt, .qt-tipped')).toBeNull()
  })
})
