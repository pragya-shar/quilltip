// @vitest-environment happy-dom
/**
 * The receipt of a tip kept unsent ("Waiting for you"). Send stands only while
 * a tip can go out and no press on it is without an answer. Where none can,
 * the receipt says that this one was not sent, and why; and it closes only
 * once a press on Send was taken. So no press ends without a word, and none is
 * said to have failed, or is offered again, that may have been sent. Its row
 * says the same at every moment.
 */
import { act, createElement as h, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { ActivitySection } from '@/components/pocket/ActivitySection'
import { activityLists } from '@/components/pocket/activityModel'
import { formatMoney, formatTokenAmount, money } from '@/lib/payments/money'
import { entryFor, pageOutbox, type OutboxEntry } from '@/lib/payments/outbox'
import { pageLoad } from '@/lib/payments/pageLoad'
import { publishTip } from '@/lib/payments/publishTip'
import { reservedTips, reserveTip } from '@/lib/payments/reservedTips'
import { paymentsStore } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import { NO_THANKS } from '@/lib/payments/thanks'
import {
  activityItemOf,
  notSentItemOf,
  sendingItemOf,
} from '@/lib/payments/views'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
} from '@/lib/pocket/types'
import { browserGives } from '../payments/lateLocks'
import { A, tokenNames } from '../payments/sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const SEND = 'Send $1'
const CHECKS = 'Checking your tip'
const WAITS = 'This tip only goes through if you press Send.'
const AGAIN = 'That press didn’t send your tip. Press Send to try again.'
const ASKED = 'You pressed Send. Wait for the result before trying again.'
const READING = 'We’re checking whether you can send this tip.'
const CLOSING =
  'You’re withdrawing your testnet balance. This tip won’t be sent automatically.'
const NONE =
  'You have no testnet balance for tips. This tip won’t be sent automatically.'
const LOW =
  'Your testnet balance doesn’t cover this tip. It won’t be sent automatically.'
const OVER = 'You can’t send this tip now. It won’t be sent automatically.'
const NOT_CHARGED = 'Not sent, not charged'
const NOT_SENT = 'Your earlier tip was not sent. You were not charged.'
const LOST = 'We can’t tell whether this tip was sent.'

const LIMITS = {
  perTip: money(500),
  dailyLeft: money(2_000),
  minTip: money(4),
  defaultTip: money(100),
}
/** A balance that a tip can go out from. */
const OPEN: BalanceView = {
  ...unwiredSource.useBalance(),
  status: 'ready',
  available: money(500),
  pending: money(0),
  device: 'ready',
  deviceReady: true,
  limits: LIMITS,
  settlement: { enabled: true, expectedWithinMs: 60_000, accepting: true },
}
const WITHDRAWN: BalanceView = { ...OPEN, status: 'closing' }
/** One that holds so many cents: every tip here is $1. */
const holding = (cents: number): BalanceView => ({
  ...OPEN,
  available: money(cents),
})

type World = {
  balance: BalanceView
  list: ActivityView['status']
  items: ActivityItem[]
}
let world: World
const listeners = new Set<() => void>()
const subscribe = (changed: () => void) => {
  listeners.add(changed)
  return () => void listeners.delete(changed)
}
const useWorld = <T,>(read: (now: World) => T) =>
  useSyncExternalStore(subscribe, () => read(world))
const views = new WeakMap<World, ActivityView>()
const viewOf = (now: World): ActivityView => {
  const view = views.get(now) ?? {
    status: now.list,
    items: now.items,
    canLoadMore: false,
    loadMore: () => {},
  }
  views.set(now, view)
  return view
}
const source = {
  ...unwiredSource,
  format: {
    money: (cents: number) => formatMoney(cents),
    token: (base: string) => formatTokenAmount(base),
  },
  useBalance: () => useWorld((now) => now.balance),
  useActivity: () => useWorld(viewOf),
}

/** The page's clock, as the guards read it: later in every case. */
let clock = 1_000_000
let cases = 0
let host: HTMLElement
let root: Root
let requestId: string
const { sendWaiting } = paymentsActions
/** The presses that asked to send, and how often the receipt closed. */
let sends: ReturnType<typeof vi.fn<typeof paymentsActions.sendWaiting>>
let closed: number

const entry = (over: Partial<OutboxEntry> = {}) =>
  ({
    requestId,
    load: pageLoad.mark(),
    userId: 'user-a',
    pressedFor: A,
    articleId: 'article-1',
    passage: { text: 'It came with the house.' },
    amountCents: 100,
    createdAt: NOW - 2_000,
    meta: {
      articleTitle: 'Leave It Overnight',
      writerName: 'Theo Park',
      href: '/theo/l',
    },
    ...over,
  }) as unknown as OutboxEntry
/** The tip with nothing signed, and one signed that never left. */
const KINDS = [
  ['unsigned', {}],
  ['signed', { submit: { prepareId: 'p' } as never }],
] as const
let kind: Partial<OutboxEntry> = {}
const waits = () => sendingItemOf(entry({ ...kind, waiting: true }), NOW)
const onItsWay = () => sendingItemOf(entry(kind), NOW)
const asked = () => sendingItemOf(entry({ ...kind, leftover: true }), NOW)
const accepted = () =>
  activityItemOf(
    {
      id: 'receipt-1',
      requestId,
      role: 'reader',
      counterparty: { name: 'Theo Park', username: 'theo' },
      article: {
        id: 'article-1',
        title: 'Leave It Overnight',
        slug: 'l',
        authorUsername: 'theo',
      },
      passage: null,
      amountCents: 100,
      netCents: 97.5,
      paidCents: 0,
      paidNetCents: 0,
      feeCents: 2.5,
      unpaidCents: 100,
      unpaidNetCents: 97.5,
      state: 'accepted',
      notPaidReason: null,
      at: NOW,
      txHash: null,
      baseUnits: { token: 'XLM', gross: '10000000', net: '9750000' },
    } as never,
    NOW
  )

/** One frame, as the button's own hold counts from it. */
const frame = () =>
  new Promise<void>((done) => requestAnimationFrame(() => done()))
