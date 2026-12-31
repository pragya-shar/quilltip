// @vitest-environment happy-dom
// The account's tips are stopped (a passkey of it is being removed, or one
// changed outside Quilltip): one line stands in the tip button's place and
// says where the reason is; the balance is "in your balance", and the way to
// it stands with no figure too. A tip on its way keeps its words to its end,
// a press the stop met is answered, and the button that comes back by itself
// takes no press for a moment.
import { Fragment, act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
  process.env.NEXT_PUBLIC_WALLET_TIP = 'on'
})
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
const FIGURE = {
  cents: 1840,
  display: '≈ $18.40',
  spoken: 'about 18 dollars 40',
}
const reading = vi.hoisted(() => ({
  value: { auth: 'signed-in', available: null, status: 'ready' } as {
    auth: string
    available: object | null
    status: string
  },
}))
vi.mock('@/shell/balance', () => ({ useBalanceReading: () => reading.value }))
// "Tip from wallet" loads after the page and asks the Convex client for its
// open tip. No client stands here: no tip is open, and nothing is recorded.
// The action is drawn the same way whether its code came early or late.
vi.mock('convex/react', async (original) => ({
  ...(await original<typeof import('convex/react')>()),
  useConvex: () => null,
  useMutation: () => async () => null,
  useQuery: () => undefined,
}))
const opened = vi.hoisted(() => [] as string[])
vi.mock('@/shell/sheetStack', async (original) => {
  const real = await original<typeof import('@/shell/sheetStack')>()
  return {
    ...real,
    sheetStack: {
      ...real.sheetStack,
      get: real.sheetStack.get,
      subscribe: real.sheetStack.subscribe,
      open: (id: string) => void opened.push(id),
    },
  }
})

import '@/components/read/BalanceCaption'
import { TipBar } from '@/components/read/TipBar'
import { heldWays } from '@/components/read/heldWays'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { LiveTipValue } from '@/components/read/LiveTip'
import { refusalWords } from '@/components/read/refusalWords'
import { sentWords } from '@/components/read/sentWords'
import { useSlotWatch } from '@/components/read/slotWatch'
import { tipOutcome } from '@/components/read/tipOutcome'
import { tipStops } from '@/components/read/tipStops'
import { TIP_FINAL_REFUSAL_SHORT } from '@/system/money/tipNote'
import { TIPPING_STOPPED } from '@/components/pocket/stoppedWords'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { lineActsFirst, noKeep } from './lineActsFirst'

lineActsFirst()

/** A tap that a hold took and the next one are one gesture for this long:
 * the second is no tip either (the bar's double-press guard). */
const DOUBLE_TAP_MS = 400
const ARTICLE_ID = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345' as never
const ARTICLE = {
  id: ARTICLE_ID,
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  walletTippable: false,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
}
const money = (cents: number) => ({ cents, display: formatMoney(cents) })
const short = (m: { cents: number; display: string }) => ({
  ...m,
  display: formatMoney(m.cents, { short: true }),
})
const FIRST = {
  control: true,
  known: true,
  offer: { amount: money(100), short: { cents: 100, display: '$1' } },
}
const LINE = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine

const STOPPED = `${TIPPING_STOPPED}. See your balance.`
const UNSENT = `Nothing was sent. ${STOPPED}`
/** Where "Tip from wallet" stands under it. */
const FROM_BALANCE = 'Tips from your balance are on hold.'
const STOP = 'passkey-change' as const

