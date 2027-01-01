// @vitest-environment happy-dom
// A wallet tip that was never confirmed, and a tip from the balance in the same
// bar: no second tip is offered beside the warning, but what the bar says of a
// tip that is checked or was refused stays (read.css). "Keep reading" brings
// the balance tip's button back, and a second tap never presses it. The real
// bar and the real rules of its stylesheet; the money layer is the test's.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_WALLET_TIP = 'on'
  return { load: vi.fn() }
})
vi.mock('@/components/read/walletTipLoader', () => ({
  loadWalletTipServices: h.load,
}))
vi.mock('convex/react', () => ({
  useConvex: () => null,
  useMutation: () => async () => null,
  useQuery: () => undefined,
}))
// The page has been in front of the reader a while.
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
      createElement('div', { className: 'qt-read__dock' }, children as never),
  }
})
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: { cents: 1840, display: '$18.40' },
    status: 'ready',
  }),
}))

import '@/components/read/WalletTipAction'
import { earlierWords } from '@/components/read/earlierWords'
import { heldWays } from '@/components/read/heldWays'
import type { LiveTipValue } from '@/components/read/LiveTip'
import { TipBar } from '@/components/read/TipBar'
import { tipOutcome } from '@/components/read/tipOutcome'
import { walletTip } from '@/components/read/walletTipStore'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { paymentsStore } from '@/lib/payments/store'
import { PENDING_KEY } from '@/lib/walletTip/pending'
import { WORDS } from '@/lib/walletTip/words'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { lineActsFirst, noKeep } from '../read/lineActsFirst'

lineActsFirst()

/** What the stylesheet hides beside the warning. */
const HIDDEN = [
  ...readFileSync(
    path.resolve(__dirname, '../../components/read/read.css'),
    'utf8'
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/([^{}]+)\{([^{}]*)\}/g),
]
  .filter(
    ([, selector, body]) =>
      selector!.includes('[data-unconfirmed]') &&
      /display\s*:\s*none/.test(body!)
  )
  .map(([, selector]) => selector!.trim())

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  walletTippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
}
const money = (cents: number) => ({
  cents,
  display: formatMoney(cents),
  short: formatMoney(cents, { short: true }),
})
const amount = money(100)

let root: Root
let host: HTMLElement
const tip = vi.fn(async () => {})
const draw = (state: TipController['state'] = { phase: 'idle' }) => {
  const live: LiveTipValue = {
    tip: {
      state,
      amount,
      blocked: null,
      amounts: [100, 200, 300, 500].map(money),
      setAmount: vi.fn(),
      tip,
      reset: vi.fn(),
      ready: true,
      warming: false,
      queued: false,
      missed: false,
      unavailable: null,
      signedOut: null,
    },
    balance: { status: 'ready', limits: null } as never,
    short: (m) => ({ ...m, display: formatMoney(m.cents, { short: true }) }),
    // As LiveTip works it out.
    outcome: state.phase === 'failed' ? tipOutcome(state.code) : null,
    keyHold: 'unknown',
    keyCause: null,
    ways: heldWays,
    earlier: earlierWords,
  }
  act(() =>
    root.render(
      createElement(TipBar, {
        article: ARTICLE,
        firstPaint: {
          control: true,
          known: true,
          offer: { amount, short: { cents: 100, display: '$1' } },
        },
        live,
        passage: null,
        keep: noKeep,
        onLockChange: () => {},
        onSent: () => {},
      } as never)
    )
  )
}
const wait = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

/** In view: nothing of the stylesheet's rules hides it. Asked of the whole
 * page, because the shell's marker stands on <html>. */
const inView = (el: Element) =>
  !HIDDEN.some((rule) =>
    [...document.querySelectorAll(rule)].some((hidden) => hidden.contains(el))
  )
/** The shell's marker: which part of the row the page shows (shell.css). */
const showSignedIn = (held: boolean) =>
  held
    ? document.documentElement.setAttribute('data-session', 'held')
    : document.documentElement.removeAttribute('data-session')
const each = (selector: string) =>
  [...host.querySelectorAll<HTMLElement>(selector)].filter(inView)
const warning = () =>
  host.querySelector('.qt-read__wallet .qt-tip__note')?.textContent ?? null
const leave = () =>
  host.querySelector<HTMLButtonElement>('.qt-read__wallet button')!
