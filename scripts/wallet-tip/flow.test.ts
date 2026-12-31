import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isFinal,
  receiptPhase,
  walletTipRun,
  type WalletTipPhase,
} from '@/lib/walletTip/flow'
import {
  LEFT,
  OBSERVER_KEY_KEY,
  PENDING_KEY,
  tabObserverKey,
  clearPending,
  holdsBrowser,
  leaveUnconfirmed,
  readPending,
  readUnconfirmed,
  settleReader,
  settleUnconfirmed,
  writePending,
  type PendingWalletTip,
} from '@/lib/walletTip/pending'
import type {
  PayInput,
  PayResult,
  WalletTipReceiptView,
  WalletTipRequest,
  WalletTipServices,
} from '@/lib/walletTip/services'
import { WORDS, wayAfter } from '@/lib/walletTip/words'
import { onWalletTipSent, type WalletTipSent } from '@/lib/walletTip/sent'

const KEY = 'a'.repeat(64)
/** Far after the harness clock (1 s): every kept tip here can still land. */
const MAX_TIME = 10_000

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})
const OTHER_KEY = 'b'.repeat(64)

function memoryStore() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

const request: WalletTipRequest = {
  articleId: 'article-1',
  articleSlug: 'an-article',
  amountCents: 100,
  line: null,
  payee: 'GPAYEE',
  reader: null,
}

function receipt(
  uiState: WalletTipReceiptView['uiState'],
  extra: Partial<WalletTipReceiptView> = {}
): WalletTipReceiptView {
  return {
    status: uiState,
    uiState,
    failureReason: null,
    txHash: null,
    amountCents: 100,
    writerName: 'Ada',
    line: null,
    paid: null,
    ...extra,
  }
}

type Harness = {
  services: WalletTipServices
  store: ReturnType<typeof memoryStore>
  phases: WalletTipPhase['phase'][]
  last: () => WalletTipPhase
  emit: (phase: WalletTipPhase) => void
  payCalls: PayInput[]
  connectCalls: string[]
  /** Pushes a receipt to the open watcher. */
  push: (r: WalletTipReceiptView | null) => void
  watched: { submissionId: string; key: string }[]
  recorded: { submissionId: string; key: string; txHash: string }[]
  unwatched: () => number
}

function harness(opts: {
  address?: string | null
  connect?: (id: string) => Promise<string>
  pay?: (input: PayInput) => Promise<PayResult>
  store?: ReturnType<typeof memoryStore>
}): Harness {
  const store = opts.store ?? memoryStore()
  const seen: WalletTipPhase[] = []
  const payCalls: PayInput[] = []
  const connectCalls: string[] = []
  const watched: { submissionId: string; key: string }[] = []
  const recorded: { submissionId: string; key: string; txHash: string }[] = []
  let listener: ((r: WalletTipReceiptView | null) => void) | null = null
  let stops = 0
  let ids = 0
  const services: WalletTipServices = {
    connection: async () => opts.address ?? null,
    wallets: async () => [],
    record: async (submissionId, key, txHash) => {
      recorded.push({ submissionId, key, txHash })
    },
    connect: async (id) => {
      connectCalls.push(id)
      return opts.connect ? opts.connect(id) : 'GREADER'
    },
    pay: async (input) => {
      payCalls.push(input)
      return opts.pay
        ? opts.pay(input)
        : { kind: 'not-sent', submissionId: null, message: 'x' }
    },
    watch: (submissionId, key, cb) => {
      watched.push({ submissionId, key })
      listener = cb
      return () => {
        stops += 1
        listener = null
      }
    },
    newObserverKey: () => KEY,
    newRequestId: () => `req-${++ids}`,
    now: () => 1_000,
    store: () => store,
  }
  return {
    services,
    store,
    phases: [],
    last: () => seen[seen.length - 1]!,
    emit: (phase) => seen.push(phase),
    payCalls,
    connectCalls,
    push: (r) => listener?.(r),
    watched,
    recorded,
    unwatched: () => stops,
  }
}

function run(h: Harness, reader: string | null = null) {
  return walletTipRun(h.services, { ...request, reader }, (phase) => {
    h.phases.push(phase.phase)
    h.emit(phase)
  })
}

/** A pay that prepares, asks the wallet once and sends. */
function sendingPay(input: PayInput): Promise<PayResult> {
  input.onPrepared('sub-1', MAX_TIME, Date.now())
  input.onSigning()
  input.onSent('hash-1')
  return Promise.resolve({
    kind: 'sent',
    submissionId: 'sub-1',
    txHash: 'hash-1',
  })
}

