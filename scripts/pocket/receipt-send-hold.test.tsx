// @vitest-environment happy-dom
/**
 * "Send $1" in a receipt sends a waiting tip on the press, with no later
 * question. The receipt opens on a press on the tip's row, so the second tap
 * of a double tap lands in it; and the button can appear by itself in a
 * receipt that is open. Neither sends: the receipt holds those presses
 * (`hooks/addMoney/useSettlingPresses`), and the button itself holds a press
 * made as it comes, however long the receipt took to draw
 * (`components/pocket/SendPress`). A press the reader means, after the hold,
 * sends once. What only leaves, Close, the scrim and "Read more", is not held
 * when the receipt's sentence changes by itself.
 */
import { act, createElement as h, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WAITING_TIP } from '@/components/pocket/copy'
import type { OutboxEntry } from '@/lib/payments/outbox'
import type { ActivityItem } from '@/lib/payments/types'
import { A, writeToken } from '../payments/sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const SEND = 'Send $1'
/** The hold of a sheet that opens on the heels of a press (`SETTLE_MS`). */
const HOLD_MS = 400
/** The hold when content changes by itself (`SELF_CLOSE_HOLD_MS`). */
const SELF_HOLD_MS = 1000

/** The page's clock, as the guards read it. */
let clock = 0
let host: HTMLElement
let root: Root
/** The request ids "Send" was pressed for, and how often the receipt closed. */
let sent: string[]
let closed: number
/** What the reader's list holds now, and whether it has been read. */
let list: ActivityItem[]
let reads: 'ready' | 'loading'
/** How often the scrim around the receipt took a press. */
let scrim: number
const listeners = new Set<() => void>()

/** A page load: the shell is there, the receipt's code is not. */
async function pageLoad() {
  vi.resetModules()
  await import('@/system/pressGuard')
}

/** The receipt's code arrives: what draws it, and the tip it shows. */
async function receiptCode() {
  const { default: Receipt } =
    await import('@/components/pocket/sheets/Receipt')
  const { PocketSourceContext, unwiredSource } =
    await import('@/lib/pocket/source')
  const { paymentsActions } = await import('@/lib/payments/storeActions')
  const { pageOutbox } = await import('@/lib/payments/outbox')
  const { sendingItemOf } = await import('@/lib/payments/views')
  const { formatMoney, formatTokenAmount, money } =
    await import('@/lib/payments/money')
  // Every press is taken at once: its tip is written to be sent, the list
  // shows it on its way, and the receipt closes for that.
  vi.spyOn(paymentsActions, 'sendWaiting').mockImplementation(
    (requestId: string) => {
      sent.push(requestId)
      pageOutbox().put(entry(false))
      list = [tip(false)]
      listeners.forEach((changed) => changed())
    }
  )
  // A balance that a tip can go out from.
  const balance = {
    ...unwiredSource.useBalance(),
    status: 'ready' as const,
    device: 'ready' as const,
    deviceReady: true,
    limits: {
      perTip: money(500),
      dailyLeft: money(2_000),
      minTip: money(4),
      defaultTip: money(100),
    },
    settlement: { enabled: true, expectedWithinMs: 60_000 },
  }
  const source = {
    ...unwiredSource,
    useBalance: () => balance,
    format: {
      money: (cents: number) => formatMoney(cents),
      token: (base: string) => formatTokenAmount(base),
    },
    useActivity: () => ({
      status: reads,
      items: useSyncExternalStore(
        (changed: () => void) => {
          listeners.add(changed)
          return () => listeners.delete(changed)
        },
        () => list
      ),
      canLoadMore: false,
      loadMore: () => {},
    }),
  }
  /** A $1 tip of this page load, not sent yet: waiting for its reader's
   * press after an account switch, or still on its way out. */
  const entry = (waiting: boolean) =>
    ({
      requestId: 'r1',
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
      ...(waiting ? { waiting: true } : {}),
    }) as unknown as OutboxEntry
  const tip = (waiting: boolean) => sendingItemOf(entry(waiting), NOW)
  /** Draws the receipt for `item` at `at`, as its row opens it. */
  const draw = (item: ActivityItem, at: number) => {
    clock = at
    list = [item]
    return act(() =>
      root.render(
        h(
          PocketSourceContext.Provider,
          { value: source },
          // The sheet around it: its scrim, and its Close.
          h(
            'dialog',
            {
              open: true,
              onClick: (on: { target: unknown; currentTarget: unknown }) => {
                if (on.target === on.currentTarget) scrim += 1
              },
            },
            h('button', { onClick: () => void (closed += 1) }, 'Close'),
            h(Receipt, { props: { item }, close: () => void (closed += 1) })
          )
        )
      )
    )
  }
  return { tip, draw }
}

