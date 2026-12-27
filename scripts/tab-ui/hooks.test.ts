// @vitest-environment happy-dom
/**
 * The tab screens' hooks with stand-in services: the operation state
 * machine (confirmation from indexed state, wallet refusal, Convex refusal,
 * resume after a reload), the time limit of the device key step (#700),
 * and the quick-tip hook with the real tab library.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import {
  Suspense,
  act,
  createElement,
  startTransition,
  useEffect,
  useReducer,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TabHome } from '../../components/tab/TabHome'
import { TabOperationProgress } from '../../components/tab/TabOperationProgress'
import { browser } from '../add-money/stand-ins'
import { deviceKeyFor } from '../../lib/addMoney/deviceKey'
import {
  SENT_KEYS_PREFIX,
  noteSentKey,
  sentKeyRequests,
} from '../../lib/addMoney/keyRequests'
import { keysNotToReuse, setupLock } from '../../lib/addMoney/keyReservation'
import { holdCrossTabLock } from '../../lib/browser/crossTabLock'
import { TabServicesContext } from '../../hooks/tab/TabServicesContext'
import { useDeviceKey, type DeviceKey } from '../../hooks/tab/useDeviceKey'
import { useTabOperation } from '../../hooks/tab/useTabOperation'
import { useTabTip } from '../../hooks/tab/useTabTip'
import { FAILURE_COPY } from '../../lib/copy/payment-states'
import { deriveProgress } from '../../lib/payments/ui-state'
import { TAB_KEYS } from '../../lib/copy/tab'
import {
  createLocalLedger,
  createSessionKeyStore,
  type SessionKey,
  type SessionKeyStore,
} from '../../lib/stellar/v2/tab'
import { writePendingOperation } from '../../lib/tab-ui/device-memory'
import { DepositWithdrawalStop } from '../../lib/tab-ui/operation-flow'
import { KeyStepTimeout, deviceKeyWithinLimit } from '../../lib/tab-ui/key-step'
import type { MyTab, MyTabTips, TabServices } from '../../lib/tab-ui/types'
import {
  FakeTabServer,
  PASSPHRASE,
  READER,
  TAB,
  WRITER_G,
} from '../tab/helpers'

// The operation screen renders the payment kit; its styles are not needed.
vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/tab/tab.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const LEDGER = 1_000_000

function openTab(balance = '200000000', keys: MyTab['keys'] = []): MyTab {
  return {
    tabContractId: TAB,
    readerAddress: READER,
    status: 'OPEN',
    confirmedBalance: balance,
    gift: '0',
    outstanding: '0',
    available: balance,
    acceptedToday: '0',
    acceptedDay: '2026-11-27',
    withdrawUnlockLedger: null,
    onChain: true,
    tipLimits: null,
    keys,
    pairs: [],
  }
}

type World = {
  tab: MyTab | null
  tips: MyTabTips
  /** 'refused': the network refuses the request after the note. */
  /** 'late': the wallet answers after the request's time bound. */
  send: 'sent' | 'rejected' | 'balance' | 'refused' | 'late' | 'fee'
  prepareCode: string | null
  listeners: Set<() => void>
  calls: string[]
  /** false: a browser without Web Locks. */
  locks?: boolean
  /** Requests that reached the network (after the sending step). */
  delivered: number
  /** The sent-key notes as the wallet signed. */
  atSigning?: unknown[]
  /** The network's answer to a poll; SUCCESS by default. */
  poll?: 'SUCCESS' | 'FAILED' | 'TIMEOUT'
  /** The browser, and this page of it: its locks and its storage. */
  browser: ReturnType<typeof browser>
  page: ReturnType<ReturnType<typeof browser>['open']>
  /** The public key of each open or new-key prepare, in order. */
  prepared: string[]
  /** Runs at each new-key prepare, after the key was chosen. */
  onPrepare?: (publicKey: string) => void
  /** The signed-in reader's verified address; READER by default. */
  address?: string | null
}

function makeServices(world: World, store: SessionKeyStore): TabServices {
  // Re-render on world changes: a tiny external store.
  const useWorld = <T>(pick: () => T) => {
    const [, force] = useReducer((n: number) => n + 1, 0)
    useEffect(() => {
      world.listeners.add(force)
      return () => void world.listeners.delete(force)
    }, [])
    return pick()
  }
  const context = {
    tabContractId: TAB,
    tokenContractId: 'CTOKEN',
    readerAddress: READER,
    networkPassphrase: PASSPHRASE,
    currentLedger: LEDGER,
  }
  const refusal = () => {
    if (world.prepareCode)
      throw Object.assign(new Error(), {
        data: { code: world.prepareCode, message: 'refused' },
      })
  }
  return {
    config: () => ({ networkPassphrase: PASSPHRASE, tabContractId: TAB }),
    useMyTab: () => useWorld(() => world.tab),
    useMyTabTips: () => useWorld(() => (world.tab ? world.tips : null)),
    useMyTabEarnings: () => null,
    useChainConfig: () =>
      useWorld(
        () =>
          ({
            v2Enabled: true,
            tabContractId: TAB,
            paused: {},
          }) as never
      ),
    useTabSettlement: () => ({ settlementEnabled: true, tabReady: true }),
    useWalletAccess: () =>
      useWorld(() => ({
        gate: { kind: 'ready' as const },
        userId: 'reader-1',
        address: world.address === undefined ? READER : world.address,
      })),
    prepareOpen: async (args) => (
      world.prepared.push(args.publicKey),
      refusal(),
      context
    ),
    prepareDeposit: async () => (refusal(), context),
    prepareRegisterKey: async (args) => (
      world.prepared.push(args.publicKey),
      world.onPrepare?.(args.publicKey),
      refusal(),
      context
    ),
    prepareRevokeKey: async () => (refusal(), context),
    prepareWithdrawStart: async () => (refusal(), context),
    prepareWithdraw: async () => (
      refusal(),
      { ...context, withdrawUnlockLedger: null }
    ),
    checkEarlierTip: async () => 'unknown',
    prepareTip: async () => {
      throw new Error('set per test')
    },
    submitTip: async () => {
      throw new Error('set per test')
    },
    latestLedger: async () => ({ sequence: LEDGER, closedAt: Date.now() }),
    walletFunds: async () => null,
    tabLimits: async () => null,
    claimable: async () => '0',
    send: async (request, onStep, beforeSend) => {
      world.calls.push(request.call.method)
      onStep?.('simulating')
      // As the real send at a fee far above normal: stopped before the
      // wallet is asked.
      if (world.send === 'fee')
        return { status: 'fee_too_high', feeStroops: '75200000' }
      onStep?.('signing')
      world.atSigning = sentKeyRequests(TAB, READER, world.page.storage)
      if (world.send === 'rejected')
        return { status: 'wallet_failed', error: { kind: 'rejected' } } as never
      if (world.send === 'balance')
        return {
          status: 'simulation_failed',
          error: {
            code: 10,
            name: 'BalanceError',
            contract: 'token',
            message: 'm',
          },
          detail: 'Error(Contract, #10)',
        } as never
      // As the real send: the note is written with the signed hash, and a
      // throw stops the call before anything leaves.
      if (world.send === 'late') {
        // The approval comes back after the request's time bound.
        const at = vi
          .spyOn(Date, 'now')
          .mockReturnValue(request.maxTime * 1000 + 1)
        try {
          await beforeSend?.('aa'.repeat(32))
        } finally {
          at.mockRestore()
        }
      } else await beforeSend?.('aa'.repeat(32))
      if (world.send === 'refused')
        return {
          status: 'send_error',
          error: { code: 0, name: 'Refused', contract: 'tab', message: 'm' },
          detail: 'refused',
        } as never
      onStep?.('sending')
      world.delivered++
      return { status: 'sent', hash: 'aa'.repeat(32) }
    },
    poll: async () => world.poll ?? 'SUCCESS',
    keyStore: () => store,
    locksSupported: () => world.locks !== false,
    reservations: () => ({
      locks: () => (world.locks === false ? null : world.page.locks),
      storage: () => world.page.storage,
      lockWait: () => new AbortController().signal,
      now: () => Date.now(),
    }),
    signingDeps: (readerAddress) => ({
      keys: store,
      ledger: createLocalLedger(db),
      networkPassphrase: PASSPHRASE,
      tabContractId: TAB,
      readerAddress,
    }),
    now: () => Date.now(),
    newRequestId: () => `req-${Math.random().toString(36).slice(2)}`,
  }
}

let db: { indexedDB: IDBFactory; dbName: string }
let counter = 0
let container: HTMLElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  counter += 1
  db = { indexedDB: new IDBFactory(), dbName: `hooks-${counter}` }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  sessionStorage.clear()
  localStorage.clear()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(services: TabServices, child: ReactNode) {
  act(() => {
    root.render(
      createElement(TabServicesContext.Provider, { value: services }, child)
    )
  })
}

async function until(check: () => boolean, ms = 3_000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
  }
}

function emit(world: World) {
  act(() => world.listeners.forEach((l) => l()))
}

type Op = ReturnType<typeof useTabOperation>

function OperationProbe(props: {
  services: TabServices
  world: World
  out: { op?: Op; device?: DeviceKey }
}) {
  const { services, world, out } = props
  const tab = services.useMyTab()
  const device = useDeviceKey(services, tab, null, READER)
  out.device = device
  out.op = useTabOperation({
    surface: 'reader',
    services,
    address: READER,
    gate: { kind: 'ready' },
    tab,
    device,
  })
  void world
  return null
}

