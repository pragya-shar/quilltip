// @vitest-environment happy-dom
/**
 * Add money and Quick tips when this browser cannot make or keep a quick-tips
 * key (`no-key` step failure):
 * - live `prepare` catches `PROTECTED_KEY_UNSUPPORTED` (`engine`),
 *   `CRYPTO_UNAVAILABLE` (retryable refusal), and key-store refusals
 *   (`no-storage`, e.g. `QuotaExceededError` / `STORAGE_UNAVAILABLE`) around
 *   `deviceKeyFor` before anything is prepared or sent, never touching stored
 *   keys whose requests were already sent;
 * - `AddMoneyFlow` prepares once again with `withQuickTips: false`, remembers
 *   the cause only while this sheet stays open for this account, shows the
 *   money-only review with `noKeyReviewLine(cause)` and `choice: 'none'`,
 *   sends nothing by itself, and holds presses across the change of review;
 * - `QuickTipsFlow` shows the sentence and Close (`action: 'none'`).
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { getFunctionName } from 'convex/server'
import type { ConvexReactClient } from 'convex/react'
import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

import { AddMoneyFlow } from '@/components/pocket/money/AddMoneyFlow'
import { QuickTipsFlow } from '@/components/pocket/money/QuickTipsFlow'
import { SETTLE_MS } from '@/hooks/addMoney/useSettlingPresses'
import { SLOW_MS } from '@/hooks/addMoney/useSlow'
import { resetPresses } from '@/system/pressGuard'
import { failureView } from '@/lib/addMoney/failures'
import { noteSentKey, sentKeyRequests } from '@/lib/addMoney/keyRequests'
import {
  asStep,
  createLiveServices,
  type LiveDeps,
} from '@/lib/addMoney/live/services'
import type { Money } from '@/lib/payments/types'
import {
  StepError,
  type AddMoneyServices,
  type Operation,
  type PreparedRequest,
  type Reading,
} from '@/lib/addMoney/services'
import {
  QUICK_TIPS_ENGINE,
  QUICK_TIPS_FAILED,
  QUICK_TIPS_PRIVATE,
  GETTING_REQUEST_READY,
  STILL_GETTING_REQUEST_READY,
  noKeyHere,
  noKeyReviewLine,
} from '@/lib/addMoney/words'
import type { LockManagerLike } from '@/lib/browser/crossTabLock'
import {
  TabClientError,
  createSessionKeyStore,
  type SessionKeyStore,
} from '@/lib/stellar/v2/tab'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const PASSPHRASE = 'Test SDF Network ; September 2015'
const TAB = StrKey.encodeContract(Buffer.alloc(32, 9))
const READER = Keypair.random().publicKey()
const OTHER_READER = Keypair.random().publicKey()
const NOW = Date.UTC(2026, 11, 31, 12, 0, 0)
const XLM = 10_000_000

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  }
}

function liveLocks(): LockManagerLike {
  return {
    request: (_name, optsOrCb, maybeCb) => {
      const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as (
        lock: unknown
      ) => unknown
      return Promise.resolve(cb({}))
    },
  }
}

function makeLiveHarness(store: SessionKeyStore, storage = memoryStorage()) {
  const convexCalls: string[] = []
  const convex = {
    mutation: vi.fn(async (fn: never) => {
      const name = getFunctionName(fn)
      convexCalls.push(name)
      return {
        networkPassphrase: PASSPHRASE,
        tabContractId: TAB,
        readerAddress: READER,
      }
    }),
    query: vi.fn(async () => null),
  } as unknown as ConvexReactClient

  const deps: LiveDeps = {
    config: () => ({
      network: 'TESTNET',
      passphrase: PASSPHRASE,
      rpcUrl: 'https://rpc.test',
      allowHttp: false,
      coreContractId: StrKey.encodeContract(Buffer.alloc(32, 2)),
      nftContractId: StrKey.encodeContract(Buffer.alloc(32, 3)),
      tabContractId: TAB,
      tokenContractId: StrKey.encodeContract(Buffer.alloc(32, 4)),
    }),
    clock: async () => ({ sequence: 1000, closedAt: NOW }),
    assemble: async () => ({
      xdr: 'XDR',
      hash: 'HASH',
      fee: '100',
      simulationLedger: 1000,
    }),
    withdrawalWait: async () => ({
      ok: true,
      account: true,
      unlockLedger: null,
    }),
    approval: async () => null,
    withdrawalRefusal: async () => null,
    parse: () => ({ hash: 'HASH', source: READER }),
    send: async () => ({ status: 'PENDING', hash: 'HASH' }),
    poll: async () => 'SUCCESS',
    returned: async () => null,
    lookUp: async () => ({
      ran: false,
      paid: false,
      ledger: 1000,
      closedAt: NOW,
    }),
    facts: async () => ({
      spendable: String(100 * XLM),
      limits: { minDeposit: String(XLM), maxBalance: String(500 * XLM) },
    }),
    walletFunds: async () => ({ kind: 'funded', spendable: String(100 * XLM) }),
    wallet: {} as LiveDeps['wallet'],
    keys: () => store,
    storage: () => storage,
    locks: () => liveLocks(),
    lockWait: () => new AbortController().signal,
    now: () => NOW,
    wait: async () => {},
  }
  return {
    services: createLiveServices(convex, deps),
    convexCalls,
    storage,
    scope: { tabContractId: TAB, readerAddress: READER },
  }
}

const ADD_WITH_QUICK_TIPS: Operation = {
  kind: 'add',
  amount: String(50 * XLM),
  balanceAfter: String(50 * XLM),
  priceUsd: 0.1,
  withQuickTips: true,
}

const QUICK_TIPS_OP: Operation = {
  kind: 'quick-tips',
  balance: String(50 * XLM),
  priceUsd: 0.1,
}

/** Real `createSessionKeyStore` backed by an isolated `fake-indexeddb` whose
 * `sessionKeys.add()` fails according to `onAdd`. */