/** Something changes by itself, `after` ms from now. */
const later = (after: number, patch: Partial<World> | (() => void)) => {
  clock += after
  return act(async () => {
    if (typeof patch === 'function') patch()
    else {
      world = { ...world, ...patch }
      listeners.forEach((changed) => changed())
    }
    await frame()
  })
}
/** What the payments engine does with a press on Send, on the page's own store
 * and outbox (PaymentsEngine.tsx, lib/payments/publishTip.ts): it takes the
 * press, and the press waits for the lock of its page load. */
let unlock: () => boolean
const engineTakes = () => {
  expect(paymentsActions.takeWaiting(A)).toMatchObject([{ requestId }])
  unlock = reserveTip(entry({ ...kind, waiting: true }))
}
/** Its tip is written to be sent, or nothing of it is. */
const writes = () => {
  unlock()
  const sent = entry(kind)
  pageOutbox().put(sent, true)
  paymentsActions.wroteWaiting(sent)
}
const letsGo = () => {
  unlock()
  paymentsActions.missWaiting(requestId, A)
}
const written = () => {
  engineTakes()
  writes()
}
const notTaken = () => {
  engineTakes()
  letsGo()
}
/** The answer to an earlier prepare of the tip comes late and gives it a new
 * id (`renameRequest`, lib/payments/send-queue.ts). What was signed under the
 * old one is not sent under the new one. */
const renames = () => {
  const from = requestId
  const first = kind.originId ?? from
  requestId = `${from}-again`
  kind = {
    ...kind,
    originId: first,
    pastIds: [...(kind.pastIds ?? []), from].filter((id) => id !== first),
    submit: undefined,
  }
  pageOutbox().update(from, { requestId, ...kind })
}
/** The list as it is from now on, in the same frame as what comes with it. */
const listed = (...items: ActivityItem[]) => {
  world = { ...world, items }
  listeners.forEach((changed) => changed())
}
const goesOut = () => {
  written()
  listed(onItsWay())
}
/** The tip is over, and its list says so in a row of its own, under the id the
 * tip had last (`endEarlier`, PaymentsEngine.tsx). */
const ends = (outcome?: Parameters<typeof notSentItemOf>[1]) => {
  const last = entry(kind)
  pageOutbox().remove(requestId)
  listed(notSentItemOf(last, outcome))
}

/** The receipt; with `stays` false as it leaves, still mounted. */
const open = (item: ActivityItem = waits(), stays = true) =>
  act(async () => {
    root.render(
      h(
        PocketSourceContext.Provider,
        { value: source as never },
        h(Receipt, {
          props: { item },
          close: () => void (closed += 1),
          open: stays,
        })
      )
    )
    await frame()
  })
/** The receipt, long enough after it opened for any press to count. */
const opened = async (patch: Partial<World> = {}) => {
  pageOutbox().put(entry({ ...kind, waiting: true }), true)
  world = { balance: OPEN, list: 'ready', items: [waits()], ...patch }
  await open()
  clock += 5_000
}

const button = () =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === SEND)
const said = () =>
  [...host.querySelectorAll('.qt-pocket__fine')].map((p) => p.textContent)
const status = () =>
  [...host.querySelectorAll('dt')].find((dt) => dt.textContent === 'Status')
    ?.nextElementSibling?.textContent
const labels = () =>
  [...host.querySelectorAll('dt')].map((dt) => dt.textContent)
const readMore = () => host.querySelector('.qt-pocket__article a')!
/** What a screen reader stands on, as long as it is in the page. */
const focused = () =>
  host.contains(document.activeElement)
    ? document.activeElement!.textContent
    : null

const dispatch = (on: EventTarget, type: string, detail = 0) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    detail,
  })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  on.dispatchEvent(event)
}
const key = (on: EventTarget, type: string, name: string) => {
  const event = new KeyboardEvent(type, { key: name, bubbles: true })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  on.dispatchEvent(event)
}
/** A button of the page under the receipt, and Enter on it `after` ms from
 * now. */
const beneath = () => {
  const under = document.body.appendChild(document.createElement('button'))
  onTestFinished(() => under.remove())
  const pressed = vi.fn()
  under.addEventListener('click', pressed)
  const enter = (after = 0) => {
    clock += after
    key(under, 'keydown', 'Enter')
    dispatch(under, 'click')
  }
  return { pressed, enter }
}
/** A finger's tap on `on`, `after` ms from now, down for `held` ms. */
const tap = (on: Element, after = 0, held = 0) => {
  clock += after
  return act(async () => {
    dispatch(on, 'pointerdown')
    clock += held
    dispatch(on, 'pointerup')
    dispatch(on, 'click', 1)
    await frame()
  })
}

beforeEach(() => {
  cases += 1
  clock += 1_000_000
  requestId = `request-${cases}`
  kind = {}
  closed = 0
  listeners.clear()
  localStorage.clear()
  tokenNames(A)
  paymentsStore.setAuth('signed-in')
  paymentsActions.claim(A)
  sends = vi.fn<typeof paymentsActions.sendWaiting>((...press) =>
    sendWaiting(...press)
  )
  vi.spyOn(paymentsActions, 'sendWaiting').mockImplementation(sends)
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(Date, 'now').mockImplementation(() => NOW + clock)
  // Shown, as the page's own test for where focus can go asks.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    {},
  ] as never)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(() => root.unmount())
  host.remove()
  pageLoad.renew()
  paymentsStore.setAuth('signed-out')
  tokenNames(null)
  vi.restoreAllMocks()
})