function newWorld(tab: MyTab | null): World {
  return {
    tab,
    tips: {
      settlementEnabled: true,
      settlementExpectedWithinMs: 75_000,
      oldestUnsettledAt: null,
      settleWindowEndsSoon: false,
      tips: [],
    },
    send: 'sent',
    prepareCode: null,
    listeners: new Set(),
    calls: [],
    prepared: [],
    delivered: 0,
    ...(() => {
      const b = browser()
      return { browser: b, page: b.open() }
    })(),
  }
}

describe('useTabOperation', () => {
  it('requires a new choice when the reviewed withdrawal changes and returns to the balance on a stop', async () => {
    const world = newWorld({
      ...openTab(),
      status: 'CLOSING',
      withdrawUnlockLedger: LEDGER + 10,
    })
    const services = makeServices(world, createSessionKeyStore(db))
    const send = vi
      .spyOn(services, 'send')
      .mockRejectedValue(new DepositWithdrawalStop('Check your balance again.'))
    render(services, createElement(TabHome))
    const button = (name: string) =>
      [...container.querySelectorAll('button')].find(
        (b) => b.textContent === name
      )!
    const choice = () =>
      container.querySelector<HTMLInputElement>('input[type=checkbox]')!
    const submit = () =>
      container.querySelector<HTMLButtonElement>('button[type=submit]')!
    await act(async () => {
      button('Top up').click()
    })
    expect(submit().disabled).toBe(true)
    act(() => choice().click())
    expect(submit().disabled).toBe(false)
    world.tab = { ...world.tab!, withdrawUnlockLedger: LEDGER + 11 }
    await act(async () => {
      emit(world)
    })
    expect(choice().checked).toBe(false)
    expect(submit().disabled).toBe(true)
    // Exercise the form itself, independently of the disabled button.
    await act(async () => {
      submit().form!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      )
    })
    expect(send).not.toHaveBeenCalled()
    act(() => choice().click())
    await act(async () => {
      submit().click()
    })
    expect(send.mock.calls[0]?.[0].call).toMatchObject({
      method: 'deposit',
      cancelUnlockLedger: LEDGER + 11,
    })
    expect(container.textContent).toContain('Check your balance again.')
    expect(container.textContent).toContain('No money was added')
    // A deposit made elsewhere must not confirm this refused request.
    world.tab = openTab('210000000')
    await act(async () => {
      emit(world)
    })
    expect(container.textContent).toContain('No money was added')
    expect(button('Try again')).toBeUndefined()
    act(() => button('Done').click())
    expect(button('Top up')).toBeDefined()
    expect(send).toHaveBeenCalledOnce()
  })

  it('a retry cannot silently approve a wait that started after the first press', async () => {
    const world = newWorld(openTab())
    world.send = 'rejected'
    const services = makeServices(world, createSessionKeyStore(db))
    const send = vi.spyOn(services, 'send')
    const out: { op?: Op } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await act(async () => {
      await out.op!.start({ flow: 'tab-top-up', amount: '10000000' })
    })
    world.tab = {
      ...openTab(),
      status: 'CLOSING',
      withdrawUnlockLedger: LEDGER + 5,
    }
    emit(world)
    await act(async () => {
      out.op!.retry()
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[0].call).toEqual({
      method: 'deposit',
      amount: '10000000',
    })
    expect(out.op!.view).toMatchObject({ cancelledWithdrawal: false })
  })

  it('keeps the approved cancellation in the result even if the index still shows an open tab', async () => {
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    const out: { op?: Op } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await act(async () => {
      await out.op!.start({
        flow: 'tab-top-up',
        amount: '10000000',
        cancelUnlockLedger: LEDGER + 5,
      })
    })
    world.tab = openTab('210000000')
    emit(world)
    expect(out.op!.applied).toBe(true)
    expect(out.op!.view).toMatchObject({ cancelledWithdrawal: true })
  })

  it('top-up: checking once sent, confirmed only when the indexed balance rises', async () => {
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    const out: { op?: Op } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await act(async () => {
      await out.op!.start({ flow: 'tab-top-up', amount: '50000000' })
    })
    expect(world.calls).toEqual(['deposit'])
    expect(out.op!.view).toMatchObject({ kind: 'progress', flow: 'tab-top-up' })
    expect(out.op!.applied).toBe(false)
    expect(sessionStorage.getItem('quilltip-tab-pending-operation')).toContain(
      'tab-top-up'
    )
    world.tab = openTab('250000000')
    emit(world)
    expect(out.op!.applied).toBe(true)
    expect(sessionStorage.getItem('quilltip-tab-pending-operation')).toBeNull()
  })

  it('a wallet refusal shows declined, and a retry reuses the pending key', async () => {
    const world = newWorld(openTab())
    world.send = 'rejected'
    const store = createSessionKeyStore(db)
    const services = makeServices(world, store)
    const out: { op?: Op } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.op !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    const view = out.op!.view
    expect(
      view.kind === 'progress' &&
        'tabOperation' in view.source &&
        view.source.declined
    ).toBe(true)
    const scope = { tabContractId: TAB, readerAddress: READER }
    const first = (await store.list(scope)).map((k) => k.info.publicKey)
    expect(first).toHaveLength(1)
    world.send = 'sent'
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect((await store.list(scope)).map((k) => k.info.publicKey)).toEqual(
      first
    )
  })

  it('without Web Locks, no key is made and nothing is asked of the wallet', async () => {
    const world = newWorld(openTab())
    world.locks = false
    const store = createSessionKeyStore(db)
    const services = makeServices(world, store)
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.op !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    const scope = { tabContractId: TAB, readerAddress: READER }
    expect(await store.list(scope)).toHaveLength(0)
    expect(world.calls).toEqual([])
    // The screen reads quick tips as off here: nothing to set up.
    await until(() => out.device?.protection !== undefined)
    expect(out.device!.protection).toBe('unsupported')
    expect(out.op!.view).toMatchObject({
      kind: 'progress',
      flow: 'tab-new-key',
    })
    expect(JSON.stringify(out.op!.view)).toContain(
      FAILURE_COPY.noQuickTipsHere.detail
    )
  })

  describe('one device key, one request, on every path', () => {
    const scope = { tabContractId: TAB, readerAddress: READER }
    async function newKey(world: World, store: SessionKeyStore) {
      const services = makeServices(world, store)
      const out: { op?: Op; device?: DeviceKey } = {}
      render(services, createElement(OperationProbe, { services, world, out }))
      await until(() => out.op !== undefined)
      await act(async () => {
        await out.op!.start({ flow: 'tab-new-key' })
      })
      return out
    }

    async function noted(
      world: World,
      store: SessionKeyStore,
      maxTime: number
    ) {
      // Add money sent K1 from a page that has closed: its note stays.
      const k1 = await store.generate(scope)
      noteSentKey(
        TAB,
        READER,
        { publicKey: k1.info.publicKey, hash: 'aa'.repeat(32), maxTime },
        world.page.storage
      )
      return k1.info.publicKey
    }

    it('reads a key Add money sent as confirming, with nothing to finish, and sends no second key', async () => {
      const world = newWorld(openTab())
      const store = createSessionKeyStore(db)
      await noted(world, store, Math.floor(Date.now() / 1000) + 300)
      const out = await newKey(world, store)
      await until(() => out.device?.view !== undefined)
      expect(out.device!.view).toEqual({ kind: 'pending', sent: true })
      // The new key is made at prepare; the wallet is never asked.
      expect(world.calls).toEqual([])
      expect(world.delivered).toBe(0)
      expect(out.op!.view).toMatchObject({
        kind: 'progress',
        failure: FAILURE_COPY.quickTipsConfirming,
        retryAllowed: false,
      })
    })

    it('reads a key another tab is still approving as made here, not sent', async () => {
      const world = newWorld(openTab())
      const store = createSessionKeyStore(db)
      const k1 = await store.generate(scope)
      noteSentKey(
        TAB,
        READER,
        {
          publicKey: k1.info.publicKey,
          hash: 'aa'.repeat(32),
          maxTime: Math.floor(Date.now() / 1000) + 300,
          approving: true,
        },
        world.page.storage
      )
      const services = makeServices(world, store)
      const out: { op?: Op; device?: DeviceKey } = {}
      render(services, createElement(OperationProbe, { services, world, out }))
      await until(() => out.device?.view !== undefined)
      expect(out.device!.view).toEqual({ kind: 'pending' })
    })

    it('never sends a key Add money noted, once that request can no longer land', async () => {
      const world = newWorld(openTab())
      const store = createSessionKeyStore(db)
      const k1 = await noted(
        world,
        store,
        Math.floor(Date.now() / 1000) - 3_600
      )
      await newKey(world, store)
      expect(world.prepared).toHaveLength(1)
      expect(world.prepared[0]).not.toBe(k1)
      expect(world.calls).toEqual(['register_key'])
    })

    it('sends nothing when this browser cannot save the setup, and says so', async () => {
      const world = newWorld(openTab())
      // Nothing can be written: the setup's record fails at the open.
      world.page.storage.setItem = () => {
        throw new Error('quota')
      }
      const out = await newKey(world, createSessionKeyStore(db))
      expect(world.calls).toEqual([])
      expect(out.op!.view).toMatchObject({
        kind: 'progress',
        failure: FAILURE_COPY.quickTipsNotSaved,
        retryAllowed: true,
      })
    })

    it('keeps the setup past the confirmation until the key is bound, then ends it', async () => {
      const world = newWorld(openTab())
      const store = createSessionKeyStore(db)
      await newKey(world, store)
      expect(world.calls).toEqual(['register_key'])
      await new Promise((done) => setTimeout(done, 0))
      // Confirmed but not yet bound: no other tab sets up meanwhile.
      expect(world.page.holding()).toContain(setupLock(TAB, READER))
      await store.bindKeyIds(scope, [
        { keyId: 9, publicKey: world.prepared[0]! },
      ])
      world.tab = {
        ...openTab(),
        keys: [
          {
            keyId: 9,
            publicKey: world.prepared[0]!,
            validUntilLedger: 2_000_000,
            revoked: false,
          } as never,
        ],
      }
      emit(world)
      await until(() => !world.page.holding().includes(setupLock(TAB, READER)))
    })

    it('asks nothing while another page sets up quick tips for the reader', async () => {
      const world = newWorld(openTab())
      const other = world.browser.open()
      expect(await holdCrossTabLock(setupLock(TAB, READER), other.locks)).toBe(
        'taken'
      )
      const out = await newKey(world, createSessionKeyStore(db))
      expect(world.calls).toEqual([])
      expect(world.delivered).toBe(0)
      // Held by a tab this page cannot see: 15 minutes, then Try again.
      expect(out.op!.view).toMatchObject({
        kind: 'progress',
        failure: {
          title: 'Not sent',
          detail: expect.stringMatching(
            /^Quick tips are being set up in another Quilltip tab\. Finish there, or try again here after \d\d:\d\d\.$/
          ),
        },
        retryAllowed: false,
      })
    })

    it('offers Try again once the other tab’s time has passed, and says now', async () => {
      const world = newWorld(openTab())
      const other = world.browser.open()
      expect(await holdCrossTabLock(setupLock(TAB, READER), other.locks)).toBe(
        'taken'
      )
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        const out = await newKey(world, createSessionKeyStore(db))
        expect(out.op!.view).toMatchObject({ retryAllowed: false })
        await act(async () => {
          await vi.advanceTimersByTimeAsync(15 * 60_000 + 1)
        })
        expect(out.op!.view).toMatchObject({
          kind: 'progress',
          failure: {
            title: 'Not sent',
            detail:
              'Quick tips are being set up in another Quilltip tab. Finish there, or try again here now.',
          },
          retryAllowed: true,
        })
      } finally {
        vi.useRealTimers()
      }
    })

    it('notes the key it sends, so Add money never chooses it again', async () => {
      const world = newWorld(openTab())
      const store = createSessionKeyStore(db)
      await newKey(world, store)
      expect(world.calls).toEqual(['register_key'])
      const sent = world.prepared[0]!.toLowerCase()
      const avoid = keysNotToReuse(
        { storage: () => world.page.storage },
        TAB,
        READER
      )
      expect([...avoid]).toEqual([sent])
      const next = await deviceKeyFor(scope, store, avoid, world.page.locks)
      expect(next.publicKey.toLowerCase()).not.toBe(sent)
      // Its page holds the reader's setup until the key is bound.
      expect(world.page.holding()).toContain(setupLock(TAB, READER))
    })

    it('frees the key and the setup when the network reports the request failed', async () => {
      const world = newWorld(openTab())
      world.poll = 'FAILED'
      await newKey(world, createSessionKeyStore(db))
      expect(world.calls).toEqual(['register_key'])
      await new Promise((done) => setTimeout(done, 0))
      expect(sentKeyRequests(TAB, READER, world.page.storage)).toEqual([])
      expect(world.page.holding()).toEqual([])
    })

    it('stops the send when the note cannot be written, and ends the setup', async () => {
      const world = newWorld(openTab())
      const store = createSessionKeyStore(db)
      // The scope record is written; the note, at the send, is not.
      const setItem = world.page.storage.setItem.bind(world.page.storage)
      world.page.storage.setItem = (k: string, v: string) => {
        if (k.startsWith(SENT_KEYS_PREFIX)) throw new Error('quota')
        setItem(k, v)
      }
      const out = await newKey(world, store)
      expect(world.calls).toEqual(['register_key'])
      expect(world.delivered).toBe(0)
      expect(out.op!.view).toMatchObject({
        kind: 'progress',
        failure: FAILURE_COPY.quickTipsNotSaved,
      })
      await new Promise((done) => setTimeout(done, 0))
      expect(world.page.holding()).toEqual([])
    })

    it('writes no note while the wallet signs, and notes the signed hash before the send', async () => {
      const world = newWorld(openTab())
      await newKey(world, createSessionKeyStore(db))
      expect(world.atSigning).toEqual([])
      expect(sentKeyRequests(TAB, READER, world.page.storage)).toEqual([
        expect.objectContaining({
          publicKey: world.prepared[0],
          hash: 'aa'.repeat(32),
        }),
      ])
    })

    it('keeps the note and the setup while the outcome is unknown', async () => {
      const world = newWorld(openTab())
      world.poll = 'TIMEOUT'
      await newKey(world, createSessionKeyStore(db))
      const [note] = sentKeyRequests(TAB, READER, world.page.storage)
      expect(note).toMatchObject({ hash: 'aa'.repeat(32) })
      expect(note).not.toHaveProperty('approving')
      expect(world.page.holding()).toContain(setupLock(TAB, READER))
    })

    it('clears the note and ends the setup when the network refuses the request after it', async () => {
      const world = newWorld(openTab())
      world.send = 'refused'
      await newKey(world, createSessionKeyStore(db))
      expect(world.calls).toEqual(['register_key'])
      expect(world.delivered).toBe(0)
      await new Promise((done) => setTimeout(done, 0))
      expect(sentKeyRequests(TAB, READER, world.page.storage)).toEqual([])
      expect(world.page.holding()).toEqual([])
    })

    it('never asks the wallet for a key another request noted after it was chosen', async () => {
      const world = newWorld(openTab())
      world.onPrepare = (publicKey) =>
        noteSentKey(
          TAB,
          READER,
          {
            publicKey: publicKey.toLowerCase(),
            hash: 'bb'.repeat(32),
            maxTime: Math.floor(Date.now() / 1000) - 3_600,
          },
          world.page.storage
        )
      await newKey(world, createSessionKeyStore(db))
      expect(world.calls).toEqual([])
      expect(world.delivered).toBe(0)
    })

    it('says the approval came back too late, sends nothing, and offers Try again', async () => {
      const world = newWorld(openTab())
      world.send = 'late'
      const out = await newKey(world, createSessionKeyStore(db))
      expect(world.delivered).toBe(0)
      expect(out.op!.view).toMatchObject({
        kind: 'progress',
        failure: FAILURE_COPY.quickTipsTooLate,
        retryAllowed: true,
      })
      expect(sentKeyRequests(TAB, READER, world.page.storage)).toEqual([])
    })

    it('frees the key when the wallet declines', async () => {
      const world = newWorld(openTab())
      world.send = 'rejected'
      await newKey(world, createSessionKeyStore(db))
      await new Promise((done) => setTimeout(done, 0))
      expect(sentKeyRequests(TAB, READER, world.page.storage)).toEqual([])
      expect(world.page.holding()).toEqual([])
    })
  })

  it('a Convex refusal and a token balance error stop before anything is signed', async () => {
    const world = newWorld(openTab())
    world.prepareCode = 'TAB_NO_ACCOUNT'
    const services = makeServices(world, createSessionKeyStore(db))
    const out: { op?: Op } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await act(async () => {
      await out.op!.start({ flow: 'tab-close' })
    })
    expect(out.op!.view).toMatchObject({
      kind: 'refusal',
      refusal: { kind: 'notice', notice: { kind: 'tab-none' } },
    })
    expect(world.calls).toEqual([])
    world.prepareCode = null
    world.send = 'balance'
    await act(async () => {
      await out.op!.start({ flow: 'tab-top-up', amount: '1' })
    })
    expect(out.op!.view).toMatchObject({
      kind: 'notice',
      notice: { kind: 'insufficient-balance', source: 'wallet' },
    })
  })

  describe('a network fee far above normal', () => {
    const keyOff = (device: string) =>
      `Quick tips are off for ${device} device in Quilltip. Stellar testnet has not recorded it yet, because the fee is 7.52 XLM right now, far above normal. Try again later.`

    it.each(['this', 'that'] as const)(
      'turning off %s device’s key: Quilltip turned it off, the network has not recorded it',
      async (device) => {
        const world = newWorld(openTab())
        world.send = 'fee'
        const prepared = vi.fn()
        const services = makeServices(world, createSessionKeyStore(db))
        const revoke = services.prepareRevokeKey
        services.prepareRevokeKey = async (args) => {
          prepared()
          return revoke(args)
        }
        const out: { op?: Op } = {}
        render(
          services,
          createElement(OperationProbe, { services, world, out })
        )
        await act(async () => {
          await out.op!.start({ flow: 'tab-revoke-key', keyId: 3, device })
        })
        expect(prepared).toHaveBeenCalledTimes(1)
        expect(world.calls).toEqual(['revoke_key'])
        expect(out.op!.view).toMatchObject({
          kind: 'progress',
          failure: {
            title: 'The network fee is far above normal',
            detail: keyOff(device),
          },
        })
      }
    )

    it('a refused turn-off shows its refusal and never says the key is off', async () => {
      const world = newWorld(openTab())
      world.send = 'fee'
      world.prepareCode = 'TAB_KEY_UNKNOWN'
      const services = makeServices(world, createSessionKeyStore(db))
      const out: { op?: Op } = {}
      render(services, createElement(OperationProbe, { services, world, out }))
      await act(async () => {
        await out.op!.start({
          flow: 'tab-revoke-key',
          keyId: 3,
          device: 'this',
        })
      })
      expect(world.calls).toEqual([])
      expect(out.op!.view).toMatchObject({
        kind: 'refusal',
        refusal: { kind: 'notice', notice: { kind: 'session-key-none' } },
      })
      expect(JSON.stringify(out.op!.view)).not.toContain('Quick tips are off')
    })

    it('adding money says the fee stopped this request', async () => {
      const world = newWorld(openTab())
      world.send = 'fee'
      const services = makeServices(world, createSessionKeyStore(db))
      const out: { op?: Op } = {}
      render(services, createElement(OperationProbe, { services, world, out }))
      await act(async () => {
        await out.op!.start({ flow: 'tab-top-up', amount: '1' })
      })
      expect(out.op!.view).toMatchObject({
        kind: 'progress',
        failure: {
          title: 'The network fee is far above normal',
          detail:
            'The Stellar testnet fee for this request is 7.52 XLM right now. Nothing was sent. Try again later.',
        },
      })
    })
  })

  it('resumes an operation noted before a reload, without starting it again', async () => {
    writePendingOperation({
      flow: 'tab-close',
      reader: READER,
      hash: 'bb'.repeat(32),
      maxTime: Math.floor(Date.now() / 1000) + 300,
      startedAt: Date.now(),
    })
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    const out: { op?: Op } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.op?.view.kind === 'progress')
    expect(out.op!.view).toMatchObject({
      kind: 'progress',
      flow: 'tab-close',
      txHash: 'bb'.repeat(32),
    })
    expect(world.calls).toEqual([])
    world.tab = {
      ...openTab(),
      status: 'CLOSING',
      withdrawUnlockLedger: LEDGER + 51_840,
    }
    emit(world)
    expect(out.op!.applied).toBe(true)
  })

  /** A tab whose withdrawal can be made, and as each end leaves it. */
  const unlocked = (): MyTab => ({
    ...openTab('120000000'),
    gift: '50000000',
    status: 'CLOSING',
    withdrawUnlockLedger: LEDGER - 1,
  })
  const practiceLeft = (): MyTab => ({
    ...openTab('50000000'),
    gift: '50000000',
  })
  const shownPhase = (op: Op) =>
    op.view.kind === 'progress' ? deriveProgress(op.view.source).phase : null
  const retryAllowed = (op: Op) =>
    op.view.kind === 'progress' && op.view.retryAllowed

  /** Withdraws on this page, or finds a withdrawal sent before a reload. */
  const withdrawing = async (how: 'here' | 'after a reload', world: World) => {
    if (how === 'after a reload')
      writePendingOperation({
        flow: 'tab-withdraw',
        reader: READER,
        hash: 'bb'.repeat(32),
        maxTime: Math.floor(Date.now() / 1000) + 300,
        startedAt: Date.now(),
      })
    const services = makeServices(world, createSessionKeyStore(db))
    const out: { op?: Op } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    if (how === 'here')
      await act(async () => {
        await out.op!.start({ flow: 'tab-withdraw' })
      })
    await until(
      () =>
        out.op?.view.kind === 'progress' &&
        'poll' in out.op.view.source &&
        out.op.view.source.poll === (world.poll ?? 'SUCCESS')
    )
    return out as { op: Op }
  }

  for (const how of ['here', 'after a reload'] as const) {
    const sends = how === 'here' ? ['withdraw'] : []

    for (const [left, after] of [
      ['practice money left', practiceLeft],
      ['nothing left', () => ({ ...openTab('0'), status: 'CLOSED' as const })],
    ] as const)
      it(`a withdrawal sent ${how}, ${left}: done once the tab is no longer closing`, async () => {
        const world = newWorld(unlocked())
        const out = await withdrawing(how, world)
        // The network took it, and the read is still behind.
        expect(shownPhase(out.op)).toBe('checking')
        expect(out.op.applied).toBe(false)
        world.tab = after()
        emit(world)
        expect(shownPhase(out.op)).toBe('confirmed')
        expect(out.op.applied).toBe(true)
        expect(world.calls).toEqual(sends)
      })

    for (const [poll, phase] of [
      ['FAILED', 'failed'],
      ['TIMEOUT', 'expired'],
    ] as const)
      it(`a withdrawal sent ${how} that ${phase}: never done on a tab opened again by a deposit elsewhere`, async () => {
        const world = newWorld(unlocked())
        world.poll = poll
        const out = await withdrawing(how, world)
        expect(retryAllowed(out.op)).toBe(true)
        world.tab = practiceLeft()
        emit(world)
        expect(shownPhase(out.op)).toBe(phase)
        expect(out.op.applied).toBe(false)
        // Nothing to send again, and nothing sent by itself.
        expect(retryAllowed(out.op)).toBe(false)
        expect(world.calls).toEqual(sends)
      })
  }

  it('the closed page never says that money went to the wallet: the withdrawal can have sent nothing', async () => {
    const world = newWorld(unlocked())
    writePendingOperation({
      flow: 'tab-withdraw',
      reader: READER,
      hash: 'bb'.repeat(32),
      maxTime: Math.floor(Date.now() / 1000) + 300,
      startedAt: Date.now(),
    })
    render(
      makeServices(world, createSessionKeyStore(db)),
      createElement(TabHome)
    )
    await until(() => world.calls.length === 0 && !!container.textContent)
    // The last tips used all of it while the tab closed.
    world.tab = { ...openTab('0'), status: 'CLOSED' }
    emit(world)
    await until(() => !!container.textContent?.includes('Withdrawal complete'))
    const said = container.textContent!.replace(/\s+/g, ' ')
    expect(said).toContain('Your tab is closed')
    expect(said).toContain('Open a tab again to tip without a wallet prompt.')
    expect(said).toContain('Your wallet shows what was sent to it.')
    expect(said).not.toMatch(/went back|back in your wallet|your balance/i)
  })

  it('when the device key cannot be made: no key, nothing sent, the key state with Try again (#764)', async () => {
    const world = newWorld(openTab())
    // Every WebCrypto check fails: the bounded attempts end in
    // CRYPTO_UNAVAILABLE, with no fallback key.
    const failing = new Proxy(crypto.subtle, {
      get(target, prop) {
        if (prop === 'sign')
          return () =>
            Promise.reject(new DOMException('stand-in', 'OperationError'))
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const store = createSessionKeyStore({
      ...db,
      crypto: {
        subtle: failing,
        getRandomValues: crypto.getRandomValues.bind(crypto),
      } as unknown as Crypto,
      sleep: async () => {},
    })
    const services = makeServices(world, store)
    const out: { op?: Op } = {}
    render(services, createElement(OperationScreen, { services, world, out }))
    await until(() => out.op !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(out.op!.view).toMatchObject({
      kind: 'progress',
      failure: FAILURE_COPY.keyTimedOut,
    })
    expect(world.calls).toEqual([])
    const scope = { tabContractId: TAB, readerAddress: READER }
    expect(await store.list(scope)).toEqual([])
    // What the reader sees: the heading, the sentence and one action.
    const screen = container.querySelector('.pay-progress')
    expect(screen?.getAttribute('data-phase')).toBe('failed')
    expect(screen?.querySelector('h3')?.textContent).toBe(
      'Quick tips could not be set up on this device'
    )
    expect(screen?.textContent).toContain(
      'Nothing was sent and no payment was made. Try again. If it fails again, reload the page.'
    )
    expect(
      [...(screen?.querySelectorAll('button') ?? [])].map((b) => b.textContent)
    ).toEqual(['Try again'])
  })
})

describe('a browser that cannot hold a protected key (#764)', () => {
  it('a check that answers after the key step marked the page does not undo the mark', async () => {
    const world = newWorld(openTab())
    const store = createSessionKeyStore({
      ...db,
      crypto: {
        getRandomValues: crypto.getRandomValues.bind(crypto),
      } as unknown as Crypto,
    })
    const services = makeServices(world, store)
    // The page's check answers "yes", but only after the key step.
    let answer: (value: boolean) => void = () => {}
    services.protectedKeySupport = () =>
      new Promise<boolean>((resolve) => {
        answer = resolve
      })
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.view !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(out.device!.protection).toBe('unsupported')
    await act(async () => {
      answer(true)
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(out.device!.protection).toBe('unsupported')
    expect(out.device!.view).toEqual({ kind: 'unprotected' })
  })

  it('with no key here, the device view is unprotected', async () => {
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    services.protectedKeySupport = async () => false
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(
      () =>
        out.device?.view !== undefined && out.device.protection !== undefined
    )
    expect(out.device!.protection).toBe('unsupported')
    expect(out.device!.view).toEqual({ kind: 'unprotected' })
  })

  it('a check that gives no answer changes nothing: quick tips stay offered', async () => {
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    let checks = 0
    services.protectedKeySupport = async () => {
      checks += 1
      throw new Error('stand-in: the check did not finish')
    }
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.view !== undefined && checks > 0)
    expect(out.device!.protection).toBeUndefined()
    expect(out.device!.view).toEqual({ kind: 'none' })
  })

  it('PROTECTED_KEY_UNSUPPORTED from the key step stops the operation: no key, nothing sent, no Try again', async () => {
    const world = newWorld(openTab())
    // No `subtle`: generate's definite answer is "no protected key here".
    const store = createSessionKeyStore({
      ...db,
      crypto: {
        getRandomValues: crypto.getRandomValues.bind(crypto),
      } as unknown as Crypto,
    })
    const services = makeServices(world, store)
    // The page's own check said yes, as a check that cannot see storage may.
    services.protectedKeySupport = async () => true
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationScreen, { services, world, out }))
    await until(() => out.device?.protection === 'supported')
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(out.op!.view).toEqual({
      kind: 'refusal',
      flow: 'tab-new-key',
      refusal: { kind: 'key-unprotected' },
    })
    expect(world.calls).toEqual([])
    const scope = { tabContractId: TAB, readerAddress: READER }
    expect(await store.list(scope)).toEqual([])
    // The page now knows: the device view follows, and stays.
    await until(() => out.device?.view?.kind === 'unprotected')
    expect(out.device!.protection).toBe('unsupported')
    // What the reader sees: the explanation and no action.
    const text = container.textContent ?? ''
    expect(text).toContain('Quick tips are off in this browser')
    expect(text).toContain(
      'This browser can’t keep a quick-tip key safe, so quick tips are off here. You can still tip from your wallet.'
    )
    expect(
      [...container.querySelectorAll('button')].map((b) => b.textContent)
    ).toEqual([])
  })
})

/** OperationProbe that also renders the operation's screen. */
function OperationScreen(props: {
  services: TabServices
  world: World
  out: { op?: Op; device?: DeviceKey }
}) {
  const { services, out } = props
  const tab = services.useMyTab()
  const device = useDeviceKey(services, tab, null, READER)
  out.device = device
  const op = useTabOperation({
    surface: 'reader',
    services,
    address: READER,
    gate: { kind: 'ready' },
    tab,
    device,
  })
  out.op = op
  return op.view.kind === 'idle'
    ? null
    : createElement(TabOperationProgress, {
        view: op.view,
        onRetry: op.retry,
        onDone: () => {},
      })
}

const SCOPE = { tabContractId: TAB, readerAddress: READER }
/**
 * Only for a step that must not end by itself. A loaded machine can take
 * longer than this to make a key, so every other step has the page's limit.
 */
const LIMIT_MS = 150
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * The real key store, with the first `generate` (or `getByPublicKey`)
 * replaced: `hang` never settles, `reject` fails at once, `late` stores a
 * real key after `lateMs`. `forgetDelayMs` holds every deletion back, so a
 * late key stays listed for a while after it arrives. `list` slows the
 * reads of the keys once a key was generated: the first one never settles
 * (`hang-once`), or each one waits that many ms. `hangNextList()` makes the
 * next read of the keys never settle.
 */
function slowStore(
  real: SessionKeyStore,
  plan: {
    generate?: 'hang' | 'reject' | { lateMs: number }
    read?: 'hang'
    forgetDelayMs?: number
    list?: 'hang-once' | number
  }
) {
  const late: { key?: SessionKey; removed: boolean } = { removed: false }
  const removed: string[] = []
  let generateCalls = 0
  let readCalls = 0
  let generated = false
  let listHung = false
  let hangNext = false
  const store: SessionKeyStore = {
    ...real,
    generate: (scope) => {
      generateCalls += 1
      if (generateCalls > 1 || !plan.generate) {
        const key = real.generate(scope)
        key.then(
          () => (generated = true),
          () => {}
        )
        return key
      }
      if (plan.generate === 'hang') return new Promise(() => {})
      if (plan.generate === 'reject')
        return Promise.reject(new Error('The key could not be stored.'))
      return wait(plan.generate.lateMs)
        .then(() => real.generate(scope))
        .then((key) => (late.key = key))
    },
    list: (scope) => {
      if (hangNext) {
        hangNext = false
        return new Promise(() => {})
      }
      if (generated && plan.list === 'hang-once' && !listHung) {
        listHung = true
        return new Promise(() => {})
      }
      if (generated && typeof plan.list === 'number')
        return wait(plan.list).then(() => real.list(scope))
      return real.list(scope)
    },
    getByPublicKey: (scope, publicKey) => {
      readCalls += 1
      if (readCalls === 1 && plan.read === 'hang') return new Promise(() => {})
      return real.getByPublicKey(scope, publicKey)
    },
    forget: async (scope, publicKey) => {
      await wait(plan.forgetDelayMs ?? 0)
      await real.forget(scope, publicKey)
      removed.push(publicKey)
      if (publicKey === late.key?.info.publicKey) late.removed = true
    },
  }
  return {
    store,
    late,
    removed,
    calls: () => ({ generateCalls, readCalls }),
    hangNextList: () => {
      hangNext = true
    },
  }
}

function failureOf(op: Op) {
  const view = op.view
  return view.kind === 'progress' && 'tabOperation' in view.source
    ? { poll: view.source.poll, failure: view.failure }
    : null
}

const keysIn = async (store: SessionKeyStore) =>
  (await store.list(SCOPE)).map((k) => k.info.publicKey)

describe('the device key step has a time limit (#700)', () => {
  it('a key step that never settles stops at the limit; nothing is prepared, and a retry opens with one key', async () => {
    const world = newWorld(null)
    const real = createSessionKeyStore(db)
    const slow = slowStore(real, { generate: 'hang' })
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = LIMIT_MS
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.localKeys !== undefined)
    const started = Date.now()
    await act(async () => {
      await out.op!.start({ flow: 'tab-open', amount: '100000000' })
    })
    expect(Date.now() - started).toBeGreaterThanOrEqual(LIMIT_MS - 5)
    expect(failureOf(out.op!)).toEqual({
      poll: 'FAILED',
      failure: FAILURE_COPY.keyTimedOut,
    })
    expect(out.op!.active).toBe(false)
    expect(world.prepared).toEqual([])
    expect(world.calls).toEqual([])
    expect(await keysIn(real)).toEqual([])

    services.keyStepLimitMs = undefined
    act(() => out.op!.retry())
    await until(() => world.calls.length === 1)
    expect(slow.calls().generateCalls).toBe(2)
    expect(world.calls).toEqual(['open_session'])
    expect(world.prepared).toHaveLength(1)
    expect(await keysIn(real)).toEqual(world.prepared)
  })

  for (const when of ['before', 'after'] as const) {
    it(`a key that arrives after the limit is removed and never used, when it arrives ${when} the retry`, async () => {
      const world = newWorld(openTab())
      const real = createSessionKeyStore(db)
      const slow = slowStore(real, {
        generate: { lateMs: LIMIT_MS * 2 },
        // Keeps the late key listed after it arrives, so a retry can see it.
        forgetDelayMs: when === 'before' ? 300 : 0,
      })
      const services = makeServices(world, slow.store)
      services.keyStepLimitMs = LIMIT_MS
      const out: { op?: Op; device?: DeviceKey } = {}
      render(services, createElement(OperationProbe, { services, world, out }))
      await until(() => out.device?.localKeys !== undefined)
      await act(async () => {
        await out.op!.start({ flow: 'tab-new-key' })
      })
      expect(failureOf(out.op!)?.failure).toEqual(FAILURE_COPY.keyTimedOut)
      expect(slow.late.key).toBeUndefined()

      if (when === 'before') {
        // The late key arrives, and this page lists it before its deletion.
        await until(() => slow.late.key !== undefined)
        act(() => void window.dispatchEvent(new Event('focus')))
        const lateKey = slow.late.key!.info.publicKey
        await until(
          () =>
            out.device?.localKeys?.some((k) => k.publicKey === lateKey) === true
        )
        expect(slow.late.removed).toBe(false)
      }
      services.keyStepLimitMs = undefined
      act(() => out.op!.retry())
      await until(() => world.calls.length === 1)
      await until(() => slow.late.removed, 3_000)

      const lateKey = slow.late.key!.info.publicKey
      expect(world.calls).toEqual(['register_key'])
      expect(world.prepared).toHaveLength(1)
      expect(world.prepared).not.toContain(lateKey)
      expect(await keysIn(real)).toEqual(world.prepared)
    })
  }

  it('a read of the pending key that never settles stops at the limit and keeps that key', async () => {
    const world = newWorld(openTab())
    world.send = 'rejected'
    const real = createSessionKeyStore(db)
    const slow = slowStore(real, { read: 'hang' })
    const services = makeServices(world, slow.store)
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.localKeys !== undefined)
    // A declined wallet step leaves a pending key.
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(out.op!.view).toMatchObject({ source: { declined: true } })
    const pending = await keysIn(real)
    expect(pending).toHaveLength(1)
    await until(() => out.device?.localKeys?.length === 1)

    // Its read hangs: the limit stops the attempt, and the key stays.
    world.send = 'sent'
    services.keyStepLimitMs = LIMIT_MS
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(slow.calls()).toEqual({ generateCalls: 1, readCalls: 1 })
    expect(failureOf(out.op!)?.failure).toEqual(FAILURE_COPY.keyTimedOut)
    await wait(LIMIT_MS)
    expect(await keysIn(real)).toEqual(pending)

    // The retry reads it again and reuses it.
    services.keyStepLimitMs = undefined
    act(() => out.op!.retry())
    await until(() => world.calls.length === 2)
    expect(slow.calls()).toEqual({ generateCalls: 1, readCalls: 2 })
    expect(world.prepared).toEqual([...pending, ...pending])
    expect(await keysIn(real)).toEqual(pending)
  })
  it('a re-read of the keys that never settles stops at the limit, and the key that step made is deleted', async () => {
    const world = newWorld(openTab())
    const real = createSessionKeyStore(db)
    const slow = slowStore(real, { list: 'hang-once' })
    const services = makeServices(world, slow.store)
    // The key itself is made within it.
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.localKeys !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(failureOf(out.op!)?.failure).toEqual(FAILURE_COPY.keyTimedOut)
    expect(world.prepared).toEqual([])
    await until(() => slow.removed.length === 1)
    expect(await keysIn(real)).toEqual([])

    services.keyStepLimitMs = undefined
    act(() => out.op!.retry())
    await until(() => world.calls.length === 1)
    expect(world.prepared).toHaveLength(1)
    expect(world.prepared).not.toContain(slow.removed[0])
    expect(await keysIn(real)).toEqual(world.prepared)
  })

  it('a re-read of the keys that never settles after a reused key stops at the limit, keeps that key, and the retry reuses it', async () => {
    const real = createSessionKeyStore(db)
    // A pending key from an earlier attempt: its public key may have been sent.
    const pending = (await real.generate(SCOPE)).info.publicKey
    const world = newWorld(openTab())
    const slow = slowStore(real, {})
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = LIMIT_MS
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.localKeys?.length === 1)
    slow.hangNextList()
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(failureOf(out.op!)).toEqual({
      poll: 'FAILED',
      failure: FAILURE_COPY.keyTimedOut,
    })
    expect(world.prepared).toEqual([])
    await wait(LIMIT_MS)
    expect(slow.removed).toEqual([])
    expect(await keysIn(real)).toEqual([pending])

    services.keyStepLimitMs = undefined
    act(() => out.op!.retry())
    await until(() => world.calls.length === 1)
    expect(world.prepared).toEqual([pending])
    expect(slow.calls()).toEqual({ generateCalls: 0, readCalls: 2 })
    expect(await keysIn(real)).toEqual([pending])
  })

  it('a key step that fails before the limit keeps the general copy', async () => {
    const world = newWorld(openTab())
    const real = createSessionKeyStore(db)
    const slow = slowStore(real, { generate: 'reject' })
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.localKeys !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(failureOf(out.op!)).toEqual({
      poll: 'FAILED',
      failure: FAILURE_COPY.notSent,
    })
    expect(slow.calls().generateCalls).toBe(1)
    expect(world.prepared).toEqual([])
    expect(world.calls).toEqual([])
    expect(await keysIn(real)).toEqual([])
  })

  it('with no limit from the services, the key step stops at 10 s and not before', async () => {
    vi.useFakeTimers()
    try {
      const store: SessionKeyStore = {
        ...createSessionKeyStore(db),
        generate: () => new Promise<SessionKey>(() => {}),
      }
      let outcome: unknown = 'pending'
      void deviceKeyWithinLimit({
        store,
        scope: SCOPE,
        localKeys: [],
        refresh: async () => {},
      }).then(
        () => (outcome = 'key'),
        (error: unknown) => (outcome = error)
      )
      await vi.advanceTimersByTimeAsync(9_999)
      expect(outcome).toBe('pending')
      await vi.advanceTimersByTimeAsync(1)
      expect(outcome).toBeInstanceOf(KeyStepTimeout)
    } finally {
      vi.useRealTimers()
    }
  })

  it('an attempt that ends early has listed its key first, so a retry reuses it and makes no second key', async () => {
    const world = newWorld(openTab())
    world.send = 'rejected'
    const real = createSessionKeyStore(db)
    // Each read of the keys takes 200 ms once a key exists.
    const slow = slowStore(real, { list: 200 })
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.localKeys !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    world.send = 'sent'
    // At once, before any later read of the keys could finish.
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(world.calls).toEqual(['register_key', 'register_key'])
    expect(world.prepared).toHaveLength(2)
    expect(new Set(world.prepared).size).toBe(1)
    expect(slow.calls().generateCalls).toBe(1)
    expect(await keysIn(real)).toEqual([world.prepared[0]])
  })

  it('a key that an abandoned attempt left (the page closed before its deletion) is reused once, and only one key reaches prepare', async () => {
    const real = createSessionKeyStore(db)
    // An earlier page stored it after the limit and closed before deleting it.
    const left = (await real.generate(SCOPE)).info.publicKey
    const world = newWorld(openTab())
    const slow = slowStore(real, {})
    const services = makeServices(world, slow.store)
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await until(() => out.device?.localKeys?.length === 1)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(world.calls).toEqual(['register_key'])
    expect(world.prepared).toEqual([left])
    expect(slow.calls()).toEqual({ generateCalls: 0, readCalls: 1 })
    expect(await keysIn(real)).toEqual([left])
  })
})