/** The list under the receipt says something else about its tip, at `at`. */
const listed = (item: ActivityItem, at: number) => {
  clock = at
  return act(() => {
    list = [item]
    listeners.forEach((changed) => changed())
  })
}

const dispatch = (target: EventTarget, type: string, detail = 0) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    detail,
  })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  target.dispatchEvent(event)
}

/** The finger's first tap, on the tip's row in the balance, at `at`. */
function tapRow(at: number) {
  clock = at
  dispatch(document.body, 'pointerdown')
  dispatch(document.body, 'pointerup')
}

const sendButton = () =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === SEND)

/** A finger's tap at `at`: down, up, click. */
const tapOn = (target: Element, at: number) => {
  clock = at
  return act(async () => {
    dispatch(target, 'pointerdown')
    dispatch(target, 'pointerup')
    dispatch(target, 'click', 1)
  })
}
const tapSend = (at: number) => tapOn(sendButton()!, at)
const closeButton = () =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Close')!

/** Enter on "Send" at `at`: a click with no pointer. */
const keySend = (at: number) => {
  clock = at
  const button = sendButton()!
  return act(async () => {
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
    dispatch(button, 'click')
  })
}

beforeEach(() => {
  localStorage.clear()
  writeToken(A)
  sent = []
  closed = 0
  list = []
  reads = 'ready'
  scrim = 0
  listeners.clear()
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(() => root.unmount())
  host.remove()
  // This page load's guard goes on listening after the next one begins. A
  // receipt that closed itself holds presses for a second, and the next case
  // can stand earlier on the clock.
  const { resetPresses } = await import('@/system/pressGuard')
  resetPresses()
  vi.restoreAllMocks()
})

describe.each([
  ['the first receipt of a page load, its code arriving after the press', true],
  ['a later receipt of the same page load', false],
] as const)('a waiting tip’s receipt, %s', (_name, first) => {
  /** The row is tapped at `at` and the receipt draws 100 ms later. */
  async function opened(at: number) {
    await pageLoad()
    if (first) {
      tapRow(at)
      const code = await receiptCode()
      await code.draw(code.tip(true), at + 100)
      return
    }
    // A receipt was open and closed a minute before.
    const code = await receiptCode()
    await code.draw(code.tip(true), at - 60_000)
    await act(() => root.render(null))
    tapRow(at)
    await code.draw(code.tip(true), at + 100)
  }

  for (const gap of [120, 300])
    it(`the second tap of a double tap, ${gap} ms after the first, sends nothing`, async () => {
      const at = 100_000 + gap * 100
      await opened(at)
      expect(sendButton()).toBeDefined()
      await tapSend(at + gap)
      expect(sent).toEqual([])
      expect(closed).toBe(0)
      expect(sendButton()).toBeDefined()
    })

  it('one press after the hold sends that tip once, and the receipt closes', async () => {
    await opened(200_000)
    await tapSend(200_000 + 300)
    expect(sent).toEqual([])
    await tapSend(200_000 + 100 + HOLD_MS + 1)
    expect(sent).toEqual(['r1'])
    expect(closed).toBe(1)
  })

  it('a key press on "Send" is taken at once', async () => {
    await opened(300_000)
    await keySend(300_000 + 150)
    expect(sent).toEqual(['r1'])
    expect(closed).toBe(1)
  })
})