describe.each(KINDS)('a waiting tip, %s', (_name, of) => {
  beforeEach(() => {
    kind = of
  })

  it('that can go out: one press sends it once, and the receipt closes as it is taken', async () => {
    await opened()
    expect([status(), said()]).toEqual(['Waiting for you', [WAITS]])
    await tap(button()!)
    expect(sends).toHaveBeenCalledTimes(1)
    expect(closed).toBe(0)
    // Until its answer it is asked about, and there is no other press.
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    await later(100, goesOut)
    expect(closed).toBe(1)
    expect(sends).toHaveBeenCalledTimes(1)
  })

  it('opened while the balance is being withdrawn: no Send, and the reason', async () => {
    await opened({ balance: WITHDRAWN })
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [CLOSING]])
    // It took nothing from the balance.
    expect(labels()).not.toContain('From')
  })

  it('the withdrawal comes while the receipt is open: Send goes, and its focus goes to the reason', async () => {
    await opened()
    act(() => button()!.focus())
    await later(0, { balance: WITHDRAWN })
    expect(button()).toBeUndefined()
    expect(said()).toEqual([CLOSING])
    expect(document.activeElement?.textContent).toBe(CLOSING)
    expect(sends).not.toHaveBeenCalled()
  })

  it('the withdrawal comes between a press and its answer: "not sent" only once that is known', async () => {
    await opened()
    await tap(button()!)
    await later(20, { balance: WITHDRAWN })
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    await later(20, notTaken)
    expect(closed).toBe(0)
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [CLOSING]])
  })

  it('another tab spends the balance while Send has the focus: Send goes, and its focus goes to the reason', async () => {
    await opened()
    act(() => button()!.focus())
    await later(0, { balance: holding(99) })
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [LOW]])
    expect(focused()).toBe(LOW)
    // It took nothing from the balance, and nothing went out.
    expect(labels()).not.toContain('From')
    expect(sends).not.toHaveBeenCalled()
  })

  it('another tab spends the balance between a press and its answer: "not sent" only once that is known', async () => {
    await opened()
    await tap(button()!)
    await later(20, { balance: holding(99) })
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    await later(20, notTaken)
    expect(closed).toBe(0)
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [LOW]])
  })

  it('a balance that covers it once: its own press, which takes the figure to zero, goes out', async () => {
    await opened({ balance: holding(100) })
    await tap(button()!)
    await later(20, { balance: holding(0) })
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    await later(20, goesOut)
    expect(closed).toBe(1)
    expect(sends).toHaveBeenCalledTimes(1)
  })

  it('ended with no row of its own while the balance does not cover it: the reason stays', async () => {
    await opened({ balance: holding(99) })
    await later(1_000, () => {
      pageOutbox().remove(requestId)
      listed()
    })
    expect([status(), said()]).toEqual(['Not sent', [LOW]])
  })

  it('too old to be sent while Send has the focus: Send goes, and its focus goes to the reason', async () => {
    await opened()
    act(() => button()!.focus())
    await later(0, { items: [{ ...waits(), late: true }] })
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [OVER]])
    expect(focused()).toBe(OVER)
  })

  it('a press that was not taken: the receipt says so and offers Send again, held at first', async () => {
    await opened()
    await tap(button()!)
    await later(20, notTaken)
    expect(closed).toBe(0)
    expect([status(), said()]).toEqual(['Waiting for you', [AGAIN]])
    // The second tap of a double tap, and one on its way as Send came back.
    await tap(button()!, 100)
    await tap(button()!, 180)
    expect(sends).toHaveBeenCalledTimes(1)
    await tap(button()!, 1_000)
    expect(sends).toHaveBeenCalledTimes(2)
    // The last press speaks: the mark of the one before it is gone.
    expect(paymentsStore.get().missedSends).toEqual({})
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    await later(20, goesOut)
    expect(closed).toBe(1)
  })

  it.each([120, 300])(
    'a press answered at once with nothing: the second tap %i ms later sends nothing either',
    async (gap) => {
      sends.mockImplementation((...press) => {
        sendWaiting(...press)
        notTaken()
      })
      await opened()
      await tap(button()!)
      expect(said()).toEqual([AGAIN])
      await tap(button()!, gap)
      expect(sends).toHaveBeenCalledTimes(1)
      await tap(button()!, 400)
      expect(sends).toHaveBeenCalledTimes(2)
    }
  )

  // Past its age, or closed because another tip had gone out for the press:
  // Balance has no row for it (`fromBalanceOutcome`, lib/payments).
  it('ended with no row of its own while the receipt is open: no Send, and it was not sent', async () => {
    await opened()
    await later(0, () => {
      pageOutbox().remove(requestId)
      listed()
    })
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [OVER]])
  })

  it.each<[string, Partial<World>]>([
    ['the list does not hold it', { items: [] }],
    ['the list is read again', { list: 'loading', items: [] }],
    ['the list cannot be read', { list: 'unavailable', items: [] }],
    ['the balance is being withdrawn', { balance: WITHDRAWN }],
    ['there is no balance', { balance: { ...OPEN, status: 'none' } }],
    ['the balance is read again', { balance: { ...OPEN, status: 'loading' } }],
    [
      'the balance cannot be read',
      { balance: { ...OPEN, status: 'unavailable' } },
    ],
    [
      'it is withdrawn, and the list does not hold it',
      { balance: WITHDRAWN, items: [] },
    ],
  ])(
    'pressed, no answer yet, and %s: asked about, for as long as it takes',
    async (_when, patch) => {
      await opened()
      await tap(button()!)
      await later(10, engineTakes)
      await later(10, patch)
      for (const wait of [1_000, 60_000, 600_000]) {
        expect([status(), said()]).toEqual([CHECKS, [ASKED]])
        expect(button()).toBeUndefined()
        await later(wait, {})
      }
      expect(closed).toBe(0)
      await later(20, writes)
      expect(closed).toBe(1)
    }
  )

  it('closed by the server in the moment of the press: it was not sent, and it says so', async () => {
    await opened()
    await tap(button()!)
    await later(20, engineTakes)
    await later(20, () => ends())
    // The press still waits for its lock, and finds no tip to send.
    expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
    await later(1_000, letsGo)
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
    expect(closed).toBe(0)
  })

  it('ended with no row of its own in the moment of the press: "not sent" only once the press has its answer', async () => {
    await opened()
    await tap(button()!)
    await later(20, engineTakes)
    await later(20, () => {
      pageOutbox().remove(requestId)
      listed()
    })
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    await later(1_000, letsGo)
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [OVER]])
    expect(closed).toBe(0)
  })

  it('written to be sent, and its list does not say so yet: asked about, with no Send', async () => {
    await opened()
    await tap(button()!)
    // The engine gives the list after the outbox (PaymentsEngine.tsx).
    await later(20, written)
    expect(closed).toBe(1)
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    expect(button()).toBeUndefined()
    await later(0, { items: [onItsWay()] })
    expect(status()).toBe('Sending')
    expect(button()).toBeUndefined()
    expect(sends).toHaveBeenCalledTimes(1)
  })

  it('it closes by itself once the press was taken: for a second no key presses what stood under it', async () => {
    const { pressed, enter } = beneath()
    await opened()
    await tap(button()!)
    await later(2_000, goesOut)
    expect(closed).toBe(1)
    for (const after of [0, 500, 499]) enter(after)
    expect(pressed).not.toHaveBeenCalled()
    enter(1)
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('closed by the reader before the press was taken: it holds no press on the page, and closes nothing more', async () => {
    const { pressed, enter } = beneath()
    await opened()
    await tap(button()!)
    await open(waits(), false)
    await later(100, goesOut)
    expect(closed).toBe(0)
    enter()
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('taken, and ended before a frame showed it on its way: the receipt closes as for every taken press', async () => {
    await opened()
    await tap(button()!)
    await later(20, () => {
      written()
      ends()
    })
    expect(closed).toBe(1)
  })

  it('another tip that waits for its lock, and goes out, says nothing of this one', async () => {
    const other = entry({ requestId: 'request-other', waiting: true })
    pageOutbox().put(other, true)
    await opened()
    let end = () => false
    await later(20, () => void (end = reserveTip(other)))
    expect([status(), said()]).toEqual(['Waiting for you', [WAITS]])
    await tap(button()!, 1_000)
    await later(20, () => {
      end()
      pageOutbox().update('request-other', { waiting: undefined })
    })
    expect(closed).toBe(0)
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    // Its own turn.
    await later(20, goesOut)
    expect(closed).toBe(1)
  })

  it('a tip of this reader that another page load has taken over is not a press that was taken', async () => {
    await opened()
    await tap(button()!)
    await later(20, () => {
      pageOutbox().takeOver(requestId)
      listed(asked())
    })
    expect(closed).toBe(0)
    expect([status(), button()]).toEqual([CHECKS, undefined])
  })

  it('opened again while a press on it is still under way: no second Send', async () => {
    await opened()
    await tap(button()!)
    await act(() => root.render(null))
    await open()
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    // It goes on its way: this receipt sent nothing, so it stays.
    await later(20, goesOut)
    expect(status()).toBe('Sending')
    expect(closed).toBe(0)
  })

  it('the page was put away after the press: only its outcome is asked, and the receipt says so', async () => {
    await opened()
    await tap(button()!)
    await later(5_000, () => {
      pageLoad.renew()
      listed(asked())
    })
    expect(closed).toBe(0)
    expect(button()).toBeUndefined()
    expect(status()).toBe(CHECKS)
  })

  /** Signed, and stopped before it left (`holdIfUnsent`, send-queue.ts). */
  const comesBack = () => {
    pageOutbox().update(requestId, { waiting: true })
    listed(waits())
  }

  it('taken, then kept unsent again as it could not leave: Send stands again, and one press sends it', async () => {
    await opened()
    await tap(button()!)
    await act(() => root.render(null))
    await open()
    await later(1_000, goesOut)
    expect(button()).toBeUndefined()
    await later(3_000, comesBack)
    expect([status(), said()]).toEqual(['Waiting for you', [WAITS]])
    await tap(button()!, 1_000)
    expect(sends).toHaveBeenCalledTimes(2)
  })

  it('taken and kept unsent again while no row and no receipt was drawn: Send stands again', async () => {
    await opened()
    await tap(button()!)
    await act(() => root.render(null))
    await later(1_000, goesOut)
    await later(3_000, comesBack)
    await open()
    expect([status(), said()]).toEqual(['Waiting for you', [WAITS]])
    await tap(button()!, 5_000)
    expect(sends).toHaveBeenCalledTimes(2)
  })

  it('the press goes and leaves the focus on the words, which say what comes of it', async () => {
    await opened()
    const words = () => host.querySelector('.qt-pocket__add .qt-pocket__fine')!
    expect(words().getAttribute('aria-live')).toBeNull()
    act(() => button()!.focus())
    await act(async () => {
      key(button()!, 'keydown', 'Enter')
      dispatch(button()!, 'click')
    })
    expect(document.activeElement).toBe(words())
    expect(words().getAttribute('aria-live')).toBe('polite')
    await later(20, notTaken)
    expect(document.activeElement).toBe(words())
    expect(words().textContent).toBe(AGAIN)
  })

  it('closed by the server while Send has the focus: the sentence says it was not sent, and has the focus', async () => {
    await opened()
    act(() => button()!.focus())
    await later(20, () => ends())
    expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
    expect(focused()).toBe(NOT_SENT)
    expect(button()).toBeUndefined()
    expect(labels()).not.toContain('From')
    expect(sends).not.toHaveBeenCalled()
    expect(closed).toBe(0)
  })

  it('closed by the server after a press that sent nothing: the focus stays on the sentence, which says so', async () => {
    await opened()
    act(() => button()!.focus())
    await tap(button()!)
    await later(20, notTaken)
    expect(focused()).toBe(AGAIN)
    await later(1_000, () => ends())
    expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
    expect(focused()).toBe(NOT_SENT)
    expect(sends).toHaveBeenCalledTimes(1)
    expect(closed).toBe(0)
  })

  it('put away after the press, and its outcome is never known: every word comes where the focus is, and is shown and said once', async () => {
    await opened()
    act(() => button()!.focus())
    await tap(button()!)
    expect(focused()).toBe(ASKED)
    await later(5_000, () => {
      pageLoad.renew()
      listed(asked())
    })
    expect(focused()).toBe(`${CHECKS}. Nothing new is sent for it.`)
    const live = () =>
      [
        ...host.querySelectorAll(
          '.qt-pocket__facts [aria-live], .qt-pocket__add [aria-live]'
        ),
      ].map((part) => part.textContent)
    expect(live()).toEqual([CHECKS, `${CHECKS}. Nothing new is sent for it.`])
    await later(60_000, () => ends('lost'))
    expect(focused()).toBe(LOST)
    expect([status(), said(), live()]).toEqual([LOST, [], [LOST]])
    expect(closed).toBe(0)
  })

  it('a second tap on what stands where Send was presses nothing', async () => {
    await opened()
    await tap(button()!)
    await tap(readMore(), 200)
    expect(closed).toBe(0)
    await tap(readMore(), 1_000)
    expect(closed).toBe(1)
  })
})

describe('Send stands only where a tip button would tip', () => {
  const stops: [string, Partial<BalanceView>, string][] = [
    ['being withdrawn', { status: 'closing' }, CLOSING],
    ['no balance', { status: 'none' }, NONE],
    ['not to be read', { status: 'unavailable' }, OVER],
    [
      'tipping is off',
      { settlement: { ...OPEN.settlement, enabled: false } },
      OVER,
    ],
    [
      'tips are not accepted now',
      { settlement: { ...OPEN.settlement, accepting: false } },
      OVER,
    ],
    ['the price is refused here', { pricePausedUntil: Infinity }, OVER],
    ['a passkey is being removed', { backupClosed: 'wait' as never }, OVER],
    [
      'the device is not set up',
      { deviceReady: false, device: 'needs-setup' },
      OVER,
    ],
    ['the device is checked', { deviceReady: false, device: 'checking' }, OVER],
  ]
  it.each(stops)('%s: no Send', async (_name, over, sentence) => {
    await opened({ balance: { ...OPEN, ...over } })
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [sentence]])
  })

  it.each<[string, Partial<World>]>([
    ['the balance', { balance: { ...OPEN, status: 'loading' } }],
    [
      'the device',
      { balance: { ...OPEN, deviceReady: false, device: 'loading' } },
    ],
    ['the list', { list: 'loading', items: [] }],
  ])(
    '%s is being read: no Send, and held as it comes back',
    async (_name, reading) => {
      await opened()
      const before = world
      await later(5_000, reading)
      expect([status(), said()]).toEqual([CHECKS, [READING]])
      expect(button()).toBeUndefined()
      await later(5_000, before)
      await tap(button()!, 900)
      expect(sends).not.toHaveBeenCalled()
      await tap(button()!, 200)
      expect(sends).toHaveBeenCalledTimes(1)
    }
  )

  it.each<[string, BalanceView]>([
    ['the withdrawal ends', WITHDRAWN],
    ['the balance covers it again', holding(99)],
  ])(
    '%s: Send comes back by itself, and takes no press for a second',
    async (_what, balance) => {
      await opened({ balance })
      await later(5_000, { balance: OPEN })
      expect(said()).toEqual([WAITS])
      await tap(button()!, 900)
      expect(sends).not.toHaveBeenCalled()
      await tap(button()!, 200)
      expect(sends).toHaveBeenCalledTimes(1)
    }
  )
})

