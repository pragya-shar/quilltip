// @vitest-environment happy-dom
// Tip from wallet in the tip bar: one press, the button that says where the
// tip is, one reason with one way on when it did not go, and a sheet only to
// choose a wallet. The real flow and store, over a wallet and a server the
// test drives.
import { act, createElement, Fragment, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PayInput,
  PayResult,
  WalletTipReceiptView,
  WalletTipServices,
} from '@/lib/walletTip/services'
import {
  LEFT,
  PENDING_KEY,
  clearUnconfirmed,
  readPending,
  writePending,
  type PendingWalletTip,
} from '@/lib/walletTip/pending'
import { paymentsStore } from '@/lib/payments/store'
import { WORDS, refusalWords, wayAfter } from '@/lib/walletTip/words'

const h = vi.hoisted(() => ({
  services: null as unknown,
  load: vi.fn(),
  record: vi.fn(async () => null),
  receipt: undefined as unknown,
  opened: [] as string[],
  closed: 0,
  sheet: new Set<() => void>(),
  isOpen: false,
}))
vi.mock('@/components/read/walletTipLoader', () => ({
  loadWalletTipServices: h.load,
}))
vi.mock('convex/react', () => ({
  useConvex: () => null,
  useMutation: () => h.record,
  useQuery: (_ref: unknown, args: unknown) =>
    args === 'skip' ? undefined : h.receipt,
}))
vi.mock('@/shell/sheetStack', () => ({
  sheetStack: {
    open: (id: string) => {
      h.opened.push(id)
      h.isOpen = true
      return true
    },
    close: () => {
      if (!h.isOpen) return
      h.closed += 1
      h.isOpen = false
      h.sheet.forEach((each) => each())
    },
    isOpen: () => h.isOpen,
    subscribe: (each: () => void) => {
      h.sheet.add(each)
      return () => h.sheet.delete(each)
    },
  },
}))

import {
  WALLET_HOLD_MS,
  WalletTipAction,
} from '@/components/read/WalletTipAction'
import { walletTip } from '@/components/read/walletTipStore'
import { announceWalletTipSent } from '@/lib/walletTip/sent'

const KEY = 'd'.repeat(64)
const article = {
  id: 'article-1',
  slug: 'the-ledger',
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', payTo: 'GWRITER' },
} as never
const line = (startOffset: number) =>
  ({
    text: 'A line.',
    startOffset,
    endOffset: startOffset + 7,
    anchor: 's-1-0',
  }) as never

let pay: (input: PayInput) => Promise<PayResult>
let connected: string | null
let push: (receipt: WalletTipReceiptView | null) => void
let requests: number
const view = (
  uiState: WalletTipReceiptView['uiState'],
  txHash: string | null = 'hash-1'
): WalletTipReceiptView => ({
  status: uiState,
  uiState,
  failureReason: null,
  txHash,
  amountCents: 100,
  writerName: 'Tomás Reyes',
  line: null,
  paid: null,
})

let root: Root
let host: HTMLElement
const onHold = vi.fn()
const onSent = vi.fn()
function draw(passage: unknown = line(0), off = false, on = article) {
  act(() =>
    root.render(
      createElement(WalletTipAction, {
        article: on,
        passage: passage as never,
        off,
        onHold,
        onSent,
      })
    )
  )
}
/** The same, and `asDrawn` as each such draw is in the page, before what the
 * bar does after it. */
function drawWith(asDrawn: () => void, on = article) {
  act(() =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(WalletTipAction, {
          article: on,
          passage: null,
          off: false,
          onHold,
          onSent,
        }),
        createElement(AsDrawn, { asDrawn })
      )
    )
  )
}
function AsDrawn({ asDrawn }: { asDrawn: () => void }) {
  useLayoutEffect(asDrawn)
  return null
}
const button = () => host.querySelector('button')!
/** The quiet line over the button of a visitor's tip. */
const quietly = () =>
  host.querySelector('[data-check-first]')?.textContent ?? null
const says = () => button().textContent!.trim()
const note = () => host.querySelector('.qt-tip__note')?.textContent ?? null
const heard = () => host.querySelector('[role=status]')!.textContent
const held = () => onHold.mock.lastCall?.[0] as { line: unknown } | null
const press = () => act(async () => button().click())

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  sessionStorage.clear()
  // Nobody is signed in, and the page knows it.
  paymentsStore.setAuth('signed-out')
  connected = 'GREADER'
  requests = 0
  h.receipt = undefined
  h.opened = []
  h.closed = 0
  h.isOpen = false
  h.record.mockClear()
  onHold.mockClear()
  onSent.mockClear()
  pay = async (input) => {
    input.onPrepared('sub-1', Math.floor(Date.now() / 1000) + 300, Date.now())
    input.onSigning()
    input.onSent('hash-1')
    return { kind: 'sent', submissionId: 'sub-1', txHash: 'hash-1' }
  }
  const services: WalletTipServices = {
    connection: async () => connected,
    wallets: async () => [],
    connect: async () => 'GREADER',
    pay: (input) => {
      requests += 1
      return pay(input)
    },
    record: async () => {},
    watch: (_id, _key, on) => {
      push = on
      return () => {}
    },
    newObserverKey: () => KEY,
    newRequestId: () => `req-${requests}`,
    now: () => Date.now(),
    store: () => sessionStorage,
  }
  h.load.mockReset().mockResolvedValue(services)
  host = document.createElement('div')
  host.className = 'qt-dock'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  walletTip.stop()
  paymentsStore.setAuth('loading')
  vi.useRealTimers()
})