describe('receiptPhase', () => {
  it('shows Sent only for a verified receipt', () => {
    expect(receiptPhase(receipt('confirmed'), true).phase).toBe('sent')
    expect(receiptPhase(receipt('checking'), true).phase).toBe('sending')
    expect(
      receiptPhase(receipt('checking', { txHash: 'h' }), false).phase
    ).toBe('sending')
    expect(receiptPhase(receipt('checking'), false).phase).toBe('waiting')
  })

  it('reads a declined wallet as cancelled and other failures as not sent', () => {
    expect(
      receiptPhase(
        receipt('failed', { failureReason: 'wallet_rejected' }),
        false
      ).phase
    ).toBe('cancelled')
    expect(
      receiptPhase(receipt('failed', { failureReason: 'send_error' }), false)
    ).toEqual({ phase: 'not-sent', message: WORDS.failed })
    expect(receiptPhase(receipt('expired'), false)).toEqual({
      phase: 'not-sent',
      message: WORDS.notSent,
    })
  })

  // The network keeps the fee of a transaction that it ran and that failed.
  it.each<[string, WalletTipReceiptView, boolean]>([
    [
      'the network ran it',
      receipt('failed', { failureReason: 'transaction_failed', txHash: 'h' }),
      true,
    ],
    [
      'the network ran it, read in another tab',
      receipt('failed', { failureReason: 'transaction_failed', txHash: 'h' }),
      false,
    ],
    [
      'sent, and found nowhere by its last ledger',
      receipt('expired', { txHash: 'h' }),
      false,
    ],
    ['sent, and the server was never told', receipt('expired'), true],
  ])('never says that nothing was sent of a tip that was: %s', (_, r, seen) => {
    expect(receiptPhase(r, seen)).toEqual({
      phase: 'not-sent',
      message: WORDS.failedAfterSend,
    })
    expect(WORDS.failedAfterSend).not.toMatch(/nothing was sent/i)
    expect(wayAfter(WORDS.failedAfterSend)).toBe('again')
  })

  it('says it of a tip that the network refused, though this page has its hash', () => {
    expect(
      receiptPhase(receipt('failed', { failureReason: 'send_error' }), true)
    ).toEqual({ phase: 'not-sent', message: WORDS.failed })
  })

  it('speaks of a network fee only where the end is known and it was sent', () => {
    const states = [
      'checking',
      'confirmed',
      'failed',
      'expired',
      'mismatch_author',
      'mismatch_review',
    ] as const
    const said: string[] = []
    for (const state of states)
      for (const txHash of ['h', null])
        for (const seen of [true, false]) {
          const phase = receiptPhase(receipt(state, { txHash }), seen)
          if (!('message' in phase) || !/network fee/i.test(phase.message))
            continue
          expect(phase.message).toBe(WORDS.failedAfterSend)
          said.push(`${state} ${txHash} ${seen}`)
        }
    // The server ends a tip as failed on the network's own answer, and as
    // expired once no ledger that could take it has it.
    expect(said).toEqual([
      'failed h true',
      'failed h false',
      'expired h true',
      'expired h false',
      'expired null true',
    ])
    expect(WORDS.unconfirmed).not.toMatch(/fee|did not go through/i)
  })

  it('sends a mismatch to review, never to Sent', () => {
    expect(receiptPhase(receipt('mismatch_author'), true)).toEqual({
      phase: 'review',
      message: WORDS.paidElsewhere,
    })
    expect(receiptPhase(receipt('mismatch_review'), true)).toEqual({
      phase: 'review',
      message: WORDS.review,
    })
  })

  it('says a review only for the payment that has one', () => {
    expect(WORDS.review).toContain('We are looking into it')
    expect(WORDS.paidElsewhere).not.toMatch(/looking into|review/i)
    expect(WORDS.paidElsewhere).toBe(
      'Your tip was paid to the updated address.'
    )
  })

  it('calls nobody the writer: Quilltip is paid for a text it put up itself', () => {
    for (const words of Object.values(WORDS))
      expect(words).not.toMatch(/writer/i)
  })

  it('lets another tip start only after an end', () => {
    for (const phase of ['sent', 'cancelled', 'not-sent', 'review'] as const)
      expect(isFinal(phase)).toBe(true)
    for (const phase of [
      'loading',
      'choose',
      'preparing',
      'approve',
      'sending',
      'waiting',
    ] as const)
      expect(isFinal(phase)).toBe(false)
  })
})