describe('Send stands only for an amount that can go out', () => {
  const limited = (over: Partial<typeof LIMITS>) => ({
    limits: { ...LIMITS, ...over },
  })
  const off = { settlement: { ...OPEN.settlement, enabled: false } }
  it.each<[string, Partial<BalanceView>]>([
    ['the balance is the tip exactly', holding(100)],
    ['the smallest tip is as much', limited({ minTip: money(100) })],
    ['the largest tip is as much', limited({ perTip: money(100) })],
    ['as much is left today', limited({ dailyLeft: money(100) })],
    // The quick amounts are the largest few that fit.
    ['it is no quick amount', { amounts: [money(200), money(500)] }],
    // Which of the two it would take is the server's to say.
    [
      'practice money and the reader’s own cover it together',
      { ...holding(100), holds: 'both', practiceLeft: money(60) },
    ],
  ])('%s: it stands', async (_name, over) => {
    await opened({ balance: { ...OPEN, ...over } })
    expect([status(), said()]).toEqual(['Waiting for you', [WAITS]])
    await tap(button()!)
    expect(sends).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Partial<BalanceView>, string]>([
    ['one cent short', holding(99), LOW],
    ['one cent left', holding(1), LOW],
    ['nothing left', holding(0), NONE],
    [
      'practice money and the reader’s own together do not cover it',
      { ...holding(99), holds: 'both', practiceLeft: money(60) },
      LOW,
    ],
    ['the smallest tip is more', limited({ minTip: money(101) }), OVER],
    ['the largest tip is less', limited({ perTip: money(99) }), OVER],
    ['less is left today', limited({ dailyLeft: money(99) }), OVER],
    ['nothing is left today', limited({ dailyLeft: money(0) }), OVER],
    ['no price for a tip', { limits: null, noAmountReason: 'price' }, OVER],
    // No figure is no zero: nothing is said of the balance.
    [
      'no price at all',
      { available: null, limits: null, noAmountReason: 'price' },
      OVER,
    ],
    [
      'no price, and the limits are there',
      { available: null, noAmountReason: 'price' },
      OVER,
    ],
    // More than one reason: the figure that the reader sees comes first.
    ['short, and tips are off', { ...holding(99), ...off }, LOW],
    ['nothing left, and tips are off', { ...holding(0), ...off }, NONE],
    [
      'short, and the device is not set up',
      { ...holding(99), deviceReady: false, device: 'needs-setup' },
      LOW,
    ],
    [
      'short, and less is left today',
      { ...holding(99), ...limited({ dailyLeft: money(50) }) },
      LOW,
    ],
    [
      'short, and no price for a tip',
      { ...holding(99), limits: null, noAmountReason: 'price' },
      LOW,
    ],
    [
      'short, and being withdrawn',
      { ...holding(99), status: 'closing' },
      CLOSING,
    ],
  ])('%s: no Send', async (_name, over, sentence) => {
    await opened({ balance: { ...OPEN, ...over } })
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [sentence]])
  })
})

