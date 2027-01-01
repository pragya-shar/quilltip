// @vitest-environment happy-dom
// The tip bar's money path: one press, one tip, for what the button shows.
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
// A sent tip's receipt loads after the page, and its Share asks the Convex
// client for the line's address. No client stands here: nothing is asked
// before a press on Share, and no case here presses it. The receipt is
// drawn the same way whether its code came early or late.
vi.mock('convex/react', async (original) => ({
  ...(await original<typeof import('convex/react')>()),
  useConvex: () => null,
  useMutation: () => async () => null,
  useQuery: () => undefined,
}))

import { TipBar, type SentTip } from '@/components/read/TipBar'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { paymentsStore } from '@/lib/payments/store'
import { formatMoney } from '@/lib/payments/money'
import { effectiveChoice, tipChoices } from '@/lib/payments/views'
import {
  PRESS_SENT_NOTHING,
  refusalWords,
} from '@/components/read/refusalWords'
import { tipOutcome } from '@/components/read/tipOutcome'
import { useDayLimit } from '@/components/read/dayLimit'
import { tipStops } from '@/components/read/tipStops'
import { setUpOf } from '@/components/read/setUpWords'
import { heldWays } from '@/components/read/heldWays'
import { heldShown, useHeldChoice } from '@/components/read/heldChoice'
import {
  watchChoiceDeadlines,
  type RecentOutcome,
} from '@/components/read/pendingElsewhere'
import { EARLIER_CHECKING } from '@/components/read/refusalWords'
import { lineActsFirst, noKeep } from './lineActsFirst'

/** A tap that a hold took and the next one are one gesture for this long:
 * the second is no tip either (the bar's double-press guard). */
const DOUBLE_TAP_MS = 400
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
  setUp: setUpOf(null),
})

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props
const sent: SentTip[] = []

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
/** The bar with today's limit followed, as `LiveTip` does. */
function Limited(shown: Props) {
  const tip = useDayLimit(shown.live!.tip)
  return createElement(TipBar, { ...shown, live: { ...shown.live!, tip } })
}
function renderLimited(over: Partial<Props>) {
  props = { ...props, ...over }
  act(() => root.render(createElement(Limited, props)))
}
const button = () =>
  host.querySelector<HTMLElement>(
    '[data-when="held"] .qt-tip__button'
  ) as HTMLElement
const press = () => act(() => button().click())
const text = () =>
  (host.querySelector('[data-when="held"]') as HTMLElement).textContent
/** What the control's status region says. */
const status = () =>
  host.querySelector('[data-when="held"] .qt-tip [role="status"]')!.textContent
/** The bar's standing sentence, and what its own status region says. */
const endRow = () =>
  host.querySelector('[data-row="earlier-end"]')?.textContent ?? null
const barSaid = () => host.querySelector('.qt-read__said')!.textContent

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  sent.length = 0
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

