import { describe, expect, it } from 'vitest'
import {
  isFinal,
  receiptPhase,
  walletTipRun,
  type WalletTipPhase,
} from '@/lib/walletTip/flow'
import {
  PENDING_KEY,
  clearPending,
  readPending,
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
import { WORDS } from '@/lib/walletTip/words'

const KEY = 'a'.repeat(64)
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
  let listener: ((r: WalletTipReceiptView | null) => void) | null = null
  let stops = 0
  let ids = 0
  const services: WalletTipServices = {
    connection: async () => opts.address ?? null,
    wallets: async () => [],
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
    unwatched: () => stops,
  }
}

function run(h: Harness) {
  return walletTipRun(h.services, request, (phase) => {
    h.phases.push(phase.phase)
    h.emit(phase)
  })
}

/** A pay that prepares, asks the wallet once and sends. */
function sendingPay(input: PayInput): Promise<PayResult> {
  input.onPrepared('sub-1')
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
    expect(receiptPhase(receipt('expired'), true)).toEqual({
      phase: 'not-sent',
      message: WORDS.notSent,
    })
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
        input.onPrepared('sub-1')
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

  it('keeps the tip before the server is asked, so a lost page cannot lose a signed tip', async () => {
    const store = memoryStore()
    let seenBeforePrepare: PendingWalletTip | null = null
    const h = harness({
      address: 'GREADER',
      store,
      pay: async (input) => {
        seenBeforePrepare = readPending(store)
        input.onPrepared('sub-1')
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
        input.onPrepared('sub-1')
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