describe('a tip from the wallet, in the bar', () => {
  // First here: once loaded, the page keeps the wallet's code.
  it('code that does not load says nothing was sent, and is asked for again', async () => {
    h.load.mockRejectedValueOnce(new Error('offline'))
    draw()
    await press()
    expect(note()).toBe(WORDS.unloaded)
    expect(says()).toBe('Try again')
    await press()
    expect(h.load).toHaveBeenCalledTimes(2)
    expect(says()).toBe('On its way $1')
  })

  it('asks the wallet from one press, and holds the line until it is verified', async () => {
    let answer = (_: PayResult) => {}
    let input: PayInput
    pay = (given) => {
      input = given
      given.onPrepared('sub-1', Math.floor(Date.now() / 1000) + 300, Date.now())
      given.onSigning()
      return new Promise((resolve) => (answer = resolve))
    }
    draw()
    expect(says()).toBe('Tip Tomás $1 from wallet')
    expect(h.load).not.toHaveBeenCalled()
    await press()
    expect(h.opened).toEqual([])
    expect(says()).toBe('Approve in your wallet')
    expect(heard()).toBe(
      'Approve in your wallet. Check your wallet before tipping again.'
    )
    expect(button().getAttribute('aria-busy')).toBe('true')
    expect(document.activeElement).toBe(button())
    expect(held()?.line).toMatchObject({ startOffset: 0 })
    // A second press asks for nothing.
    await press()
    expect(requests).toBe(1)

    await act(async () => {
      input.onSent('hash-1')
      answer({ kind: 'sent', submissionId: 'sub-1', txHash: 'hash-1' })
    })
    expect(says()).toBe('On its way $1')
    expect(onSent).not.toHaveBeenCalled()

    await act(async () => push(view('confirmed')))
    expect(onSent).toHaveBeenCalledTimes(1)
    // The line as it was chosen, with its anchor, for the receipt's Share.
    expect(onSent.mock.lastCall![0]).toMatchObject({
      amount: { cents: 100 },
      passage: { startOffset: 0, anchor: 's-1-0' },
    })
    expect(says()).toBe('Tip Tomás $1 from wallet')
    expect(held()).toBeNull()
  })

  it('opens the sheet only to choose a wallet, and goes on in the bar', async () => {
    connected = null
    draw()
    await press()
    expect(h.opened).toEqual(['read-wallet-tip'])
    await act(async () => walletTip.choose({ id: 'varial' } as never))
    expect(h.closed).toBe(1)
    expect(says()).toBe('On its way $1')
  })

  it('a closed choice sends nothing and leaves the bar as it was', async () => {
    connected = null
    draw()
    await press()
    await act(async () => {
      h.isOpen = false
      h.sheet.forEach((each) => each())
    })
    expect(says()).toBe('Tip Tomás $1 from wallet')
    expect(held()).toBeNull()
    expect(requests).toBe(0)
  })

  it('a declined approval says so, takes focus and tries again', async () => {
    pay = async (input) => {
      input.onPrepared('sub-1', Math.floor(Date.now() / 1000) + 300, Date.now())
      input.onSigning()
      return { kind: 'cancelled', submissionId: 'sub-1' }
    }
    draw()
    await press()
    expect(note()).toBe(WORDS.cancelled)
    expect(says()).toBe('Try again')
    expect(document.activeElement).toBe(host.querySelector('.qt-tip__note'))
    // Read by focus: not said twice.
    expect(heard()).toBe('')
    expect(held()).toBeNull()
    await press()
    expect(requests).toBe(2)
  })

  it('a wallet that is the writer’s own asks for another one', async () => {
    pay = async () => ({
      kind: 'refused',
      code: 'SELF_TIP',
      submissionId: null,
    })
    draw()
    await press()
    expect(note()).toBe(WORDS.ownAddress)
    expect(says()).toBe('Choose another wallet')
    await press()
    expect(h.opened).toEqual(['read-wallet-tip'])
    expect(requests).toBe(1)
  })

  it('a payment under review is never offered again', async () => {
    draw()
    await press()
    await act(async () => push(view('mismatch_review')))
    expect(note()).toBe(
      'Your wallet sent a payment we could not match exactly. We are looking into it; do not send it again.'
    )
    expect(says()).toBe('Keep reading')
    await press()
    expect(note()).toBeNull()
    expect(says()).toBe('Tip Tomás $1 from wallet')
    expect(requests).toBe(1)
  })

  it('a wallet move announces payment to the updated address and offers no retry', async () => {
    draw()
    await press()
    await act(async () => push(view('mismatch_author')))
    // Paid in full and nobody reviews it: no sentence says a review.
    expect(note()).toBe('Your tip was paid to the updated address.')
    expect(says()).toBe('Keep reading')
    await press()
    expect(note()).toBeNull()
    expect(says()).toBe('Tip Tomás $1 from wallet')
    expect(requests).toBe(1)
  })

  it('clears a cancellation for earlier words at the same offsets', async () => {
    pay = async () => ({ kind: 'cancelled', submissionId: null })
    draw()
    await press()
    draw(line(0))
    expect(note()).toBe(WORDS.cancelled)
    draw({ text: 'A wish.', startOffset: 0, endOffset: 7, anchor: 's-1-0' })
    expect(note()).toBeNull()
    expect(requests).toBe(1)
  })

  it('an earlier receipt never takes the anchor of replacement words', async () => {
    pay = async () => ({ kind: 'cancelled', submissionId: null })
    draw()
    await press()
    const earlier = { text: 'A wish.', startOffset: 0, endOffset: 7 }
    act(() => {
      announceWalletTipSent({
        requestId: 'an-earlier-edition',
        articleId: 'article-1',
        amountCents: 100,
        line: earlier,
      })
    })
    expect(onSent).toHaveBeenCalledTimes(1)
    expect(onSent.mock.lastCall![0]).toMatchObject({
      passage: { ...earlier, anchor: null },
    })
    expect(requests).toBe(1)
  })

  it('another line, or another tip, ends a failure’s words', async () => {
    pay = async () => ({ kind: 'cancelled', submissionId: null })
    draw()
    await press()
    // The same line drawn again keeps them.
    draw(line(0))
    expect(note()).toBe(WORDS.cancelled)
    draw(line(40))
    expect(note()).toBeNull()
    await press()
    expect(note()).toBe(WORDS.cancelled)
    draw(line(40), true)
    expect(note()).toBeNull()
    await press()
    expect(requests).toBe(2)
  })

  it('lets the line go when the network takes long, and still says it', async () => {
    draw()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await press()
    expect(held()).not.toBeNull()
    act(() => void vi.advanceTimersByTime(WALLET_HOLD_MS))
    expect(held()).toBeNull()
    expect(says()).toBe('On its way $1')
  })
})