function storeWithPutBehavior(
  onAdd: (attempt: number) => DOMException | null
): SessionKeyStore {
  const idb = new IDBFactory()
  const origOpen = idb.open.bind(idb)
  let addAttempt = 0
  const wrappedIdb = Object.assign(Object.create(IDBFactory.prototype), {
    open(name: string, version?: number) {
      const req = origOpen(name, version)
      const origSuccess = Object.getOwnPropertyDescriptor(
        req.constructor.prototype,
        'onsuccess'
      )
      void origSuccess
      req.addEventListener('success', () => {
        const db = req.result
        const origTx = db.transaction.bind(db)
        db.transaction = ((
          storeNames: string | string[],
          mode?: IDBTransactionMode
        ) => {
          const tx = origTx(storeNames, mode)
          if (mode === 'readwrite') {
            const origObjStore = tx.objectStore.bind(tx)
            tx.objectStore = ((storeName: string) => {
              const os = origObjStore(storeName)
              if (storeName === 'sessionKeys') {
                const origAdd = os.add.bind(os)
                os.add = ((value: unknown, key?: IDBValidKey) => {
                  addAttempt += 1
                  const err = onAdd(addAttempt)
                  if (err) {
                    const fakeReq = {
                      onsuccess: null as (() => void) | null,
                      onerror: null as (() => void) | null,
                      error: err,
                      result: undefined,
                    } as unknown as IDBRequest<IDBValidKey>
                    queueMicrotask(() => fakeReq.onerror?.(new Event('error')))
                    return fakeReq
                  }
                  return origAdd(value, key)
                }) as typeof os.add
              }
              return os
            }) as typeof tx.objectStore
          }
          return tx
        }) as typeof db.transaction
      })
      return req
    },
    deleteDatabase: idb.deleteDatabase.bind(idb),
    cmp: idb.cmp.bind(idb),
  }) as IDBFactory
  return createSessionKeyStore({
    indexedDB: wrappedIdb,
    sleep: async () => {},
  })
}