describe('rule 1: one press, one tip, for what the button shows', () => {
  it('a double click and Enter then Space call the controller once', () => {
    const tip = controller()
    render({ live: live(tip) })
    press()
    act(() => vi.advanceTimersByTime(50))
    press()
    act(() => vi.advanceTimersByTime(50))
    press()
    expect(tip.tip).toHaveBeenCalledTimes(1)
  })

  it('a press while sending reaches no button', () => {
    const tip = controller({
      state: { phase: 'sending', requestId: 'r1', amount: money(100) },
    })
    render({ live: live(tip) })
    // The same button, busy: focus stays on it, and it takes no press.
    expect(button().getAttribute('aria-disabled')).toBe('true')
    expect(button().getAttribute('aria-busy')).toBe('true')
    press()
    expect(tip.tip).not.toHaveBeenCalled()
  })

  it('an early press is handed over once, through re-renders', () => {
    render({ live: null })
    press()
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    const tip = controller()
    render({ live: live(tip) })
    render({ live: live(tip) })
    render({ live: live({ ...tip }) })
    expect(tip.tip).toHaveBeenCalledTimes(1)
  })

  it('an early press for $1 is not sent when the controller now states $2', () => {
    render({ live: null })
    press()
    const tip = controller({ amount: money(200) })
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    expect(text()).toContain('Nothing sent')
  })

  it('an early press on a line is not sent once the line changed', () => {
    render({ live: null, passage: LINE })
    press()
    const tip = controller()
    render({
      live: live(tip),
      passage: { ...LINE, startOffset: 20, endOffset: 30 },
    })
    expect(tip.tip).not.toHaveBeenCalled()
  })

  it('an early press is dropped when the session token changes', () => {
    process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
    const token = (sub: string) =>
      `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
    const key = '__convexAuthJWT_httpsxconvexcloud'
    localStorage.setItem(key, token('u1|s1'))
    act(() => paymentsStore.readSession())
    render({ live: null })
    press()
    localStorage.setItem(key, token('u2|s2'))
    act(() => paymentsStore.readSession())
    const tip = controller()
    render({ live: live(tip) })
    expect(tip.tip).not.toHaveBeenCalled()
    localStorage.removeItem(key)
    act(() => paymentsStore.readSession())
    delete process.env.NEXT_PUBLIC_CONVEX_URL
  })

  it('an accepted tip is reported once per request id, with the pressed line', () => {
    const tip = controller()
    render({ live: live(tip), passage: LINE })
    press()
    const sentTip = controller({
      state: { phase: 'sent', requestId: 'r1', amount: money(100) },
    })
    render({ live: live(sentTip), passage: LINE })
    render({ live: live({ ...sentTip }), passage: LINE })
    // A new phase object for the same accepted request: still one report.
    render({
      live: live({ ...sentTip, state: { ...sentTip.state } }),
      passage: LINE,
    })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ requestId: 'r1', passage: LINE })
  })

  it('books the line captured at the press, not the one shown at acceptance', () => {
    const tip = controller()
    render({ live: live(tip), passage: LINE })
    press()
    render({
      live: live(
        controller({
          state: { phase: 'sent', requestId: 'r3', amount: money(100) },
        })
      ),
      passage: null,
    })
    expect(sent[0]?.passage).toEqual(LINE)
  })

  it.each([
    ['with its id', { requestId: 'r1' }],
    ['with no id', {}],
  ])(
    'a press that ended %s says nothing about a later tip that this bar did not send',
    (_, id) => {
      const other = { ...LINE, startOffset: 30, endOffset: 42 }
      render({ live: live(controller()), passage: LINE })
      press()
      const amount = money(100)
      const failed = { phase: 'failed' as const, code: 'NOT_SENT', amount }
      render({
        live: live(controller({ state: { ...failed, ...id } })),
        passage: LINE,
      })
      render({
        live: live(controller({ target: lineTarget(other) })),
        passage: other,
      })
      const state = { phase: 'sent' as const, requestId: 'r2', amount }
      render({
        live: live(controller({ state, target: lineTarget(other) })),
        passage: other,
      })
      expect(sent).toMatchObject([{ requestId: 'r2', passage: other }])
    }
  )

  it('Sent returns to idle after 3 s', () => {
    const sentTip = controller({
      state: { phase: 'sent', requestId: 'r4', amount: money(100) },
    })
    render({ live: live(sentTip) })
    act(() => vi.advanceTimersByTime(2900))
    expect(sentTip.reset).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(200))
    expect(sentTip.reset).toHaveBeenCalledTimes(1)
  })

  it('a controller still made for another target never sends for the line shown', () => {
    // The bar shows a line at once; the controller for it arrives later.
    const forArticle = controller({
      target: { kind: 'article', articleId: ARTICLE_ID },
    })
    render({ live: live(forArticle), passage: LINE })
    expect(text()).toContain('Tip this line')
    press()
    expect(forArticle.tip).not.toHaveBeenCalled()
    // The press is taken and waits for the controller of this line.
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    const forLine = controller({ target: lineTarget(LINE) })
    render({ live: live(forLine), passage: LINE })
    expect(forLine.tip).toHaveBeenCalledTimes(1)
    expect(forArticle.tip).not.toHaveBeenCalled()
  })

  it('on a line of a text Quilltip put up itself, names who is paid', () => {
    const article = {
      ...(ARTICLE as object),
      credit: { by: 'Joseph Conrad', library: true },
      writer: { name: 'Quilltip', firstName: 'Quilltip', username: 'julian' },
    } as never
    const forLine = controller({ target: lineTarget(LINE) })
    render({ article, passage: LINE })
    expect(button().textContent).toBe('Tip Quilltip $1')
    render({ live: live(forLine) })
    expect(button().textContent).toBe('Tip Quilltip $1')
    expect(host.textContent).toContain('By Joseph Conrad')
    expect(host.textContent).not.toContain('Tip this line')
    // It is still a tip for that line.
    press()
    expect(forLine.tip).toHaveBeenCalledTimes(1)
  })

  it('a controller for the previous line never sends for the new one', () => {
    const other = { ...LINE, startOffset: 20, endOffset: 30 }
    const forOld = controller({ target: lineTarget(LINE) })
    render({ live: live(forOld), passage: other })
    press()
    expect(forOld.tip).not.toHaveBeenCalled()
    const forNew = controller({ target: lineTarget(other) })
    render({ live: live(forNew), passage: other })
    expect(forNew.tip).toHaveBeenCalledTimes(1)
  })

  it('a controller for the line shown sends at the press', () => {
    const forLine = controller({ target: lineTarget(LINE) })
    render({ live: live(forLine), passage: LINE })
    press()
    expect(forLine.tip).toHaveBeenCalledTimes(1)
  })
})

describe('rule 2: after sign-in, nothing is sent without a press', () => {
  it('a resumed ceiling sets the amount within it and sends nothing', () => {
    const tip = controller()
    render({ live: live(tip), resumeCeiling: 250 })
    expect(tip.setAmount).toHaveBeenCalledWith(200)
    act(() => vi.advanceTimersByTime(10_000))
    expect(tip.tip).not.toHaveBeenCalled()
  })

  it('a ceiling below every choice is handed over as is, never the default', () => {
    const tip = controller()
    render({ live: live(tip), resumeCeiling: 50 })
    // The money layer never raises a choice: none fits, so the tray asks.
    expect(tip.setAmount).toHaveBeenCalledWith(50)
    expect(tip.tip).not.toHaveBeenCalled()
  })
})

describe('rule 3: Sent only after acceptance, and true refusals', () => {
  it('says Sending, never Sent, until the controller reports sent', () => {
    const tip = controller({
      state: { phase: 'sending', requestId: 'r1', amount: money(100) },
    })
    render({ live: live(tip) })
    expect(text()).toContain('Sending')
    expect(text()).not.toContain('Sent')
    expect(sent).toHaveLength(0)
  })

  /** As LiveTip words it. */
  const refusal = (code: string) =>
    refusalWords(code, {
      amount: '$1',
      writer: 'Tomás',
      canAdd: true,
      canSetUp: true,
    })

  it('a practice tip the cents cover and the key or tokens do not: no promise of a top-up, a device or a day', () => {
    const said = refusal('TAB_GIFT_TOPPING_UP')
    expect(said.words).toBe(
      'This tip can’t be sent with practice money right now. You were not charged.'
    )
    expect(said.leave).toBe('Keep reading')
    expect(said.way).toBeUndefined()
    expect(said.words).not.toMatch(
      /top|tomorrow|today|another (phone|device)|again|soon/i
    )
  })

  // A press, the tip in flight, then the failure its job reported.
  const failedAfter = (code: string, requestId = 'r9') => {
    render({
      live: live(controller({ target: lineTarget(LINE) })),
      passage: LINE,
    })
    press()
    const sending = controller({
      target: lineTarget(LINE),
      state: { phase: 'sending', requestId, amount: money(100) },
    })
    render({ live: live(sending), passage: LINE })
    const failed = controller({
      target: lineTarget(LINE),
      state: { phase: 'failed', code, amount: money(100) },
    })
    render({ live: live(failed), passage: LINE })
    return failed
  }

  for (const code of [
    'UNCONFIRMED',
    'TAB_DUPLICATE_REFERENCE',
    'ERROR',
    'EXPIRED',
    'TAB_A_CODE_NOBODY_LISTED',
  ])
    it(`${code} is not known yet: checking, no new tip, and the reader is not held`, () => {
      const locks: boolean[] = []
      render({ onLockChange: (on) => void locks.push(on) })
      const failed = failedAfter(code)
      // Ten minutes on, the same: nothing promises money either way.
      act(() => vi.advanceTimersByTime(10 * 60 * 1000))
      expect(text()).toContain('Checking this tip')
      expect(text()).not.toContain('not charged')
      expect(text()).not.toContain('Try again')
      expect(text()).not.toContain('Sending')
      press()
      expect(failed.tip).not.toHaveBeenCalled()
      // The reader goes on: lines are free, Keep is offered on a line.
      expect(locks.at(-1)).toBe(false)
      expect(host.querySelector('.qt-keep')).not.toBeNull()
      // Another line: still no new tip for that press.
      render({ passage: { ...LINE, startOffset: 40, endOffset: 50 } })
      press()
      expect(failed.tip).not.toHaveBeenCalled()
      // One quiet way to see it.
      expect(
        [...host.querySelectorAll('button')].some(
          (b) => b.textContent === 'In Balance'
        )
      ).toBe(true)
      expect(sent).toHaveLength(0)
    })

  it('a tip being checked that is accepted later is Sent for its own line, after a press elsewhere', () => {
    failedAfter('UNCONFIRMED', 'r9')
    expect(text()).toContain('Checking this tip')
    // The reader chooses another line and presses there.
    const other = { ...LINE, text: 'Another.', startOffset: 40, endOffset: 48 }
    const otherTip = controller({ target: lineTarget(other) })
    render({ live: live(otherTip), passage: other })
    act(() => vi.advanceTimersByTime(500))
    press()
    expect(otherTip.tip).toHaveBeenCalledTimes(1)
    // The money layer then lists the first tip as accepted.
    render({
      live: live(
        controller({
          target: lineTarget(LINE),
          state: { phase: 'sent', requestId: 'r9', amount: money(100) },
        })
      ),
      passage: LINE,
    })
    expect(text()).toContain('Sent')
    expect(sent).toHaveLength(1)
    // The mark and the receipt name the line that tip was sent for.
    expect(sent[0]).toMatchObject({ requestId: 'r9', passage: LINE })
  })

  it('with no outcome from the tip code, a refusal code still reads as checking, never "not charged"', () => {
    const failed = controller({
      target: lineTarget(LINE),
      state: { phase: 'failed', code: 'TAB_DAILY_LIMIT', amount: money(100) },
    })
    // The lazy code did not say what the failure means.
    render({ live: { ...live(failed), outcome: null }, passage: LINE })
    expect(text()).toContain('Checking this tip')
    expect(text()).not.toContain('not charged')
    expect(text()).not.toContain('Try again')
    // With the outcome given, the same code is a refusal.
    render({ live: live(failed), passage: LINE })
    expect(text()).toContain('You were not charged.')
  })

  it('signed out, a phase left from another account locks no line and offers no Balance', () => {
    reading.value = { auth: 'signed-out', available: null, status: 'ready' }
    const locks: boolean[] = []
    render({
      onLockChange: (on) => void locks.push(on),
      live: live(
        controller({
          unavailable: 'signed-out',
          state: { phase: 'failed', code: 'UNCONFIRMED', amount: money(100) },
        })
      ),
    })
    expect(locks.at(-1)).toBe(false)
    expect(
      [...host.querySelectorAll('button')].some(
        (b) => b.textContent === 'In Balance'
      )
    ).toBe(false)
    render({
      live: live(
        controller({
          unavailable: 'signed-out',
          state: { phase: 'sending', requestId: 'r1', amount: money(100) },
        })
      ),
    })
    expect(locks.at(-1)).toBe(false)
  })

  for (const code of [
    'TAB_KEY_EXPIRED',
    'TAB_PRICE_UNAVAILABLE',
    'TAB_CLOSING',
    'STOPPED_key_missing',
  ])
    it(`${code} is a refusal: "not charged", and Try again is a new tip`, () => {
      const failed = failedAfter(code)
      expect(text()).toContain('You were not charged.')
      expect(text()).toContain('Try again $1')
      // The button came with the result, by itself: it takes no press for
      // a second, as after every change it makes by itself.
      act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
      press()
      expect(failed.tip).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
      press()
      expect(failed.tip).toHaveBeenCalledTimes(1)
      expect(sent).toHaveLength(0)
    })

  // The same tip may have gone out by another press.
  for (const code of ['UNREACHABLE', 'NOT_SENT', 'TAB_READER_CHANGED'])
    it(`${code}: only that this press sent nothing, with no word about a charge, and a button that only leaves it`, () => {
      const failed = failedAfter(code)
      render({ live: { ...live(failed), refusal: refusal(code) } })
      expect(text()).toContain(PRESS_SENT_NOTHING)
      expect(text()).not.toMatch(/charged|try again/i)
      expect(button()!.textContent).toContain('Keep reading')
      act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
      press()
      expect(failed.reset).toHaveBeenCalled()
      expect(failed.tip).not.toHaveBeenCalled()
      expect(sent).toHaveLength(0)
    })

  it('a tip that was checked and proved not sent: says so, and the button is a new tip', () => {
    const failed = failedAfter('EXPIRED_CONFIRMED')
    render({ live: { ...live(failed), refusal: refusal('EXPIRED_CONFIRMED') } })
    expect(text()).toContain('Not sent. You were not charged.')
    expect(button()!.textContent).toBe('Tip $1')
    // After the second in which a button that came by itself takes no press.
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
    press()
    expect(failed.tip).toHaveBeenCalledTimes(1)
  })

  it('a tip that nobody can tell the end of: says only that, and the button is a new choice', () => {
    const failed = failedAfter('OUTCOME_LOST')
    render({ live: { ...live(failed), refusal: refusal('OUTCOME_LOST') } })
    expect(text()).toContain('We can’t tell whether this tip was sent.')
    expect(text()).not.toMatch(/charged|not sent|did not/i)
    expect(button()!.textContent).toBe('Tip $1')
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
    press()
    expect(failed.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
    press()
    expect(failed.tip).toHaveBeenCalledTimes(1)
  })

  it('a tip that took too long to send: says so of this tip, never of an earlier one, and Try again is one new tip', () => {
    const failed = failedAfter('TAB_PREPARE_EXPIRED')
    render({
      live: { ...live(failed), refusal: refusal('TAB_PREPARE_EXPIRED') },
    })
    expect(text()).toContain(
      'Your tip took too long to send. You were not charged.'
    )
    expect(text()).not.toMatch(/earlier/i)
    expect(button()!.textContent).toBe('Try again $1')
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
    press()
    expect(failed.tip).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(0)
  })

  it('a first tip Quilltip still holds: its own words, never "not charged" (it can still be accepted), and no press that meets it again', () => {
    for (const code of ['TAB_FIRST_TIP_HELD', 'HOLD_LIVE'])
      expect(refusal(code)).toEqual({
        words: 'Your first tip is still on its way.',
        leave: 'Keep reading',
      })
  })

  it('the same choice sent before, with no outcome yet: the earlier tip is the one checked, never "not charged", and no press that meets it again', () => {
    expect(refusal('TAB_TIP_PENDING')).toEqual({
      words: 'Checking your earlier tip for this.',
      leave: 'Keep reading',
    })
    const failed = failedAfter('TAB_TIP_PENDING')
    render({ live: { ...live(failed), refusal: refusal('TAB_TIP_PENDING') } })
    expect(text()).toContain('Checking your earlier tip for this.')
    expect(text()).not.toContain('not charged')
    expect(button()!.textContent).toContain('Keep reading')
    act(() => vi.advanceTimersByTime(500))
    press()
    expect(failed.tip).not.toHaveBeenCalled()
  })

  it('the same choice sent before, and this page has told that it was sent: the same words again, never "not charged", and a button that only leaves them', () => {
    expect(refusal('EARLIER_TIP_SENT')).toEqual({
      words: 'Your earlier tip was sent.',
      leave: 'Keep reading',
    })
    const failed = failedAfter('EARLIER_TIP_SENT')
    render({ live: { ...live(failed), refusal: refusal('EARLIER_TIP_SENT') } })
    expect(text()).toContain('Your earlier tip was sent.')
    expect(text()).not.toMatch(/not charged|Checking/)
    expect(button()!.textContent).toContain('Keep reading')
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
    press()
    expect(failed.tip).not.toHaveBeenCalled()
    expect(sent).toHaveLength(0)
  })

  it('an earlier tip for the present choice with no outcome yet: the button reads as that tip being checked, is named by its words, takes no press, and the amounts stay', () => {
    const idle = controller({ target: lineTarget(LINE) })
    render({
      live: {
        ...live(idle),
        heldChoice: { face: 'checking', said: EARLIER_CHECKING },
      },
      passage: LINE,
    })
    expect(button()!.textContent).toBe('Checking this tip $1')
    // Its name is the words it shows, the amount with them.
    expect(button()!.hasAttribute('aria-label')).toBe(false)
    expect(status()).toBe('Checking your earlier tip for this.')
    expect(button()!.getAttribute('aria-busy')).toBe('true')
    expect(button()!.getAttribute('aria-disabled')).toBe('true')
    // Another amount is another tip: the amounts are still there to choose.
    expect(
      host.querySelectorAll('[data-when="held"] input[type="radio"]').length
    ).toBeGreaterThan(1)
    act(() => vi.advanceTimersByTime(500))
    press()
    expect(idle.tip).not.toHaveBeenCalled()
  })

  it("the bar's own tip on its way keeps its own words over an earlier one's", () => {
    const sending = controller({
      target: lineTarget(LINE),
      state: { phase: 'sending', requestId: 'r9', amount: money(100) },
    })
    render({
      live: {
        ...live(sending),
        heldChoice: { face: 'checking', said: EARLIER_CHECKING },
      },
      passage: LINE,
    })
    expect(button()!.textContent).toContain('Sending')
    expect(status()).not.toBe('Checking your earlier tip for this.')
  })

  it('a tip not accepted on a closed pair: did not complete, with nothing said about a charge, and Try again is a new tip', () => {
    expect(refusal('TAB_NOT_ACCEPTED')).toEqual({
      words: 'That tip did not complete.',
    })
    const failed = failedAfter('TAB_NOT_ACCEPTED')
    render({ live: { ...live(failed), refusal: refusal('TAB_NOT_ACCEPTED') } })
    expect(text()).toContain('That tip did not complete.')
    expect(text()).not.toContain('charged')
    expect(button()!.textContent).toContain('Try again $1')
    // After the second in which a button that came by itself takes no press.
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS))
    press()
    expect(failed.tip).toHaveBeenCalledTimes(1)
  })

  it('today’s limit: said once, one way on, and the same refusal is not met again', () => {
    const words = { daily: 'You have reached today’s tipping limit' }
    const failed = failedAfter('TAB_DAILY_LIMIT')
    renderLimited({
      live: { ...live(failed), refusal: refusal('TAB_DAILY_LIMIT') },
    })
    expect(text()).toContain(
      'You have reached today’s tipping limit. You were not charged.'
    )
    expect(button()!.textContent).toContain('Keep reading')
    act(() => vi.advanceTimersByTime(500))
    press()
    expect(failed.tip).not.toHaveBeenCalled()
    expect(failed.reset).toHaveBeenCalled()
    // Back at idle, and on another line: the words, and no press that sends.
    const next = controller({
      target: lineTarget({ ...LINE, startOffset: 40, endOffset: 50 }),
    })
    renderLimited({
      live: { ...live(next), words: words as never },
      passage: { ...LINE, startOffset: 40, endOffset: 50 },
    })
    act(() => vi.advanceTimersByTime(2000))
    expect(text()).toContain('You have reached today’s tipping limit')
    press()
    expect(next.tip).not.toHaveBeenCalled()
  })
})

describe('an earlier tip for the same choice ends', () => {
  const OTHER_LINE = {
    ...LINE,
    text: 'Another line.',
    startOffset: 30,
    endOffset: 43,
  } as ChosenLine
  const earlier = (over: Partial<RecentOutcome> = {}): RecentOutcome => ({
    requestId: 'earlier',
    articleId: ARTICLE_ID,
    amountCents: 100,
    state: 'pending',
    passage: { startOffset: 10, endOffset: 17, text: 'A line.' },
    ...over,
  })
  type Facts = {
    recent: readonly RecentOutcome[] | undefined
    session: string | null
    own: readonly string[]
    shown?: readonly string[]
  }
  /** The bar with the hold followed as LiveTip follows it. */
  function Held({ bar, facts }: { bar: Props; facts: Facts }) {
    const tip = bar.live!.tip
    const line = bar.passage
    const shown = heldShown(
      useHeldChoice({
        recent: facts.recent,
        choice: {
          articleId: ARTICLE_ID,
          line: line
            ? {
                startOffset: line.startOffset,
                endOffset: line.endOffset,
                text: line.text,
              }
            : null,
          amountCents: tip.amount?.cents ?? null,
        },
        idle: tip.state.phase === 'idle',
        session: facts.session,
        own: (id) => facts.own.includes(id),
        shown: (id) => facts.shown?.includes(id) ?? false,
      }),
      'Sent $1. You tipped Tomás.'
    )
    return createElement(TipBar, {
      ...bar,
      live: {
        ...bar.live!,
        heldChoice: shown.face ? { face: shown.face, said: shown.said } : null,
        heldEnd: shown.end,
      },
    })
  }
  let facts: Facts
  const show = (over: Partial<Facts> = {}, bar: Partial<Props> = {}) => {
    facts = { ...facts, ...over }
    props = { ...props, ...bar }
    act(() => root.render(createElement(Held, { bar: props, facts })))
  }
  /** Held: a $1 tip on the line has no outcome yet. */
  const held = (own: readonly string[] = []) => {
    const idle = controller({ target: lineTarget(LINE) })
    facts = { recent: [earlier()], session: 'u1|s', own }
    show({}, { live: live(idle), passage: LINE })
    expect(button().textContent).toBe('Checking this tip $1')
    return idle
  }

  /** The button came back by itself under the finger: a press at once
   * sends nothing, one press after the moment sends one tip. */
  const pressWhenHeld = (tip: TipController) => {
    press()
    act(() => vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1))
    press()
    expect(tip.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
    press()
    expect(tip.tip).toHaveBeenCalledTimes(1)
  }

  it.each(['accepted', 'settled'])(
    '%s: the button reads Sent with the amount and takes no press, the bar says so once, and the usual button returns after 3 s with the sentence standing, and takes a press a moment later',
    (state) => {
      const idle = held()
      button().focus()
      show({ recent: [earlier({ state })] })
      expect(button().textContent).toBe('Sent $1')
      expect(button().hasAttribute('aria-label')).toBe(false)
      expect(button().getAttribute('aria-disabled')).toBe('true')
      expect(document.activeElement).toBe(button())
      expect(endRow()).toBe('Your earlier tip was sent.')
      expect(barSaid()).toBe('Your earlier tip was sent.')
      // Said by the bar, not again by the control.
      expect(status()).toBe('')
      press()
      expect(idle.tip).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(2999))
      expect(button().textContent).toBe('Sent $1')
      act(() => vi.advanceTimersByTime(1))
      expect(button().textContent).toBe('Tip this line $1')
      expect(document.activeElement).toBe(button())
      expect(endRow()).toBe('Your earlier tip was sent.')
      pressWhenHeld(idle)
      // The press starts a tip: the sentence goes.
      show(
        {},
        {
          live: live(
            controller({
              target: lineTarget(LINE),
              state: { phase: 'sending', requestId: 'r2', amount: money(100) },
            })
          ),
        }
      )
      expect(endRow()).toBeNull()
      expect(barSaid()).toBe('')
    }
  )

  it('keeps the line button and status checking only for the remaining server interval', () => {
    const idle = held()
    const stop = watchChoiceDeadlines(
      [earlier({ state: 'failed', mayRefresh: true, blocksForMs: 7321 })],
      (recent) => show({ recent })
    )
    vi.setSystemTime(Date.now() + 86_400_000)
    act(() => vi.advanceTimersByTime(7320))
    expect(button().textContent).toBe('Checking this tip $1')
    expect(button().getAttribute('aria-disabled')).toBe('true')
    expect(status()).toBe('Checking your earlier tip for this.')
    expect(endRow()).toBeNull()
    expect(barSaid()).toBe('')
    press()
    expect(idle.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS))
    expect(button().textContent).toBe('Tip this line $1')
    expect(button().getAttribute('aria-disabled')).toBeNull()
    expect(barSaid()).toBe('Your earlier tip did not complete.')
    expect(endRow()).toBe(barSaid())
    stop()
  })

  it('keeps checking until the refresh lands without announcing a failure in between', () => {
    const idle = held()
    show({
      recent: [
        earlier({ state: 'failed', mayRefresh: true, blocksForMs: 4200 }),
      ],
    })
    expect(status()).toBe('Checking your earlier tip for this.')
    expect(endRow()).toBeNull()
    expect(barSaid()).toBe('')
    press()
    expect(idle.tip).not.toHaveBeenCalled()
    show({
      recent: [
        earlier({ state: 'failed', replacedByRequestId: 'fresh' }),
        earlier({ state: 'accepted', requestId: 'fresh' }),
      ],
    })
    expect(button().textContent).toBe('Sent $1')
    expect(barSaid()).toBe('Your earlier tip was sent.')
    expect(endRow()).toBe(barSaid())
  })

  it('announces the accepted refresh and holds the button when the subscription skips its prepare', () => {
    const idle = held()
    show({ recent: [earlier({ state: 'failed' })] })
    const recent = [
      earlier({ state: 'accepted', requestId: 'fresh' }),
      earlier({ state: 'failed', replacedByRequestId: 'fresh' }),
    ]
    show({ recent })
    expect(barSaid()).not.toBe('Your earlier tip did not complete.')
    expect(barSaid()).toBe('Your earlier tip was sent.')
    expect(endRow()).toBe(barSaid())
    expect(button().textContent).toBe('Sent $1')
    expect(button().getAttribute('aria-disabled')).toBe('true')
    press()
    expect(idle.tip).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(3000))
    show({ recent: [...recent] })
    expect(button().textContent).toBe('Tip this line $1')
    expect(endRow()).toBe('Your earlier tip was sent.')
  })

  it('follows up to four links to a settled tip and never replays a local Sent', () => {
    const ids = ['earlier', 'b', 'c', 'd', 'e', 'f']
    const links = ids
      .slice(0, -1)
      .map((requestId, i) =>
        earlier({ requestId, state: 'failed', replacedByRequestId: ids[i + 1] })
      )
    const recent = [
      ...links.slice(0, 4),
      earlier({ requestId: 'e', state: 'settled' }),
    ]
    held()
    show({ recent })
    expect(barSaid()).toBe('Your earlier tip was sent.')
    held()
    show({ recent, shown: ['e'] })
    expect(endRow()).toBeNull()
    held()
    show({ recent: [...links, earlier({ requestId: 'f', state: 'accepted' })] })
    expect(endRow()).toBeNull()
  })

  it('does not announce success or failure for an incomplete or cyclic link', () => {
    const original = earlier({ state: 'failed', replacedByRequestId: 'fresh' })
    for (const recent of [
      [original],
      [
        original,
        earlier({
          requestId: 'fresh',
          state: 'failed',
          replacedByRequestId: 'earlier',
        }),
      ],
      [
        original,
        earlier({ requestId: 'fresh', state: 'uncertain', blocksForMs: 0 }),
      ],
    ]) {
      held()
      show({ recent })
      expect(endRow()).toBeNull()
      expect(barSaid()).toBe('')
    }
  })

  it('keeps checking a pending replacement and reports its refusal', () => {
    const idle = held()
    const original = earlier({ state: 'failed', replacedByRequestId: 'fresh' })
    show({
      recent: [original, earlier({ requestId: 'fresh', blocksForMs: 360001 })],
    })
    expect(button().textContent).toBe('Checking this tip $1')
    expect(button().getAttribute('aria-disabled')).toBe('true')
    expect(endRow()).toBeNull()
    press()
    expect(idle.tip).not.toHaveBeenCalled()
    show({
      recent: [original, earlier({ requestId: 'fresh', state: 'failed' })],
    })
    expect(barSaid()).toBe('Your earlier tip did not complete.')
    expect(button().getAttribute('aria-disabled')).toBeNull()
    // A coalesced refusal reaches the same end.
    held()
    show({
      recent: [original, earlier({ requestId: 'fresh', state: 'failed' })],
    })
    expect(barSaid()).toBe('Your earlier tip did not complete.')
  })

  it('never borrows a receipt for the same choice without a link', () => {
    held()
    show({
      recent: [
        earlier({ state: 'accepted', requestId: 'another' }),
        earlier({ state: 'failed' }),
      ],
    })
    expect(barSaid()).toBe('Your earlier tip did not complete.')
    expect(button().textContent).toBe('Tip this line $1')
  })

  it('failed: the usual button is back in the same render and takes a press a moment later, never Sent, and nothing is said about a charge', () => {
    const idle = held()
    show({ recent: [earlier({ state: 'failed' })] })
    // No clock has moved.
    expect(button().textContent).toBe('Tip this line $1')
    expect(button().getAttribute('aria-disabled')).toBeNull()
    expect(endRow()).toBe('Your earlier tip did not complete.')
    expect(barSaid()).toBe('Your earlier tip did not complete.')
    expect(host.textContent).not.toContain('charged')
    pressWhenHeld(idle)
  })

  describe('and leaves less to spend, so the amount on the button falls by itself', () => {
    /** As the layer offers amounts for what is left. */
    const left = (cents: number) => {
      const { amounts } = tipChoices({
        minCents: 10,
        perTipCents: 500,
        dailyLeftCents: 10_000,
        spendableCents: cents,
      })
      return controller({
        target: lineTarget(LINE),
        amounts: amounts.map(money),
        amount: money(effectiveChoice(null, amounts)!),
      })
    }
    const accepted = { recent: [earlier({ state: 'accepted' })] }
    const start = () => {
      facts = { recent: [earlier()], session: 'u1|s', own: [] }
      show({}, { live: live(left(150)), passage: LINE })
      expect(button().textContent).toBe('Checking this tip $1')
    }

    it('the balance is known first: a press within the hold sends nothing, one press after it sends one tip', () => {
      start()
      const less = left(50)
      show({}, { live: live(less) })
      expect(button().textContent).toBe('Tip this line $0.10')
      pressWhenHeld(less)
    })

    it('both are known at once: the same', () => {
      start()
      const less = left(50)
      show(accepted, { live: live(less) })
      expect(button().textContent).toBe('Tip this line $0.10')
      pressWhenHeld(less)
    })

    it('the end is known first: the same, from when Sent goes', () => {
      start()
      show(accepted)
      expect(button().textContent).toBe('Sent $1')
      act(() => vi.advanceTimersByTime(500))
      const less = left(50)
      show({}, { live: live(less) })
      expect(button().textContent).toBe('Tip this line $0.10')
      pressWhenHeld(less)
    })
  })

  it.each(['failed', 'accepted'] as const)(
    'two are open, the reader picks the other one’s amount, and that one ends (%s): a press within the hold sends nothing, one press after it sends one tip',
    (end) => {
      const both = (state: RecentOutcome['state']) => [
        earlier(),
        earlier({ requestId: 'two', amountCents: 200, state }),
      ]
      const one = held()
      show({ recent: both('pending') })
      const two = [
        ...host.querySelectorAll<HTMLInputElement>(
          '[data-when="held"] input[type="radio"]'
        ),
      ].find((radio) => radio.closest('label')?.textContent?.includes('$2'))!
      act(() => two.click())
      expect(one.setAmount).toHaveBeenCalledExactlyOnceWith(200)
      const next = controller({ target: lineTarget(LINE), amount: money(200) })
      show({}, { live: live(next) })
      expect(button().textContent).toBe('Checking this tip $2')
      act(() => vi.advanceTimersByTime(2000))
      show({ recent: both(end) })
      if (end === 'accepted') {
        expect(button().textContent).toBe('Sent $2')
        act(() => vi.advanceTimersByTime(3000))
      }
      expect(button().textContent).toBe('Tip this line $2')
      pressWhenHeld(next)
    }
  )

  it('the sentence goes when the reader chooses another amount, and does not come back', () => {
    held()
    show({ recent: [earlier({ state: 'failed' })] })
    expect(endRow()).not.toBeNull()
    show(
      {},
      {
        live: live(
          controller({ target: lineTarget(LINE), amount: money(200) })
        ),
      }
    )
    expect(endRow()).toBeNull()
    expect(barSaid()).toBe('')
    show({}, { live: live(controller({ target: lineTarget(LINE) })) })
    expect(endRow()).toBeNull()
    expect(button().textContent).toBe('Tip this line $1')
  })

  it('the sentence goes when the reader chooses another line', () => {
    held()
    show({ recent: [earlier({ state: 'accepted' })] })
    expect(endRow()).toBe('Your earlier tip was sent.')
    show(
      {},
      {
        live: live(controller({ target: lineTarget(OTHER_LINE) })),
        passage: OTHER_LINE,
      }
    )
    expect(endRow()).toBeNull()
    expect(button().textContent).toBe('Tip this line $1')
  })

  it('another account: no outcome while held, and a sentence shown goes', () => {
    held()
    // The new reader's answer: their own tips, which never hold this id.
    show({ session: 'u2|s', recent: [] })
    expect(button().textContent).toBe('Tip this line $1')
    expect(endRow()).toBeNull()
    expect(host.textContent).not.toContain('Sent')
    // An end shown for one reader goes with them.
    show({ session: 'u1|s', recent: [earlier()] })
    show({ recent: [earlier({ state: 'accepted' })] })
    expect(endRow()).toBe('Your earlier tip was sent.')
    show({ session: 'u2|s', recent: [] })
    expect(endRow()).toBeNull()
    expect(barSaid()).toBe('')
  })

  it('a read that fails while held: the hold is released as before, with no outcome, and a later answer invents none', () => {
    held()
    show({ recent: undefined })
    expect(button().textContent).toBe('Tip this line $1')
    expect(endRow()).toBeNull()
    show({ recent: [earlier({ state: 'accepted' })] })
    expect(button().textContent).toBe('Tip this line $1')
    expect(endRow()).toBeNull()
  })

  it('a request gone from the answer with no end: no outcome', () => {
    held()
    show({ recent: [] })
    expect(button().textContent).toBe('Tip this line $1')
    expect(endRow()).toBeNull()
    expect(barSaid()).toBe('')
  })

  it('a request this page sent itself still holds the choice, but is never called an earlier tip; failed, the usual button returns in the same render with its own sentence; accepted, it reads Sent', () => {
    const idle = held(['earlier'])
    expect(status()).toBe('Checking your tip for this.')
    expect(host.textContent).not.toContain('earlier')
    show({ recent: [earlier({ state: 'failed' })] })
    // No clock has moved.
    expect(button().textContent).toBe('Tip this line $1')
    expect(endRow()).toBe('Your tip did not complete.')
    expect(barSaid()).toBe('Your tip did not complete.')
    expect(host.textContent).not.toContain('charged')
    pressWhenHeld(idle)
    show({ recent: [earlier({ requestId: 'again', state: 'pending' })] })
    show({ own: ['earlier', 'again'] })
    expect(status()).toBe('Checking your tip for this.')
    show({ recent: [earlier({ requestId: 'again', state: 'accepted' })] })
    expect(button().textContent).toBe('Sent $1')
    expect(endRow()).toBe('Sent $1. You tipped Tomás.')
    expect(host.textContent).not.toContain('earlier')
  })

  it("the bar's own tip, whose Sent it has shown: a read that still lists it, then ends it, shows nothing more", () => {
    const idle = controller({ target: lineTarget(LINE) })
    facts = {
      recent: [earlier({ requestId: 'mine' })],
      session: 'u1|s',
      own: ['mine'],
      shown: ['mine'],
    }
    show({}, { live: live(idle), passage: LINE })
    expect(button().textContent).toBe('Tip this line $1')
    show({ recent: [earlier({ requestId: 'mine', state: 'accepted' })] })
    expect(button().textContent).toBe('Tip this line $1')
    expect(endRow()).toBeNull()
    expect(barSaid()).toBe('')
    expect(host.textContent).not.toContain('Sent')
  })
})

describe('a throw in the lazy code while a tip is on its way', () => {
  it('keeps "Checking this tip", takes no press, and Try again only reloads the code', () => {
    const retries: number[] = []
    render({
      live: null,
      liveFailed: true,
      heldPhase: { phase: 'sending', requestId: 'r1', amount: money(100) },
      onRetryLive: () => void retries.push(1),
    })
    expect(text()).toContain('Checking this tip $1')
    expect(text()).not.toContain('did not load')
    expect(text()).not.toContain('not charged')
    expect(button()).toBeNull()
    // The button reloads the code only, and says so: never "Try again".
    expect(text()).not.toContain('Try again')
    const retry = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Reload tip details'
    )!
    expect(retry).toBeDefined()
    act(() => retry.click())
    expect(retries).toEqual([1])
    // Reloaded, the control is drawn idle: still checking, still no press.
    render({ live: live(controller()), liveFailed: false })
    expect(text()).toContain('Checking this tip $1')
    expect(button()).toBeNull()
  })
})

describe('rule 4: the button names its amount', () => {
  it('states the controller amount, and the line target', () => {
    render({ live: live(controller({ amount: money(250) })), passage: LINE })
    expect(text()).toContain('Tip this line')
    expect(text()).toContain('$2.50')
  })
  it('before the layer, states the server offer', () => {
    render({ live: null })
    expect(text()).toContain('Tip Tomás')
    expect(text()).toContain('$1')
  })
})

describe('a balance and this device not set up: the key check decides', () => {
  const deviceLive = (
    keyHold: LiveTipValue['keyHold'],
    over: { keyCause?: LiveTipValue['keyCause']; available?: unknown } = {}
  ): LiveTipValue => ({
    ...live(controller({ unavailable: 'device' })),
    balance: {
      status: 'ready',
      limits: null,
      available: 'available' in over ? over.available : money(500),
    } as never,
    keyHold,
    keyCause: over.keyCause ?? null,
  })
  const held = () =>
    host.querySelector<HTMLButtonElement>('[data-when="held"] button')!
  let opened: string[]
  let openedProps: Record<string, unknown>[]
  let assigned: string[]
  beforeEach(async () => {
    opened = []
    openedProps = []
    assigned = []
    const { sheetStack } = await import('@/shell/sheetStack')
    vi.spyOn(sheetStack, 'open').mockImplementation(((
      id: string,
      props: Record<string, unknown>
    ) => {
      opened.push(id)
      openedProps.push(props)
    }) as never)
    vi.spyOn(window.location, 'assign').mockImplementation((href) => {
      assigned.push(String(href))
    })
  })
  afterEach(() => vi.restoreAllMocks())

  it('while the check runs, the set-up words stay and a press waits for the answer', async () => {
    render({ live: deviceLive('checking'), passage: LINE })
    expect(held().textContent).toBe('Set up to tip $1')
    act(() => held().click())
    expect(opened).toEqual([])
    expect(assigned).toEqual([])
    // The answer: cannot. The waiting press opens the choices.
    render({ live: deviceLive('no') })
    expect(opened).toEqual(['read-no-key-tip'])
  })

  it('"yes": the set-up', async () => {
    render({ live: deviceLive('yes'), passage: LINE })
    expect(held().textContent).toBe('Set up to tip $1')
    // The set-up opens in place, on this page.
    act(() => held().click())
    expect(opened).toEqual(['quick-tips'])
    expect(assigned).toEqual([])
  })

  it('"no": the tip words, and the press opens the choices, never a set-up', async () => {
    render({ live: deviceLive('no'), passage: LINE })
    expect(held().textContent).toBe('Tip this line $1')
    act(() => held().click())
    expect(opened).toEqual(['read-no-key-tip'])
    expect(assigned).toEqual([])
  })

  it('"unknown" (not checked): the set-up, never the choices', () => {
    render({ live: deviceLive('unknown'), passage: LINE })
    expect(held().textContent).toBe('Set up to tip $1')
    act(() => held().click())
    expect(opened).toEqual(['quick-tips'])
  })

  it('a waiting press acts once: a later answer opens nothing more', () => {
    render({ live: deviceLive('checking'), passage: LINE })
    act(() => held().click())
    render({ live: deviceLive('no') })
    expect(opened).toEqual(['read-no-key-tip'])
    // The check runs again for another device kind and answers again.
    render({ live: deviceLive('checking') })
    render({ live: deviceLive('no') })
    expect(opened).toEqual(['read-no-key-tip'])
  })

  it('a waiting press opens nothing once the bar no longer offers the set-up', () => {
    render({ live: deviceLive('checking'), passage: LINE })
    act(() => held().click())
    // The reader's state moved on (signed out, a key made, ...).
    render({
      live: { ...deviceLive('no'), tip: controller({ unavailable: null }) },
    })
    expect(opened).toEqual([])
    expect(assigned).toEqual([])
    // Never silent: the bar says nothing was sent.
    expect(text()).toContain('Nothing sent')
  })

  it('another reader signing in while a press waits: it opens nothing for them', async () => {
    const KEY = '__convexAuthJWT_httpsxconvexcloud'
    const token = (sub: string) =>
      `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
    const { paymentsStore } = await import('@/lib/payments/store')
    process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
    localStorage.setItem(KEY, token('u1|s1'))
    act(() => paymentsStore.readSession())
    try {
      render({ live: deviceLive('checking'), passage: LINE })
      act(() => held().click())
      // Another reader's token in this browser before the answer.
      localStorage.setItem(KEY, token('u2|s2'))
      act(() => paymentsStore.readSession())
      render({ live: deviceLive('no') })
      act(() => vi.advanceTimersByTime(6000))
      expect(opened).toEqual([])
      expect(assigned).toEqual([])
    } finally {
      localStorage.removeItem(KEY)
      act(() => paymentsStore.readSession())
      delete process.env.NEXT_PUBLIC_CONVEX_URL
    }
  })

  it('after one press ran out its wait, the next press waits again', async () => {
    render({ live: deviceLive('checking'), passage: LINE })
    act(() => held().click())
    act(() => vi.advanceTimersByTime(5100))
    expect(held().hasAttribute('data-loading')).toBe(false)
    act(() => vi.advanceTimersByTime(500))
    act(() => held().click())
    act(() => vi.advanceTimersByTime(100))
    // Still waiting for the check: the wait's own limit starts afresh.
    expect(held().hasAttribute('data-loading')).toBe(true)
  })

  it('a check that never answers holds the press 5 s at most, then the set-up', async () => {
    render({ live: deviceLive('checking'), passage: LINE })
    act(() => held().click())
    act(() => vi.advanceTimersByTime(4900))
    expect(opened).toEqual([])
    act(() => vi.advanceTimersByTime(200))
    // The set-up opens in place, on this page.
    expect(opened).toEqual(['quick-tips'])
    expect(assigned).toEqual([])
  })

  it('the sheet gets the cause, and the balance words unless the balance is $0', () => {
    render({
      live: deviceLive('no', { keyCause: 'no-storage', available: null }),
      passage: LINE,
    })
    act(() => held().click())
    expect(openedProps[0]).toMatchObject({ cause: 'no-storage', funded: true })
    // Above $0 but under the tip: still the balance words.
    render({
      live: deviceLive('no', { keyCause: 'no-lock', available: money(50) }),
    })
    act(() => vi.advanceTimersByTime(500))
    act(() => held().click())
    expect(openedProps[1]).toMatchObject({ cause: 'no-lock', funded: true })
    render({ live: deviceLive('no', { available: money(0) }) })
    act(() => vi.advanceTimersByTime(500))
    act(() => held().click())
    expect(openedProps[2]).toMatchObject({ cause: null, funded: false })
  })
})