describe('a press across the change', () => {
  it('a finger down on Send as the withdrawal comes: nothing is sent, and what stands there then is not pressed', async () => {
    await opened()
    await act(async () => dispatch(button()!, 'pointerdown'))
    await later(5_000, { balance: WITHDRAWN })
    await act(async () => {
      dispatch(readMore(), 'pointerup')
      dispatch(readMore(), 'click', 1)
    })
    expect(sends).not.toHaveBeenCalled()
    expect(closed).toBe(0)
  })

  it('a tap on its way to Send as it goes presses nothing in its place', async () => {
    await opened()
    await later(5_000, { balance: WITHDRAWN })
    await tap(readMore(), 200)
    expect(closed).toBe(0)
    // A press the reader means still leaves for the article.
    await tap(readMore(), 1_000)
    expect(closed).toBe(1)
  })

  it('Space down on Send as the withdrawal comes: nothing is sent as it comes up', async () => {
    await opened()
    act(() => button()!.focus())
    await act(async () => key(button()!, 'keydown', ' '))
    await later(100, { balance: WITHDRAWN })
    await act(async () => key(document.activeElement!, 'keyup', ' '))
    expect(document.activeElement?.textContent).toBe(CLOSING)
    expect(sends).not.toHaveBeenCalled()
  })
})