it('a receipt whose code came three seconds after the press: a tap as it draws sends nothing, and one after the hold sends once', async () => {
  await pageLoad()
  tapRow(700_000)
  const code = await receiptCode()
  await code.draw(code.tip(true), 700_000 + 3_000)
  for (const after of [0, HOLD_MS - 20]) await tapSend(700_000 + 3_000 + after)
  expect(sent).toEqual([])
  expect(closed).toBe(0)
  await tapSend(700_000 + 3_000 + HOLD_MS + 50)
  expect(sent).toEqual(['r1'])
  expect(closed).toBe(1)
})

describe('"Send" that appears in a receipt already open', () => {
  /** A receipt opened at `at` for a tip on its way out; five seconds on, with
   * no press in between, the tip is one that waits for its reader. */
  async function appeared(at: number) {
    await pageLoad()
    tapRow(at)
    const code = await receiptCode()
    await code.draw(code.tip(false), at + 100)
    expect(sendButton()).toBeUndefined()
    await listed(code.tip(true), at + 5_000)
    expect(sendButton()).toBeDefined()
  }

  it('a tap at once, on its way to what was there before, sends nothing', async () => {
    await appeared(400_000)
    await tapSend(400_000 + 5_100)
    expect(sent).toEqual([])
    expect(closed).toBe(0)
  })

  it('a press after the hold sends that tip once', async () => {
    await appeared(500_000)
    await tapSend(500_000 + 5_100)
    await tapSend(500_000 + 5_000 + SELF_HOLD_MS + 1)
    expect(sent).toEqual(['r1'])
    expect(closed).toBe(1)
  })
})

describe('the sentence of an open receipt changes by itself', () => {
  /** Opened at `at` while the reader's list is being read: no "Send". Five
   * seconds on, with no press in between, the list is there. */
  async function changed(at: number, waits: boolean) {
    await pageLoad()
    reads = 'loading'
    tapRow(at)
    const code = await receiptCode()
    await code.draw(code.tip(true), at + 100)
    expect(sendButton()).toBeUndefined()
    expect(host.textContent).toContain(WAITING_TIP.reading.long)
    clock = at + 5_000
    await act(() => {
      reads = 'ready'
      list = waits ? [code.tip(true)] : []
      listeners.forEach((listener) => listener())
    })
    const now = waits ? WAITING_TIP.send : WAITING_TIP.over
    expect(host.textContent).toContain(now.long)
    expect(sendButton() !== undefined).toBe(waits)
  }

  describe.each([
    ['it cannot be sent', false],
    ['it can be sent, and "Send" comes', true],
  ])('%s', (_what, waits) => {
    it('Close takes a tap at once', async () => {
      await changed(800_000, waits)
      await tapOn(closeButton(), 800_000 + 5_020)
      expect([closed, sent]).toEqual([1, []])
    })

    it('so does the scrim', async () => {
      await changed(900_000, waits)
      await tapOn(host.querySelector('dialog')!, 900_000 + 5_020)
      expect([scrim, sent]).toEqual([1, []])
    })

    it('and so does "Read more", which leaves for the article', async () => {
      await changed(1_100_000, waits)
      await tapOn(
        host.querySelector('.qt-pocket__article a')!,
        1_100_000 + 5_020
      )
      expect([closed, sent]).toEqual([1, []])
    })
  })

  it('"Send" that comes so takes none for a second, and then sends once', async () => {
    await changed(1_000_000, true)
    await tapSend(1_000_000 + 5_020)
    await tapSend(1_000_000 + 5_000 + SELF_HOLD_MS - 1)
    expect([closed, sent]).toEqual([0, []])
    await tapSend(1_000_000 + 5_000 + SELF_HOLD_MS)
    expect([closed, sent]).toEqual([1, ['r1']])
  })
})

describe('a receipt with no "Send"', () => {
  it('holds nothing as it opens: "Read more" takes a tap 120 ms after the row’s', async () => {
    await pageLoad()
    tapRow(600_000)
    const code = await receiptCode()
    await code.draw(code.tip(false), 600_000 + 100)
    expect(sendButton()).toBeUndefined()
    const link = host.querySelector('.qt-pocket__article a')!
    clock = 600_000 + 120
    await act(async () => {
      dispatch(link, 'pointerdown')
      dispatch(link, 'pointerup')
      dispatch(link, 'click', 1)
    })
    expect(closed).toBe(1)
    expect(sent).toEqual([])
  })
})