function controller(over: Partial<TipController> = {}): TipController {
  return {
    state: { phase: 'idle' },
    amount: money(100),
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
/** The money layer's report. `closed`: the balance says tips are stopped,
 * by default as the controller does. */
function live(
  tip: TipController,
  more: Partial<LiveTipValue> = {},
  closed = tip.unavailable === STOP
): LiveTipValue {
  return {
    tip,
    balance: {
      status: 'ready',
      limits: null,
      ...(closed ? { backupClosed: { mode: 'wait', cause: 'removal' } } : {}),
    } as never,
    short,
    outcome: tip.state.phase === 'failed' ? tipOutcome(tip.state.code) : null,
    refusal:
      tip.state.phase === 'failed' && tipOutcome(tip.state.code) === 'refused'
        ? refusalWords(tip.state.code, {
            amount: '$1',
            writer: 'Tomás',
            canAdd: false,
            canSetUp: false,
          })
        : null,
    keyHold: 'unknown',
    keyCause: null,
    ways: heldWays,
    words: { [STOP]: STOPPED },
    stop: (wallet, unsent) =>
      wallet
        ? `${unsent ? 'Nothing was sent. ' : ''}${FROM_BALANCE}`
        : unsent
          ? UNSENT
          : STOPPED,
    sent: (m, writer) => sentWords(short(m), writer),
    ...more,
  }
}

let root: Root
let host: HTMLElement
type Props = {
  live: LiveTipValue | null
  passage: ChosenLine | null
  article: typeof ARTICLE
}
let props: Props
/** What `LiveTip` does for the slot, for as long as it is on the page. */
function MoneyCode() {
  useSlotWatch()
  return null
}
function render(over: Partial<Props>) {
  props = { ...props, ...over }
  act(() =>
    root.render(
      createElement(
        Fragment,
        null,
        props.live ? createElement(MoneyCode, { key: 'code' }) : null,
        createElement(TipBar, {
          key: 'bar',
          firstPaint: FIRST as never,
          keep: noKeep,
          onLockChange: () => {},
          onSent: () => {},
          ...props,
          article: props.article as never,
        })
      )
    )
  )
}
const slot = () => host.querySelector('[data-when="held"]')!
const line = () => slot().querySelector<HTMLElement>('.qt-read__dock-line')
const button = () =>
  slot().querySelector<HTMLButtonElement>('button.qt-tip__button')
const caption = () =>
  host.querySelector<HTMLButtonElement>('.qt-balance-caption__open')
const said = () => host.querySelector('.qt-read__said')!.textContent
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const click = () => act(() => button()!.click())

beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  reading.value = { auth: 'signed-in', available: FIGURE, status: 'ready' }
  opened.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  props = { live: live(controller()), passage: null, article: ARTICLE }
  render({})
  // The caption's code, and its draw.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  vi.useFakeTimers()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('while the account’s tips are stopped', () => {
  it('a line stands in the button’s place, with where the reason is, said once', () => {
    render({ live: live(controller({ unavailable: STOP })) })
    expect(line()?.textContent).toBe(STOPPED)
    expect(slot().querySelector('button, a')).toBeNull()
    expect(said()).toBe(STOPPED)
    // The word for a pause of tipping for everybody is not used.
    expect(host.textContent).not.toMatch(/paused|busy/i)
  })

  it('where a wallet can still tip the article, it is about the balance alone', () => {
    const article = { ...ARTICLE, walletTippable: true }
    render({ article, live: live(controller({ unavailable: STOP })) })
    expect(line()?.textContent).toBe(FROM_BALANCE)
    expect(said()).toBe(FROM_BALANCE)
    const state = {
      phase: 'failed',
      code: 'TAB_NOT_READY',
      amount: money(100),
    } as const
    render({ live: live(controller({ state })) })
    render({ live: live(controller({ state, unavailable: STOP })) })
    expect(line()?.textContent).toBe(`Nothing was sent. ${FROM_BALANCE}`)
  })

  it('so for a chosen line, and with no money that fits a tip', () => {
    render({
      passage: LINE,
      live: live(
        controller({
          unavailable: STOP,
          amount: null,
          amounts: [],
          blocked: 'balance',
        })
      ),
    })
    expect(line()?.textContent).toBe(STOPPED)
    expect(slot().querySelector('button, a')).toBeNull()
  })

  it('the figure is in the balance, not ready to tip; without a stop it is as before', () => {
    expect(caption()?.textContent).toContain('ready to tip')
    expect(caption()?.getAttribute('aria-label')).toBe(
      'about 18 dollars 40 ready to tip. Open balance'
    )
    render({ live: live(controller({ unavailable: STOP })) })
    expect(caption()?.textContent).toContain('$18.40')
    expect(caption()?.textContent).toContain('in your balance')
    expect(host.textContent).not.toContain('ready to tip')
    expect(caption()?.getAttribute('aria-label')).toBe(
      'about 18 dollars 40 in your balance. Open balance'
    )
  })

  it('on the reader’s own article the figure says so too', () => {
    render({ live: live(controller({ unavailable: 'own-article' }), {}, true) })
    expect(line()?.textContent).toBe('This is your article.')
    expect(caption()?.textContent).toContain('in your balance')
  })

  it('with no figure the way to the balance stands, and opens it', () => {
    reading.value = {
      auth: 'signed-in',
      available: null,
      status: 'unavailable',
    }
    render({ live: live(controller()) })
    expect(caption()).toBeNull()
    render({ live: live(controller({ unavailable: STOP })) })
    expect(caption()?.textContent).toBe('Balance')
    expect(caption()?.getAttribute('aria-label')).toBe('Balance. Open balance')
    act(() => caption()!.click())
    expect(opened).toEqual(['pocket'])
  })

  it('an article that takes no tip from a balance says that first', () => {
    render({
      live: live(controller({ unavailable: 'not-tippable' }), {}, true),
    })
    expect(slot().textContent).toBe('Tips are not on for this article.')
    expect(caption()).toBeNull()
  })
})