type Tip = ReturnType<typeof useTabTip>

function TipProbe(props: { out: { tip?: Tip }; recipientCount?: number }) {
  props.out.tip = useTabTip({
    articleId: 'a1',
    recipientCount: props.recipientCount ?? 1,
  })
  return null
}

describe('useTabTip', () => {
  it.each([
    'accepted',
    'closed',
    'unknown',
    'account change',
    'timeout',
    'refreshed',
    'refreshed and closed',
    'replacement limit',
    'replacement cycle',
    'replacement timeout',
    'network failure',
  ] as const)('follows the original request only, even on %s', async (end) => {
    const store = createSessionKeyStore({ ...db, forceFallback: true })
    const scope = { tabContractId: TAB, readerAddress: READER }
    const key = await store.generate(scope)
    await store.bindKeyIds(scope, [{ keyId: 0, publicKey: key.info.publicKey }])
    const world = newWorld(
      openTab('200000000', [
        {
          keyId: 0,
          publicKey: key.info.publicKey,
          validUntilLedger: LEDGER + 7 * 17_280,
          spendLimit: '500000000',
          spentOnChain: '0',
          acceptedTotal: '0',
          revoked: false,
          extractable: true,
        },
      ])
    )
    const services = makeServices(world, store)

    const prepare = vi.fn<TabServices['prepareTip']>(async () => {
      throw Object.assign(new Error(), {
        data: { code: 'TAB_TIP_PENDING', earlierRequestId: 'original' },
      })
    })
    services.prepareTip = prepare
    const submit = vi.fn(services.submitTip)
    services.submitTip = submit
    type Answer = Awaited<ReturnType<TabServices['checkEarlierTip']>>
    let finish!: (value: Answer) => void
    let fail!: () => void
    const check = vi.fn<TabServices['checkEarlierTip']>(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve
          fail = () => reject(new Error('offline'))
        })
    )
    services.checkEarlierTip = check
    const out: { tip?: Tip } = {}
    render(services, createElement(TipProbe, { out }))
    await until(() => out.tip?.availability.kind === 'ready')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => {
        await out.tip!.send(25)
      })
      expect(out.tip!.earlier).toBe('checking')
      expect(prepare.mock.calls[0]?.[0].expectedReader).toEqual({
        userId: 'reader-1',
        readerAddress: READER,
      })
      expect(check).toHaveBeenCalledWith('original')
      if (end === 'account change') {
        world.address = READER_B
        emit(world)
        await act(async () => finish('accepted'))
        expect(out.tip!.earlier).toBeNull()
      } else if (end === 'network failure') {
        await act(async () => fail())
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000)
        })
        expect(out.tip!.earlier).toBe('unknown')
        expect(check).toHaveBeenCalledTimes(1)
      } else if (end === 'replacement cycle') {
        await act(async () => finish({ replacedByRequestId: 'fresh' }))
        await act(async () => finish({ replacedByRequestId: 'original' }))
        expect(check).toHaveBeenCalledTimes(2)
        expect(out.tip!.earlier).toBe('unknown')
      } else if (end === 'replacement limit') {
        for (let i = 1; i <= 4; i++) {
          await act(async () => finish({ replacedByRequestId: 'new-' + i }))
          expect(check).toHaveBeenLastCalledWith('new-' + i)
          expect(out.tip!.earlier).toBe('checking')
        }
        await act(async () => finish({ replacedByRequestId: 'new-5' }))
        expect(check).toHaveBeenCalledTimes(5)
        expect(out.tip!.earlier).toBe('unknown')
      } else if (end === 'replacement timeout') {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(360_000)
        })
        await act(async () => finish({ replacedByRequestId: 'fresh' }))
        expect(check).toHaveBeenLastCalledWith('fresh')
        expect(out.tip!.earlier).toBe('checking')
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000)
        })
        await act(async () => finish('accepted'))
        expect(out.tip!.earlier).toBe('unknown')
      } else if (end === 'refreshed' || end === 'refreshed and closed') {
        await act(async () => finish({ replacedByRequestId: 'fresh' }))
        expect(check).toHaveBeenLastCalledWith('fresh')
        expect(out.tip!.earlier).toBe('checking')
        await act(async () => finish('open'))
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500)
        })
        expect(check.mock.calls).toEqual([['original'], ['fresh'], ['fresh']])
        const result = end === 'refreshed' ? 'accepted' : 'closed'
        await act(async () => finish(result))
        expect(out.tip!.earlier).toBe(result)
      } else if (end === 'timeout') {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(362_000)
        })
        await act(async () => finish('closed'))
        expect(out.tip!.earlier).toBe('unknown')
      } else {
        await act(async () => finish(end))
        expect(out.tip!.earlier).toBe(end)
      }
      expect(submit).not.toHaveBeenCalled()
      expect(out.tip!.receiptStatus).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('tips with the device key and no wallet, then follows the receipt to settled', async () => {
    const store = createSessionKeyStore({ ...db, forceFallback: true })
    const scope = { tabContractId: TAB, readerAddress: READER }
    const key = await store.generate(scope)
    await store.bindKeyIds(scope, [{ keyId: 0, publicKey: key.info.publicKey }])
    const server = new FakeTabServer(new Map([[0, key.info.publicKey]]))
    const world = newWorld(
      openTab('200000000', [
        {
          keyId: 0,
          publicKey: key.info.publicKey,
          validUntilLedger: LEDGER + 7 * 17_280,
          spendLimit: '500000000',
          spentOnChain: '0',
          acceptedTotal: '0',
          revoked: false,
          extractable: true,
        },
      ])
    )
    const services = makeServices(world, store)
    services.prepareTip = async (args) =>
      server.prepare({
        keyId: args.keyId,
        writer: WRITER_G,
        amount: BigInt(args.amountCents) * BigInt(100_000),
      })
    services.submitTip = async (args) => server.submit(args)
    const out: { tip?: Tip } = {}
    render(services, createElement(TipProbe, { out }))
    await until(() => out.tip?.availability.kind === 'ready')
    let outcome
    await act(async () => {
      outcome = await out.tip!.send(25)
    })
    expect(outcome).toMatchObject({ kind: 'accepted', amount: '2500000' })
    expect(out.tip!.receiptStatus).toBe('ACCEPTED')
    expect(out.tip!.progress).toEqual({ tabTip: { status: 'ACCEPTED' } })
    const receiptId = (outcome as unknown as { receiptId: string }).receiptId
    world.tips = {
      ...world.tips,
      tips: [
        {
          receiptId,
          status: 'SETTLED',
          amount: '2500000',
          writer: WRITER_G,
          keyId: 0,
          seq: 1,
          articleTitle: 'A',
          articleSlug: 'a',
          authorName: 'Ada',
          authorUsername: 'ada',
          highlight: false,
          acceptedAt: Date.now(),
          settledTxHash: 'cc'.repeat(32),
        },
      ],
    }
    emit(world)
    expect(out.tip!.receiptStatus).toBe('SETTLED')
    expect(out.tip!.settledTxHash).toBe('cc'.repeat(32))
  })

  it('offers no tab tip for an article with co-author splits', async () => {
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    const out: { tip?: Tip } = {}
    render(services, createElement(TipProbe, { out, recipientCount: 2 }))
    expect(out.tip!.availability).toEqual({ kind: 'splits' })
    let outcome
    await act(async () => {
      outcome = await out.tip!.send(25)
    })
    expect(outcome).toBeNull()
  })
})