describe('live prepare key refusals, words, and sent-key safety', () => {
  it('words: engine omits "An updated browser can."; failed never says "This browser cannot"; no-storage keeps QUICK_TIPS_PRIVATE', () => {
    expect(noKeyHere('engine')).toBe('This browser cannot use quick tips.')
    expect(noKeyHere('engine')).toBe(QUICK_TIPS_ENGINE)
    expect(noKeyReviewLine('engine')).toBe(
      'This browser cannot use quick tips. Adding money works as usual.'
    )
    expect(noKeyHere('engine')).not.toContain('An updated browser')
    expect(noKeyReviewLine('engine')).not.toContain('An updated browser')
    expect(noKeyHere('failed')).toBe(
      'Quick tips could not be set up on this device.'
    )
    expect(noKeyHere('failed')).toBe(QUICK_TIPS_FAILED)
    expect(noKeyReviewLine('failed')).toBe(
      'Quick tips could not be set up on this device. Adding money works as usual.'
    )
    expect(noKeyHere('failed')).not.toContain('This browser cannot')
    expect(noKeyReviewLine('failed')).not.toContain('This browser cannot')
    expect(noKeyHere('no-storage')).toBe(QUICK_TIPS_PRIVATE)
    expect(noKeyReviewLine('no-storage')).toBe(
      `${QUICK_TIPS_PRIVATE} Adding money works as usual.`
    )
    expect(
      failureView(
        { kind: 'no-key', cause: 'engine' },
        { balance: null, verb: 'approve' }
      )
    ).toEqual({ body: 'This browser cannot use quick tips.', action: 'none' })
    expect(
      failureView(
        { kind: 'no-key', cause: 'failed' },
        { balance: null, verb: 'approve' }
      )
    ).toEqual({
      body: 'Quick tips could not be set up on this device.',
      action: 'try-again',
    })
    expect(
      failureView(
        { kind: 'no-key', cause: 'no-storage' },
        { balance: null, verb: 'approve' }
      )
    ).toEqual({ body: QUICK_TIPS_PRIVATE, action: 'none' })
  })

  it('engine refuses (PROTECTED_KEY_UNSUPPORTED) -> no-key(engine) before any server mutation', async () => {
    const store = createSessionKeyStore({
      indexedDB: new IDBFactory(),
      crypto: {
        subtle: {
          generateKey: async () => {
            throw new DOMException('unsupported', 'NotSupportedError')
          },
        } as unknown as SubtleCrypto,
      } as Crypto,
      sleep: async () => {},
    })
    const h = makeLiveHarness(store)
    await expect(
      h.services.prepare(ADD_WITH_QUICK_TIPS, READER)
    ).rejects.toMatchObject({
      failure: { kind: 'no-key', cause: 'engine' },
    })
    expect(h.convexCalls).toEqual([])
  })

  it('clone refused twice (DataCloneError x2 on IndexedDB put) -> no-key(engine)', async () => {
    const store = storeWithPutBehavior(
      () => new DOMException('CryptoKey cannot be cloned', 'DataCloneError')
    )
    const h = makeLiveHarness(store)
    await expect(
      h.services.prepare(ADD_WITH_QUICK_TIPS, READER)
    ).rejects.toMatchObject({
      failure: { kind: 'no-key', cause: 'engine' },
    })
    expect(h.convexCalls).toEqual([])
  })

  it('store refuses with QuotaExceededError -> no-key(no-storage), never blaming the network', async () => {
    const store = storeWithPutBehavior(
      () => new DOMException('Quota exceeded', 'QuotaExceededError')
    )
    const h = makeLiveHarness(store)
    await expect(
      h.services.prepare(ADD_WITH_QUICK_TIPS, READER)
    ).rejects.toMatchObject({
      failure: { kind: 'no-key', cause: 'no-storage' },
    })
    expect(h.convexCalls).toEqual([])
  })

  it('store refuses DataCloneError once and then works on attempt 2 -> prepares open_session with key', async () => {
    const store = storeWithPutBehavior((attempt) =>
      attempt === 1
        ? new DOMException('transient clone error', 'DataCloneError')
        : null
    )
    const h = makeLiveHarness(store)
    const prepared = await h.services.prepare(ADD_WITH_QUICK_TIPS, READER)
    expect(prepared.call).toBe('open_session')
    expect(prepared.key?.publicKey).toMatch(/^[0-9a-f]{64}$/)
    expect(h.convexCalls).toEqual(['tabs:prepareOpen'])
  })

  it('transient WebCrypto failure (CRYPTO_UNAVAILABLE) -> no-key(failed) before any server mutation', async () => {
    const base = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const store: SessionKeyStore = {
      ...base,
      async generate() {
        throw new TabClientError(
          'CRYPTO_UNAVAILABLE',
          'This browser could not make a device key. Try again.'
        )
      },
    }
    const h = makeLiveHarness(store)
    await expect(
      h.services.prepare(ADD_WITH_QUICK_TIPS, READER)
    ).rejects.toMatchObject({
      failure: { kind: 'no-key', cause: 'failed' },
    })
    await expect(
      h.services.prepare(QUICK_TIPS_OP, READER)
    ).rejects.toMatchObject({
      failure: { kind: 'no-key', cause: 'failed' },
    })
    expect(h.convexCalls).toEqual([])
  })

  it('real network and offline errors in asStep stay unchanged', () => {
    expect(asStep(new TypeError('Failed to fetch')).failure).toEqual({
      kind: 'refused',
      message: 'Quilltip could not reach Stellar testnet.',
      unreached: true,
    })
    const onLine = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    })
    try {
      expect(asStep(new Error('offline')).failure).toEqual({ kind: 'offline' })
    } finally {
      if (onLine) Object.defineProperty(navigator, 'onLine', onLine)
      else delete (navigator as { onLine?: boolean }).onLine
    }
  })

  it('sent stored key is never deleted and never reused when a later generate hits no-key', async () => {
    const backing = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const h = makeLiveHarness(backing)
    const sentKey = await backing.generate(h.scope)
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: sentKey.info.publicKey,
        hash: 'sent-tx-hash',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )

    let forgotCalled = 0
    const failingNextStore: SessionKeyStore = {
      ...backing,
      async generate() {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      },
      async forget(scope, pub) {
        forgotCalled += 1
        return backing.forget(scope, pub)
      },
    }
    const h2 = makeLiveHarness(failingNextStore, h.storage)
    await expect(
      h2.services.prepare(ADD_WITH_QUICK_TIPS, READER)
    ).rejects.toMatchObject({
      failure: { kind: 'no-key', cause: 'no-storage' },
    })
    // Nothing reached the server, sent key was never reused, never deleted,
    // and its sent-key note stays intact.
    expect(h2.convexCalls).toEqual([])
    expect(forgotCalled).toBe(0)
    const listed = await backing.list(h.scope)
    expect(listed.map((k) => k.info.publicKey)).toEqual([
      sentKey.info.publicKey,
    ])
    expect(
      sentKeyRequests(TAB, READER, h.storage).map((r) => r.publicKey)
    ).toEqual([sentKey.info.publicKey])
  })
})