describe('a tip this tab had open before the page loaded', () => {
  const kept = (over = {}) =>
    writePending({
      requestId: 'req-kept',
      observerKey: KEY,
      articleId: 'article-1',
      submissionId: 'sub-1',
      txHash: 'hash-1',
      maxTime: Math.floor(Date.now() / 1000) + 300,
      clockOffsetMs: 0,
      line: { text: 'A line.', startOffset: 0, endOffset: 7 },
      amountCents: 100,
      startedAt: Date.now(),
      reader: null,
      ...over,
    })

  it('is shown on its way, loads no wallet code and starts no second one', async () => {
    kept({ requestId: 'req-kept-1' })
    h.receipt = view('checking')
    draw(null)
    expect(says()).toBe('On its way $1')
    // The lines are the reader's: nothing is held.
    expect(held() ?? null).toBeNull()
    await press()
    expect(h.load).not.toHaveBeenCalled()
    h.receipt = view('confirmed')
    draw(null)
    expect(onSent).toHaveBeenCalledTimes(1)
    expect(says()).toBe('Tip Tomás $1 from wallet')
  })

  it('tells the server its hash again when the server has none', () => {
    kept()
    h.receipt = view('checking', null)
    draw(null)
    draw(null)
    expect(h.record).toHaveBeenCalledTimes(1)
    expect(h.record).toHaveBeenCalledWith({
      submissionId: 'sub-1',
      observerKey: KEY,
      txHash: 'hash-1',
    })
  })

  it('says why when it ends unsent', () => {
    kept({ txHash: null })
    h.receipt = view('checking', null)
    draw(null)
    expect(says()).toBe('Checking your wallet')
    h.receipt = view('expired', null)
    draw(null)
    expect(note()).toBe(WORDS.notSent)
    expect(says()).toBe('Try again')
  })

  it('says nothing was sent when the server has deleted it', () => {
    kept({ txHash: null })
    h.receipt = view('checking', null)
    draw(null)
    h.receipt = null
    draw(null)
    expect(note()).toBe(WORDS.notSent)
    expect(readPending()).toBeNull()
  })

  it('does not say it of a tip that this browser sent', () => {
    kept({ txHash: 'hash-1' })
    h.receipt = view('checking', null)
    draw(null)
    h.receipt = null
    draw(null)
    expect(note()).toBe(WORDS.unconfirmed)
    expect(readPending()).toBeNull()
    // Its end is not known: the button only puts the words away.
    expect(says()).toBe('Keep reading')
  })

  it('an end that is not known here: the button sends nothing and asks no wallet', async () => {
    kept({ txHash: 'hash-1' })
    h.receipt = view('checking', null)
    draw(null)
    h.receipt = null
    draw(null)
    expect(note()).toBe(WORDS.unconfirmed)
    await press()
    expect(note()).toBeNull()
    expect(says()).toBe('Tip Tomás $1 from wallet')
    expect(requests).toBe(0)
    expect(h.opened).toEqual([])
    expect(h.load).not.toHaveBeenCalled()
  })

  it('names it as the last tip on another article', () => {
    kept({ articleId: 'article-2' })
    h.receipt = view('checking')
    draw(null)
    expect(says()).toBe('Checking your last tip')
  })
})