const READER_B = 'G'.padEnd(56, 'B')

const never = new Promise<never>(() => {})

function ReaderProbe(props: {
  services: TabServices
  address: string | null
  out: { op?: Op; device?: DeviceKey }
  /** Render, then suspend: a render React throws away. */
  suspend?: boolean
}) {
  const { services, address, out, suspend } = props
  const tab = services.useMyTab()
  const device = useDeviceKey(services, tab, null, address)
  const op = useTabOperation({
    surface: 'reader',
    services,
    address,
    gate: { kind: 'ready' },
    tab,
    device,
  })
  if (suspend) throw never
  out.device = device
  out.op = op
  return null
}

describe('another reader signs in on the same page', () => {
  it('sees nothing of the earlier reader’s operation, and cannot try it again', async () => {
    const world = newWorld(openTab())
    world.send = 'rejected'
    const services = makeServices(world, createSessionKeyStore(db))
    const out: { op?: Op; device?: DeviceKey } = {}
    const show = (address: string) =>
      render(services, createElement(ReaderProbe, { services, address, out }))
    show(READER)
    await until(() => out.device?.localKeys !== undefined)
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(out.op!.view.kind).toBe('progress')
    show(READER_B)
    expect(out.op!.view.kind).toBe('idle')
    world.send = 'sent'
    await act(async () => {
      out.op!.retry()
    })
    expect(world.calls).toEqual(['register_key'])
    expect(out.op!.view.kind).toBe('idle')
  })

  it('an operation still running when the reader changes writes nothing after', async () => {
    const world = newWorld(openTab())
    const real = createSessionKeyStore(db)
    // The key arrives 200 ms after it is asked for.
    const slow = slowStore(real, { generate: { lateMs: 200 } })
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    const show = (address: string) =>
      render(services, createElement(ReaderProbe, { services, address, out }))
    show(READER)
    await until(() => out.device?.localKeys !== undefined)
    let running!: Promise<void>
    act(() => {
      running = out.op!.start({ flow: 'tab-new-key' })
    })
    show(READER_B)
    await act(async () => {
      await running
    })
    expect(out.op!.view.kind).toBe('idle')
  })

  it('sees no tip status of the earlier reader', async () => {
    const store = createSessionKeyStore({ ...db, forceFallback: true })
    const scope = { tabContractId: TAB, readerAddress: READER }
    const key = await store.generate(scope)
    await store.bindKeyIds(scope, [{ keyId: 0, publicKey: key.info.publicKey }])
    const server = new FakeTabServer(new Map([[0, key.info.publicKey]]))
    const world = newWorld(
      openTab('200000000', [
        {
          keyId: 0,
          publicKey: key.info.publicKey,
          validUntilLedger: LEDGER + 7 * 17_280,
          spendLimit: '500000000',
          spentOnChain: '0',
          acceptedTotal: '0',
          revoked: false,
          extractable: true,
        },
      ])
    )
    const services = makeServices(world, store)
    services.prepareTip = async (args) =>
      server.prepare({
        keyId: args.keyId,
        writer: WRITER_G,
        amount: BigInt(args.amountCents) * BigInt(100_000),
      })
    // The first tip is accepted at once; the second waits for the test.
    let answer!: () => void
    let tips = 0
    services.submitTip = async (args) => {
      tips += 1
      if (tips === 2) await new Promise<void>((done) => (answer = done))
      return server.submit(args)
    }
    const out: { tip?: Tip } = {}
    render(services, createElement(TipProbe, { out }))
    await until(() => out.tip?.availability.kind === 'ready')
    await act(async () => {
      await out.tip!.send(25)
    })
    expect(out.tip!.receiptStatus).toBe('ACCEPTED')
    world.address = READER_B
    emit(world)
    expect(out.tip!.receiptStatus).toBeNull()
    expect(out.tip!.progress).toBeNull()
    // A tip of the first reader still running when the reader changes.
    world.address = READER
    emit(world)
    await until(() => out.tip?.availability.kind === 'ready')
    let sending!: Promise<unknown>
    act(() => {
      sending = out.tip!.send(25)
    })
    await until(() => tips === 2)
    world.address = READER_B
    emit(world)
    answer()
    await act(async () => {
      await sending
    })
    expect(out.tip!.receiptStatus).toBeNull()
    expect(out.tip!.progress).toBeNull()
  })
})

