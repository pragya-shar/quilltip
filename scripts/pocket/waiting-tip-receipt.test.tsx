// @vitest-environment happy-dom
/**
 * The receipt of a tip kept unsent ("Waiting for you"). Send stands only while
 * a tip can go out. Where none can, the receipt says that this one was not
 * sent, and why; and it closes only once a press on Send was taken. So no
 * press ends without a word, and none is said to have failed that may have
 * been sent.
 */
import { act, createElement as h, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { ActivitySection } from '@/components/pocket/ActivitySection'
import { activityLists } from '@/components/pocket/activityModel'
import { formatMoney, formatTokenAmount, money } from '@/lib/payments/money'
import type { OutboxEntry } from '@/lib/payments/outbox'
import { paymentsStore } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import { NO_THANKS } from '@/lib/payments/thanks'
import { activityItemOf, sendingItemOf } from '@/lib/payments/views'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
} from '@/lib/pocket/types'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const SEND = 'Send $1'
const WAITS =
  'Not sent yet. Send it now, or leave it and it is cancelled within a few minutes.'
const AGAIN =
  'Nothing was sent. Tap Send to try again, or leave it and it is cancelled within a few minutes.'
const CLOSING =
  'This tip was not sent. Your Stellar testnet balance is being withdrawn, so no tip can go out now. This one never goes out by itself.'
const NONE =
  'This tip was not sent. You have no tipping balance on Stellar testnet now, so no tip can go out. This one never goes out by itself.'
const OVER = 'This tip was not sent. It never goes out by itself.'
const SENDING = 'Sending. Nothing is final until it is accepted.'

/** A balance that a tip can go out from. */
const OPEN: BalanceView = {
  ...unwiredSource.useBalance(),
  status: 'ready',
  available: money(500),
  pending: money(0),
  device: 'ready',
  deviceReady: true,
  settlement: { enabled: true, expectedWithinMs: 60_000, accepting: true },
}
const WITHDRAWN: BalanceView = { ...OPEN, status: 'closing' }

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
    userId: 'reader-1',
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
/** The press on Send came to nothing: the engine's own word for it. */
const notTaken = () => paymentsStore.set({ missedSends: { [requestId]: true } })

const open = (item: ActivityItem = waits()) =>
  act(async () => {
    root.render(
      h(
        PocketSourceContext.Provider,
        { value: source as never },
        h(Receipt, { props: { item }, close: () => void (closed += 1) })
      )
    )
    await frame()
  })