// ---------------------------------------------------------------------------
// Sheet UI harness for AddMoneyFlow & QuickTipsFlow
// ---------------------------------------------------------------------------

type SheetHarnessOptions = {
  need?: Money | null
  initialReading?: Partial<Reading>
  onPrepare?: (op: Operation, address: string) => Promise<PreparedRequest>
  onApprove?: (
    prepared: PreparedRequest
  ) => Promise<{ requestId: string; kind: 'tx'; signedXdr: string }>
}

const ONE_DOLLAR: Money = { cents: 100, display: '$1.00' }

function makeReading(overrides: Partial<Reading> = {}): Reading {
  return {
    userId: 'user-a',
    address: READER,
    status: 'open',
    confirmed: String(10 * XLM),
    available: String(10 * XLM),
    priceUsd: 0.1,
    priceAt: NOW,
    accepting: true,
    keys: [],
    device: 'none',
    deviceKeyId: null,
    ledger: { sequence: 1000, closedAt: NOW },
    ...overrides,
  }
}

function makePrepared(op: Operation): PreparedRequest {
  const withKey =
    op.kind === 'quick-tips' || (op.kind === 'add' && op.withQuickTips)
  return {
    requestId: `req-${Math.random().toString(36).slice(2)}`,
    call:
      op.kind === 'quick-tips'
        ? 'register_key'
        : withKey
          ? 'open_session'
          : 'deposit',
    contractId: TAB,
    amount: op.kind === 'add' ? op.amount : '0',
    key: withKey
      ? {
          publicKey: 'a'.repeat(64),
          spendLimit: String(50 * XLM),
          validUntil: 1000 + 150_000,
        }
      : null,
    clock: { sequence: 1000, closedAt: NOW },
    fee: { stroops: '100', paidBy: 'wallet' },
    maxTime: Math.floor(NOW / 1000) + 300,
    payload: { kind: 'tx', xdr: 'XDR', hash: 'HASH' },
  }
}

