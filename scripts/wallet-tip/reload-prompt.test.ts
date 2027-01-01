import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { walletTipRun, type WalletTipPhase } from '@/lib/walletTip/flow'
import {
  readPending,
  readUnconfirmed,
  writePending,
} from '@/lib/walletTip/pending'
import type {
  PayInput,
  PayResult,
  WalletTipReceiptView,
  WalletTipServices,
} from '@/lib/walletTip/services'

// A reload while the wallet's prompt is open: the page kept a prepared tip
// with no hash, and the server never learns more (no hash was sent, and no
// indexer covers it). The browser must not stay blocked.

const KEY = 'c'.repeat(64)
const T0 = Date.UTC(2026, 11, 16, 2, 0, 0)

function memoryStore() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

const checking: WalletTipReceiptView = {
  status: 'PREPARED',
  uiState: 'checking',
  failureReason: null,
  txHash: null,
  amountCents: 100,
  writerName: 'Ada',
  line: null,
  paid: null,
}

function services(store: ReturnType<typeof memoryStore>) {
  const payCalls: PayInput[] = []
  const s: WalletTipServices = {
    connection: async () => 'GREADER',
    wallets: async () => [],
    connect: async () => 'GREADER',
    pay: async (input): Promise<PayResult> => {
      payCalls.push(input)
      return new Promise(() => {})
    },
    record: async () => {},
    watch: (_id, _key, cb) => {
      cb(checking)
      return () => {}
    },
    newObserverKey: () => KEY,
    newRequestId: () => 'req-new',
    now: () => Date.now(),
    store: () => store,
  }
  return { s, payCalls }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
})
afterEach(() => vi.useRealTimers())

describe('a reload during the wallet prompt', () => {
  it('lets the browser tip again once the kept tip can no longer land', async () => {
    const store = memoryStore()
    // Prepared 10 minutes ago; its maxTime passed 5 minutes ago.
    writePending(
      {
        requestId: 'req-old',
        observerKey: KEY,
        articleId: 'article-1',
        submissionId: 'sub-old',
        txHash: null,
        maxTime: Math.floor(T0 / 1000) - 300,
        clockOffsetMs: 0,
        line: null,
        amountCents: 100,
        startedAt: T0 - 600_000,
      },
      store
    )
    const { s, payCalls } = services(store)
    const phases: WalletTipPhase['phase'][] = []
    // The new tip's wallet prompt stays open: start() does not return.
    void walletTipRun(
      s,
      {
        articleId: 'article-1',
        articleSlug: 'a',
        amountCents: 100,
        line: null,
        payee: null,
        reader: null,
      },
      (p) => phases.push(p.phase)
    ).start()
    await vi.advanceTimersByTimeAsync(0)
    expect(phases).not.toContain('waiting')
    expect(payCalls).toHaveLength(1)
    expect(readPending(store)?.requestId).toBe('req-new')
  })

  it('ends a followed tip with no hash shortly after its maxTime', async () => {
    const store = memoryStore()
    writePending(
      {
        requestId: 'req-old',
        observerKey: KEY,
        articleId: 'article-1',
        submissionId: 'sub-old',
        txHash: null,
        maxTime: Math.floor(T0 / 1000) + 240,
        clockOffsetMs: 0,
        line: null,
        amountCents: 100,
        startedAt: T0 - 60_000,
        reader: null,
      },
      store
    )
    const { s } = services(store)
    const seen: WalletTipPhase[] = []
    await walletTipRun(
      s,
      {
        articleId: 'article-1',
        articleSlug: 'a',
        amountCents: 100,
        line: null,
        payee: null,
        reader: null,
      },
      (p) => seen.push(p)
    ).start()
    expect(seen.at(-1)?.phase).toBe('waiting')
    vi.advanceTimersByTime(6 * 60_000)
    expect(seen.at(-1)?.phase).toBe('not-sent')
    // Of the tip itself nothing is left, and the next load still says it.
    expect(readPending(store)).toBeNull()
    expect(readUnconfirmed(store)).toEqual({ unconfirmed: true, reader: null })
  })
})