describe('walletTipRun', () => {
  it('pays at once with a connected wallet and shows Sent only on the verified receipt', async () => {
    const h = harness({ address: 'GREADER', pay: sendingPay })
    await run(h).start()
    expect(h.phases).toEqual(['loading', 'preparing', 'approve', 'sending'])
    expect(h.payCalls).toHaveLength(1)
    expect(h.payCalls[0]!.address).toBe('GREADER')
    expect(h.connectCalls).toEqual([])
    expect(h.watched).toEqual([{ submissionId: 'sub-1', key: KEY }])
    // Kept while the server checks it.
    expect(readPending(h.store)).toMatchObject({
      submissionId: 'sub-1',
      txHash: 'hash-1',
      observerKey: KEY,
    })
    h.push(receipt('checking'))
    expect(h.last().phase).toBe('sending')
    h.push(receipt('confirmed', { txHash: 'hash-1' }))
    expect(h.last().phase).toBe('sent')
    expect(readPending(h.store)).toBeNull()
    expect(h.unwatched()).toBe(1)
  })

  it('asks for a wallet when none is known, then pays with no second press', async () => {
    const h = harness({ address: null, pay: sendingPay })
    const r = run(h)
    await r.start()
    expect(h.last()).toEqual({ phase: 'choose', connecting: null, note: null })
    expect(h.payCalls).toHaveLength(0)
    await r.choose({ id: 'freighter' })
    expect(h.connectCalls).toEqual(['freighter'])
    expect(h.phases.slice(-4)).toEqual([
      'choose',
      'preparing',
      'approve',
      'sending',
    ])
    expect(h.payCalls).toHaveLength(1)
  })

  it('says nothing was sent when the reader closes the connect prompt', async () => {
    const h = harness({
      address: null,
      connect: () => Promise.reject({ kind: 'cancelled' }),
    })
    const r = run(h)
    await r.start()
    await r.choose({ id: 'freighter' })
    expect(h.last()).toEqual({
      phase: 'choose',
      connecting: null,
      note: 'You closed your wallet. Nothing was sent.',
    })
    expect(h.payCalls).toHaveLength(0)
    expect(readPending(h.store)).toBeNull()
  })

  it('a declined approval spends nothing, says so and clears the slot', async () => {
    const h = harness({
      address: 'GREADER',
      pay: async (input) => {
        input.onPrepared('sub-1', MAX_TIME, Date.now())
        input.onSigning()
        return { kind: 'cancelled', submissionId: 'sub-1' }
      },
    })
    await run(h).start()
    expect(h.phases).toEqual(['loading', 'preparing', 'approve', 'cancelled'])
    expect(h.watched).toEqual([])
    expect(readPending(h.store)).toBeNull()
  })

  it('a refusal before signing shows the refusal words and keeps nothing', async () => {
    const h = harness({
      address: 'GREADER',
      pay: async () => ({
        kind: 'refused',
        code: 'TIPS_PAUSED',
        submissionId: null,
      }),
    })
    await run(h).start()
    const last = h.last()
    expect(last.phase).toBe('not-sent')
    expect(readPending(h.store)).toBeNull()
  })

  it('a stop with its own way on keeps that way and keeps nothing', async () => {
    const h = harness({
      address: 'GREADER',
      pay: async (input) => {
        input.onPrepared('sub-1', MAX_TIME, Date.now())
        return {
          kind: 'not-sent',
          submissionId: 'sub-1',
          message: 'The fee is far above normal.',
          way: 'leave',
        }
      },
    })
    await run(h).start()
    expect(h.phases).toEqual(['loading', 'preparing', 'not-sent'])
    expect(h.last()).toEqual({
      phase: 'not-sent',
      message: 'The fee is far above normal.',
      way: 'leave',
    })
    expect(h.watched).toEqual([])
    expect(readPending(h.store)).toBeNull()
  })

  it('keeps the tip before the server is asked, so a lost page cannot lose a signed tip', async () => {
    const store = memoryStore()
    let seenBeforePrepare: PendingWalletTip | null = null
    const h = harness({
      address: 'GREADER',
      store,
      pay: async (input) => {
        seenBeforePrepare = readPending(store)
        input.onPrepared('sub-1', MAX_TIME, Date.now())
        input.onSigning()
        // The page goes away while the wallet is open.
        return new Promise<PayResult>(() => {})
      },
    })
    void run(h).start()
    await Promise.resolve()
    await Promise.resolve()
    expect(seenBeforePrepare).toMatchObject({
      submissionId: null,
      observerKey: KEY,
      articleId: 'article-1',
    })
    expect(readPending(store)).toMatchObject({ submissionId: 'sub-1' })
  })

  it('a reload resumes the open tip instead of starting another', async () => {
    const store = memoryStore()
    writePending(
      {
        requestId: 'req-old',
        observerKey: OTHER_KEY,
        articleId: 'another-article',
        submissionId: 'sub-old',
        txHash: null,
        line: null,
        amountCents: 100,
        startedAt: 1,
        maxTime: MAX_TIME,
        clockOffsetMs: 0,
      },
      store
    )
    const h = harness({ address: 'GREADER', store, pay: sendingPay })
    await run(h).start()
    expect(h.phases).toEqual(['waiting'])
    expect(h.payCalls).toHaveLength(0)
    expect(h.watched).toEqual([{ submissionId: 'sub-old', key: OTHER_KEY }])
    // The index catches up after the reload.
    h.push(null)
    expect(h.last().phase).toBe('waiting')
    h.push(receipt('checking', { txHash: 'hash-old' }))
    expect(h.last().phase).toBe('sending')
    h.push(receipt('confirmed', { txHash: 'hash-old' }))
    expect(h.last().phase).toBe('sent')
    expect(readPending(store)).toBeNull()
  })

  it('a reload after the send shows Sending, not Waiting', async () => {
    const store = memoryStore()
    writePending(
      {
        requestId: 'req-old',
        observerKey: OTHER_KEY,
        articleId: 'article-1',
        submissionId: 'sub-old',
        txHash: 'hash-old',
        line: null,
        amountCents: 100,
        startedAt: 1,
        maxTime: MAX_TIME,
        clockOffsetMs: 0,
      },
      store
    )
    const h = harness({ address: 'GREADER', store })
    await run(h).start()
    expect(h.phases).toEqual(['sending'])
    h.push(receipt('checking'))
    expect(h.last().phase).toBe('sending')
  })

  it('a reload with a tip never prepared lets it go and starts fresh', async () => {
    const store = memoryStore()
    writePending(
      {
        requestId: 'req-old',
        observerKey: OTHER_KEY,
        articleId: 'article-1',
        submissionId: null,
        txHash: null,
        line: null,
        amountCents: 100,
        startedAt: 1,
        maxTime: MAX_TIME,
        clockOffsetMs: 0,
      },
      store
    )
    const h = harness({ address: 'GREADER', store, pay: sendingPay })
    await run(h).start()
    expect(h.payCalls).toHaveLength(1)
    expect(h.payCalls[0]!.observerKey).toBe(KEY)
    expect(readPending(store)?.requestId).not.toBe('req-old')
  })

  it('a thrown pay after prepare follows the tip instead of calling it unsent', async () => {
    const h = harness({
      address: 'GREADER',
      pay: async (input) => {
        input.onPrepared('sub-1', MAX_TIME, Date.now())
        input.onSigning()
        throw new Error('network went away')
      },
    })
    await run(h).start()
    expect(h.last().phase).toBe('waiting')
    expect(h.watched).toEqual([{ submissionId: 'sub-1', key: KEY }])
    expect(readPending(h.store)).toMatchObject({ submissionId: 'sub-1' })
  })

  it('a thrown pay before prepare says nothing was sent', async () => {
    const h = harness({
      address: 'GREADER',
      pay: async () => {
        throw new Error('offline')
      },
    })
    await run(h).start()
    expect(h.last()).toEqual({ phase: 'not-sent', message: WORDS.failed })
    expect(readPending(h.store)).toBeNull()
  })

  it('a mismatch stays in review and frees the slot', async () => {
    const h = harness({ address: 'GREADER', pay: sendingPay })
    await run(h).start()
    h.push(receipt('mismatch_review', { txHash: 'hash-1' }))
    expect(h.last()).toEqual({ phase: 'review', message: WORDS.review })
    expect(readPending(h.store)).toBeNull()
  })

  it('stop() ends the view but keeps the tip for the next visit', async () => {
    const h = harness({ address: 'GREADER', pay: sendingPay })
    const r = run(h)
    await r.start()
    const count = h.phases.length
    r.stop()
    h.push(receipt('confirmed'))
    expect(h.phases.length).toBe(count)
    expect(readPending(h.store)).toMatchObject({ submissionId: 'sub-1' })
  })
})