describe('a key step that starts before this page has read its keys', () => {
  it('reuses the pending key, and makes no second one', async () => {
    const real = createSessionKeyStore(db)
    const left = (await real.generate(SCOPE)).info.publicKey
    const world = newWorld(openTab())
    const slow = slowStore(real, {})
    // This page's own first read never lands.
    slow.hangNextList()
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    // The page's read has started, and hangs.
    await act(async () => {
      await wait(50)
    })
    expect(out.device!.localKeys).toBeUndefined()
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(world.prepared).toEqual([left])
    expect(slow.calls().generateCalls).toBe(0)
  })
})

describe('a reader change, and the run that holds the screen', () => {
  const declined = (op: Op) =>
    op.view.kind === 'progress' &&
    'tabOperation' in op.view.source &&
    op.view.source.declined

  it('an earlier reader’s run still waiting never keeps the next reader waiting', async () => {
    const world = newWorld(openTab())
    const real = createSessionKeyStore(db)
    // The earlier reader's key arrives late: its run waits meanwhile.
    const slow = slowStore(real, { generate: { lateMs: 300 } })
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    const show = (address: string) =>
      render(services, createElement(ReaderProbe, { services, address, out }))
    show(READER)
    await until(() => out.device?.localKeys !== undefined)
    let earlier!: Promise<void>
    act(() => {
      earlier = out.op!.start({ flow: 'tab-new-key' })
    })
    show(READER_B)
    await act(async () => {
      await out.op!.start({ flow: 'tab-top-up', amount: '10000000' })
    })
    // The next reader's own request ran (the stand-in prepares every
    // request for the first reader, so it stops at the address check).
    const view = out.op!.view
    expect(view.kind === 'progress' && view.flow).toBe('tab-top-up')
    await act(async () => {
      await earlier
    })
  })

  it('a render React throws away changes nothing for the current reader’s run', async () => {
    const world = newWorld(openTab())
    world.send = 'rejected'
    const real = createSessionKeyStore(db)
    const slow = slowStore(real, { generate: { lateMs: 200 } })
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    const show = (address: string, suspend = false) =>
      createElement(
        TabServicesContext.Provider,
        { value: services },
        createElement(
          Suspense,
          { fallback: null },
          createElement(ReaderProbe, { services, address, out, suspend })
        )
      )
    act(() => root.render(show(READER)))
    await until(() => out.device?.localKeys !== undefined)
    let running!: Promise<void>
    act(() => {
      running = out.op!.start({ flow: 'tab-new-key' })
    })
    // Another reader's render, in a transition that suspends: thrown away.
    act(() => {
      startTransition(() => root.render(show(READER_B, true)))
    })
    await act(async () => {
      await running
    })
    expect(declined(out.op!)).toBe(true)
  })

  it('no reader for a moment, then the same reader: the run’s status stays', async () => {
    const world = newWorld(openTab())
    world.send = 'rejected'
    const real = createSessionKeyStore(db)
    const slow = slowStore(real, { generate: { lateMs: 200 } })
    const services = makeServices(world, slow.store)
    services.keyStepLimitMs = 2_000
    const out: { op?: Op; device?: DeviceKey } = {}
    const show = (address: string | null) =>
      render(services, createElement(ReaderProbe, { services, address, out }))
    show(READER)
    await until(() => out.device?.localKeys !== undefined)
    let running!: Promise<void>
    act(() => {
      running = out.op!.start({ flow: 'tab-new-key' })
    })
    show(null)
    expect(out.op!.view.kind).toBe('idle')
    show(READER)
    await act(async () => {
      await running
    })
    expect(declined(out.op!)).toBe(true)
  })
})

