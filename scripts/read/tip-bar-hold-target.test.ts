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
vi.mock('@/components/read/sheets/receipt.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('convex/react', () => ({ useMutation: () => vi.fn() }))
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
import { RECEIPT_SHEET } from '@/components/read/receipt'
import { preloadSheet } from '@/shell/sheets/loadSheet'
import { paymentsStore } from '@/lib/payments/store'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { earlierWords } from '@/components/read/earlierWords'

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

  it('it goes when the reader chooses another line', async () => {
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
    await act(async () => {
      await preloadSheet(RECEIPT_SHEET)
    })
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

  it('a tap anywhere but on the receipt lets a staying peek go; a scroll does not', async () => {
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
    await act(async () => {
      await preloadSheet(RECEIPT_SHEET)
    })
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

describe('the receipt peek holds the first row for its full time', () => {
  const peek = () => host.querySelector('.qt-read__peek[data-row="peek"]')
  const lineRow = () => host.querySelector('.qt-read__line-actions')
  const sent = () =>
    lineState({ phase: 'sent', requestId: 'r1', amount: money(100) })
  const balanceUpdate = (cents: number) => {
    reading.value = {
      auth: 'signed-in',
      available: { cents, display: formatMoney(cents) } as never,
      status: 'ready',
    }
  }
  /** Advances the fake clock to `ms` after Sent. */
  let now = 0
  const until = (ms: number) => {
    act(() => vi.advanceTimersByTime(ms - now))
    now = ms
  }
  /** The same peek, never taken out and put back, at each time. */
  const holdsAt = (first: Element, ...times: number[]) => {
    for (const time of times) {
      until(time)
      expect(peek(), `at ${time} ms`).toBe(first)
      expect(lineRow(), `at ${time} ms`).toBeNull()
    }
  }

  it('the line still chosen, a balance update at 1 s that ends Sent, the line let go later: one peek, 6 s, then gone for good', () => {
    now = 0
    // The line stays chosen through Sent, as on the phone.
    render({ live: sent() })
    const first = peek()!
    expect(first).not.toBeNull()
    expect(lineRow()).toBeNull()
    until(1000)
    // The tip is accepted: the balance changes and the control is idle
    // again before its Sent hold is out, the line still chosen.
    balanceUpdate(401)
    render({ live: lineState({ phase: 'idle' }) })
    holdsAt(first, 1000, 2000, 3100)
    // The line is let go: the same peek, not a second one.
    render({ chosen: null })
    holdsAt(first, 3200, 5900)
    until(6100)
    expect(peek()).toBeNull()
    // Gone: nothing that arrives brings it back.
    balanceUpdate(301)
    render({ live: lineState({ phase: 'idle' }) })
    render({ chosen: LINE })
    expect(peek()).toBeNull()
    expect(lineRow()).not.toBeNull()
    render({ chosen: null })
    until(16_100)
    expect(peek()).toBeNull()
  })

  it('a balance update at 1 s while Sent shows: the peek holds 6 s', () => {
    render({ live: sent() })
    render({ chosen: null })
    const first = peek()
    act(() => vi.advanceTimersByTime(1000))
    balanceUpdate(401)
    // A new state object for the same tip.
    render({ live: sent() })
    expect(peek()).toBe(first)
    act(() => vi.advanceTimersByTime(2100))
    render({ live: lineState({ phase: 'idle' }) })
    act(() => vi.advanceTimersByTime(2800))
    expect(peek()).toBe(first)
    act(() => vi.advanceTimersByTime(200))
    expect(peek()).toBeNull()
  })

  it("another line chosen: the peek goes and the row is that line's; let go, the peek does not come back", () => {
    render({ live: sent() })
    render({ chosen: null })
    act(() => vi.advanceTimersByTime(3100))
    render({ live: lineState({ phase: 'idle' }) })
    expect(peek()).not.toBeNull()
    render({
      chosen: { ...LINE, startOffset: 40, endOffset: 50 } as ChosenLine,
    })
    expect(peek()).toBeNull()
    expect(lineRow()).not.toBeNull()
    render({ chosen: null })
    expect(peek()).toBeNull()
  })

  it('the tipped line chosen again: the peek stays', () => {
    render({ live: sent() })
    render({ chosen: null })
    const first = peek()
    act(() => vi.advanceTimersByTime(3100))
    render({ live: lineState({ phase: 'idle' }) })
    render({ chosen: { ...LINE } as ChosenLine })
    expect(peek()).toBe(first)
    expect(lineRow()).toBeNull()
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
    const before = host.querySelector('.qt-read__row-one')
    expect(before).not.toBeNull()
    act(() => vi.advanceTimersByTime(4100))
    expect(inBalance()!.closest('.qt-read__row-one')).toBe(before)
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
    const rowOne = () => host.querySelector('.qt-read__row-one')
    const before = rowOne()
    act(() => vi.advanceTimersByTime(4100))
    expect(inBalance()!.closest('.qt-read__row-one')).toBe(rowOne())
    expect(rowOne()).toBe(before)
    expect(rowOne()!.hasAttribute('data-peek')).toBe(true)
    // Its cell is the peek's kind, which the row shows in the balance's place.
    expect(inBalance()!.closest('.qt-read__peek')).not.toBeNull()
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

describe('an earlier tip of this reader still being checked', () => {
  const KEY = '__convexAuthJWT_httpsxconvexcloud'
  const token = (sub: string) =>
    `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
  const row = () => host.querySelector('[data-row="earlier"]')
  const pendingFor = (tips: string[][]) =>
    act(() => paymentsStore.set({ pending: { [ARTICLE_ID as string]: tips } }))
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
      paymentsStore.claim(paymentsStore.get().session!)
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
    expect(row()?.textContent).toContain(
      'Your earlier tip is still being checked'
    )
    const inBalance = [...row()!.querySelectorAll('button')].find(
      (b) => b.textContent === 'In Balance'
    )!
    act(() => inBalance.click())
    expect(opened).toEqual(['pocket'])
    // Display only: no amount and no id in its words.
    expect(row()!.textContent).not.toMatch(/\$|r1/)
  })

  it('two of them: the count', () => {
    pendingFor([['r1'], ['r2']])
    expect(row()?.textContent).toContain(
      '2 earlier tips are still being checked'
    )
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

  it('not while a line is chosen: the slot holds Keep then', () => {
    pendingFor([['r1']])
    render({ chosen: LINE })
    expect(row()).toBeNull()
    render({ chosen: null })
    expect(row()).not.toBeNull()
  })

  it("a newer tip's receipt takes the slot first, then the earlier tip comes back", () => {
    pendingFor([['r1']])
    render({
      live: lineState({ phase: 'sent', requestId: 'r5', amount: money(100) }),
    })
    expect(host.querySelector('[data-row="peek"]')).not.toBeNull()
    expect(row()).toBeNull()
    act(() => vi.advanceTimersByTime(3100))
    render({ live: lineState({ phase: 'idle' }) })
    act(() => vi.advanceTimersByTime(6100))
    expect(host.querySelector('[data-row="peek"]')).toBeNull()
    expect(row()).not.toBeNull()
  })
})

describe("the bar's own tip and its words", () => {
  const KEY = '__convexAuthJWT_httpsxconvexcloud'
  const token = (sub: string) =>
    `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
  const row = () => host.querySelector('[data-row="earlier"]')
  const inBalanceCount = () =>
    [...host.querySelectorAll('button')].filter(
      (b) => b.textContent === 'In Balance'
    ).length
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
      paymentsStore.claim(paymentsStore.get().session!)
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
      render({ live: articleState(end as never) })
      expect(row()).toBeNull()
      // A real earlier tip beside it is counted once, not twice.
      act(() =>
        paymentsStore.set({
          pending: { [ARTICLE_ID as string]: [['a1'], ['b1']] },
        })
      )
      expect(row()?.textContent).toContain(
        'Your earlier tip is still being checked'
      )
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
    expect(row()?.textContent).toContain(
      'Your earlier tip is still being checked'
    )
  })

  it("Sent's 3 s timer is cleared when the bar leaves", () => {
    const tip = controller({
      state: { phase: 'sent', requestId: 'r6', amount: money(100) },
    })
    render({ chosen: null, live: live(tip) })
    act(() => root.unmount())
    act(() => vi.advanceTimersByTime(4000))
    expect(tip.reset).not.toHaveBeenCalled()
    root = createRoot(host)
  })

  it('one In Balance at a time, while the money layer checks and another tip is pending', () => {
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
    expect(row()).not.toBeNull()
    expect(inBalanceCount()).toBe(1)
  })

  it('Sent holds 3 s for the tip, even when its state object is new', () => {
    const tip = controller({
      state: { phase: 'sent', requestId: 'r3', amount: money(100) },
    })
    render({ chosen: null, live: live(tip) })
    act(() => vi.advanceTimersByTime(1000))
    // The same tip, a new object.
    render({
      live: live({
        ...tip,
        state: { phase: 'sent', requestId: 'r3', amount: money(100) },
      }),
    })
    act(() => vi.advanceTimersByTime(2100))
    expect(tip.reset).toHaveBeenCalledTimes(1)
  })

  describe('a staying peek', () => {
    const peek = () => host.querySelector('[data-row="peek"]')
    beforeEach(() => {
      // A tip that waited, then Sent.
      render({
        chosen: null,
        live: lineState({
          phase: 'failed',
          code: 'UNCONFIRMED',
          amount: money(100),
        }),
      })
      render({
        live: lineState({ phase: 'sent', requestId: 'r4', amount: money(100) }),
      })
      act(() => vi.advanceTimersByTime(3100))
      render({ live: lineState({ phase: 'idle' }) })
      expect(peek()).not.toBeNull()
    })

    it('a tap on the peek itself keeps it', () => {
      act(
        () =>
          void peek()!.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true })
          )
      )
      expect(peek()).not.toBeNull()
    })

    it('opening its receipt lets it go', () => {
      const receipt = [...peek()!.querySelectorAll('button')].find(
        (b) => b.textContent === 'Receipt'
      )!
      act(() => receipt.click())
      expect(opened).toHaveLength(1)
      expect(peek()).toBeNull()
    })

    it('a new tip lets it go', () => {
      // A new tip on the article: the control for it is ready.
      render({
        live: live(
          controller({
            target: { kind: 'article', articleId: ARTICLE_ID } as never,
          })
        ),
      })
      act(() => vi.advanceTimersByTime(500))
      press()
      expect(peek()).toBeNull()
    })
  })
})