describe('pending store', () => {
  const tip: PendingWalletTip = {
    requestId: 'req-1',
    observerKey: KEY,
    articleId: 'article-1',
    submissionId: null,
    txHash: null,
    line: { text: 'A line.', startOffset: 0, endOffset: 7 },
    amountCents: 100,
    startedAt: 1,
    maxTime: null,
    clockOffsetMs: 0,
  }

  it('clears only the tip that ended', () => {
    const store = memoryStore()
    writePending(tip, store)
    clearPending('req-other', store)
    expect(readPending(store)?.requestId).toBe('req-1')
    clearPending('req-1', store)
    expect(readPending(store)).toBeNull()
  })

  it('ignores stored text that is not a wallet tip', () => {
    const store = memoryStore()
    store.setItem(PENDING_KEY, '{"requestId":"r","observerKey":"short"}')
    expect(readPending(store)).toBeNull()
    store.setItem(PENDING_KEY, 'not json')
    expect(readPending(store)).toBeNull()
    expect(readPending(null)).toBeNull()
  })
})

describe('round two', () => {
  it('records a sent hash again when the server has none', async () => {
    const h = harness({ address: 'GREADER', pay: sendingPay })
    await run(h).start()
    // The record call failed: the server still holds the tip unsent.
    h.push(receipt('checking'))
    h.push(receipt('checking'))
    expect(h.recorded).toEqual([
      { submissionId: 'sub-1', key: KEY, txHash: 'hash-1' },
    ])
    h.push(receipt('checking', { txHash: 'hash-1' }))
    expect(h.recorded).toHaveLength(1)
  })

  it('tells the article once that a line was paid', async () => {
    const told: WalletTipSent[] = []
    const stop = onWalletTipSent((sent) => told.push(sent))
    const line = { text: 'A line.', startOffset: 0, endOffset: 7 }
    const h = harness({ address: 'GREADER', pay: sendingPay })
    h.services.newRequestId = () => 'req-line'
    await walletTipRun(h.services, { ...request, line }, h.emit).start()
    h.push(receipt('confirmed', { txHash: 'hash-1' }))
    h.push(receipt('confirmed', { txHash: 'hash-1' }))
    stop()
    expect(told).toEqual([
      {
        requestId: 'req-line',
        articleId: 'article-1',
        amountCents: 100,
        line,
      },
    ])
  })

  it('uses one observer key per tab', async () => {
    const store = memoryStore()
    let made = 0
    const fresh = () => String(++made).padStart(64, '0')
    const first = tabObserverKey(fresh, store)
    expect(tabObserverKey(fresh, store)).toBe(first)
    expect(store.getItem(OBSERVER_KEY_KEY)).toBe(first)
    expect(made).toBe(1)
  })

  it('holds the browser only while the kept tip can still land', () => {
    const base: PendingWalletTip = {
      requestId: 'r',
      observerKey: KEY,
      articleId: 'a',
      submissionId: 's',
      txHash: null,
      maxTime: 1_000,
      clockOffsetMs: 0,
      line: null,
      amountCents: 100,
      startedAt: 0,
    }
    expect(holdsBrowser(base, 1_000_000)).toBe(true)
    expect(holdsBrowser(base, 1_060_000)).toBe(false)
    const sent = { ...base, txHash: 'h' }
    expect(holdsBrowser(sent, 1_060_000)).toBe(true)
    expect(holdsBrowser(sent, 1_900_000)).toBe(false)
    expect(holdsBrowser({ ...base, submissionId: null }, 0)).toBe(false)
  })
})