describe('the key step has one time limit, its first read included', () => {
  it('a slow read of the keys and a slow key together stop at the limit', async () => {
    const real = createSessionKeyStore(db)
    let lists = 0
    const store: SessionKeyStore = {
      ...real,
      list: (scope) => {
        lists += 1
        // The page's own read never lands; the step's own read is slow.
        if (lists === 1) return new Promise(() => {})
        if (lists === 2) return wait(200).then(() => real.list(scope))
        return real.list(scope)
      },
      generate: (scope, options) =>
        wait(200).then(() => real.generate(scope, options)),
    }
    const world = newWorld(openTab())
    const services = makeServices(world, store)
    services.keyStepLimitMs = 300
    const out: { op?: Op; device?: DeviceKey } = {}
    render(services, createElement(OperationProbe, { services, world, out }))
    await act(async () => {
      await wait(50)
    })
    expect(out.device!.localKeys).toBeUndefined()
    await act(async () => {
      await out.op!.start({ flow: 'tab-new-key' })
    })
    expect(world.prepared).toEqual([])
    const view = out.op!.view
    expect(view.kind === 'progress' && view.failure).toEqual(
      FAILURE_COPY.keyTimedOut
    )
    // The late key arrives after the stop, and goes.
    await act(async () => {
      await wait(300)
    })
  })
})

