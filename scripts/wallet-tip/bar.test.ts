// @vitest-environment happy-dom
// Tip from wallet in the tip bar: one press, the button that says where the
// tip is, one reason with one way on when it did not go, and a sheet only to
// choose a wallet. The real flow and store, over a wallet and a server the
// test drives.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PayInput,
  PayResult,
  WalletTipReceiptView,
  WalletTipServices,
} from '@/lib/walletTip/services'
import { readPending, writePending } from '@/lib/walletTip/pending'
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
let push: (receipt: WalletTipReceiptView) => void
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
function draw(passage: unknown = line(0), off = false) {
  act(() =>
    root.render(
      createElement(WalletTipAction, {
        article,
        passage: passage as never,
        off,
        onHold,
        onSent,
      })
    )
  )
}
const button = () => host.querySelector('button')!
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
    expect(heard()).toBe('Approve in your wallet')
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
  /** Says so, with one button, and that button sends nothing. */
  const onlyKeepsReading = async () => {
    expect(note()).toBe(
      'We could not confirm this tip in time. If your wallet sent it, it still arrives.'
    )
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
})