// It may still be paid: no words and no button here lead to a second one.
describe('a tip that could not be confirmed in time', () => {
  const MINUTE = 60_000
  const T0 = Date.UTC(2026, 11, 31, 9)
  /** The last second a ledger can take the tip, on the server's clock. */
  const maxTime = (T0 + 5 * MINUTE) / 1000
  beforeEach(() => {
    vi.useFakeTimers({ now: T0, shouldAdvanceTime: false })
  })
  const runs = (ms: number) =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const THIS =
    'We couldn’t confirm this tip. Check your wallet before tipping again.'
  const LAST =
    'We couldn’t confirm your last wallet tip. Check your wallet before tipping again.'
  const OFFER = 'Tip Tomás $1 from wallet'
  /** Says so, with one button, and that button sends nothing. */
  const onlyKeepsReading = async (words = THIS) => {
    expect(note()).toBe(words)
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(says()).toBe('Keep reading')
    const before = [requests, h.load.mock.calls.length, h.opened.length]
    await press()
    await runs(MINUTE)
    expect([requests, h.load.mock.calls.length, h.opened.length]).toEqual(
      before
    )
    expect(note()).toBeNull()
  }
  /** From the end of the tip's time until it is given up. */
  const ends = [
    ['the wallet sent it', 'hash-1', 'On its way $1', 15 * MINUTE],
    ['no send was seen', null, 'Checking your wallet', MINUTE],
  ] as const

  it.each(ends)(
    'on the page it was pressed on: %s',
    async (_kind, txHash, meanwhile, after) => {
      pay = async (input) => {
        input.onPrepared('sub-1', maxTime, Date.now())
        input.onSigning()
        // The wallet's window went away without an answer.
        if (!txHash) throw new Error('closed')
        input.onSent(txHash)
        return { kind: 'sent', submissionId: 'sub-1', txHash }
      }
      draw()
      await press()
      await runs(5 * MINUTE + after - 1)
      expect(note()).toBeNull()
      expect(says()).toBe(meanwhile)
      await press()
      expect(requests).toBe(1)
      await runs(1)
      await onlyKeepsReading()
    }
  )

  it.each(ends)(
    'on a page that loaded again before its time was over: %s',
    async (_kind, txHash, meanwhile, after) => {
      writePending({
        requestId: 'req-kept',
        observerKey: KEY,
        articleId: 'article-1',
        submissionId: 'sub-1',
        txHash,
        maxTime,
        clockOffsetMs: 0,
        line: null,
        amountCents: 100,
        startedAt: T0,
        reader: null,
      })
      h.receipt = view('checking', txHash)
      draw()
      await runs(5 * MINUTE + after - 1)
      expect(note()).toBeNull()
      expect(says()).toBe(meanwhile)
      await press()
      expect(h.load).not.toHaveBeenCalled()
      await runs(100)
      await onlyKeepsReading()
      expect(h.load).not.toHaveBeenCalled()
    }
  )

  const slot = () => JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null')
  const noteOf = (reader: string | null) => ({ unconfirmed: true, reader })
  const kept = (over: Partial<PendingWalletTip> = {}) =>
    writePending({
      requestId: 'req-kept',
      observerKey: KEY,
      articleId: 'article-1',
      submissionId: 'sub-1',
      txHash: 'hash-1',
      maxTime,
      clockOffsetMs: 0,
      line: { text: 'A line.', startOffset: 0, endOffset: 7 },
      amountCents: 100,
      startedAt: T0,
      reader: null,
      ...over,
    })
  /** The page goes and loads again. */
  const loads = (passage: unknown = null, on = article) => {
    act(() => root.unmount())
    walletTip.stop()
    root = createRoot(host)
    draw(passage, false, on)
  }
  const another = { ...(article as object), id: 'article-2' } as never
  const LATE = 5 * MINUTE + 15 * MINUTE
  /** The tab's storage takes none of these. */
  const refuses = (which: ('getItem' | 'setItem' | 'removeItem')[]) => {
    const real = sessionStorage
    const no = () => {
      throw new DOMException('refused', 'SecurityError')
    }
    vi.stubGlobal('sessionStorage', {
      getItem: which.includes('getItem') ? no : real.getItem.bind(real),
      setItem: which.includes('setItem') ? no : real.setItem.bind(real),
      removeItem: which.includes('removeItem')
        ? no
        : real.removeItem.bind(real),
    })
  }

  describe('after a reload', () => {
    it.each(ends)(
      'is said again until its button is pressed, and nothing of the tip is kept: %s',
      async (_kind, txHash, _meanwhile, after) => {
        pay = async (input) => {
          input.onPrepared('sub-1', maxTime, Date.now())
          input.onSigning()
          if (!txHash) throw new Error('closed')
          input.onSent(txHash)
          return { kind: 'sent', submissionId: 'sub-1', txHash }
        }
        draw()
        await press()
        expect(slot()).toMatchObject({ requestId: 'req-0', reader: null })
        await runs(5 * MINUTE + after)
        expect(note()).toBe(THIS)
        expect(slot()).toEqual(noteOf(null))
        loads()
        expect(note()).toBe(LAST)
        loads()
        await onlyKeepsReading(LAST)
        expect(slot()).toBeNull()
        loads()
        expect(note()).toBeNull()
        expect(says()).toBe(OFFER)
      }
    )

    it.each(ends)(
      'is said by the first draw of a page that loads only after its time: %s',
      async (_kind, txHash, _meanwhile, after) => {
        kept({ txHash })
        h.receipt = view('checking', txHash)
        vi.setSystemTime(T0 + 5 * MINUTE + after)
        draw(null)
        expect(note()).toBe(LAST)
        expect(says()).toBe('Keep reading')
        expect(slot()).toEqual(noteOf(null))
        await onlyKeepsReading(LAST)
        expect(h.load).not.toHaveBeenCalled()
        expect(slot()).toBeNull()
        // Then the next one is a tip as ever.
        expect(says()).toBe(OFFER)
        await press()
        expect(requests).toBe(1)
      }
    )

    it.each(ends)(
      'is not said a moment before its time is over: %s',
      (_kind, txHash, meanwhile, after) => {
        kept({ txHash })
        h.receipt = view('checking', txHash)
        vi.setSystemTime(T0 + 5 * MINUTE + after - 1)
        draw(null)
        expect(note()).toBeNull()
        expect(says()).toBe(meanwhile)
        expect(slot()).toMatchObject({ requestId: 'req-kept' })
      }
    )

    it('a tip no wallet was asked for says nothing', () => {
      kept({ submissionId: null, txHash: null, maxTime: null })
      vi.setSystemTime(T0 + LATE)
      draw(null)
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
    })

    it('a tip that arrived in time is a receipt, and nothing after it', () => {
      kept()
      h.receipt = view('checking')
      draw(null)
      h.receipt = view('confirmed')
      draw(null)
      expect(onSent).toHaveBeenCalledTimes(1)
      expect(slot()).toBeNull()
      vi.setSystemTime(T0 + LATE)
      loads()
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
    })

    it('its time runs out as the receipt of a tip that arrived is drawn: the receipt, and no warning', () => {
      kept({ requestId: 'req-kept-2' })
      h.receipt = view('checking')
      drawWith(() => {})
      act(() => void vi.advanceTimersByTime(LATE))
      expect(says()).toBe('On its way $1')
      h.receipt = view('confirmed')
      drawWith(() => void vi.advanceTimersByTime(100))
      expect(onSent).toHaveBeenCalledTimes(1)
      expect(note()).toBeNull()
      expect(slot()).toBeNull()
      loads()
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
    })

    // Its key is not kept past its time, so the page cannot ask any more.
    it('a tip that arrived after the page had gone is still only not confirmed', () => {
      kept()
      h.receipt = view('confirmed')
      vi.setSystemTime(T0 + LATE)
      draw(null)
      expect(onSent).not.toHaveBeenCalled()
      expect(note()).toBe(LAST)
    })

    it('a page from before the note takes the slot as empty, and as its own', () => {
      kept()
      vi.setSystemTime(T0 + LATE)
      draw(null)
      expect(slot()).toEqual(noteOf(null))
      expect(readPending()).toBeNull()
      act(() => kept({ requestId: 'req-old-page', maxTime: maxTime + 1200 }))
      expect(readPending()?.requestId).toBe('req-old-page')
      expect(note()).toBeNull()
      expect(says()).toBe('On its way $1')
    })
  })

  // It was sent, so an older copy of the server's database can lack its row.
  describe('whose row the server does not have any more', () => {
    /** The page reads its row, and then that there is none. */
    const goes = (txHash: string | null = 'hash-1') => {
      h.receipt = view('checking', txHash)
      draw(null)
      h.receipt = null
      draw(null)
    }

    it('is said again after a reload until its button is pressed, and nothing of the tip is kept', async () => {
      kept()
      goes()
      expect(note()).toBe(THIS)
      expect(slot()).toEqual(noteOf(null))
      loads()
      expect(note()).toBe(LAST)
      loads(null, another)
      await onlyKeepsReading(LAST)
      expect(slot()).toBeNull()
      loads()
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
      expect(h.load).not.toHaveBeenCalled()
    })

    it('is said by the first answer of a page that loads after it went', async () => {
      kept()
      h.receipt = null
      draw(null)
      expect(slot()).toEqual(noteOf(null))
      await onlyKeepsReading()
      expect(slot()).toBeNull()
    })

    // The page reads the row twice: for its tip under way, and for its button.
    it.each(['the tip under way', 'the button'])(
      'so too on the page it was pressed on: %s hears it first',
      async (first) => {
        draw()
        await press()
        act(() => push(view('checking')))
        h.receipt = view('checking')
        draw()
        expect(says()).toBe('On its way $1')
        const each = [
          () => act(() => push(null)),
          () => {
            h.receipt = null
            draw()
          },
        ]
        if (first === 'the button') each.reverse()
        for (const hears of each) hears()
        expect(note()).toBe(THIS)
        expect(slot()).toEqual(noteOf(null))
        loads()
        await onlyKeepsReading(LAST)
        expect(slot()).toBeNull()
      }
    )

    // Its first answer came from an older copy: the row is there after all.
    it.each([
      ['arrived', view('confirmed'), null],
      ['failed on the network', view('failed'), WORDS.failedAfterSend],
    ])(
      'the page it was pressed on hears after all that it %s: that is said, and no warning after it',
      async (_how, end, words) => {
        // A request of its own: each is told once in a page.
        requests = words ? 41 : 40
        draw()
        await press()
        h.receipt = null
        draw()
        expect(slot()).toEqual(noteOf(null))
        expect(says()).toBe('On its way $1')
        act(() => push(view('checking')))
        act(() => push(end))
        expect(onSent).toHaveBeenCalledTimes(words ? 0 : 1)
        expect(note()).toBe(words)
        expect(slot()).toBeNull()
        loads()
        expect(note()).toBeNull()
        expect(says()).toBe(OFFER)
      }
    )

    it('is said as the last wallet tip on another article', async () => {
      kept({ articleId: 'article-2' })
      goes()
      expect(slot()).toEqual(noteOf(null))
      await onlyKeepsReading(LAST)
      expect(slot()).toBeNull()
    })

    it('with no send seen, nothing was sent, and nothing is said after a reload', () => {
      kept({ txHash: null })
      goes(null)
      expect(note()).toBe(WORDS.notSent)
      expect(says()).toBe('Try again')
      expect(slot()).toBeNull()
      loads()
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
    })
  })

  describe('on another article, or beside another line', () => {
    it('is said as the last wallet tip, not as one of this article', async () => {
      kept({ articleId: 'article-2' })
      vi.setSystemTime(T0 + LATE)
      draw(null)
      await onlyKeepsReading(LAST)
    })

    it('so too where its time ends on that page', async () => {
      kept({ articleId: 'article-2' })
      h.receipt = view('checking')
      draw(null)
      expect(says()).toBe('Checking your last tip')
      await runs(LATE + 100)
      await onlyKeepsReading(LAST)
      expect(slot()).toBeNull()
    })

    it('so too in a page that goes on to the next article', async () => {
      draw()
      await press()
      await runs(LATE)
      expect(note()).toBe(THIS)
      draw(null, false, another)
      expect(note()).toBe(LAST)
      const before = requests
      await press()
      expect(note()).toBeNull()
      expect(requests).toBe(before)
      draw(null)
      expect(note()).toBeNull()
    })

    // The wallet stayed open past the tip's time, and can still send it. The
    // page that is left holds that tip; the next one has only what the tab keeps.
    it('so too where the wallet never answered: no second tip goes from the next article', async () => {
      pay = (input) => {
        input.onPrepared('sub-1', maxTime, Date.now())
        input.onSigning()
        return new Promise(() => {})
      }
      draw()
      await press()
      await runs(6 * MINUTE + 100)
      expect(note()).toBeNull()
      expect(says()).toBe('Approve in your wallet')
      draw(null, false, another)
      const first = [note(), says()]
      await press()
      expect(requests).toBe(1)
      expect(first).toEqual([LAST, 'Keep reading'])
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
      expect(slot()).toBeNull()
    })

    it('replacement words still warn the same reader about an unknown result', async () => {
      draw()
      await press()
      await runs(LATE)
      expect(note()).toBe(THIS)
      draw({ text: 'A wish.', startOffset: 0, endOffset: 7, anchor: 's-1-0' })
      expect(note()).toBe(LAST)
      await onlyKeepsReading(LAST)
      expect(requests).toBe(1)
    })

    it('another line does not put it away', async () => {
      draw()
      await press()
      await runs(LATE)
      expect(note()).toBe(THIS)
      draw(line(40))
      expect(note()).toBe(LAST)
      await onlyKeepsReading(LAST)
    })

    it('waits while another tip has the bar, and is there after it', async () => {
      kept()
      vi.setSystemTime(T0 + LATE)
      draw(null, true)
      expect(note()).toBeNull()
      expect(button().getAttribute('aria-disabled')).toBe('true')
      await press()
      expect(requests).toBe(0)
      draw(null)
      await onlyKeepsReading(LAST)
    })

    it('another tip that is under way as its time ends stays in view, and only then the warning stands alone', async () => {
      const alone = () => button().hasAttribute('data-unconfirmed')
      kept()
      h.receipt = view('checking')
      draw(null)
      draw(null, true)
      await runs(LATE + 100)
      expect(note()).toBe(THIS)
      expect(alone()).toBe(false)
      draw(null)
      expect(alone()).toBe(true)
      await onlyKeepsReading()
      expect(alone()).toBe(false)
      expect(slot()).toBeNull()
    })
  })

  describe('belongs to its own reader', () => {
    const TOKEN = '__convexAuthJWT_httpsxconvexcloud'
    const token = (sub: string) =>
      `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
    const nobody = () => localStorage.removeItem(TOKEN)
    const holds = (sub: string | null) =>
      sub === null ? nobody() : localStorage.setItem(TOKEN, token(sub))
    /** What the sign-in library of the page says. */
    const answers = (auth: 'loading' | 'signed-in' | 'signed-out') =>
      act(() => {
        paymentsStore.readSession()
        paymentsStore.setAuth(auth)
      })
    /** Who is here at the next load, as that page knows it. */
    const isHere = (sub: string | null) => {
      holds(sub)
      act(() => paymentsStore.setAuth(sub ? 'signed-in' : 'signed-out'))
    }
    /** The page hears of it: a sign-in or sign-out of any tab. */
    const comes = (sub: string | null) => {
      holds(sub)
      answers(sub ? 'signed-in' : 'signed-out')
    }
    beforeEach(() => {
      vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://x.convex.cloud')
      nobody()
      paymentsStore.readSession()
    })
    afterEach(() => {
      nobody()
      paymentsStore.readSession()
      vi.unstubAllEnvs()
    })
    const lateFor = (reader: string | null | undefined) => {
      kept({ reader })
      if (reader === undefined) {
        const { reader: _, ...old } = slot()
        sessionStorage.setItem(PENDING_KEY, JSON.stringify(old))
      }
      vi.setSystemTime(T0 + LATE)
    }

    it('keeps the account at the press, and no session', async () => {
      isHere('ann|s1')
      draw()
      await press()
      expect(slot()).toMatchObject({ requestId: 'req-0', reader: 'ann' })
      await runs(LATE)
      expect(note()).toBe(THIS)
      expect(slot()).toEqual(noteOf('ann'))
    })

    it('is there for them after a reload, by the first draw', async () => {
      lateFor('ann')
      isHere('ann|s1')
      draw(null)
      await onlyKeepsReading(LAST)
    })

    it.each<[string, string | null, string | null]>([
      ['another account', 'ann', 'ben|s1'],
      ['nobody, after a sign-out', 'ann', null],
      ['an account, after a visitor', null, 'ann|s1'],
    ])('is gone for good on a load with %s', (_who, reader, sub) => {
      lateFor(reader)
      isHere(sub)
      draw(null)
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
      expect(slot()).toBeNull()
      isHere(reader && `${reader}|s1`)
      loads()
      expect(note()).toBeNull()
    })

    it.each<[string, string | null, string | null]>([
      ['another account', 'ann|s1', 'ben|s1'],
      ['nobody, after a sign-out', 'ann|s1', null],
      ['an account, after a visitor', null, 'ann|s1'],
    ])('goes from an open page that has %s', async (_who, first, then) => {
      // As the page that was pressed on says it, and as a later one does.
      isHere(first)
      draw()
      await press()
      await runs(LATE)
      expect(note()).toBe(THIS)
      comes(then)
      expect(note()).toBeNull()
      expect(slot()).toBeNull()
      comes(first)
      expect(note()).toBeNull()

      lateFor(first && 'ann')
      loads()
      expect(note()).toBe(LAST)
      comes(then)
      expect(note()).toBeNull()
      expect(slot()).toBeNull()
    })

    it('is never said to who came before its time was over', async () => {
      isHere('ann|s1')
      draw()
      await press()
      comes('ben|s1')
      await runs(LATE)
      expect(note()).toBeNull()
      expect(slot()).toBeNull()

      vi.setSystemTime(T0)
      kept({ reader: 'ann' })
      h.receipt = view('checking')
      loads()
      await runs(LATE + 100)
      expect(note()).toBeNull()
      expect(slot()).toBeNull()
    })

    // Both ways in which the end of a sent tip is not heard.
    const NOT_HEARD = {
      'its time is over': async () => runs(LATE + 100),
      'the server has no row for it any more': async () => {
        h.receipt = null
        draw(null)
      },
    }
    /** An open page of `sub` with that tip on its way, and then its end. */
    const endsFor = async (
      sub: string | null,
      reader: string | null,
      way: keyof typeof NOT_HEARD
    ) => {
      vi.setSystemTime(T0)
      isHere(sub)
      kept({ reader })
      h.receipt = view('checking')
      loads()
      await NOT_HEARD[way]()
    }
    const nothingSaid = () => {
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
      expect(host.textContent).not.toMatch(/last|confirm|A line/)
      expect(slot()).toBeNull()
    }

    describe.each(Object.keys(NOT_HEARD) as (keyof typeof NOT_HEARD)[])(
      'where %s',
      (way) => {
        it.each<[string, string | null, string | null]>([
          ['another account', 'ann|s1', 'ben|s1'],
          ['nobody, after a sign-out', 'ann|s1', null],
          ['an account, after a visitor', null, 'ann|s1'],
        ])('it goes for good with %s', async (_who, first, then) => {
          const reader = first && 'ann'
          // The page that heard it.
          await endsFor(first, reader, way)
          expect(note()).toBe(THIS)
          expect(slot()).toEqual(noteOf(reader))
          comes(then)
          nothingSaid()
          comes(first)
          nothingSaid()
          // A page that loaded after it.
          await endsFor(first, reader, way)
          loads()
          expect(note()).toBe(LAST)
          comes(then)
          nothingSaid()
          // A load by who came after.
          await endsFor(first, reader, way)
          isHere(then)
          loads()
          nothingSaid()
          isHere(first)
          loads()
          nothingSaid()
        })

        it.each([
          ['another account', 'ben|s1'],
          ['nobody', null],
        ])('it is never said to %s who was here first', async (_who, sub) => {
          await endsFor(sub, 'ann', way)
          nothingSaid()
        })

        it('its reader hears it after a reload and on another article, with one button', async () => {
          await endsFor('ann|s1', 'ann', way)
          expect(says()).toBe('Keep reading')
          expect(host.querySelectorAll('button')).toHaveLength(1)
          loads()
          expect(note()).toBe(LAST)
          loads(null, another)
          await onlyKeepsReading(LAST)
          loads()
          nothingSaid()
        })
      }
    )

    // The tip under way on the last article is let go only after the next one
    // is drawn.
    it('is not drawn for who came meanwhile, not even as the page goes on to the next article', async () => {
      isHere('ann|s1')
      drawWith(() => {})
      await press()
      h.receipt = null
      drawWith(() => {})
      expect(slot()).toEqual(noteOf('ann'))
      comes('ben|s1')
      expect(says()).toBe('On its way $1')
      const drawn: (string | null)[] = []
      drawWith(() => void drawn.push(note()), another)
      expect(drawn).toEqual([null])
      nothingSaid()
      comes('ann|s1')
      nothingSaid()
    })

    it.each(['ann|s1', null])(
      'a tip kept before the account was can be anybody’s: nobody is told (here: %s)',
      (sub) => {
        lateFor(undefined)
        isHere(sub)
        draw(null)
        nothingSaid()
      }
    )

    describe('while the page does not know who is here', () => {
      /** Nothing of the old tip is said, and no next one starts. */
      const waits = async () => {
        expect(note()).toBeNull()
        expect(quietly()).toBeNull()
        expect(says()).toBe(OFFER)
        expect(host.textContent).not.toMatch(/last|confirm|A line/)
        expect(button().getAttribute('aria-disabled')).toBe('true')
        const before = [requests, h.load.mock.calls.length, h.opened.length]
        await press()
        expect([requests, h.load.mock.calls.length, h.opened.length]).toEqual(
          before
        )
        expect(says()).toBe(OFFER)
      }
      /** Then the next one is a tip as ever. */
      const tips = async () => {
        expect(button().getAttribute('aria-disabled')).toBeNull()
        const before = requests
        await press()
        expect(requests).toBe(before + 1)
      }

      it.each<['a note' | 'a tip', string | null]>([
        ['a note', 'ann'],
        ['a tip', 'ann'],
        ['a note', null],
        ['a tip', null],
      ])(
        'a load with %s of %s: hidden and kept, and said once its reader is known',
        async (what, reader) => {
          lateFor(reader)
          if (what === 'a note')
            sessionStorage.setItem(PENDING_KEY, JSON.stringify(noteOf(reader)))
          const before = slot()
          holds(reader && `${reader}|s1`)
          answers('loading')
          draw(null)
          await waits()
          expect(slot()).toEqual(before)
          answers(reader ? 'signed-in' : 'signed-out')
          await onlyKeepsReading(LAST)
          await tips()
        }
      )

      it.each<[string, string | null]>([
        ['nobody is here', null],
        ['another account is here', 'ben|s1'],
      ])('it goes for good once %s', async (_who, sub) => {
        lateFor('ann')
        holds(sub)
        answers('loading')
        draw(null)
        await waits()
        expect(slot()).toMatchObject({ requestId: 'req-kept', reader: 'ann' })
        answers(sub ? 'signed-in' : 'signed-out')
        nothingSaid()
        comes('ann|s2')
        nothingSaid()
        loads()
        nothingSaid()
        await tips()
      })

      // Another tab's sign-out: the token is gone before the page's own
      // sign-in library has said so.
      it('an open page hides it when the token goes, and deletes it when the sign-out is sure', async () => {
        isHere('ann|s1')
        draw()
        await press()
        await runs(LATE)
        expect(note()).toBe(THIS)
        holds(null)
        act(() => paymentsStore.readSession())
        await waits()
        expect(slot()).toEqual(noteOf('ann'))
        // Not a sign-out after all: it is said as before.
        comes('ann|s1')
        expect(note()).toBe(THIS)
        holds(null)
        act(() => paymentsStore.readSession())
        answers('signed-out')
        nothingSaid()
        comes('ann|s2')
        nothingSaid()
      })

      it('a session that ended by itself: hidden while its token is stored, and then gone for good', async () => {
        lateFor('ann')
        isHere('ann|s1')
        draw(null)
        expect(note()).toBe(LAST)
        answers('signed-out')
        await waits()
        expect(slot()).toEqual(noteOf('ann'))
        // The shell drops the token that the server refused.
        holds(null)
        act(() => paymentsStore.readSession())
        nothingSaid()
        comes('ann|s2')
        nothingSaid()
        loads()
        nothingSaid()
      })

      it('its time ends meanwhile: kept for its reader, and said to them', async () => {
        vi.setSystemTime(T0)
        kept({ reader: 'ann' })
        h.receipt = view('checking')
        isHere('ann|s1')
        draw(null)
        answers('loading')
        await runs(LATE + 100)
        await waits()
        expect(slot()).toEqual(noteOf('ann'))
        answers('signed-in')
        await onlyKeepsReading()
      })
    })

    // The tip itself stays: it is checked, and holds the tab, as before.
    describe('a tip whose reader left while it was under way', () => {
      const LEAVES: [string, string | null, string | null][] = [
        ['a sign-out', 'ann|s1', null],
        ['another account', 'ann|s1', 'ben|s1'],
        ['a sign-in of a visitor', null, 'ann|s1'],
      ]
      const WAYS = Object.keys(NOT_HEARD) as (keyof typeof NOT_HEARD)[]

      it.each(
        LEAVES.flatMap((each) => WAYS.map((way) => [...each, way] as const))
      )(
        '%s (%s, then %s): nobody hears of it where %s, also not its reader, back again',
        async (_how, first, then, way) => {
          const reader = first && 'ann'
          kept({ reader })
          h.receipt = view('checking')
          isHere(first)
          draw(null)
          expect(says()).toBe('On its way $1')
          comes(then)
          expect(slot()).toMatchObject({
            requestId: 'req-kept',
            txHash: 'hash-1',
            observerKey: KEY,
            reader: LEFT,
          })
          expect(sessionStorage.getItem(PENDING_KEY)).not.toContain('ann')
          expect(says()).toBe('On its way $1')
          expect(quietly()).toBeNull()
          // The guard on a second press is as before.
          await press()
          expect(requests).toBe(0)
          comes(first && 'ann|s2')
          expect(quietly()).toBeNull()
          loads()
          expect(says()).toBe('On its way $1')
          expect(quietly()).toBeNull()
          await press()
          expect(requests).toBe(0)
          await NOT_HEARD[way]()
          nothingSaid()
          loads()
          nothingSaid()
        }
      )

      it.each(LEAVES)(
        '%s (%s, then %s), on the page it was pressed on',
        async (_how, first, then) => {
          isHere(first)
          draw()
          await press()
          comes(then)
          expect(says()).toBe('On its way $1')
          expect(slot()).toMatchObject({ requestId: 'req-0', reader: LEFT })
          comes(first && 'ann|s2')
          await press()
          expect(requests).toBe(1)
          await runs(LATE)
          nothingSaid()
          loads()
          nothingSaid()
        }
      )

      // Reconciliation is as before: what is known is said.
      it.each([
        ['arrived', view('confirmed'), null],
        ['failed on the network', view('failed'), WORDS.failedAfterSend],
      ])('a late result is still heard: it %s', async (how, end, words) => {
        kept({ reader: 'ann', requestId: `req-late-${how}` })
        h.receipt = view('checking')
        isHere('ann|s1')
        draw(null)
        comes(null)
        await runs(LATE - MINUTE)
        h.receipt = end
        draw(null)
        expect(onSent).toHaveBeenCalledTimes(words ? 0 : 1)
        expect(note()).toBe(words)
        expect(slot()).toBeNull()
        loads()
        nothingSaid()
      })

      it('while the wallet was being chosen: it is kept as nobody’s', async () => {
        connected = null
        isHere('ann|s1')
        draw()
        await press()
        expect(says()).toBe('Opening your wallet')
        comes(null)
        comes('ann|s2')
        await act(async () => void walletTip.choose({ id: 'any' } as never))
        await runs(0)
        expect(requests).toBe(1)
        expect(slot()).toMatchObject({ requestId: 'req-0', reader: LEFT })
        await runs(LATE)
        nothingSaid()
      })
    })

    describe('where this tab can keep nothing', () => {
      const ALL = ['getItem', 'setItem', 'removeItem'] as const
      afterEach(() => vi.unstubAllGlobals())

      it('a visitor is asked to look in their wallet before they leave, and nobody is told after it', async () => {
        refuses([...ALL])
        draw()
        await press()
        expect(says()).toBe('On its way $1')
        expect(quietly()).toBe(WORDS.checkFirst)
        comes('ann|s1')
        expect(quietly()).toBeNull()
        comes(null)
        expect(quietly()).toBeNull()
        // The guard on a second press is as before.
        await press()
        expect(requests).toBe(1)
        await runs(LATE)
        expect(note()).toBeNull()
        expect(says()).toBe(OFFER)
      })

      it('its own reader hears it on the open page, and not once they have left', async () => {
        refuses([...ALL])
        isHere('ann|s1')
        draw()
        await press()
        await runs(LATE)
        expect(note()).toBe(THIS)
        comes(null)
        expect(note()).toBeNull()
        comes('ann|s2')
        expect(note()).toBeNull()
        expect(says()).toBe(OFFER)
      })

      it('nor where no page can read the token: who the server answered for counts', async () => {
        refuses([...ALL])
        vi.stubGlobal('localStorage', {
          getItem: () => {
            throw new DOMException('refused', 'SecurityError')
          },
        })
        const answered = (owner: string | null) =>
          act(() =>
            paymentsStore.set({ auth: 'signed-in', session: null, owner })
          )
        answered('ann|s1')
        draw()
        await press()
        expect(quietly()).toBeNull()
        await runs(LATE)
        expect(note()).toBe(THIS)
        // Hidden while the server has not answered.
        answered(null)
        expect(note()).toBeNull()
        expect(button().getAttribute('aria-disabled')).toBe('true')
        answered('ann|s1')
        expect(note()).toBe(THIS)
        answered('ben|s1')
        expect(note()).toBeNull()
        answered('ann|s1')
        expect(note()).toBeNull()
      })

      it('a tip that cannot be marked as left holds the tab all the same, and is not said to who is here', async () => {
        kept({ reader: 'ann' })
        h.receipt = view('checking')
        refuses(['setItem'])
        isHere(null)
        draw(null)
        expect(slot()).toMatchObject({ requestId: 'req-kept', reader: 'ann' })
        expect(says()).toBe('On its way $1')
        expect(quietly()).toBeNull()
        await press()
        expect(requests).toBe(0)
        await runs(LATE + 100)
        nothingSaid()
      })
    })

    describe('a visitor’s tip under way, before they leave it to sign in', () => {
      const FIRST = 'Check your wallet before tipping again.'
      /** The line, with no button of its own. */
      const saysFirst = () => {
        expect(quietly()).toBe(FIRST)
        expect(note()).toBeNull()
        expect(host.querySelectorAll('button')).toHaveLength(1)
        expect(button().getAttribute('aria-busy')).toBe('true')
        expect(heard()).toMatch(new RegExp(`\\. ${FIRST}$`))
      }

      it('from the wallet’s prompt until it has arrived, late too', async () => {
        let answer = (_: PayResult) => {}
        let input: PayInput
        pay = (given) => {
          input = given
          return new Promise((resolve) => (answer = resolve))
        }
        // A request of its own: each is told once in a page.
        requests = 60
        draw()
        expect(quietly()).toBeNull()
        await press()
        // Nothing was asked of the wallet yet.
        expect(says()).toBe('Opening your wallet')
        expect(quietly()).toBeNull()
        act(() => {
          input.onPrepared('sub-1', maxTime, Date.now())
          input.onSigning()
        })
        expect(says()).toBe('Approve in your wallet')
        saysFirst()
        await act(async () => {
          input.onSent('hash-1')
          answer({ kind: 'sent', submissionId: 'sub-1', txHash: 'hash-1' })
        })
        saysFirst()
        await runs(LATE - MINUTE)
        saysFirst()
        act(() => push(view('confirmed')))
        expect(onSent).toHaveBeenCalledTimes(1)
        expect(quietly()).toBeNull()
        expect(says()).toBe(OFFER)
      })

      it.each([
        ['was cancelled', { kind: 'cancelled', submissionId: 'sub-1' }],
        ['was refused', { kind: 'refused', code: null, submissionId: 'sub-1' }],
      ] as [string, PayResult][])(
        'goes with a tip that %s',
        async (_how, result) => {
          pay = async (input) => {
            input.onPrepared('sub-1', maxTime, Date.now())
            input.onSigning()
            return result
          }
          draw()
          await press()
          expect(note()).toMatch(/Nothing was sent\.$/)
          expect(quietly()).toBeNull()
        }
      )

      it.each(ends)(
        'is there after a reload, until the whole warning takes its place: %s',
        async (_kind, txHash, meanwhile, after) => {
          kept({ txHash })
          h.receipt = view('checking', txHash)
          draw(null)
          expect(says()).toBe(meanwhile)
          saysFirst()
          await runs(5 * MINUTE + after + 100)
          expect(note()).toBe(THIS)
          expect(quietly()).toBeNull()
        }
      )

      it('a late failure takes it away', () => {
        kept()
        h.receipt = view('checking')
        draw(null)
        saysFirst()
        h.receipt = view('failed')
        draw(null)
        expect(note()).toBe(WORDS.failedAfterSend)
        expect(quietly()).toBeNull()
      })

      it('is for nobody signed in, and not before the page knows that', async () => {
        kept()
        h.receipt = view('checking')
        answers('loading')
        draw(null)
        expect(says()).toBe('On its way $1')
        expect(quietly()).toBeNull()
        answers('signed-out')
        saysFirst()
        comes('ann|s1')
        expect(quietly()).toBeNull()

        sessionStorage.clear()
        act(() => kept({ reader: 'ann' }))
        loads()
        expect(says()).toBe('On its way $1')
        expect(quietly()).toBeNull()
      })
    })
  })

  describe('where this tab can keep nothing', () => {
    afterEach(() => vi.unstubAllGlobals())

    it('the page says it for as long as it is open; the next load knows of no tip', async () => {
      refuses(['getItem', 'setItem', 'removeItem'])
      draw()
      await press()
      await runs(LATE)
      expect(note()).toBe(THIS)
      loads()
      expect(note()).toBeNull()
      expect(says()).toBe(OFFER)
    })

    it('nothing of the tip outlasts its time where only the note is refused', async () => {
      kept()
      h.receipt = view('checking')
      draw(null)
      refuses(['setItem'])
      await runs(LATE + 100)
      expect(slot()).toBeNull()
      await onlyKeepsReading()
    })
  })

  it('goes with the sign-out, and a tip that can still arrive stays', async () => {
    const { cleanups } = await import('@/shell/signOut/pocket')
    const { run } = cleanups.find(({ name }) => name === 'wallet tip warning')!
    for (const reader of ['ann', null]) {
      vi.setSystemTime(T0)
      kept({ reader })
      const { reader: _, ...tip } = slot()
      await run({ unfinished: [] })
      // Nobody is told how it ends.
      expect(slot()).toEqual({ ...tip, reader: LEFT })
      vi.setSystemTime(T0 + LATE)
      await run({ unfinished: [] })
      expect(slot()).toBeNull()
      sessionStorage.setItem(PENDING_KEY, JSON.stringify(noteOf(reader)))
      await run({ unfinished: [] })
      expect(slot()).toBeNull()
    }
  })

  it('leaves a tip that still holds the tab where it is', () => {
    kept()
    clearUnconfirmed()
    expect(slot()).toMatchObject({ requestId: 'req-kept' })
    clearUnconfirmed(T0 + LATE)
    expect(slot()).toBeNull()
  })
})

it('every refusal before signing says nothing was sent and has one way on', () => {
  for (const code of [
    'SELF_TIP',
    'RATE_LIMITED',
    'PAUSED',
    'PRICE_UNAVAILABLE',
    'PAYOUT_ADDRESS_CHANGED',
    'WALLET_TIPS_OFF',
    'HIGHLIGHT_INVALID',
    null,
  ])
    expect(refusalWords(code)).toMatch(/Nothing was sent\.$/)
  expect(wayAfter(refusalWords('PAUSED'))).toBe('leave')
  expect(wayAfter(refusalWords('WALLET_TIPS_OFF'))).toBe('leave')
  expect(wayAfter(refusalWords('PRICE_UNAVAILABLE'))).toBe('again')
  expect(wayAfter(WORDS.unconfirmed)).toBe('leave')
  expect(wayAfter(WORDS.unconfirmedLast)).toBe('leave')
})