describe('AddMoneyFlow & QuickTipsFlow no-key recovery', () => {
  let host: HTMLDivElement
  let root: Root | null = null
  let clock = 10_000

  beforeEach(() => {
    resetPresses()
    clock += 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    host = document.createElement('div')
    document.body.append(host)
  })

  afterEach(() => {
    if (root) act(() => root!.unmount())
    root = null
    host.remove()
    sessionStorage.clear()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  function mountAddMoney(options: SheetHarnessOptions = {}) {
    let current = makeReading(options.initialReading)
    const listeners = new Set<() => void>()
    const preparedOps: Operation[] = []
    const signedRequests: PreparedRequest[] = []
    const submittedRequests: PreparedRequest[] = []
    let closed = false

    function useMockReading() {
      return useSyncExternalStore(
        (cb) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
        () => current
      )
    }

    const services: AddMoneyServices = {
      signer: 'wallet',
      useReading: useMockReading,
      reader: () =>
        current.userId && current.address
          ? { userId: current.userId, address: current.address }
          : null,
      useDepositReceipt: () => null,
      facts: async () => ({
        spendable: String(1000 * XLM),
        limits: {
          minDeposit: String(10 * XLM),
          maxBalance: String(5000 * XLM),
        },
      }),
      wallets: async () => [],
      connection: () => ({
        address: current.address!,
        walletId: 'albedo',
        walletName: 'Albedo',
      }),
      connect: async () => ({
        address: current.address!,
        walletId: 'albedo',
        walletName: 'Albedo',
      }),
      disconnect: async () => {},
      link: async () => current.address!,
      prepare: async (op, address) => {
        preparedOps.push(op)
        if (options.onPrepare) return options.onPrepare(op, address)
        return makePrepared(op)
      },
      warm: async () => {},
      approve: async (prepared) => {
        signedRequests.push(prepared)
        if (options.onApprove) return options.onApprove(prepared)
        return {
          requestId: prepared.requestId,
          kind: 'tx',
          signedXdr: 'SIGNED',
        }
      },
      submit: async (_signed, prepared) => {
        submittedRequests.push(prepared)
        return 'TX_HASH'
      },
      stopKey: async () => {},
      drop: () => {},
      retireAfterBind: async () => {},
      forgetKey: async () => {},
      poll: async () => 'SUCCESS',
      withdrawnAmount: async () => null,
      withdrawalNow: async () => null,
      withdrawalAfterStart: async () => null,
      approvalNow: async () => null,
      requestNow: async () => null,
      now: () => NOW + clock,
    }

    const renderWithState = async () => {
      root = createRoot(host)
      await act(async () => {
        root!.render(
          createElement(AddMoneyFlow, {
            services,
            need: options.need ?? null,
            close: () => {
              closed = true
            },
          })
        )
      })
    }

    const setReading = async (next: Partial<Reading>) => {
      current = makeReading({ ...current, ...next })
      await act(async () => {
        listeners.forEach((cb) => cb())
      })
    }

    const text = () => host.textContent ?? ''
    const findButton = (match: string | RegExp) =>
      [...host.querySelectorAll('button')].find((b) => {
        const label = (b.textContent ?? '').trim()
        return typeof match === 'string' ? label === match : match.test(label)
      }) ?? null

    const clickKeyboard = async (match: string | RegExp) => {
      const btn = findButton(match)
      if (!btn)
        throw new Error(`Button "${match}" not found. Sheet says: ${text()}`)
      await act(async () => {
        btn.click()
      })
    }

    const clickPointer = async (
      match: string | RegExp,
      {
        skipDown = false,
        pointerId = 1,
      }: { skipDown?: boolean; pointerId?: number } = {}
    ) => {
      const btn = findButton(match)
      if (!btn)
        throw new Error(`Button "${match}" not found. Sheet says: ${text()}`)
      const down = new Event('pointerdown', { bubbles: true, cancelable: true })
      Object.defineProperty(down, 'timeStamp', { value: clock })
      Object.defineProperty(down, 'pointerId', { value: pointerId })
      const up = new Event('pointerup', { bubbles: true, cancelable: true })
      Object.defineProperty(up, 'timeStamp', { value: clock })
      Object.defineProperty(up, 'pointerId', { value: pointerId })
      const ev = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: 1,
      })
      Object.defineProperty(ev, 'timeStamp', { value: clock })
      Object.defineProperty(ev, 'pointerId', { value: pointerId })
      await act(async () => {
        if (!skipDown) btn.dispatchEvent(down)
        btn.dispatchEvent(up)
        btn.dispatchEvent(ev)
      })
    }

    const flush = async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30))
      })
    }

    return {
      mount: renderWithState,
      setReading,
      text,
      findButton,
      clickKeyboard,
      clickPointer,
      flush,
      preparedOps,
      signedRequests,
      submittedRequests,
      isClosed: () => closed,
      unmount: () => {
        if (root) act(() => root!.unmount())
        root = null
      },
    }
  }

  it('from a tip: engine no-key prepares once again money-only, never says "An updated browser can.", sends nothing by itself, and sends 1 deposit on deliberate press', async () => {
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: async (op) => {
        if (op.kind === 'add' && op.withQuickTips)
          throw new StepError({ kind: 'no-key', cause: 'engine' })
        return makePrepared(op)
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()

    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([true, false])
    expect(h.text()).toContain(
      'This browser cannot use quick tips. Adding money works as usual.'
    )
    expect(h.text()).not.toContain('An updated browser')
    expect(h.findButton('Add money only')).toBeNull()
    expect(h.findButton('Also set up quick tips')).toBeNull()
    expect(h.signedRequests).toHaveLength(0)
    expect(h.submittedRequests).toHaveLength(0)

    clock += SETTLE_MS + 50
    await h.clickPointer(/^Add \$/)
    await h.flush()
    expect(h.signedRequests).toHaveLength(1)
    expect(h.signedRequests[0]!.key).toBeNull()
    expect(h.submittedRequests).toHaveLength(1)
  })

  it('from Pocket: toggling quick tips on and hitting quota (no-storage) falls back once to money-only review with QUICK_TIPS_PRIVATE and hides choice', async () => {
    const h = mountAddMoney({
      need: null,
      onPrepare: async (op) => {
        if (op.kind === 'add' && op.withQuickTips)
          throw new StepError({ kind: 'no-key', cause: 'no-storage' })
        return makePrepared(op)
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()

    // Pocket default is money-only with a switch for quick tips.
    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([false])
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')
    expect(toggle).not.toBeNull()
    await act(async () => {
      toggle!.click()
    })
    await h.flush()

    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([false, true, false])
    expect(h.text()).toContain(
      `${QUICK_TIPS_PRIVATE} Adding money works as usual.`
    )
    expect(host.querySelector('[role="switch"]')).toBeNull()
    expect(h.signedRequests).toHaveLength(0)

    clock += SETTLE_MS + 50
    await h.clickPointer(/^Add \$/)
    await h.flush()
    expect(h.submittedRequests).toHaveLength(1)
    expect(h.submittedRequests[0]!.key).toBeNull()
  })

  it('store refuses while sheet 1 is open, then works when sheet 2 opens (no sticky storage)', async () => {
    let storeWorks = false
    const onPrepare = async (op: Operation) => {
      if (op.kind === 'add' && op.withQuickTips && !storeWorks)
        throw new StepError({ kind: 'no-key', cause: 'no-storage' })
      return makePrepared(op)
    }

    const first = mountAddMoney({ need: ONE_DOLLAR, onPrepare })
    await first.mount()
    await first.flush()
    await first.clickKeyboard(/^Review \$/)
    await first.flush()
    expect(first.text()).toContain(QUICK_TIPS_PRIVATE)
    first.unmount()

    storeWorks = true
    const second = mountAddMoney({ need: ONE_DOLLAR, onPrepare })
    await second.mount()
    await second.flush()
    await second.clickKeyboard(/^Review \$/)
    await second.flush()
    expect(
      second.preparedOps.map((o) =>
        o.kind === 'add' ? o.withQuickTips : o.kind
      )
    ).toEqual([true])
    expect(second.findButton(/and set up quick tips/)).not.toBeNull()
  })

  it('closing the sheet during the second prepare ignores its late answer and never asks the wallet', async () => {
    let resolveSecond!: (p: PreparedRequest) => void
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: async (op) => {
        if (op.kind === 'add' && op.withQuickTips)
          throw new StepError({ kind: 'no-key', cause: 'engine' })
        return new Promise<PreparedRequest>((done) => {
          resolveSecond = done
        })
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()
    expect(h.preparedOps).toHaveLength(2)

    h.unmount()
    await act(async () => {
      resolveSecond(
        makePrepared({ ...ADD_WITH_QUICK_TIPS, withQuickTips: false })
      )
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(h.signedRequests).toHaveLength(0)
    expect(h.submittedRequests).toHaveLength(0)
  })

  it('one wait to the reader: said to be slow once, and still so, with its Close, through the second prepare', async () => {
    let refuse!: (error: StepError) => void
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: (op) =>
        new Promise<PreparedRequest>((_, no) => {
          if (op.kind === 'add' && op.withQuickTips) refuse = no
        }),
    })
    await h.mount()
    await h.flush()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await h.clickKeyboard(/^Review \$/)
      expect(h.text()).toContain(GETTING_REQUEST_READY)
      const wait = (ms: number) =>
        act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
      await wait(SLOW_MS)
      expect(h.text()).toContain(STILL_GETTING_REQUEST_READY)

      await act(async () =>
        refuse(new StepError({ kind: 'no-key', cause: 'engine' }))
      )
      expect(h.preparedOps).toHaveLength(2)
      expect(h.text()).toContain(STILL_GETTING_REQUEST_READY)
      expect(h.findButton('Close')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('amount changed after no-key stays money-only without asking for a key again while sheet is open', async () => {
    const h = mountAddMoney({
      need: null,
      onPrepare: async (op) => {
        if (op.kind === 'add' && op.withQuickTips)
          throw new StepError({ kind: 'no-key', cause: 'engine' })
        return makePrepared(op)
      },
      onApprove: async () => {
        throw new StepError({ kind: 'cancelled' })
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')!
    await act(async () => {
      toggle.click()
    })
    await h.flush()
    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([false, true, false])

    // Wallet declines -> back to amount step inside the same open sheet.
    await h.clickKeyboard(/^Add \$/)
    await h.flush()
    // Choose a different preset amount ($20) and review again.
    await h.clickKeyboard('$20')
    await h.clickKeyboard('Review $20')
    await h.flush()

    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([false, true, false, false])
    expect(h.text()).toContain(
      'This browser cannot use quick tips. Adding money works as usual.'
    )
    expect(host.querySelector('[role="switch"]')).toBeNull()
  })

  it('double press across the change of review: a tap on its way to the wait and a pointer tap inside 400 ms do not open the wallet, a later tap does', async () => {
    let resolveSecond!: (p: PreparedRequest) => void
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: async (op) => {
        if (op.kind === 'add' && op.withQuickTips)
          throw new StepError({ kind: 'no-key', cause: 'engine' })
        return new Promise<PreparedRequest>((done) => {
          resolveSecond = done
        })
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()

    // A finger goes down during the wait (before the money-only review renders).
    const down = new Event('pointerdown', { bubbles: true, cancelable: true })
    Object.defineProperty(down, 'timeStamp', { value: clock })
    Object.defineProperty(down, 'pointerId', { value: 7 })
    window.dispatchEvent(down)

    // The second prepare lands and renders the money-only review.
    await act(async () => {
      resolveSecond(
        makePrepared({ ...ADD_WITH_QUICK_TIPS, withQuickTips: false })
      )
    })
    await h.flush()

    // That finger comes up and clicks the new Add button: held because it
    // went down before the new review was drawn.
    await h.clickPointer(/^Add \$/, { skipDown: true, pointerId: 7 })
    await h.flush()
    expect(h.signedRequests).toHaveLength(0)

    // A fresh pointer tap arriving inside the 400 ms hold is also ignored.
    clock += 200
    await h.clickPointer(/^Add \$/, { pointerId: 8 })
    await h.flush()
    expect(h.signedRequests).toHaveLength(0)

    // Deliberate tap past SETTLE_MS (400 ms): opens the wallet once.
    clock += SETTLE_MS
    await h.clickPointer(/^Add \$/, { pointerId: 9 })
    await h.flush()
    expect(h.signedRequests).toHaveLength(1)
  })

  it('does not loop if a money-only prepare somehow also returns no-key', async () => {
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: async () => {
        throw new StepError({ kind: 'no-key', cause: 'engine' })
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()

    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([true, false])
    expect(h.text()).toContain(
      'This browser cannot use quick tips. No money was sent.'
    )
    expect(h.findButton('Try again')).toBeNull()
  })

  it('restart() for another reader clears the remembered noKeyCause', async () => {
    let failForUserA = true
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: async (op, address) => {
        if (
          failForUserA &&
          address === READER &&
          op.kind === 'add' &&
          op.withQuickTips
        )
          throw new StepError({ kind: 'no-key', cause: 'no-storage' })
        return makePrepared(op)
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()
    expect(h.text()).toContain(QUICK_TIPS_PRIVATE)

    // Reader B signs in on the same open sheet -> restart() clears noKeyCause.
    failForUserA = false
    await h.setReading({ userId: 'user-b', address: OTHER_READER })
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()

    const last = h.preparedOps.at(-1)!
    expect(last.kind === 'add' && last.withQuickTips).toBe(true)
    expect(h.text()).not.toContain(QUICK_TIPS_PRIVATE)
    expect(h.findButton(/and set up quick tips/)).not.toBeNull()
  })

  it('from a tip: CRYPTO_UNAVAILABLE (no-key failed) prepares once again money-only, never says "This browser cannot", and sends 1 deposit on deliberate press', async () => {
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: async (op) => {
        if (op.kind === 'add' && op.withQuickTips)
          throw new StepError({ kind: 'no-key', cause: 'failed' })
        return makePrepared(op)
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()

    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([true, false])
    expect(h.text()).toContain(
      'Quick tips could not be set up on this device. Adding money works as usual.'
    )
    expect(h.text()).not.toContain('This browser cannot')
    expect(h.findButton('Try again')).toBeNull()
    expect(h.findButton('Add money only')).toBeNull()
    expect(h.findButton('Also set up quick tips')).toBeNull()
    expect(h.signedRequests).toHaveLength(0)

    clock += SETTLE_MS + 50
    await h.clickPointer(/^Add \$/)
    await h.flush()
    expect(h.signedRequests).toHaveLength(1)
    expect(h.signedRequests[0]!.key).toBeNull()
    expect(h.submittedRequests).toHaveLength(1)
  })

  it('late no-key answer after reader changes or sheet closes triggers no second prepare and shows no fallback words', async () => {
    // 1. Reader changes while the first prepare is still in flight.
    let rejectFirst!: (err: unknown) => void
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: (op) => {
        if (op.kind === 'add' && op.withQuickTips) {
          return new Promise((_resolve, reject) => {
            rejectFirst = reject
          })
        }
        return Promise.resolve(makePrepared(op))
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()
    expect(h.preparedOps).toHaveLength(1)

    await h.setReading({ userId: 'user-b', address: OTHER_READER })
    await h.flush()
    await act(async () => {
      rejectFirst(new StepError({ kind: 'no-key', cause: 'engine' }))
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(h.preparedOps).toHaveLength(1)
    expect(h.text()).not.toContain('This browser cannot use quick tips.')
    expect(h.text()).not.toContain('Adding money works as usual.')
    expect(h.signedRequests).toHaveLength(0)

    // 2. Sheet unmounts before the first prepare rejects with no-key.
    act(() => root!.unmount())
    root = null
    let rejectClosed!: (err: unknown) => void
    const h2 = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: (op) => {
        if (op.kind === 'add' && op.withQuickTips) {
          return new Promise((_resolve, reject) => {
            rejectClosed = reject
          })
        }
        return Promise.resolve(makePrepared(op))
      },
    })
    await h2.mount()
    await h2.flush()
    await h2.clickKeyboard(/^Review \$/)
    await h2.flush()
    expect(h2.preparedOps).toHaveLength(1)

    act(() => root!.unmount())
    root = null
    await act(async () => {
      rejectClosed(new StepError({ kind: 'no-key', cause: 'no-storage' }))
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(h2.preparedOps).toHaveLength(1)
    expect(h2.text()).toBe('')
  })

  it('ordinary refusal on prepare with quick tips keeps its own words and Try again without falling back to money-only', async () => {
    const h = mountAddMoney({
      need: ONE_DOLLAR,
      onPrepare: async () => {
        throw new StepError({
          kind: 'refused',
          message: 'Quilltip could not reach Stellar testnet.',
          unreached: true,
        })
      },
    })
    await h.mount()
    await h.flush()
    await h.clickKeyboard(/^Review \$/)
    await h.flush()

    expect(
      h.preparedOps.map((o) => (o.kind === 'add' ? o.withQuickTips : o.kind))
    ).toEqual([true])
    expect(h.text()).toContain('Quilltip could not reach Stellar testnet.')
    expect(h.findButton('Try again')).not.toBeNull()
    expect(h.text()).not.toContain('Adding money works as usual.')
    expect(h.findButton(/^Add \$/)).toBeNull()
    expect(h.signedRequests).toHaveLength(0)
  })

  it('QuickTipsFlow alone shows the sentence and Close for engine/no-storage, and keeps Try again for failed', async () => {
    for (const [cause, expected] of [
      ['engine', 'This browser cannot use quick tips.'],
      ['no-storage', QUICK_TIPS_PRIVATE],
    ] as const) {
      const reading = makeReading()
      const services: AddMoneyServices = {
        signer: 'wallet',
        useReading: () => reading,
        reader: () => ({ userId: 'user-a', address: READER }),
        useDepositReceipt: () => null,
        facts: async () => ({ spendable: null, limits: null }),
        wallets: async () => [],
        connection: () => ({
          address: READER,
          walletId: 'albedo',
          walletName: 'Albedo',
        }),
        connect: async () => ({
          address: READER,
          walletId: 'albedo',
          walletName: 'Albedo',
        }),
        disconnect: async () => {},
        link: async () => READER,
        prepare: async () => {
          throw new StepError({ kind: 'no-key', cause })
        },
        warm: async () => {},
        approve: async () => {
          throw new Error('should not sign')
        },
        submit: async () => {
          throw new Error('should not submit')
        },
        stopKey: async () => {},
        drop: () => {},
        retireAfterBind: async () => {},
        forgetKey: async () => {},
        poll: async () => 'SUCCESS',
        withdrawnAmount: async () => null,
        withdrawalNow: async () => null,
        withdrawalAfterStart: async () => null,
        approvalNow: async () => null,
        requestNow: async () => null,
        now: () => NOW + clock,
      }
      root = createRoot(host)
      await act(async () => {
        root!.render(
          createElement(QuickTipsFlow, {
            services,
            heading: 'Set up quick tips',
            tip: null,
            limitReached: false,
            close: () => {},
          })
        )
      })
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10))
      })
      expect(host.textContent).toContain(expected)
      expect(host.textContent).not.toContain('An updated browser')
      expect(host.textContent).not.toContain('Set up quick tips')
      expect(host.querySelectorAll('button')).toHaveLength(0)
      act(() => root!.unmount())
      root = null
    }

    // For `failed` (CRYPTO_UNAVAILABLE), QuickTipsFlow alone keeps Try again
    // (and the setup heading) because there is nothing else to offer and key
    // making may work on the next try.
    let attempt = 0
    const reading = makeReading()
    const services: AddMoneyServices = {
      signer: 'wallet',
      useReading: () => reading,
      reader: () => ({ userId: 'user-a', address: READER }),
      useDepositReceipt: () => null,
      facts: async () => ({ spendable: null, limits: null }),
      wallets: async () => [],
      connection: () => ({
        address: READER,
        walletId: 'albedo',
        walletName: 'Albedo',
      }),
      connect: async () => ({
        address: READER,
        walletId: 'albedo',
        walletName: 'Albedo',
      }),
      disconnect: async () => {},
      link: async () => READER,
      prepare: async (op) => {
        attempt += 1
        if (attempt === 1)
          throw new StepError({ kind: 'no-key', cause: 'failed' })
        return makePrepared(op)
      },
      warm: async () => {},
      approve: async () => {
        throw new Error('should not sign')
      },
      submit: async () => {
        throw new Error('should not submit')
      },
      stopKey: async () => {},
      drop: () => {},
      retireAfterBind: async () => {},
      forgetKey: async () => {},
      poll: async () => 'SUCCESS',
      withdrawnAmount: async () => null,
      withdrawalNow: async () => null,
      withdrawalAfterStart: async () => null,
      approvalNow: async () => null,
      requestNow: async () => null,
      now: () => NOW + clock,
    }
    root = createRoot(host)
    await act(async () => {
      root!.render(
        createElement(QuickTipsFlow, {
          services,
          heading: 'Set up quick tips',
          tip: null,
          limitReached: false,
          close: () => {},
        })
      )
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(host.textContent).toContain(
      'Quick tips could not be set up on this device.'
    )
    expect(host.textContent).not.toContain('This browser cannot')
    expect(host.textContent).toContain('Set up quick tips')
    const tryAgain = [...host.querySelectorAll('button')].find(
      (b) => (b.textContent ?? '').trim() === 'Try again'
    )
    expect(tryAgain).not.toBeNull()
    await act(async () => {
      tryAgain!.click()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(attempt).toBe(2)
    expect(host.textContent).toContain('Your wallet signs one thing')
    act(() => root!.unmount())
    root = null
  })
})