describe('a press the stop met', () => {
  const REFUSED = {
    phase: 'failed',
    code: 'TAB_NOT_READY',
    amount: money(100),
  } as const

  it('refused first, then the stop is read: the line, with nothing sent, for the refusal and its Try again', () => {
    render({ live: live(controller({ state: REFUSED })) })
    expect(host.textContent).toContain('Tipping is busy right now.')
    expect(button()?.textContent).toContain('Try again')
    const stopped = controller({ state: REFUSED, unavailable: STOP })
    render({ live: live(stopped) })
    expect(line()?.textContent).toBe(UNSENT)
    expect(host.textContent).not.toContain('Tipping is busy right now.')
    expect(host.textContent).not.toContain('Try again')
    expect(said()).toBe(UNSENT)
    // The refusal is let go: it does not come back with the button.
    expect(stopped.reset).toHaveBeenCalledTimes(1)
    render({ live: live(controller({ unavailable: STOP })) })
    expect(line()?.textContent).toBe(UNSENT)
    const back = controller()
    render({ live: live(back) })
    expect(line()).toBeNull()
    expect(host.textContent).not.toContain('Tipping is busy right now.')
    expect(button()?.textContent).toContain('Nothing sent. Tap to tip')
    wait(SELF_CLOSE_HOLD_MS)
    click()
    expect(back.tip).toHaveBeenCalledTimes(1)
  })

  it('the stop is read while it sends, then it is refused: the same end', () => {
    const sending = {
      phase: 'sending',
      requestId: 'r1',
      amount: money(100),
    } as const
    render({ live: live(controller({ state: sending, unavailable: STOP })) })
    expect(line()).toBeNull()
    render({ live: live(controller({ state: REFUSED, unavailable: STOP })) })
    expect(line()?.textContent).toBe(UNSENT)
  })

  it('a refusal no retry can change, then the stop: the line alone, and why again after it', () => {
    const final = {
      phase: 'failed',
      code: 'STOPPED_wrong_tab',
      amount: money(100),
      final: 'mismatch',
    } as const
    render({ live: live(controller({ state: final })) })
    expect(button()?.textContent).toContain('Keep reading')
    render({ live: live(controller({ state: final, unavailable: STOP })) })
    render({ live: live(controller({ unavailable: STOP })) })
    expect(line()?.textContent).toBe(UNSENT)
    expect(host.textContent).not.toContain(TIP_FINAL_REFUSAL_SHORT)
    expect(said()).toBe(UNSENT)
    render({ live: live(controller()) })
    expect(host.textContent).toContain(TIP_FINAL_REFUSAL_SHORT)
    expect(button()?.getAttribute('aria-disabled')).toBe('true')
    // The stop of that article is this case's own.
    tipStops.follow('another reader')
    tipStops.follow(null)
  })

  it('a press still waiting for the page is never sent, and is answered', () => {
    render({ live: null })
    click()
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    const stopped = controller({ unavailable: STOP })
    render({ live: live(stopped) })
    expect(line()?.textContent).toBe(UNSENT)
    // No words that ask for a tap while there is no button to tap.
    expect(said()).toBe(UNSENT)
    expect(host.querySelector('[data-taken]')).toBeNull()
    // Over within the time a press may wait: still not sent by itself.
    const back = controller()
    render({ live: live(back) })
    wait(20_000)
    expect(stopped.tip).not.toHaveBeenCalled()
    expect(back.tip).not.toHaveBeenCalled()
    expect(button()?.textContent).toContain('Nothing sent. Tap to tip')
  })
})