describe('the press goes with the time it began', () => {
  it('a finger down for 300 ms: the time it went down, on both clocks', async () => {
    await opened()
    const steady = clock
    await tap(button()!, 0, 300)
    expect(sends.mock.calls).toEqual([
      [requestId, { steady, wall: NOW + steady }],
    ])
  })

  it('Enter: the time the key went down', async () => {
    await opened()
    const steady = clock
    await act(async () => {
      key(button()!, 'keydown', 'Enter')
      clock += 40
      dispatch(button()!, 'click')
    })
    expect(sends.mock.calls).toEqual([
      [requestId, { steady, wall: NOW + steady }],
    ])
  })

  it('a screen reader’s click, with no beginning the page saw: none is made up', async () => {
    await opened()
    // Nor is it the time of a press on something else.
    const other = document.body.appendChild(document.createElement('button'))
    await tap(other)
    other.remove()
    clock += 5_000
    await act(async () => dispatch(button()!, 'click'))
    expect(sends.mock.calls).toEqual([[requestId, undefined]])
  })
})

describe.each(KINDS)('a tip that gets a new id, %s', (_name, of) => {
  beforeEach(() => {
    kind = of
  })
  const renamed = () => {
    renames()
    listed(waits())
  }

  it('while it waits: an open receipt keeps its Send, and one press sends the tip under the id it has now', async () => {
    await opened()
    await later(20, renamed)
    expect([status(), said()]).toEqual(['Waiting for you', [WAITS]])
    await tap(button()!, 1_100)
    expect(sends.mock.calls.map(([id]) => id)).toEqual([requestId])
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    await later(20, goesOut)
    expect(closed).toBe(1)
    expect(sends).toHaveBeenCalledTimes(1)
  })

  it('more than once: the receipt goes on with it', async () => {
    await opened()
    await later(20, renamed)
    await later(20, renamed)
    await tap(button()!, 1_100)
    expect(sends.mock.calls.map(([id]) => id)).toEqual([requestId])
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
  })

  it('before its list says so: a press sends it under the id it has now', async () => {
    await opened()
    await later(20, renames)
    await tap(button()!, 1_100)
    expect(sends.mock.calls.map(([id]) => id)).toEqual([requestId])
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    expect(button()).toBeUndefined()
  })

  it.each([
    ['for the engine', () => {}],
    ['for its lock', () => engineTakes()],
  ])(
    'while a press on it waits %s: asked about until that press has its answer',
    async (_what, first) => {
      await opened()
      await tap(button()!)
      await later(20, first)
      const old = requestId
      await later(20, renamed)
      expect([status(), said()]).toEqual([CHECKS, [ASKED]])
      expect(button()).toBeUndefined()
      await later(1_000, () => {
        if (reservedTips().length > 0) unlock()
        else paymentsActions.takeWaiting(A)
        paymentsActions.missWaiting(old, A)
      })
      expect([status(), said()]).toEqual(['Waiting for you', [AGAIN]])
      await tap(button()!, 1_100)
      expect(sends.mock.calls.map(([id]) => id)).toEqual([old, requestId])
      expect([status(), said()]).toEqual([CHECKS, [ASKED]])
      await later(20, goesOut)
      expect(closed).toBe(1)
    }
  )

  it('after a press that sent nothing: the receipt still says so', async () => {
    await opened()
    await tap(button()!)
    await later(20, notTaken)
    await later(20, renamed)
    expect([status(), said()]).toEqual(['Waiting for you', [AGAIN]])
  })

  it('and its list has it before the outbox: found again as the outbox has it', async () => {
    // The list follows the outbox. The receipt leans on no order of the two.
    await opened()
    const old = requestId
    requestId = `${old}-again`
    const row = waits()
    requestId = old
    await later(20, { items: [row] })
    expect(button()).toBeUndefined()
    await later(20, renames)
    expect([status(), said()]).toEqual(['Waiting for you', [WAITS]])
    await tap(button()!, 1_100)
    expect(sends.mock.calls.map(([id]) => id)).toEqual([row.requestId])
  })

  it('and is closed by the server: it was not sent, and nobody was charged', async () => {
    await opened()
    await later(20, renamed)
    await later(20, () => ends())
    expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
    expect(button()).toBeUndefined()
    expect(labels()).not.toContain('From')
    expect(closed).toBe(0)
  })
})

it('a tip on its way that gets a new id and is then refused: its open receipt says it was not sent', async () => {
  pageOutbox().put(entry(), true)
  world = { balance: OPEN, list: 'ready', items: [onItsWay()] }
  await open(onItsWay())
  await later(1_000, () => {
    renames()
    listed(onItsWay())
  })
  expect(status()).toBe('Sending')
  await later(1_000, () => ends())
  expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
  expect(labels()).not.toContain('From')
  expect(closed).toBe(0)
})

it('a tip on its way whose "Send" was stopped: its open receipt says that this press sent nothing, with no word about a charge and no Send', async () => {
  pageOutbox().put(entry(), true)
  world = { balance: OPEN, list: 'ready', items: [onItsWay()] }
  await open(onItsWay())
  await later(1_000, () => ends('stopped'))
  expect([status(), said()]).toEqual(['Not sent', ['This press sent nothing.']])
  expect(labels()).not.toContain('From')
  expect(button()).toBeUndefined()
  expect(closed).toBe(0)
})