describe('the server clock and the server’s end', () => {
  it('measures maxTime on the server’s clock, not the browser’s', async () => {
    // The browser's clock is 10 minutes ahead of the server's.
    const ahead = 10 * 60_000
    const h = harness({
      address: 'GREADER',
      pay: (input) => {
        input.onPrepared('sub-1', MAX_TIME, 1_000 - ahead)
        input.onSigning()
        return new Promise<PayResult>(() => {})
      },
    })
    void run(h).start()
    await vi.advanceTimersByTimeAsync(0)
    const kept = readPending(h.store)!
    expect(kept.clockOffsetMs).toBe(-ahead)
    // Prepared just now on the server: held until its maxTime there, plus
    // the minute, on this browser's clock.
    expect(holdsBrowser(kept, MAX_TIME * 1000 + ahead + 59_000)).toBe(true)
    expect(holdsBrowser(kept, MAX_TIME * 1000 + ahead + 60_000)).toBe(false)
    // With no offset, the same browser time would have let it go early.
    expect(
      holdsBrowser({ ...kept, clockOffsetMs: 0 }, MAX_TIME * 1000 + ahead)
    ).toBe(false)
  })

  it('ends a tip that failed on the network, and lets the next one go', async () => {
    const h = harness({ address: 'GREADER', pay: sendingPay })
    await run(h).start()
    h.push(receipt('checking', { txHash: 'hash-1' }))
    h.push(
      receipt('failed', {
        failureReason: 'transaction_failed',
        txHash: 'hash-1',
      })
    )
    expect(h.last()).toEqual({
      phase: 'not-sent',
      message:
        'The tip did not go through. Your wallet may have paid a network fee.',
    })
    expect(readPending(h.store)).toBeNull()
    expect([h.recorded.length, h.unwatched()]).toEqual([0, 1])
    // A late answer about it draws nothing, and the next press is one tip.
    h.push(receipt('failed', { txHash: 'hash-1' }))
    expect(h.last().phase).toBe('not-sent')
    await run(h).start()
    expect(h.payCalls.map((c) => c.requestId)).toEqual(['req-1', 'req-2'])
  })

  it('ends a followed tip as not sent once the server deleted it', async () => {
    const h = harness({
      address: 'GREADER',
      pay: (input) => {
        input.onPrepared('sub-1', MAX_TIME, Date.now())
        return Promise.reject(new Error('lost'))
      },
    })
    await run(h).start()
    h.push(receipt('checking'))
    h.push(null)
    expect(h.last()).toEqual({ phase: 'not-sent', message: WORDS.notSent })
    expect(h.store.getItem(PENDING_KEY)).toBeNull()
  })

  // An older copy of the server's database can lack the row of a tip that
  // the network took.
  it('does not say that nothing was sent when the row of a sent tip is gone', async () => {
    const h = harness({ address: 'GREADER', pay: sendingPay })
    await run(h).start()
    h.push(receipt('checking', { txHash: 'hash-1' }))
    h.push(null)
    expect(h.last()).toEqual({ phase: 'not-sent', message: WORDS.unconfirmed })
    expect(readPending(h.store)).toBeNull()
  })

  it.each([null, 'ann'])(
    'the row of a sent tip is gone: the tab keeps a note for its reader (%s), as after its time',
    async (reader) => {
      const h = harness({ address: 'GREADER', pay: sendingPay })
      await run(h, reader).start()
      h.push(receipt('checking', { txHash: 'hash-1' }))
      h.push(null)
      expect(readUnconfirmed(h.store)).toEqual({ unconfirmed: true, reader })
      // Nothing of the tip itself, and nothing follows it any more.
      expect(h.store.getItem(PENDING_KEY)).not.toContain('hash-1')
      expect(h.unwatched()).toBe(1)
      const said = h.phases.length
      await vi.advanceTimersByTimeAsync(MAX_TIME * 1000 + 20 * 60_000)
      expect(h.phases).toHaveLength(said)
      expect(readUnconfirmed(h.store)).toEqual({ unconfirmed: true, reader })
    }
  )

  it('so too for a tip that a reload took up with its hash', async () => {
    const store = memoryStore()
    const first = harness({
      address: 'GREADER',
      store,
      // On the harness clock: the reload still finds a tip that can land.
      pay: async (input) => {
        input.onPrepared('sub-1', MAX_TIME, 1_000)
        input.onSent('hash-1')
        return { kind: 'sent', submissionId: 'sub-1', txHash: 'hash-1' }
      },
    })
    const before = run(first)
    await before.start()
    before.stop()
    const h = harness({ address: 'GREADER', store })
    await run(h).start()
    h.push(receipt('checking'))
    h.push(null)
    expect(h.last()).toEqual({ phase: 'not-sent', message: WORDS.unconfirmed })
    expect(readUnconfirmed(store)).toEqual({ unconfirmed: true, reader: null })
    expect(h.payCalls).toEqual([])
  })

  it.each([
    ['confirmed', 'sent'],
    ['failed', 'not-sent'],
  ] as const)(
    'its page left a note of it, and hears after all that it is %s: the note goes',
    async (state, phase) => {
      const h = harness({ address: 'GREADER', pay: sendingPay })
      await run(h).start()
      leaveUnconfirmed(readPending(h.store)!, h.store)
      expect(readUnconfirmed(h.store)).not.toBeNull()
      h.push(receipt(state, { txHash: 'hash-1' }))
      expect(h.last().phase).toBe(phase)
      expect(h.store.getItem(PENDING_KEY)).toBeNull()
    }
  )

  // Also on a page that shows no bar any more: the wallet can still answer.
  it.each(['stopped', 'followed'])(
    'its reader left while the wallet was open, and the wallet sends it then: nobody’s, with no note at its end (%s)',
    async (how) => {
      let input: PayInput
      let answer = (_: PayResult) => {}
      const h = harness({
        address: 'GREADER',
        pay: (given) => {
          input = given
          given.onPrepared('sub-1', MAX_TIME, 1_000)
          return new Promise((resolve) => (answer = resolve))
        },
      })
      const mine = run(h, 'ann')
      void mine.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(readPending(h.store)?.reader).toBe('ann')
      if (how === 'stopped') mine.stop()
      settleReader(null, h.store)
      input!.onSent('hash-1')
      answer({ kind: 'sent', submissionId: 'sub-1', txHash: 'hash-1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(readPending(h.store)).toMatchObject({
        submissionId: 'sub-1',
        txHash: 'hash-1',
        reader: LEFT,
      })
      if (how === 'stopped') return
      h.push(receipt('checking', { txHash: 'hash-1' }))
      h.push(null)
      expect(h.store.getItem(PENDING_KEY)).toBeNull()
    }
  )

  /** Pressed by ann and prepared; the wallet is still open. */
  async function withTheWallet() {
    let input: PayInput
    const h = harness({
      address: 'GREADER',
      pay: (given) => {
        input = given
        given.onPrepared('sub-1', MAX_TIME, 1_000)
        return new Promise(() => {})
      },
    })
    void run(h, 'ann').start()
    await vi.advanceTimersByTimeAsync(0)
    return { h, sends: () => input.onSent('hash-1') }
  }
  /** Then no ledger can take a tip that was not sent. */
  const OVER = (MAX_TIME + 61) * 1000

  it('its reader signed out after its time, and is back as the wallet answers: nobody’s, with no note at its end', async () => {
    const { h, sends } = await withTheWallet()
    settleUnconfirmed(LEFT, OVER, h.store)
    expect(h.store.getItem(PENDING_KEY)).toBeNull()
    settleUnconfirmed('ann', OVER, h.store)
    sends()
    const kept = readPending(h.store)!
    expect(kept).toMatchObject({ txHash: 'hash-1', reader: LEFT })
    leaveUnconfirmed(kept, h.store)
    expect(h.store.getItem(PENDING_KEY)).toBeNull()
  })

  it('its time ran out with its reader here, and the wallet answers after that: still theirs', async () => {
    const { h, sends } = await withTheWallet()
    settleUnconfirmed('ann', OVER, h.store)
    expect(readUnconfirmed(h.store)?.reader).toBe('ann')
    sends()
    expect(readPending(h.store)).toMatchObject({
      txHash: 'hash-1',
      reader: 'ann',
    })
  })

  it('a run that was stopped takes no note away: it can be about a later tip', async () => {
    let answer = (_: PayResult) => {}
    const h = harness({
      address: 'GREADER',
      pay: (input) => {
        input.onPrepared('sub-1', MAX_TIME, 1_000)
        return new Promise((resolve) => (answer = resolve))
      },
    })
    const first = run(h)
    void first.start()
    await vi.advanceTimersByTimeAsync(0)
    first.stop()
    const old = readPending(h.store)!
    writePending({ ...old, requestId: 'req-later' }, h.store)
    leaveUnconfirmed(readPending(h.store)!, h.store)
    answer({ kind: 'cancelled', submissionId: 'sub-1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(readUnconfirmed(h.store)).toEqual({
      unconfirmed: true,
      reader: null,
    })
  })

  it('waits for a receipt it has not read yet', async () => {
    const h = harness({ address: 'GREADER', pay: sendingPay })
    await run(h).start()
    h.push(null)
    expect(h.last().phase).toBe('sending')
    expect(readPending(h.store)).not.toBeNull()
  })
})