describe('a press that waits for this phone’s key check', () => {
  it('opens no set-up once the stop is read, and is answered', () => {
    const openQuickTips = vi.fn()
    const openNoKeyChoices = vi.fn()
    const ways = { ...heldWays, openQuickTips, openNoKeyChoices }
    const more = { ways, keyHold: 'checking', devicePress: () => null } as const
    render({ live: live(controller({ unavailable: 'device' }), more) })
    act(() => slot().querySelector('button')!.click())
    render({
      live: live(controller({ unavailable: STOP }), { ...more, keyHold: 'no' }),
    })
    expect(line()?.textContent).toBe(UNSENT)
    wait(20_000)
    expect(openQuickTips).not.toHaveBeenCalled()
    expect(openNoKeyChoices).not.toHaveBeenCalled()
  })
})

describe('a tip on its way when the stop comes', () => {
  const amount = money(100)
  it.each([
    ['sending', { phase: 'sending', requestId: 'r1', amount }, 'Sending'],
    [
      'being checked',
      { phase: 'checking', requestId: 'r1', amount },
      'Checking',
    ],
    ['not known yet', { phase: 'failed', code: 'FIXTURE', amount }, 'Checking'],
    ['accepted', { phase: 'sent', requestId: 'r1', amount }, 'Sent'],
  ] as const)('%s: it keeps its words, then the line', (_, state, words) => {
    render({ live: live(controller({ state })) })
    const before = button()?.textContent
    expect(before).toContain(words)
    render({ live: live(controller({ state, unavailable: STOP })) })
    expect(button()?.textContent).toBe(before)
    expect(slot().textContent).not.toContain(TIPPING_STOPPED)
    render({ live: live(controller({ unavailable: STOP })) })
    expect(line()?.textContent).toBe(STOPPED)
  })

  it('an earlier one with no outcome yet too', () => {
    const heldChoice = { face: 'checking', said: 'Checking it.' } as const
    render({ live: live(controller({ unavailable: STOP }), { heldChoice }) })
    expect(button()?.textContent).toContain('Checking')
    expect(button()?.getAttribute('aria-disabled')).toBe('true')
    render({ live: live(controller({ unavailable: STOP })) })
    expect(line()?.textContent).toBe(STOPPED)
  })

  it('one that could not be confirmed keeps its way to the balance', () => {
    const state = { phase: 'unconfirmed', requestId: 'r1', amount } as const
    render({ live: live(controller({ state })) })
    const before = slot().textContent
    render({ live: live(controller({ state, unavailable: STOP })) })
    expect(slot().textContent).toBe(before)
    wait(2000)
    click()
    expect(opened).toEqual(['pocket'])
  })

  it('one found by its receipt keeps that, and its button sends nothing', () => {
    const state = {
      phase: 'found',
      receipt: { amount, writerName: 'Tomás Reyes', forWhat: null },
    } as never
    const tip = controller({ state, unavailable: STOP })
    render({ live: live(controller({ state })) })
    const note = slot().querySelector('.qt-tip__note')?.textContent
    expect(note).toBeTruthy()
    render({ live: live(tip) })
    expect(slot().querySelector('.qt-tip__note')?.textContent).toBe(note)
    expect(button()?.textContent).toContain(STOPPED)
    expect(button()?.getAttribute('aria-disabled')).toBe('true')
    wait(2000)
    click()
    expect(tip.tip).not.toHaveBeenCalled()
  })
})

describe('when the stop ends while the reader looks at the bar', () => {
  it('the button that comes by itself takes no press for its first second', () => {
    render({ live: live(controller({ unavailable: STOP })) })
    const back = controller()
    render({ live: live(back) })
    expect(said()).toBe('')
    expect(button()?.textContent).toContain('Tip Tomás')
    click()
    wait(SELF_CLOSE_HOLD_MS - 1)
    click()
    expect(back.tip).not.toHaveBeenCalled()
    wait(DOUBLE_TAP_MS)
    click()
    expect(back.tip).toHaveBeenCalledTimes(1)
  })

  it('focus on the button goes to the line, and back to the button', async () => {
    vi.useRealTimers()
    const settle = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    button()!.focus()
    render({ live: live(controller({ unavailable: STOP })) })
    await settle()
    expect(document.activeElement).toBe(line())
    render({ live: live(controller()) })
    await settle()
    expect(document.activeElement).toBe(button())
  })
})