it('a tip on its way that gets a new id: its open receipt goes on with it, and says when it is accepted', async () => {
  pageOutbox().put(entry(), true)
  world = { balance: OPEN, list: 'ready', items: [onItsWay()] }
  await open(onItsWay())
  await later(1_000, () => {
    renames()
    listed(onItsWay())
  })
  expect(status()).toBe('Sending')
  // The server's row knows only the new id, and the outbox lets go of the tip.
  await later(1_000, () => {
    pageOutbox().remove(requestId)
    listed(accepted())
  })
  expect(status()).toBe('On its way')
  expect(closed).toBe(0)
})

it('a receipt opened on a tip that is on its way stays open as it is accepted', async () => {
  world = { balance: OPEN, list: 'ready', items: [onItsWay()] }
  await open(onItsWay())
  await later(1_000, { items: [accepted()] })
  expect(status()).toBe('On its way')
  expect(closed).toBe(0)
})

it('opened with another tip, the same receipt starts from that one', async () => {
  await opened()
  expect(status()).toBe('Waiting for you')
  const another = { ...accepted(), id: 'receipt-2', requestId: 'another' }
  await later(0, { items: [waits(), another] })
  await open(another)
  expect(status()).toBe('On its way')
  expect(button()).toBeUndefined()
  expect(closed).toBe(0)
})

it('a tip that waited here and then waits for the balance still offers to add money', async () => {
  await opened()
  await later(60_000, { items: [accepted()] })
  expect(status()).toBe('On its way')
  await later(60_000, {
    items: [{ ...accepted(), status: 'not-paid', reason: 'shortfall' }],
  })
  expect(status()).toBe('Waiting for balance')
  expect(
    [...host.querySelectorAll('.qt-pocket__add a')].map((a) => a.textContent)
  ).toEqual(['Add testnet money'])
})

it('a tip of which nobody can tell whether it was sent says that once', async () => {
  const item: ActivityItem = { ...asked(), checking: undefined, lost: true }
  const lost: ActivityItem = { ...item, status: 'not-paid' }
  world = { balance: OPEN, list: 'ready', items: [lost] }
  await open(lost)
  expect(host.textContent!.split(LOST)).toHaveLength(2)
  expect(status()).toBe(LOST)
})

describe('its row and its receipt, side by side', () => {
  /** The balance's own list and the open receipt, from one source. */
  const Both = ({ item }: { item: ActivityItem }) => {
    const reader = useWorld(viewOf)
    return h(
      'div',
      null,
      h(ActivitySection, {
        activity: activityLists(reader, { ...reader, items: [] }),
        balance: useWorld((now) => now.balance),
        thanks: { reader: NO_THANKS, writer: NO_THANKS },
        headingLevel: 2,
      }),
      h(Receipt, { props: { item }, close: () => void (closed += 1) })
    )
  }
  const both = async (patch: Partial<World> = {}) => {
    pageOutbox().put(entry({ waiting: true }), true)
    world = { balance: OPEN, list: 'ready', items: [waits()], ...patch }
    await act(async () => {
      root.render(
        h(
          PocketSourceContext.Provider,
          { value: source as never },
          h(Both, { item: world.items[0]! })
        )
      )
      await frame()
    })
    clock += 5_000
  }
  const figure = (within: string) =>
    host.querySelector(`${within} .qt-money [aria-hidden="true"]`)?.textContent
  /** What each of the two says, and the sign and the name of the row. */
  const looks = () => ({
    row: host.querySelector('.qt-activity__status')?.textContent,
    receipt: status(),
    name: host.querySelector('.qt-activity__link')?.getAttribute('aria-label'),
    amount: [figure('.qt-activity'), figure('.qt-pocket__slip')],
    from: labels().includes('From'),
    send: button() !== undefined,
  })
  /** Both say `short`. A tip that may go, or may have gone, has its minus and
   * where it comes from; one that was not sent has neither. */
  const same = (short: string, send = false) => {
    const never = short.startsWith('Not sent')
    return {
      row: short,
      receipt: short,
      name: never
        ? `Theo Park, ${short}, 1 dollar, open receipt`
        : `Theo Park, ${short}, minus 1 dollar, open receipt`,
      amount: [never ? '$1.00' : '−$1.00', '$1.00'],
      from: !never,
      send,
    }
  }

  it.each<[string, Partial<BalanceView>, string]>([
    ['it can go out', {}, 'Waiting for you'],
    ['the balance is read', { status: 'loading' }, CHECKS],
    ['the device is read', { deviceReady: false, device: 'loading' }, CHECKS],
    ['a withdrawal', { status: 'closing' }, 'Not sent'],
    ['no balance', { status: 'none' }, 'Not sent'],
    ['the balance does not cover it', holding(99), 'Not sent'],
    [
      'no price for a tip',
      { limits: null, noAmountReason: 'price' },
      'Not sent',
    ],
    ['not to be read', { status: 'unavailable' }, 'Not sent'],
    [
      'the device is not set up',
      { deviceReady: false, device: 'needs-setup' },
      'Not sent',
    ],
  ])('never pressed, %s', async (_name, over, short) => {
    await both({ balance: { ...OPEN, ...over } })
    expect(looks()).toEqual(same(short, short === 'Waiting for you'))
  })

  it('a press, no answer, its miss, the next press, taken, accepted: the same words in both at every step', async () => {
    await both()
    expect(looks()).toEqual(same('Waiting for you', true))
    await tap(button()!)
    expect(looks()).toEqual(same(CHECKS))
    // Whatever the balance does meanwhile.
    await later(1_000, { balance: WITHDRAWN })
    expect(looks()).toEqual(same(CHECKS))
    await later(1_000, { balance: OPEN })
    expect(looks()).toEqual(same(CHECKS))
    await later(1_000, notTaken)
    expect(looks()).toEqual(same('Waiting for you', true))
    await tap(button()!, 1_100)
    expect(looks()).toEqual(same(CHECKS))
    await later(1_000, goesOut)
    expect(looks()).toEqual(same('Sending'))
    await later(1_000, { items: [accepted()] })
    expect(looks()).toEqual(same('On its way'))
    expect(sends).toHaveBeenCalledTimes(2)
  })

  it('written to be sent, with no press here, and its list does not say so yet: both ask about it', async () => {
    await both()
    expect(looks()).toEqual(same('Waiting for you', true))
    // Only the outbox says so: no press and no lock of this page changes.
    await later(1_000, () => pageOutbox().put(entry(kind), true))
    expect(looks()).toEqual(same(CHECKS))
    await later(20, { items: [onItsWay()] })
    expect(looks()).toEqual(same('Sending'))
  })

  it('closed by the server, also after it got a new id: both say it was not sent, and nobody was charged', async () => {
    await both()
    await later(1_000, () => {
      renames()
      listed(waits())
    })
    expect(looks()).toEqual(same('Waiting for you', true))
    await later(1_000, () => ends())
    expect(looks()).toEqual(same(NOT_CHARGED))
    expect(said()).toEqual([NOT_SENT])
  })

  it('a press in a receipt that was closed: the row says it is asked about, and so does the next receipt', async () => {
    await both()
    await tap(button()!)
    await later(20, engineTakes)
    await act(() => root.render(null))
    await both()
    expect(looks()).toEqual(same(CHECKS))
    await later(1_000, letsGo)
    expect(looks()).toEqual(same('Waiting for you', true))
  })

  // Only the page load that made a tip can send it. A reload, and another tab
  // while the first one asks, waits or is pressed, have it as a tip that is
  // only asked about (`entryFor`, lib/payments/outbox).
  it.each<[string, Partial<BalanceView>]>([
    ['it could go out', {}],
    ['a withdrawal', { status: 'closing' }],
    ['no balance', { status: 'none' }],
    ['the balance is read', { status: 'loading' }],
  ])(
    'after a reload, or in another tab, and %s: asked about, with no Send',
    async (_name, over) => {
      await both({ balance: { ...OPEN, ...over }, items: [asked()] })
      expect(looks()).toEqual(same(CHECKS))
      expect(said()).toEqual([`${CHECKS}. Nothing new is sent for it.`])
      // Its late answer: it did go out.
      await later(60_000, { items: [accepted()] })
      expect(looks()).toEqual(same('On its way'))
      expect(closed).toBe(0)
    }
  )

  it('an answer that would come late, after a miss, is told as it is in both', async () => {
    await both()
    await tap(button()!)
    await later(1_000, notTaken)
    await later(60_000, { items: [accepted()] })
    expect(looks()).toEqual(same('On its way'))
    expect(sends).toHaveBeenCalledTimes(1)
  })
})