/** The balance tip's own part of the bar, as the reader sees it. */
const ROW = '[data-when="held"]'
const reason = () => each(`${ROW} .qt-tip__note`).map((e) => e.textContent)
const buttons = () => each(`${ROW} .qt-tip__button`)
const amounts = () => each(`${ROW} .qt-tip__picks`)

const made = (event: Event) => {
  const at = performance.now()
  Object.defineProperty(event, 'timeStamp', { get: () => at })
  return event
}
const tap = (at: HTMLElement) =>
  act(async () => {
    for (const type of ['pointerdown', 'pointerup'])
      at.dispatchEvent(
        made(new PointerEvent(type, { bubbles: true, isPrimary: true }))
      )
    at.dispatchEvent(
      made(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
    )
  })

beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  // The store knows of nobody signed in, as the note says.
  paymentsStore.setAuth('signed-out')
  sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ unconfirmed: true, reader: null })
  )
  showSignedIn(true)
  tip.mockClear()
  h.load.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  draw()
  // The wallet's part of the bar, and its draw.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  vi.useFakeTimers()
  await wait(5_000)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  walletTip.stop()
  sessionStorage.clear()
  paymentsStore.setAuth('loading')
  showSignedIn(false)
  vi.useRealTimers()
})

describe('beside the warning of a wallet tip that was never confirmed', () => {
  it('no tip from the balance is offered; "Keep reading" brings it back', async () => {
    expect(warning()).toBe(WORDS.unconfirmedLast)
    expect(host.querySelectorAll(`${ROW} .qt-tip__button`)).toHaveLength(1)
    expect([buttons(), amounts(), reason()]).toEqual([[], [], []])
    expect(inView(leave())).toBe(true)
    await tap(leave())
    expect(warning()).toBeNull()
    expect(buttons()).toHaveLength(1)
    expect(amounts()).toHaveLength(1)
  })

  it('why a tip from the balance was refused stays, with nothing to press', async () => {
    draw({ phase: 'failed', code: 'TAB_DAILY_LIMIT', amount } as never)
    await wait(5_000)
    expect(warning()).toBe(WORDS.unconfirmedLast)
    expect(reason()).toEqual([expect.stringMatching(/\w/)])
    expect([buttons(), amounts()]).toEqual([[], []])
    await tap(leave())
    expect(warning()).toBeNull()
    expect(reason()).toHaveLength(1)
    expect(buttons()).toHaveLength(1)
  })

  it('the sign-in link never stands there, whatever the hidden part says', async () => {
    draw({ phase: 'failed', code: 'TAB_DAILY_LIMIT', amount } as never)
    await wait(5_000)
    const link = host.querySelector('[data-when="signed-out"] a')!
    expect(reason()).toHaveLength(1)
    // The page's first moments, before the session has answered.
    showSignedIn(false)
    expect(warning()).toBe(WORDS.unconfirmedLast)
    expect(host.querySelectorAll(`${ROW} .qt-tip__note`)).toHaveLength(1)
    expect([inView(link), reason()]).toEqual([false, []])
    expect(inView(leave())).toBe(true)
    await tap(leave())
    expect(warning()).toBeNull()
    expect(inView(link)).toBe(true)
  })

  it('a tip from the balance with no answer yet still says that it is checked, and takes no press', async () => {
    draw({ phase: 'failed', code: 'UNCONFIRMED', amount } as never)
    await wait(5_000)
    expect(warning()).toBe(WORDS.unconfirmedLast)
    const [checks, ...more] = buttons()
    expect(more).toEqual([])
    expect(checks!.textContent).toMatch(/^Checking/)
    expect(checks!.getAttribute('aria-disabled')).toBe('true')
    expect(amounts()).toEqual([])
    await tap(checks!)
    expect(tip).not.toHaveBeenCalled()
  })

  it.each([0, 120, 300, 500])(
    'a second tap %i ms after "Keep reading" that lands on the balance tip sends nothing',
    async (after) => {
      await tap(leave())
      const [button] = buttons()
      await wait(after)
      await tap(button!)
      await wait(SELF_CLOSE_HOLD_MS)
      expect(tip).not.toHaveBeenCalled()
      // One of its own, later, is a tip.
      await wait(SELF_CLOSE_HOLD_MS)
      await tap(button!)
      expect(tip).toHaveBeenCalledTimes(1)
    }
  )
})