describe('the tab screen while this browser’s keys are read', () => {
  it('names no device for a key on the tab until they are known', async () => {
    const real = createSessionKeyStore(db)
    const slow = slowStore(real, {})
    // The page's read of this browser's keys never lands.
    slow.hangNextList()
    const world = newWorld(
      openTab('200000000', [
        {
          keyId: 4,
          publicKey: 'aa'.repeat(32),
          validUntilLedger: LEDGER + 7 * 17_280,
          spendLimit: '500000000',
          spentOnChain: '0',
          acceptedTotal: '0',
          revoked: false,
        },
      ] as MyTab['keys'])
    )
    const services = makeServices(world, slow.store)
    render(services, createElement(TabHome))
    await act(async () => {
      await wait(50)
    })
    expect(container.textContent).toContain(TAB_KEYS.heading)
    expect(container.textContent).not.toContain(TAB_KEYS.otherDevice)
    expect(container.textContent).not.toContain(TAB_KEYS.thisDevice)
  })
})

describe('a reader who comes back while their own run still waits', () => {
  it('a second press does not tip again until the first tip ends', async () => {
    const store = createSessionKeyStore({ ...db, forceFallback: true })
    const scope = { tabContractId: TAB, readerAddress: READER }
    const key = await store.generate(scope)
    await store.bindKeyIds(scope, [{ keyId: 0, publicKey: key.info.publicKey }])
    const server = new FakeTabServer(new Map([[0, key.info.publicKey]]))
    const world = newWorld(
      openTab('200000000', [
        {
          keyId: 0,
          publicKey: key.info.publicKey,
          validUntilLedger: LEDGER + 7 * 17_280,
          spendLimit: '500000000',
          spentOnChain: '0',
          acceptedTotal: '0',
          revoked: false,
          extractable: true,
        },
      ])
    )
    const services = makeServices(world, store)
    services.prepareTip = async (args) =>
      server.prepare({
        keyId: args.keyId,
        writer: WRITER_G,
        amount: BigInt(args.amountCents) * BigInt(100_000),
      })
    // The first tip waits for the test; any later one goes at once.
    let answer!: () => void
    let tips = 0
    services.submitTip = async (args) => {
      tips += 1
      if (tips === 1) await new Promise<void>((done) => (answer = done))
      return server.submit(args)
    }
    const out: { tip?: Tip } = {}
    render(services, createElement(TipProbe, { out }))
    await until(() => out.tip?.availability.kind === 'ready')
    let first!: Promise<unknown>
    act(() => {
      first = out.tip!.send(25)
    })
    await until(() => tips === 1)
    // Another reader, then the same reader again.
    world.address = READER_B
    emit(world)
    world.address = READER
    emit(world)
    await until(() => out.tip?.availability.kind === 'ready')
    let second: unknown
    await act(async () => {
      second = await out.tip!.send(25)
    })
    expect(second).toBeNull()
    expect(tips).toBe(1)
    answer()
    await act(async () => {
      await first
    })
    // Once the first tip ended, a press tips.
    await act(async () => {
      await out.tip!.send(25)
    })
    expect(tips).toBe(2)
  })

  it('one reader’s start or Done never stops another reader’s poll', async () => {
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    const signals: AbortSignal[] = []
    let answer!: (poll: 'SUCCESS') => void
    services.poll = (_hash, _maxTime, signal) => {
      signals.push(signal!)
      return new Promise((done) => (answer = done))
    }
    const out: { op?: Op; device?: DeviceKey } = {}
    const show = (address: string) =>
      render(services, createElement(ReaderProbe, { services, address, out }))
    show(READER)
    await until(() => out.device?.localKeys !== undefined)
    let earlier!: Promise<void>
    act(() => {
      earlier = out.op!.start({ flow: 'tab-top-up', amount: '10000000' })
    })
    await until(() => signals.length === 1)
    show(READER_B)
    await act(async () => {
      await out.op!.start({ flow: 'tab-top-up', amount: '10000000' })
    })
    act(() => out.op!.reset())
    expect(signals[0]!.aborted).toBe(false)
    answer('SUCCESS')
    await act(async () => {
      await earlier
    })
  })
})