describe('on the way of a real press: the store, the lock of this page load, the outbox and its list', () => {
  /** The browser gives the page its lock, or refuses it, in its own time. */
  let gives: () => void
  let refuses: () => void
  let stop = () => {}
  const outbox = pageOutbox()
  const stored = () => outbox.list('user-a')

  beforeEach(() => {
    browserGives({
      request: (_name: string, _how: object, held: (lock: object) => unknown) =>
        new Promise((resolve, reject) => {
          gives = () => resolve(held({}))
          refuses = () => reject(new Error('refused'))
        }),
    })
    stop = outbox.subscribe(() => listed(...fromOutbox()))
    kind = { createdAt: NOW + clock }
  })
  afterEach(() => {
    stop()
    browserGives(undefined)
    expect(reservedTips()).toEqual([])
  })
  const fromOutbox = () =>
    stored().map((tip) =>
      sendingItemOf(entryFor(tip, A, pageLoad.mark()), NOW + clock)
    )
  /** As the engine takes presses on Send (PaymentsEngine.tsx). */
  const engine = () => {
    for (const { requestId: id } of paymentsActions.takeWaiting(A)) {
      const now = () => {
        const tip = stored().find((kept) => kept.requestId === id)
        return tip ? { ...tip, waiting: undefined, pressedFor: A } : null
      }
      publishTip({
        entry: now()!,
        pair: A,
        outbox,
        now,
        written: (tip) => paymentsActions.wroteWaiting(tip),
        letGo: () => paymentsActions.missWaiting(id, A),
      })
    }
  }
  const pressed = async () => {
    await opened()
    await tap(button()!)
    await later(50, engine)
    expect([status(), said()]).toEqual([CHECKS, [ASKED]])
    expect(stored()).toMatchObject([{ waiting: true }])
  }

  it('the lock comes: the tip is written once, and the receipt closes', async () => {
    await pressed()
    await later(800, gives)
    expect(stored()).toHaveLength(1)
    expect(stored()[0]!.waiting).toBeUndefined()
    expect(closed).toBe(1)
  })

  it('the lock is refused: nothing is written, the receipt says so, and the next press sends it', async () => {
    await pressed()
    await later(800, refuses)
    expect(closed).toBe(0)
    expect([status(), said()]).toEqual(['Waiting for you', [AGAIN]])
    expect(stored()).toMatchObject([{ waiting: true }])
    await tap(button()!, 1_100)
    await later(50, engine)
    await later(50, gives)
    expect(closed).toBe(1)
    expect(sends).toHaveBeenCalledTimes(2)
  })

  it('the server has closed the tip as the lock comes: nothing is written, and it was not sent', async () => {
    await pressed()
    await later(400, () => ends())
    expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
    await later(400, gives)
    expect(stored()).toEqual([])
    expect([status(), said()]).toEqual([NOT_CHARGED, [NOT_SENT]])
    expect(closed).toBe(0)
  })

  it('the page is put away meanwhile: only the outcome is asked, with no Send', async () => {
    await pressed()
    await later(400, () => {
      pageLoad.renew()
      listed(...fromOutbox())
    })
    expect(status()).toBe(CHECKS)
    expect(button()).toBeUndefined()
    await later(400, gives)
    expect(closed).toBe(0)
    expect(stored()).toMatchObject([{ waiting: true }])
  })
})