describe("the choices sheet's title", () => {
  it('names the line, or the writer when no line is chosen', async () => {
    const { declaredSheet } = await import('@/shell/sheets')
    const title = declaredSheet('read-no-key-tip')!.title as (
      p: unknown
    ) => string
    const base = {
      amount: { cents: 100, display: '$1' },
      writerFirstName: 'Tomás',
    }
    expect(title({ ...base, line: 'A line.' })).toBe('Tip this line $1')
    expect(title({ ...base, line: null })).toBe('Tip Tomás $1')
    expect(title({ ...base, line: null, amount: null })).toBe('Tip Tomás')
  })
})

describe('the article state unknown (a failed live read): no new tip', () => {
  it('after a refusal, no Try again and no send', () => {
    const tip = controller({
      state: { phase: 'failed', code: 'TAB_DAILY_LIMIT', amount: money(100) },
    })
    render({ live: live(tip), closed: true })
    const held = host.querySelector('[data-when="held"]') as HTMLElement
    expect(held.textContent).toContain('Tipping is not available now.')
    expect(held.querySelector('button')).toBeNull()
    expect(tip.tip).not.toHaveBeenCalled()
  })

  it('signed out, the line takes the place of the link to sign in', () => {
    reading.value = { auth: 'signed-out', available: null, status: 'ready' }
    render({ closed: false })
    const out = host.querySelector('[data-when="signed-out"]') as HTMLElement
    expect(out.querySelector('a.qt-read__signin')).not.toBeNull()
    render({ closed: true })
    expect(out.textContent).toBe('Tipping is not available now.')
    expect(out.querySelector('a, button')).toBeNull()
  })

  it('a tip on its way keeps its own phase to the end', () => {
    const sending = controller({
      state: { phase: 'sending', requestId: 'r1', amount: money(100) },
    })
    render({ live: live(sending), closed: true })
    expect(text()).toContain('Sending')
    render({
      live: live(
        controller({
          state: { phase: 'sent', requestId: 'r1', amount: money(100) },
        })
      ),
      closed: true,
    })
    expect(text()).toContain('Sent')
  })

  it('a press that reaches the bar while closed sends nothing', () => {
    const tip = controller()
    render({ live: live(tip) })
    const button = host.querySelector<HTMLElement>(
      '[data-when="held"] .qt-tip__button'
    )!
    // Closed between the paint and the press.
    render({ live: live(tip), closed: true })
    act(() => button.click())
    expect(tip.tip).not.toHaveBeenCalled()
  })
})