describe('one tip in flight per reader', () => {
  async function twoReaders() {
    const store = createSessionKeyStore({ ...db, forceFallback: true })
    const scopeA = { tabContractId: TAB, readerAddress: READER }
    const scopeB = { tabContractId: TAB, readerAddress: READER_B }
    const keyA = await store.generate(scopeA)
    await store.bindKeyIds(scopeA, [
      { keyId: 0, publicKey: keyA.info.publicKey },
    ])
    const keyB = await store.generate(scopeB)
    await store.bindKeyIds(scopeB, [
      { keyId: 1, publicKey: keyB.info.publicKey },
    ])
    const server = new FakeTabServer(new Map([[0, keyA.info.publicKey]]))
    const key = (keyId: number, publicKey: string) => ({
      keyId,
      publicKey,
      validUntilLedger: LEDGER + 7 * 17_280,
      spendLimit: '500000000',
      spentOnChain: '0',
      acceptedTotal: '0',
      revoked: false,
      extractable: true,
    })
    const world = newWorld(
      openTab('200000000', [
        key(0, keyA.info.publicKey),
        key(1, keyB.info.publicKey),
      ])
    )
    const services = makeServices(world, store)
    services.prepareTip = async (args) =>
      server.prepare({
        keyId: args.keyId,
        writer: WRITER_G,
        amount: BigInt(args.amountCents) * BigInt(100_000),
      })
    // The reader's first tip waits for the test; any other goes at once.
    /** Who was signed in at each submit. */
    const submits: string[] = []
    let answer!: () => void
    services.submitTip = async (args) => {
      submits.push(world.address ?? READER)
      if (submits.length === 1)
        await new Promise<void>((done) => (answer = done))
      return server.submit(args)
    }
    return { world, services, submits, release: () => answer() }
  }

  it('another reader tipping in between does not free the first reader’s hold', async () => {
    const { world, services, submits, release } = await twoReaders()
    const out: { tip?: Tip } = {}
    render(services, createElement(TipProbe, { out }))
    await until(() => out.tip?.availability.kind === 'ready')
    let first!: Promise<unknown>
    act(() => {
      first = out.tip!.send(25)
    })
    await until(() => submits.length === 1)
    // B signs in and tips.
    world.address = READER_B
    emit(world)
    await until(() => out.tip?.availability.kind === 'ready')
    await act(async () => {
      await out.tip!.send(25).catch(() => null)
    })
    const byB = submits.length
    // A again, while A's first tip is still in flight: a press sends nothing.
    world.address = READER
    emit(world)
    await until(() => out.tip?.availability.kind === 'ready')
    let again: unknown
    await act(async () => {
      again = await out.tip!.send(25)
    })
    expect(again).toBeNull()
    expect(submits.filter((a) => a === READER)).toHaveLength(1)
    expect(submits).toHaveLength(byB)
    release()
    await act(async () => {
      await first
    })
  })
})

describe('the same reader back after no reader for a moment', () => {
  it('the live run keeps its own poll: no second poll, nothing aborted', async () => {
    const world = newWorld(openTab())
    const services = makeServices(world, createSessionKeyStore(db))
    const signals: AbortSignal[] = []
    let answer!: (poll: 'SUCCESS') => void
    services.poll = (_hash, _maxTime, signal) => {
      signals.push(signal!)
      return new Promise((done) => (answer = done))
    }
    const out: { op?: Op; device?: DeviceKey } = {}
    const show = (address: string | null) =>
      render(services, createElement(ReaderProbe, { services, address, out }))
    show(READER)
    await until(() => out.device?.localKeys !== undefined)
    let running!: Promise<void>
    act(() => {
      running = out.op!.start({ flow: 'tab-top-up', amount: '10000000' })
    })
    await until(() => signals.length === 1)
    show(null)
    show(READER)
    await act(async () => {
      await wait(20)
    })
    expect(signals[0]!.aborted).toBe(false)
    expect(signals).toHaveLength(1)
    answer('SUCCESS')
    await act(async () => {
      await running
    })
  })
})