/** The receipt, long enough after it opened for any press to count. */
const opened = async (patch: Partial<World> = {}) => {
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
  paymentsStore.set({ missedSends: {} })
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
  paymentsStore.set({ missedSends: {}, waitingSends: [] })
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
    // Until somebody has taken it the button is busy, and takes no other.
    expect(button()!.getAttribute('aria-busy')).toBe('true')
    await tap(button()!, 700)
    expect(sends).toHaveBeenCalledTimes(1)
    await later(100, { items: [onItsWay()] })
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

  it('the withdrawal comes between a press and its taking: the receipt stays, with the reason', async () => {
    await opened()
    await tap(button()!)
    await later(20, () => {
      world = { ...world, balance: WITHDRAWN }
      listeners.forEach((changed) => changed())
      notTaken()
    })
    expect(closed).toBe(0)
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [CLOSING]])
  })

  it('a press that was not taken: the receipt says so and offers Send again, held at first', async () => {
    await opened()
    await tap(button()!)
    await later(20, notTaken)
    expect(closed).toBe(0)
    expect([status(), said()]).toEqual(['Waiting for you', [AGAIN]])
    expect(button()!.getAttribute('aria-busy')).toBeNull()
    // The second tap of a double tap, and one on its way as Send came back.
    await tap(button()!, 100)
    await tap(button()!, 180)
    expect(sends).toHaveBeenCalledTimes(1)
    await tap(button()!, 1_000)
    expect(sends).toHaveBeenCalledTimes(2)
    // The last press speaks: the mark of the one before it is gone.
    expect(paymentsStore.get().missedSends).toEqual({})
    expect(button()!.getAttribute('aria-busy')).toBe('true')
    await later(20, { items: [onItsWay()] })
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

  it('ended by the server while the receipt is open: no Send, and it was not sent', async () => {
    await opened()
    await later(0, { items: [] })
    expect(button()).toBeUndefined()
    expect([status(), said()]).toEqual(['Not sent', [OVER]])
  })

  it('taken, and for a moment in no list: on its way all the time, never "not sent"', async () => {
    await opened()
    await tap(button()!)
    const words: unknown[] = []
    await later(20, { items: [] })
    words.push(status(), said())
    // Also while the balance is being withdrawn by then.
    await later(20, { balance: WITHDRAWN })
    words.push(status(), said())
    expect(words).toEqual(['Sending', [SENDING], 'Sending', [SENDING]])
    expect(closed).toBe(0)
    await later(20, { items: [accepted()] })
    expect(closed).toBe(1)
  })

  it('opened again while a press on it is still under way: no second Send', async () => {
    await opened()
    await tap(button()!)
    await act(() => root.render(null))
    await open()
    expect(button()!.getAttribute('aria-busy')).toBe('true')
    await tap(button()!, 5_000)
    expect(sends).toHaveBeenCalledTimes(1)
    // It goes on its way: this receipt sent nothing, so it stays.
    await later(20, { items: [onItsWay()] })
    expect(status()).toBe('Sending')
    expect(closed).toBe(0)
  })

  it('the page was put away after the press: only its outcome is asked, and the receipt says so', async () => {
    await opened()
    await tap(button()!)
    await later(5_000, { items: [asked()] })
    expect(closed).toBe(0)
    expect(button()).toBeUndefined()
    expect(status()).toBe('Checking your tip')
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
    '%s is being read: Send is busy, and held as it comes back',
    async (_name, reading) => {
      await opened()
      const before = world
      await later(5_000, reading)
      expect(status()).toBe('Waiting for you')
      expect(button()!.getAttribute('aria-busy')).toBe('true')
      await tap(button()!)
      await later(5_000, before)
      await tap(button()!, 900)
      expect(sends).not.toHaveBeenCalled()
      await tap(button()!, 200)
      expect(sends).toHaveBeenCalledTimes(1)
    }
  )

  it('the withdrawal ends: Send comes back by itself, and takes no press for a second', async () => {
    await opened({ balance: WITHDRAWN })
    await later(5_000, { balance: OPEN })
    expect(said()).toEqual([WAITS])
    await tap(button()!, 900)
    expect(sends).not.toHaveBeenCalled()
    await tap(button()!, 200)
    expect(sends).toHaveBeenCalledTimes(1)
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

it('a receipt opened on a tip that is on its way stays open as it is accepted', async () => {
  world = { balance: OPEN, list: 'ready', items: [onItsWay()] }
  await open(onItsWay())
  await later(1_000, { items: [accepted()] })
  expect(status()).toBe('On its way')
  expect(closed).toBe(0)
})

it('a tip of which nobody can tell whether it was sent says that once', async () => {
  const item: ActivityItem = { ...asked(), checking: undefined, lost: true }
  const lost: ActivityItem = { ...item, status: 'not-paid' }
  world = { balance: OPEN, list: 'ready', items: [lost] }
  await open(lost)
  const words = 'We can’t tell whether this tip was sent.'
  expect(host.textContent!.split(words)).toHaveLength(2)
  expect(status()).toBe(words)
})

describe('its row in the balance', () => {
  const row = async (balance: BalanceView) => {
    const reader: ActivityView = {
      status: 'ready',
      items: [waits()],
      canLoadMore: false,
      loadMore: () => {},
    }
    await act(() =>
      root.render(
        h(
          PocketSourceContext.Provider,
          { value: source as never },
          h(ActivitySection, {
            activity: activityLists(reader, { ...reader, items: [] }),
            balance,
            thanks: { reader: NO_THANKS, writer: NO_THANKS },
            headingLevel: 2,
          })
        )
      )
    )
    return {
      status: host.querySelector('.qt-activity__status')?.textContent,
      name: host
        .querySelector('.qt-activity__link')
        ?.getAttribute('aria-label'),
    }
  }

  it('says that it waits while it can go out, and that it was not sent while none can', async () => {
    world = { balance: OPEN, list: 'ready', items: [] }
    expect(await row(OPEN)).toEqual({
      status: 'Waiting for you',
      name: 'Theo Park, Waiting for you, minus 1 dollar, open receipt',
    })
    for (const balance of [
      WITHDRAWN,
      { ...OPEN, status: 'none' as const },
      { ...OPEN, deviceReady: false, device: 'needs-setup' as const },
    ])
      expect(await row(balance)).toEqual({
        status: 'Not sent',
        name: 'Theo Park, Not sent, 1 dollar, open receipt',
      })
  })
})
