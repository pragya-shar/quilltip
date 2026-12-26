import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { getFunctionName } from 'convex/server'
import type { ConvexReactClient } from 'convex/react'
import { describe, expect, it, vi } from 'vitest'

// The wallet kit reaches the browser's wallets; the tests stand in for it.
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))

import {
  SimulationRefused,
  WITHDRAWAL_CHECK_WAIT_MS,
  NO_WITHDRAW_PENDING,
  WITHDRAW_PENDING,
  asStep,
  createLiveServices,
  readDevice,
  readerKeysLock,
  type LiveDeps,
} from '@/lib/addMoney/live/services'
import { TabError } from '@/lib/stellar/v2/bindings/tab'
import { WALLETCONNECT_METHODS } from '@/lib/stellar/v2/walletconnect-module'
import { WalletError } from '@/lib/stellar/v2/wallet-errors'
import { ReaderChanged } from '@/lib/addMoney/requestReader'
import {
  StepError,
  type Operation,
  type PreparedRequest,
} from '@/lib/addMoney/services'
import { failureView } from '@/lib/addMoney/failures'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import {
  CONFIRM_GRACE_MS,
  noteSentKey,
  sentKeyRequests,
} from '@/lib/addMoney/keyRequests'
import { ADD_MONEY_REFUSAL_CODES, refusalWords } from '@/lib/addMoney/refusals'
import {
  NOT_UNLOCKED,
  NOT_WAITING_ANY_MORE,
  NO_WITHDRAWAL,
  WITHDRAW_PAUSED,
} from '@/lib/pocket/balanceWithdraw'
import {
  ALREADY_STARTED,
  NOTHING_OF_YOUR_OWN,
  NOTHING_TO_WITHDRAW,
} from '@/lib/pocket/startWithdrawal'
import type { LockManagerLike } from '@/lib/browser/crossTabLock'
import { browser } from './stand-ins'
import {
  SETUP_LONGEST_MS,
  openScopes,
  settleKeySetups,
  setupLock,
} from '@/lib/addMoney/keyReservation'
import { holdCrossTabLock } from '@/lib/browser/crossTabLock'

const PASSPHRASE = 'Test SDF Network ; September 2015'
/** The ledger the harness's envelopes are simulated at. */
const SIMULATED_AT = 1_234
const TAB = StrKey.encodeContract(Buffer.alloc(32, 7))
const READER = Keypair.random().publicKey()
const STRANGER = Keypair.random().publicKey()
/** A second reader, for keys of one page that belong to two readers. */
const OTHER = Keypair.random().publicKey()
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0)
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

type Calls = { name: string; args: Record<string, unknown> }[]

/** The live services on stand-ins for the server, network, wallet and keys. */
function harness(
  o: {
    context?: Partial<{
      networkPassphrase: string
      tabContractId: string
      readerAddress: string
      /** `tabs.prepareWithdraw`'s ledger estimate and unlock ledger. */
      currentLedger: number
      withdrawUnlockLedger: number | null
    }>
    fee?: string
    signedHash?: string
    /** The envelope's source account; the reader by default. */
    source?: string
    connected?: string | null
    send?: { status: string; hash?: string; latestLedger?: number }
    poll?: 'SUCCESS' | 'FAILED' | 'TIMEOUT'
    /** A confirmed transaction's return value; a throw when an Error. */
    returned?: unknown
    refuse?: Record<string, { code: string; message: string }>
    /** The server or the node that gives no answer at all. */
    silent?: 'server' | 'node'
    /** `balance.session`'s answer, read again as a start is prepared;
     * an open balance of 20 XLM of the reader's own by default. */
    session?: {
      status: 'none' | 'open' | 'closing'
      tokens: readonly { confirmed: string; gift?: string }[]
    } | null
    /** Two tabs of one browser share these. */
    store?: ReturnType<typeof createSessionKeyStore>
    /** null: this browser keeps no storage. */
    storage?: Storage | null
    /** This page's locks; null for a browser without them. */
    locks?: LockManagerLike | null
    /** Ends the wait for the reader's lock. */
    lockWait?: AbortSignal
    /** This page's clock; the shared NOW by default. */
    now?: () => number
    /** How far the ledger is behind this page's clock, ms. */
    ledgerBehind?: number
    /** The envelope's hash, which differs per request. */
    hash?: string
    /** The simulation refuses the call, with this error text. */
    simulation?: string
    /** The network has no account for the reader's address; or its answer
     * did not come. The SDK gives the same error for both. */
    account?: 'missing' | 'unread'
    /** What the wallet can spend, in stroops; null when it is not read. */
    spendable?: string | null
    /** What the network shows of a withdrawal as the request is built. */
    wait?: Awaited<ReturnType<LiveDeps['withdrawalWait']>>
    /** What the check at the press answers; a function decides per call. */
    refusal?:
      | Awaited<ReturnType<LiveDeps['withdrawalRefusal']>>
      | (() => Promise<Awaited<ReturnType<LiveDeps['withdrawalRefusal']>>>)
    /** Ends the time a signed request waits for that check. By default the
     * time never ends: the check answers first. */
    checkBound?: Promise<void>
  } = {}
) {
  const storage = o.storage === null ? null : (o.storage ?? memoryStorage())
  const locks = o.locks === undefined ? browser().open().locks : o.locks
  const store =
    o.store ??
    createSessionKeyStore({
      // A protected key: an in-page pending key is never reused (#764).
      indexedDB: new IDBFactory(),
    })
  const envelopeHash = o.hash ?? 'aa'.repeat(32)
  const calls: Calls = []
  const convex = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never)
      calls.push({ name, args })
      const refusal = o.refuse?.[name]
      if (refusal) throw Object.assign(new Error('refused'), { data: refusal })
      if (o.silent === 'server') throw new Error('Connection lost')
      return {
        networkPassphrase: PASSPHRASE,
        tabContractId: TAB,
        readerAddress: READER,
        ...o.context,
      }
    }),
    query: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never)
      calls.push({ name, args })
      return o.session === undefined
        ? {
            status: 'open',
            tokens: [{ confirmed: String(20 * XLM), gift: '0' }],
          }
        : o.session
    }),
  } as unknown as ConvexReactClient
  const sent: string[] = []
  const deps: LiveDeps = {
    config: () =>
      ({
        passphrase: PASSPHRASE,
        tabContractId: TAB,
        rpcUrl: 'http://127.0.0.1:1',
      }) as ReturnType<LiveDeps['config']>,
    // The ledger follows this page's clock, less any skew.
    clock: async () => ({
      sequence: 1_000,
      closedAt: deps.now() - (o.ledgerBehind ?? 0),
    }),
    assemble: async () => {
      if (o.simulation !== undefined) throw new SimulationRefused(o.simulation)
      if (o.account) throw new Error(`Account not found: ${READER}`)
      if (o.silent === 'node') throw new TypeError('Failed to fetch')
      return {
        xdr: 'UNSIGNED',
        hash: envelopeHash,
        fee: o.fee ?? '953987',
        simulationLedger: SIMULATED_AT,
      }
    },
    withdrawalWait: vi.fn(
      async () =>
        o.wait ?? { ok: true as const, account: true, unlockLedger: null }
    ),
    approval: async () => null,
    withdrawalRefusal: vi.fn(async () =>
      typeof o.refusal === 'function' ? o.refusal() : (o.refusal ?? null)
    ),
    parse: (signedXdr) => ({
      hash: signedXdr === 'SIGNED' ? (o.signedHash ?? envelopeHash) : 'x',
      source: o.source ?? READER,
    }),
    send: async (signedXdr) => {
      sent.push(signedXdr)
      return o.send ?? { status: 'PENDING', hash: 'aa'.repeat(32) }
    },
    poll: async () => o.poll ?? 'SUCCESS',
    returned: async () => {
      if (o.returned instanceof Error) throw o.returned
      return o.returned ?? null
    },
    lookUp: async () => {
      throw new TypeError('Failed to fetch')
    },
    facts: async () => ({ spendable: null, limits: null }),
    walletFunds: vi.fn(async () =>
      o.account === 'missing'
        ? 'no-account'
        : o.spendable
          ? { spendable: o.spendable }
          : null
    ),
    wallet: {
      getConnection: () =>
        o.connected === null
          ? null
          : {
              address: o.connected ?? READER,
              walletId: 'w',
              walletName: 'Wallet',
            },
      signTransaction: vi.fn(async () => ({ signedTxXdr: 'SIGNED' })),
    } as unknown as LiveDeps['wallet'],
    keys: () => store,
    storage: () => storage,
    locks: () => locks,
    lockWait: () => o.lockWait ?? new AbortController().signal,
    now: o.now ?? (() => NOW),
    wait: (ms) =>
      ms === WITHDRAWAL_CHECK_WAIT_MS
        ? (o.checkBound ?? new Promise<void>(() => {}))
        : Promise.resolve(),
  }
  const services = createLiveServices(convex, deps)
  const scope = { tabContractId: TAB, readerAddress: READER }
  // Tests with no storage never read it.
  return {
    services,
    deps,
    convex,
    store,
    storage: storage as Storage,
    calls,
    sent,
    scope,
  }
}

/** One stroop above what adding money may cost. */
const HIGH = (FEE_CEILING_STROOPS + BigInt(1)).toString()
/** A started withdrawal that has unlocked. */
const UNLOCKED = { currentLedger: 2_000, withdrawUnlockLedger: 2_000 }

const addWithKey = {
  kind: 'add' as const,
  amount: String(80 * XLM),
  withQuickTips: true,
  balanceAfter: String(80 * XLM),
  priceUsd: 0.125,
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    return error instanceof StepError ? error.failure.kind : String(error)
  }
  return 'no error'
}

describe('the live services build only what the review shows', () => {
  for (const [field, value] of [
    ['networkPassphrase', 'Public Global Stellar Network ; September 2015'],
    ['tabContractId', StrKey.encodeContract(Buffer.alloc(32, 9))],
    ['readerAddress', STRANGER],
  ] as const)
    it(`refuses a server answer that names another ${field}`, async () => {
      const h = harness({ context: { [field]: value } })
      const error = await h.services.prepare(addWithKey, READER).catch((e) => e)
      expect(error).toBeInstanceOf(StepError)
      expect((error as StepError).failure).toMatchObject({ kind: 'refused' })
    })

  it('refuses a fee above the ceiling before the wallet is asked', async () => {
    const h = harness({ fee: (FEE_CEILING_STROOPS + BigInt(1)).toString() })
    expect(await code(h.services.prepare(addWithKey, READER))).toBe(
      'fee-too-high'
    )
    const ok = harness({ fee: FEE_CEILING_STROOPS.toString() })
    expect(await code(ok.services.prepare(addWithKey, READER))).toBe('no error')
  })

  it('stops above the ceiling for every request that adds money or changes a key', async () => {
    const h = harness({ fee: HIGH })
    for (const op of [
      addWithKey,
      { ...addWithKey, withQuickTips: false },
      { kind: 'quick-tips' as const, balance: String(80 * XLM), priceUsd: 0.1 },
      { kind: 'turn-off' as const, keyId: 4 },
    ])
      expect(await code(h.services.prepare(op, READER)), op.kind).toBe(
        'fee-too-high'
      )
    // The wallet's own money is read for a withdrawal's fee only.
    expect(h.deps.walletFunds).not.toHaveBeenCalled()
  })

  it('stops on a fee that cannot be read, whatever the request', async () => {
    for (const fee of ['', ' ', '1.5', '-1', '0x10', 'NaN', '1e7'])
      for (const op of [
        addWithKey,
        { kind: 'withdraw' as const },
        { kind: 'withdraw-start' as const },
      ]) {
        const h = harness({ fee, context: UNLOCKED })
        expect(
          await code(h.services.prepare(op, READER)),
          `${op.kind} at "${fee}"`
        ).toBe('fee-unread')
      }
  })

  it('registers a key held here, and never a key a request was sent for', async () => {
    const h = harness()
    const first = await h.services.prepare(addWithKey, READER)
    const held = await h.store.getByPublicKey(h.scope, first.key!.publicKey)
    expect(held).not.toBeNull()
    // Declined: the same unsent key is offered again.
    const again = await h.services.prepare(addWithKey, READER)
    expect(again.key!.publicKey).toBe(first.key!.publicKey)
    // Sent: never offered again, even while the server does not list it.
    noteSentKey(
      TAB,
      READER,
      { publicKey: first.key!.publicKey, hash: 'h', maxTime: 0 },
      h.storage
    )
    const after = await h.services.prepare(addWithKey, READER)
    expect(after.key!.publicKey).not.toBe(first.key!.publicKey)
  })
})

describe('confirming the wallet is the reader’s (the link)', () => {
  /** The live services with a wallet that signs a message when `signed`
   * runs, in a page with an address. */
  const linking = (signed: () => void) => {
    vi.stubGlobal('window', { location: { origin: 'https://quilltip.test' } })
    const h = harness()
    Object.assign(h.deps.wallet, {
      signMessage: vi.fn(async () => {
        signed()
        return { signedMessage: 'SIGNATURE' }
      }),
    })
    const asked = () => h.calls.map((call) => call.name)
    return { ...h, asked }
  }

  it('sends the wallet’s signature to Quilltip when the reader stayed', async () => {
    const { services, asked } = linking(() => {})
    await services.link(new AbortController().signal).catch(() => {})
    expect(asked()).toEqual([
      'walletLink:createWalletChallenge',
      'walletLink:verifyWalletChallenge',
    ])
    vi.unstubAllGlobals()
  })

  it('sends nothing to Quilltip when the signature arrives after the reader went back', async () => {
    const stop = new AbortController()
    const { services, asked, deps } = linking(() => stop.abort())
    expect(await code(services.link(stop.signal))).toBe('cancelled')
    expect(asked()).toEqual(['walletLink:createWalletChallenge'])
    expect(deps.wallet.signTransaction).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('asks the wallet nothing when the reader went back while Quilltip was asked for the request', async () => {
    const stop = new AbortController()
    const { services, asked, deps, calls } = linking(() => {})
    // The reader goes back during the first call to Quilltip.
    const push = calls.push.bind(calls)
    calls.push = (...added) => {
      stop.abort()
      return push(...added)
    }
    expect(await code(services.link(stop.signal))).toBe('cancelled')
    expect(asked()).toEqual(['walletLink:createWalletChallenge'])
    expect(
      (deps.wallet as unknown as { signMessage: ReturnType<typeof vi.fn> })
        .signMessage
    ).not.toHaveBeenCalled()
    expect(deps.wallet.signTransaction).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('asks the wallet for no transaction signature when the reader went back while a second request was fetched', async () => {
    const stop = new AbortController()
    // A wallet that signs no messages: the proof falls back to a signed
    // transaction, which needs a second request from Quilltip.
    const { services, asked, deps, calls } = linking(() => {})
    Object.assign(deps.wallet, {
      signMessage: vi.fn(async () => {
        throw new WalletError('unsupported', 'No message signing')
      }),
    })
    // The reader goes back during that second call to Quilltip.
    const push = calls.push.bind(calls)
    calls.push = (...added) => {
      if (calls.length === 1) stop.abort()
      return push(...added)
    }
    expect(await code(services.link(stop.signal))).toBe('cancelled')
    expect(asked()).toEqual([
      'walletLink:createWalletChallenge',
      'walletLink:createWalletChallenge',
    ])
    expect(deps.wallet.signTransaction).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('a link refused while Quilltip opens the account for a practice gift: the same refusal at either step, and never the reader’s own choice', async () => {
    const OPENING =
      'Your wallet can’t be linked while Quilltip opens your account. Once it opens, your account uses its own address, so no wallet is linked. If it can’t be opened, you can link your wallet then.'
    const signMessage = (h: ReturnType<typeof linking>) =>
      (h.deps.wallet as unknown as { signMessage: ReturnType<typeof vi.fn> })
        .signMessage
    const mutation = (h: ReturnType<typeof linking>) =>
      h.convex.mutation as unknown as ReturnType<typeof vi.fn>

    // Refused as the request is asked for: the wallet is never asked.
    const first = linking(() => {})
    mutation(first).mockImplementationOnce(async (fn: unknown) => {
      first.calls.push({ name: getFunctionName(fn as never), args: {} })
      throw Object.assign(new Error('refused'), {
        data: 'PRACTICE_ACCOUNT_OPENING',
      })
    })
    const atRequest = await first.services
      .link(new AbortController().signal)
      .catch((e) => e)
    expect(atRequest).toBeInstanceOf(StepError)
    expect((atRequest as StepError).failure).toEqual({
      kind: 'refused',
      message: OPENING,
    })
    expect(first.asked()).toEqual(['walletLink:createWalletChallenge'])
    expect(signMessage(first)).not.toHaveBeenCalled()
    expect(first.deps.wallet.signTransaction).not.toHaveBeenCalled()

    // Refused as the proof is checked: the wallet signed once, the proof
    // went to Quilltip, and nothing is asked a second time.
    const second = linking(() => {})
    const answer = mutation(second).getMockImplementation() as (
      fn: unknown,
      args: Record<string, unknown>
    ) => unknown
    mutation(second).mockImplementation(
      async (fn: unknown, args: Record<string, unknown>) => {
        if (getFunctionName(fn as never) !== 'walletLink:verifyWalletChallenge')
          return answer(fn, args)
        second.calls.push({ name: 'walletLink:verifyWalletChallenge', args })
        return { ok: false, reason: 'PRACTICE_ACCOUNT_OPENING' }
      }
    )
    const atProof = await second.services
      .link(new AbortController().signal)
      .catch((e) => e)
    expect(atProof).toBeInstanceOf(StepError)
    expect((atProof as StepError).failure).toEqual({
      kind: 'refused',
      message: OPENING,
    })
    expect(second.asked()).toEqual([
      'walletLink:createWalletChallenge',
      'walletLink:verifyWalletChallenge',
    ])
    expect(signMessage(second)).toHaveBeenCalledTimes(1)
    expect(second.deps.wallet.signTransaction).not.toHaveBeenCalled()

    // Neither is the reader's choice (a Cancel, a decline, no answer in
    // time): the sheet shows the reason, and offers Try again.
    for (const error of [atRequest, atProof] as StepError[])
      expect(
        failureView(error.failure, { balance: null, verb: 'add' })
      ).toEqual({ body: `${OPENING} No money was sent.`, action: 'try-again' })
    vi.unstubAllGlobals()
  })

  it('asks the wallet nothing when the reader had gone back before it was asked', async () => {
    const stop = new AbortController()
    stop.abort()
    const { services, asked, deps } = linking(() => {})
    expect(await code(services.link(stop.signal))).toBe('cancelled')
    expect(asked()).toEqual([])
    expect(
      (deps.wallet as unknown as { signMessage: ReturnType<typeof vi.fn> })
        .signMessage
    ).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('the reader’s balance withdrawal (Tab.withdraw)', () => {
  const unlocked = { currentLedger: 2_000, withdrawUnlockLedger: 2_000 }
  const withdraw = { kind: 'withdraw' as const }

  it('builds Tab.withdraw from the server’s prepare, with no key and nothing deposited', async () => {
    // No key is made, so a browser with no locks or storage withdraws too.
    const h = harness({ context: unlocked, locks: null, storage: null })
    const prepared = await h.services.prepare(withdraw, READER)
    expect(h.calls.map((c) => c.name)).toEqual(['tabs:prepareWithdraw'])
    expect(h.calls[0]!.args).toEqual({})
    expect(prepared).toMatchObject({
      call: 'withdraw',
      contractId: TAB,
      amount: '0',
      key: null,
      fee: { stroops: '953987', paidBy: 'wallet' },
    })
  })

  it('refuses before the wallet while the server’s ledger is short of the unlock', async () => {
    for (const context of [
      { currentLedger: 1_999, withdrawUnlockLedger: 2_000 },
      { currentLedger: 5_000, withdrawUnlockLedger: null },
    ]) {
      const h = harness({ context })
      const error = await h.services.prepare(withdraw, READER).catch((e) => e)
      expect((error as StepError).failure).toEqual({
        kind: 'refused',
        message: NOT_UNLOCKED,
      })
      expect(h.sent).toEqual([])
    }
  })

  it('says the server’s refusals in the withdrawal’s words, never Add money’s', async () => {
    for (const [code, words] of [
      ['TAB_NO_WITHDRAWAL', NO_WITHDRAWAL],
      ['CHAIN_V2_DISABLED', WITHDRAW_PAUSED],
      ['CHAIN_CONFIG_MISSING', WITHDRAW_PAUSED],
    ] as const) {
      const h = harness({
        refuse: { 'tabs:prepareWithdraw': { code, message: 'server words' } },
      })
      const error = await h.services.prepare(withdraw, READER).catch((e) => e)
      expect((error as StepError).failure).toEqual({
        kind: 'refused',
        message: words,
      })
    }
    // Add money keeps its own words for the same code.
    const add = harness({
      refuse: {
        'tabs:prepareOpen': { code: 'CHAIN_V2_DISABLED', message: 'x' },
      },
    })
    const error = await add.services.prepare(addWithKey, READER).catch((e) => e)
    expect((error as StepError).failure).toMatchObject({
      message: refusalWords('CHAIN_V2_DISABLED'),
    })
  })

  it('goes on at any fee, and hands the review the whole fee', async () => {
    for (const fee of [HIGH, '75162114', '1000000000']) {
      const h = harness({ context: unlocked, fee })
      const prepared = await h.services.prepare(withdraw, READER)
      expect(prepared.fee).toEqual({ stroops: fee, paidBy: 'wallet' })
      expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
      await h.services.submit(
        await h.services.approve(prepared, READER),
        prepared
      )
      expect(h.sent).toEqual(['SIGNED'])
    }
  })

  it('says a withdrawal the contract no longer has is not waiting any more, and offers no second try', async () => {
    // The code this reads is the binding's name for it.
    expect(TabError[NO_WITHDRAW_PENDING].message).toBe('NoWithdrawPending')
    // The server's balance still reads as being withdrawn (it was finished
    // or cancelled elsewhere and is not indexed yet); the simulation refuses.
    const h = harness({
      context: unlocked,
      simulation: `HostError: Error(Contract, #${NO_WITHDRAW_PENDING})\n\nEvent log (newest first):`,
    })
    const error = await h.services.prepare(withdraw, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({
      kind: 'refused',
      message: NOT_WAITING_ANY_MORE,
      retry: false,
      otherRequest: true,
    })
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
  })

  it('keeps the network’s own refusal for any other simulation error of a withdrawal, and for the same code on another call', async () => {
    const refused = {
      kind: 'refused',
      message: 'Stellar testnet would refuse this request.',
    }
    for (const simulation of [
      'HostError: Error(Contract, #41)',
      'HostError: Error(Contract, #4)',
      'HostError: Error(Contract, #420)',
      'HostError: Error(Budget, ExceededLimit)',
      '',
    ]) {
      const h = harness({ context: unlocked, simulation })
      const error = await h.services.prepare(withdraw, READER).catch((e) => e)
      expect((error as StepError).failure, simulation).toEqual(refused)
    }
    for (const op of [{ kind: 'withdraw-start' as const }, addWithKey]) {
      const h = harness({
        simulation: `HostError: Error(Contract, #${NO_WITHDRAW_PENDING})`,
      })
      const error = await h.services.prepare(op, READER).catch((e) => e)
      expect((error as StepError).failure, op.kind).toEqual(refused)
    }
  })

  it('stops before the wallet when it cannot pay the fee, and only then', async () => {
    const fee = '75162114'
    const short = harness({ context: unlocked, fee, spendable: '75162113' })
    const error = await short.services.prepare(withdraw, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({
      kind: 'fee-short',
      feeStroops: fee,
      spendable: '75162113',
    })
    expect(short.deps.wallet.signTransaction).not.toHaveBeenCalled()
    // The whole fee is there, or what is there could not be read.
    for (const spendable of [fee, null]) {
      const h = harness({ context: unlocked, fee, spendable })
      expect((await h.services.prepare(withdraw, READER)).fee.stroops).toBe(fee)
    }
  })

  it('says a wallet the network does not have cannot pay the fee, never that the network was not reached', async () => {
    const h = harness({ context: unlocked, account: 'missing' })
    const error = await h.services.prepare(withdraw, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({ kind: 'no-account' })
  })

  it('never says a wallet has no account when its read failed', async () => {
    for (const op of [withdraw, { kind: 'withdraw-start' as const }]) {
      const h = harness({
        ...(op === withdraw ? { context: unlocked } : {}),
        account: 'unread',
      })
      const error = await h.services.prepare(op, READER).catch((e) => e)
      expect((error as StepError).failure).toMatchObject({
        kind: 'refused',
        unreached: true,
      })
    }
  })

  it('refuses another account before the wallet signs', async () => {
    const h = harness({ context: unlocked, connected: STRANGER })
    const prepared = await h.services.prepare(withdraw, READER)
    expect(await code(h.services.approve(prepared, READER))).toBe(
      'wrong-account'
    )
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('signs and sends exactly the request shown, once', async () => {
    const h = harness({ context: unlocked })
    const prepared = await h.services.prepare(withdraw, READER)
    const signed = await h.services.approve(prepared, READER)
    await h.services.submit(signed, prepared)
    expect(h.sent).toEqual(['SIGNED'])
  })

  it('reads what a confirmed withdrawal paid from its own return value, or says it is not known', async () => {
    const hash = 'cc'.repeat(32)
    const paid = (returned: unknown) =>
      harness({ returned }).services.withdrawnAmount!(hash)
    expect(await paid(BigInt(170_000_000))).toBe('170000000')
    // The contract paid nothing: only the withdrawal ended.
    expect(await paid(BigInt(0))).toBe('0')
    // Not confirmed, no value, an unexpected shape, or the node erred.
    expect(await paid(null)).toBeNull()
    expect(await paid('170000000')).toBeNull()
    expect(await paid(BigInt(-1))).toBeNull()
    expect(await paid(new Error('the node could not be reached'))).toBeNull()
  })
})

describe('what became of a request, after its end that this page did not see', () => {
  const HASH = 'aa'.repeat(32)
  /** The ledger that refused the request, or that it ran in. */
  const AT = 2_000
  const unlocked = { withdrawUnlockLedger: 1_000, currentLedger: 1_000 }

  /** The services on a node whose newest ledger is `node.ledger`. The
   * reader's withdrawal waits from the ledger `node.startedAt` until it
   * ends at the ledger `node.endedAt`. */
  function network(
    node: { ledger: number; endedAt?: number; startedAt?: number },
    o: Parameters<typeof harness>[0] = {}
  ) {
    const h = harness({ context: unlocked, ...o })
    h.deps.lookUp = async () => looked('not there', node.ledger)
    h.deps.clock = async () => ({ sequence: node.ledger, closedAt: NOW })
    h.deps.withdrawalWait = async (_reader, since) =>
      node.ledger < since
        ? { ok: false, reason: 'unavailable', message: '' as never }
        : {
            ok: true,
            account: true,
            unlockLedger:
              node.ledger >= (node.endedAt ?? Infinity) ||
              node.ledger < (node.startedAt ?? 0)
                ? null
                : 900,
          }
    return h
  }
  /** What the network has of the request itself. */
  const looked = (
    it: 'not there' | 'paid' | 'failed',
    ledger: number,
    closedAt = NOW
  ) => ({ ran: it !== 'not there', paid: it === 'paid', ledger, closedAt })
  /** Sends a request the network does not take. */
  async function refused(
    h: ReturnType<typeof harness>,
    op: Operation = { kind: 'withdraw' }
  ) {
    const prepared = await h.services.prepare(op, READER)
    const signed = await h.services.approve(prepared, READER)
    const ended = await code(h.services.submit(signed, prepared))
    return { ended, sent: { hash: HASH, maxTime: prepared.maxTime } }
  }

  it('refused as it was sent: none waits once another request ended it, and a node that is behind is no answer', async () => {
    const node = { ledger: AT - 1, endedAt: AT }
    const h = network(node, { send: { status: 'ERROR', latestLedger: AT } })
    const { ended, sent } = await refused(h)
    expect(ended).toBe('failed')
    // This node has not seen the ledger that paid the other request: it
    // still shows the withdrawal.
    expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
    node.ledger = AT
    expect(await h.services.withdrawalNow(READER, sent)).toBe('none')
  })

  it('refused as it was sent for another reason: it still waits, by a ledger after the one the refusal names', async () => {
    // The network can refuse by a ledger that this node has yet to read:
    // the one that paid another tab's request.
    for (const [latestLedger, endedAt, now] of [
      [AT, Infinity, 'waiting'],
      [undefined, Infinity, 'waiting'],
      [AT, AT + 1, 'none'],
      [undefined, AT + 1, 'none'],
    ] as const) {
      const node = { ledger: AT, endedAt }
      const h = network(node, { send: { status: 'ERROR', latestLedger } })
      const { sent } = await refused(h)
      expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
      node.ledger++
      expect(await h.services.withdrawalNow(READER, sent)).toBe(now)
    }
  })

  it('the same request as another tab’s, sent once that one had paid: refused, and it paid', async () => {
    const node = { ledger: AT, endedAt: AT + 1 }
    const h = network(node, { send: { status: 'ERROR', latestLedger: AT } })
    const { ended, sent } = await refused(h)
    expect(ended).toBe('failed')
    h.deps.lookUp = async () =>
      looked(node.ledger > AT ? 'paid' : 'not there', node.ledger)
    expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
    node.ledger++
    expect(await h.services.withdrawalNow(READER, sent)).toBe('paid')
  })

  it('its answer was lost here: paid, also when it lands between the reads', async () => {
    const sent = { hash: HASH, maxTime: NOW / 1000 + 300 }
    const h = network({ ledger: AT, endedAt: AT })
    const answers = [looked('not there', AT - 1), looked('paid', AT)]
    h.deps.lookUp = async () => answers.shift()!
    expect(await h.services.withdrawalNow(READER, sent)).toBe('paid')
    // Another withdrawal started since: this request paid all the same.
    const since = network({ ledger: AT + 5 })
    since.deps.lookUp = async () => looked('paid', AT)
    expect(await since.services.withdrawalNow(READER, sent)).toBe('paid')
  })

  it('never taken by the network in all its tries: it cannot land, so the answer needs no time bound', async () => {
    const h = network(
      { ledger: AT + 1 },
      { send: { status: 'TRY_AGAIN_LATER', latestLedger: AT } }
    )
    const { ended, sent } = await refused(h)
    expect(ended).toBe('expired')
    expect(await h.services.withdrawalNow(READER, sent)).toBe('waiting')
  })

  it('failed on the network: read at or after the ledger it ran in', async () => {
    const node = { ledger: AT - 1, endedAt: AT }
    const h = network(node)
    h.deps.lookUp = async () => looked('failed', AT)
    const sent = { hash: HASH, maxTime: NOW / 1000 + 300 }
    expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
    node.ledger = AT
    expect(await h.services.withdrawalNow(READER, sent)).toBe('none')
  })

  it('timed out here and not on the network: not known while it can land, and another request ends it one ledger later', async () => {
    const maxTime = NOW / 1000 + 300
    const node = { ledger: AT, endedAt: AT + 1 }
    const h = network(node)
    // The newest ledger closed at the very end of its time: the next one
    // of the same second can still take it.
    h.deps.lookUp = async () =>
      looked(
        node.ledger > AT ? 'failed' : 'not there',
        node.ledger,
        maxTime * 1000
      )
    expect(
      await h.services.withdrawalNow(READER, { hash: HASH, maxTime })
    ).toBeNull()
    node.ledger++
    expect(
      await h.services.withdrawalNow(READER, { hash: HASH, maxTime })
    ).toBe('none')
  })

  it('timed out on the network too: it still waits, once a ledger closed after its time', async () => {
    const maxTime = NOW / 1000 + 300
    const h = network({ ledger: AT })
    for (const [closedAt, now] of [
      [NaN, null],
      [maxTime * 1000 - 5_000, null],
      [maxTime * 1000 + 1_000, 'waiting'],
    ] as const) {
      h.deps.lookUp = async () => looked('not there', AT, closedAt)
      expect(
        await h.services.withdrawalNow(READER, { hash: HASH, maxTime }),
        String(closedAt)
      ).toBe(now)
    }
  })

  it('taken at a later try: it can land, so its time counts', async () => {
    const h = network({ ledger: AT + 1 })
    h.deps.send = vi
      .fn<LiveDeps['send']>()
      .mockResolvedValueOnce({ status: 'TRY_AGAIN_LATER', latestLedger: AT })
      .mockResolvedValueOnce({ status: 'PENDING', hash: HASH })
    const { ended, sent } = await refused(h)
    expect(ended).toBe('no error')
    expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
  })

  it('never sent: read at or after the newest ledger', async () => {
    const node = { ledger: AT, endedAt: AT + 1 }
    const h = network(node)
    expect(await h.services.withdrawalNow(READER)).toBe('waiting')
    node.ledger++
    expect(await h.services.withdrawalNow(READER)).toBe('none')
  })

  it('no answer from the network is not known, and never an error', async () => {
    const h = network({ ledger: AT })
    const sent = { hash: HASH, maxTime: 0 }
    h.deps.lookUp = async () => {
      throw new TypeError('Failed to fetch')
    }
    expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
    h.deps.lookUp = async () => looked('failed', AT)
    expect(await h.services.withdrawalNow(READER, sent)).toBe('waiting')
    h.deps.withdrawalWait = async () => {
      throw new TypeError('Failed to fetch')
    }
    expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
  })

  const start = { kind: 'withdraw-start' } as const
  const never = Infinity
  const failed = { hash: HASH, maxTime: NOW / 1000 + 300 }

  it('a start refused as it was sent: one that another tab started is seen, and none only by a ledger after the one the refusal names', async () => {
    for (const latestLedger of [AT, undefined])
      for (const [startedAt, at, after] of [
        [never, null, 'none'],
        // The network can refuse by a ledger that this node has yet to
        // read: the one of the other tab's start.
        [AT + 1, null, 'waiting'],
        [AT, 'waiting', 'waiting'],
      ] as const) {
        const node = { ledger: AT, startedAt }
        const h = network(node, { send: { status: 'ERROR', latestLedger } })
        const { ended, sent } = await refused(h, start)
        expect(ended).toBe('failed')
        expect(await h.services.withdrawalAfterStart(READER, sent)).toBe(at)
        node.ledger++
        expect(await h.services.withdrawalAfterStart(READER, sent)).toBe(after)
      }
  })

  it('the same start as another tab’s: refused here, and it started the withdrawal', async () => {
    const node = { ledger: AT, startedAt: AT + 1 }
    const h = network(node, { send: { status: 'ERROR', latestLedger: AT } })
    const { sent } = await refused(h, start)
    h.deps.lookUp = async () =>
      looked(node.ledger > AT ? 'paid' : 'not there', node.ledger)
    expect(await h.services.withdrawalAfterStart(READER, sent)).toBeNull()
    node.ledger++
    expect(await h.services.withdrawalAfterStart(READER, sent)).toBe('paid')
  })

  it('a start that timed out here: none is under way only once a ledger closed after its time', async () => {
    const h = network({ ledger: AT, startedAt: never })
    for (const [closedAt, now] of [
      [NaN, null],
      [failed.maxTime * 1000, null],
      [failed.maxTime * 1000 + 1_000, 'none'],
    ] as const) {
      h.deps.lookUp = async () => looked('not there', AT, closedAt)
      expect(
        await h.services.withdrawalAfterStart(READER, failed),
        String(closedAt)
      ).toBe(now)
    }
    // It failed on the network: it cannot land any more.
    h.deps.lookUp = async () => looked('failed', AT)
    expect(await h.services.withdrawalAfterStart(READER, failed)).toBe('none')
  })

  it('a start that was never sent: what waits now', async () => {
    const node = { ledger: AT, startedAt: AT + 1 }
    const h = network(node)
    expect(await h.services.withdrawalAfterStart(READER)).toBe('none')
    node.ledger++
    expect(await h.services.withdrawalAfterStart(READER)).toBe('waiting')
  })

  it('a read that failed, and a contract that has no account of the reader, are not "none"', async () => {
    const h = network({ ledger: AT })
    h.deps.lookUp = async () => looked('failed', AT)
    for (const wait of [
      { ok: false, reason: 'unavailable', message: '' as never },
      { ok: true, account: false, unlockLedger: null },
    ] as const) {
      h.deps.withdrawalWait = async () => wait
      for (const sent of [undefined, failed]) {
        expect(await h.services.withdrawalAfterStart(READER, sent)).toBeNull()
        expect(await h.services.withdrawalNow(READER, sent)).toBeNull()
      }
    }
    h.deps.withdrawalWait = async () => {
      throw new TypeError('Failed to fetch')
    }
    expect(await h.services.withdrawalAfterStart(READER, failed)).toBeNull()
    expect(await h.services.withdrawalAfterStart(READER)).toBeNull()
  })

  // One approval, turned off at the ledger `off`, by whichever request.
  const approvals = (
    node: { ledger: number; off: number },
    o: Parameters<typeof harness>[0] = {}
  ) => {
    const h = network(node, o)
    h.deps.approval = async (reader, keyId, since) => {
      expect([reader, keyId]).toEqual([READER, 7])
      return node.ledger < since
        ? null
        : node.ledger >= node.off
          ? 'ended'
          : 'on'
    }
    return h
  }
  const turnOff = { kind: 'turn-off', keyId: 7 } as const

  it('a turn off refused as it was sent: still on only by a ledger after the one the refusal names, and ended when another tab turned it off', async () => {
    for (const latestLedger of [AT, undefined])
      for (const [off, at, after] of [
        [never, null, 'on'],
        [AT + 1, null, 'ended'],
        [AT, 'ended', 'ended'],
      ] as const) {
        const node = { ledger: AT, off }
        const h = approvals(node, { send: { status: 'ERROR', latestLedger } })
        const { ended, sent } = await refused(h, turnOff)
        expect(ended).toBe('failed')
        expect(await h.services.approvalNow(READER, 7, sent)).toBe(at)
        node.ledger++
        expect(await h.services.approvalNow(READER, 7, sent)).toBe(after)
      }
  })

  it('the same turn off as another tab’s: refused here, and it turned the approval off', async () => {
    const node = { ledger: AT, off: AT + 1 }
    const h = approvals(node, { send: { status: 'ERROR', latestLedger: AT } })
    const { sent } = await refused(h, turnOff)
    h.deps.lookUp = async () =>
      looked(node.ledger > AT ? 'paid' : 'not there', node.ledger)
    expect(await h.services.approvalNow(READER, 7, sent)).toBeNull()
    node.ledger++
    expect(await h.services.approvalNow(READER, 7, sent)).toBe('paid')
  })

  it('a turn off that timed out here: still on only once a ledger closed after its time, or it failed', async () => {
    const h = approvals({ ledger: AT, off: never })
    for (const [it, closedAt, now] of [
      ['not there', NaN, null],
      ['not there', failed.maxTime * 1000, null],
      ['not there', failed.maxTime * 1000 + 1_000, 'on'],
      ['failed', NOW, 'on'],
    ] as const) {
      h.deps.lookUp = async () => looked(it, AT, closedAt)
      expect(
        await h.services.approvalNow(READER, 7, failed),
        `${it} ${closedAt}`
      ).toBe(now)
    }
  })

  it('a turn off that was never sent: what the approval is now, and no failed read is an answer', async () => {
    const node = { ledger: AT, off: AT + 1 }
    const h = approvals(node)
    expect(await h.services.approvalNow(READER, 7)).toBe('on')
    node.ledger++
    expect(await h.services.approvalNow(READER, 7)).toBe('ended')
    h.deps.approval = async () => null
    h.deps.lookUp = async () => looked('failed', AT)
    expect(await h.services.approvalNow(READER, 7)).toBeNull()
    expect(await h.services.approvalNow(READER, 7, failed)).toBeNull()
  })

  it('a deposit refused as it was sent: over only by a ledger after the one the refusal names, and paid when another tab had sent the same one', async () => {
    for (const latestLedger of [AT, undefined])
      for (const it of ['not there', 'paid'] as const) {
        const node = { ledger: AT }
        const h = harness({ send: { status: 'ERROR', latestLedger } })
        const { ended, sent } = await refused(h, {
          ...addWithKey,
          withQuickTips: false,
        })
        expect(ended).toBe('failed')
        // This node has yet to read the ledger the refusal came from.
        h.deps.lookUp = async () =>
          looked(node.ledger > AT ? it : 'not there', node.ledger)
        expect(await h.services.requestNow(sent)).toBeNull()
        node.ledger++
        expect(await h.services.requestNow(sent)).toBe(
          it === 'paid' ? 'paid' : 'over'
        )
      }
  })

  it('a deposit with no answer: over once it failed or its time passed, and not known before, or with no read', async () => {
    const h = network({ ledger: AT })
    for (const [it, closedAt, now] of [
      ['paid', NOW, 'paid'],
      ['failed', NOW, 'over'],
      ['not there', failed.maxTime * 1000, null],
      ['not there', failed.maxTime * 1000 + 1_000, 'over'],
    ] as const) {
      h.deps.lookUp = async () => looked(it, AT, closedAt)
      expect(await h.services.requestNow(failed), it).toBe(now)
    }
    h.deps.lookUp = async () => {
      throw new TypeError('Failed to fetch')
    }
    expect(await h.services.requestNow(failed)).toBeNull()
  })
})

describe('the start of the reader’s balance withdrawal (Tab.withdraw_start)', () => {
  const start = { kind: 'withdraw-start' as const }

  it('goes on at any fee, and hands the review the whole fee', async () => {
    for (const fee of [HIGH, '75162114', '1000000000']) {
      const h = harness({ fee })
      const prepared = await h.services.prepare(start, READER)
      expect(prepared.fee).toEqual({ stroops: fee, paidBy: 'wallet' })
      expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
      await h.services.submit(
        await h.services.approve(prepared, READER),
        prepared
      )
      expect(h.sent).toEqual(['SIGNED'])
    }
  })

  it('stops before the wallet when it cannot pay the fee', async () => {
    const h = harness({ fee: '953987', spendable: '953986' })
    const error = await h.services.prepare(start, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({
      kind: 'fee-short',
      feeStroops: '953987',
      spendable: '953986',
    })
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('reads the server’s balance again, then builds Tab.withdraw_start with no key and nothing deposited', async () => {
    // No key is made, so a browser with no locks or storage starts one too.
    const h = harness({ locks: null, storage: null })
    const prepared = await h.services.prepare(start, READER)
    expect(h.calls.map((c) => c.name)).toEqual([
      'balance:session',
      'tabs:prepareWithdrawStart',
    ])
    expect(h.calls[1]!.args).toEqual({})
    expect(prepared).toMatchObject({
      call: 'withdraw_start',
      contractId: TAB,
      amount: '0',
      key: null,
      fee: { stroops: '953987', paidBy: 'wallet' },
    })
  })

  it('refuses before the wallet when the server’s balance does not allow a start', async () => {
    for (const [session, words] of [
      [
        {
          status: 'closing',
          tokens: [{ confirmed: String(20 * XLM), gift: '0' }],
        },
        ALREADY_STARTED,
      ],
      [
        {
          status: 'open',
          tokens: [{ confirmed: String(3 * XLM), gift: String(3 * XLM) }],
        },
        NOTHING_OF_YOUR_OWN,
      ],
      [{ status: 'none', tokens: [] }, NOTHING_TO_WITHDRAW],
      [null, NOTHING_TO_WITHDRAW],
    ] as const) {
      const h = harness({ session })
      const error = await h.services.prepare(start, READER).catch((e) => e)
      expect((error as StepError).failure).toEqual({
        kind: 'refused',
        message: words,
      })
      // Nothing prepared on the server, nothing signed, nothing sent.
      expect(h.calls.map((c) => c.name)).toEqual(['balance:session'])
      expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
      expect(h.sent).toEqual([])
    }
  })

  it('says the server’s refusals in the start’s words', async () => {
    for (const [code, words] of [
      ['TAB_NO_ACCOUNT', NOTHING_TO_WITHDRAW],
      ['CHAIN_V2_DISABLED', WITHDRAW_PAUSED],
    ] as const) {
      const h = harness({
        refuse: {
          'tabs:prepareWithdrawStart': { code, message: 'server words' },
        },
      })
      const error = await h.services.prepare(start, READER).catch((e) => e)
      expect((error as StepError).failure).toEqual({
        kind: 'refused',
        message: words,
      })
    }
  })

  it('says a start the contract refuses for a withdrawal already under way, and offers no second try', async () => {
    // The code this reads is the binding's name for it.
    expect(TabError[WITHDRAW_PENDING].message).toBe('WithdrawPending')
    // The server's balance still reads open (the start came from another
    // tab or device and is not indexed yet); the simulation refuses.
    const h = harness({
      simulation: `HostError: Error(Contract, #${WITHDRAW_PENDING})\n\nEvent log (newest first):`,
    })
    const error = await h.services.prepare(start, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({
      kind: 'refused',
      message: ALREADY_STARTED,
      retry: false,
    })
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
  })

  it('keeps the network’s own refusal for any other simulation error of a start, and for the same code on another call', async () => {
    const refused = {
      kind: 'refused',
      message: 'Stellar testnet would refuse this request.',
    }
    for (const simulation of [
      'HostError: Error(Contract, #41)',
      'HostError: Error(Budget, ExceededLimit)',
      '',
    ]) {
      const h = harness({ simulation })
      const error = await h.services.prepare(start, READER).catch((e) => e)
      expect((error as StepError).failure).toEqual(refused)
    }
    const h = harness({
      simulation: `HostError: Error(Contract, #${WITHDRAW_PENDING})`,
    })
    const error = await h.services
      .prepare({ ...addWithKey, withQuickTips: false }, READER)
      .catch((e) => e)
    expect((error as StepError).failure).toEqual(refused)
  })

  it('refuses another account before the wallet signs, and sends the request shown once', async () => {
    const other = harness({ connected: STRANGER })
    const shown = await other.services.prepare(start, READER)
    expect(await code(other.services.approve(shown, READER))).toBe(
      'wrong-account'
    )
    expect(other.deps.wallet.signTransaction).not.toHaveBeenCalled()
    const h = harness()
    const prepared = await h.services.prepare(start, READER)
    const signed = await h.services.approve(prepared, READER)
    await h.services.submit(signed, prepared)
    expect(h.sent).toEqual(['SIGNED'])
  })
})

describe('the live services sign and send exactly what was shown', () => {
  async function prepared(h: ReturnType<typeof harness>) {
    return h.services.prepare(addWithKey, READER)
  }

  it('refuses a signed envelope whose hash is not the one shown', async () => {
    const h = harness({ signedHash: 'bb'.repeat(32) })
    expect(await code(h.services.approve(await prepared(h), READER))).toBe(
      'envelope-changed'
    )
  })

  it('refuses a request whose device key this browser does not hold', async () => {
    const h = harness()
    const p = await prepared(h)
    const other: PreparedRequest = {
      ...p,
      key: { ...p.key!, publicKey: 'cd'.repeat(32) },
    }
    expect(await code(h.services.approve(other, READER))).toBe('not-ours')
    expect(await code(h.services.approve(p, READER))).toBe('no error')
  })

  it('refuses when the wallet is on another account, or not connected', async () => {
    const h = harness({ connected: STRANGER })
    expect(await code(h.services.approve(await prepared(h), READER))).toBe(
      'wrong-account'
    )
    const none = harness({ connected: null })
    expect(
      await code(none.services.approve(await prepared(none), READER))
    ).not.toBe('no error')
  })

  it('notes a request that registers this key before sending it', async () => {
    const h = harness()
    const p = await prepared(h)
    const signed = await h.services.approve(p, READER)
    expect(await h.services.submit(signed, p)).toBe('aa'.repeat(32))
    expect(h.sent).toEqual(['SIGNED'])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([
      {
        publicKey: p.key!.publicKey,
        hash: 'aa'.repeat(32),
        maxTime: p.maxTime,
      },
    ])
  })

  it('forgets the note when the network refuses the request, or it fails', async () => {
    const refused = harness({ send: { status: 'ERROR' } })
    const p = await prepared(refused)
    const signed = await refused.services.approve(p, READER)
    expect(await code(refused.services.submit(signed, p))).toBe('failed')
    expect(sentKeyRequests(TAB, READER, refused.storage)).toEqual([])

    const failed = harness({ poll: 'FAILED' })
    const q = await prepared(failed)
    const hash = await failed.services.submit(
      await failed.services.approve(q, READER),
      q
    )
    expect(sentKeyRequests(TAB, READER, failed.storage)).toHaveLength(1)
    expect(
      await failed.services.poll(hash, q.maxTime, new AbortController().signal)
    ).toBe('FAILED')
    expect(sentKeyRequests(TAB, READER, failed.storage)).toEqual([])
  })
})

describe('adding money never cancels a withdrawal the reader did not agree to cancel', () => {
  const moneyOnly = { ...addWithKey, withQuickTips: false }
  const UNLOCK = 1_053_074
  // The check's own words, as it returns them.
  const changed = {
    reason: 'changed',
    message:
      'A withdrawal of your balance just started, changed or ended. Check your balance before you try again.',
  } as const
  const unread = {
    ok: false,
    reason: 'unavailable',
    message:
      'Quilltip couldn’t check for a withdrawal. Check your balance and try again.',
  } as const

  it('reads the wait from the network once the envelope is built, for a deposit and for opening with an amount', async () => {
    for (const op of [moneyOnly, addWithKey]) {
      const h = harness({
        wait: { ok: true, account: true, unlockLedger: UNLOCK },
      })
      const p = await h.services.prepare(op, READER)
      expect(p.funding).toEqual({
        simulationLedger: SIMULATED_AT,
        unlockLedger: UNLOCK,
      })
      // For this reader, at the envelope's own simulation ledger.
      expect(h.deps.withdrawalWait).toHaveBeenCalledTimes(1)
      expect(
        vi.mocked(h.deps.withdrawalWait).mock.calls[0]!.slice(0, 2)
      ).toEqual([READER, SIMULATED_AT])
    }
    const none = harness()
    expect((await none.services.prepare(moneyOnly, READER)).funding).toEqual({
      simulationLedger: SIMULATED_AT,
      unlockLedger: null,
    })
  })

  it('builds no review when the wait cannot be read', async () => {
    const h = harness({ wait: unread })
    const error = await h.services.prepare(moneyOnly, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({
      kind: 'withdrawal-check',
      reason: 'unavailable',
      message: unread.message,
    })
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('reads no wait for a call that adds no money', async () => {
    for (const op of [
      { kind: 'withdraw-start' as const },
      {
        kind: 'quick-tips' as const,
        balance: String(20 * XLM),
        priceUsd: 0.125,
      },
      { kind: 'turn-off' as const, keyId: 3 },
    ]) {
      const h = harness()
      const p = await h.services.prepare(op, READER)
      expect(p.funding).toBeUndefined()
      expect(await code(h.services.approve(p, READER))).toBe('no error')
      expect(h.deps.withdrawalWait).not.toHaveBeenCalled()
      expect(h.deps.withdrawalRefusal).not.toHaveBeenCalled()
    }
  })

  it('with no withdrawal under way: the press checks for none, and signs', async () => {
    const h = harness()
    const p = await h.services.prepare(moneyOnly, READER)
    await h.services.approve(p, READER)
    expect(
      vi.mocked(h.deps.withdrawalRefusal).mock.calls[0]!.slice(0, 2)
    ).toEqual([
      READER,
      { simulationLedger: SIMULATED_AT, cancelUnlockLedger: null },
    ])
    expect(h.deps.wallet.signTransaction).toHaveBeenCalledTimes(1)
  })

  it('with a withdrawal under way: the wallet is never asked without the reader’s choice to cancel it', async () => {
    const h = harness({
      wait: { ok: true, account: true, unlockLedger: UNLOCK },
    })
    const p = await h.services.prepare(moneyOnly, READER)
    const asked = h.calls.length
    for (const consent of [undefined, { cancelsWithdrawal: false }]) {
      const error = await h.services.approve(p, READER, consent).catch((e) => e)
      // The wallet was never asked, and the failure does not say it was.
      expect((error as StepError).failure).toEqual({
        kind: 'withdrawal-check',
        reason: 'changed',
        message:
          'A withdrawal of your balance is under way. Adding money cancels it.',
      })
    }
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    // Decided from the review's own record: no read of the network, no
    // question to Quilltip, and no time waited.
    expect(h.deps.withdrawalRefusal).not.toHaveBeenCalled()
    expect(h.deps.withdrawalWait).toHaveBeenCalledTimes(1)
    expect(h.calls.length).toBe(asked)
    expect(h.sent).toEqual([])
  })

  it('with the choice to cancel: the press names exactly the wait the review showed', async () => {
    const h = harness({
      wait: { ok: true, account: true, unlockLedger: UNLOCK },
    })
    const p = await h.services.prepare(moneyOnly, READER)
    await h.services.approve(p, READER, { cancelsWithdrawal: true })
    expect(vi.mocked(h.deps.withdrawalRefusal).mock.calls[0]![1]).toEqual({
      simulationLedger: SIMULATED_AT,
      cancelUnlockLedger: UNLOCK,
    })
    expect(h.deps.wallet.signTransaction).toHaveBeenCalledTimes(1)
  })

  it('never signs a request that adds money and carries no read of the wait', async () => {
    const h = harness()
    const p = await h.services.prepare(moneyOnly, READER)
    const bare: PreparedRequest = { ...p }
    delete bare.funding
    expect(await code(h.services.approve(bare, READER))).toBe(
      'withdrawal-check'
    )
    expect(
      await code(h.services.approve(bare, READER, { cancelsWithdrawal: true }))
    ).toBe('withdrawal-check')
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
  })

  /** Everything a dropped request could have left behind. */
  const traces = (h: ReturnType<typeof harness>) => {
    const kept: string[] = []
    for (let i = 0; i < h.storage.length; i++) {
      const key = h.storage.key(i)!
      kept.push(key, h.storage.getItem(key) ?? '')
    }
    return { sent: h.sent, kept: kept.filter((text) => /SIGNED/.test(text)) }
  }

  /** One stop after the wallet approved: said as approved, and no trace. */
  async function stoppedAfterApproval(
    h: ReturnType<typeof harness>,
    expected: { reason: 'changed' | 'unavailable'; message: string }
  ) {
    const said = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {})
    )
    const p = await h.services.prepare(addWithKey, READER)
    const asked = h.calls.length
    const error = await h.services.approve(p, READER).catch((e) => e)
    expect(error).toBeInstanceOf(StepError)
    expect((error as StepError).failure).toEqual({
      kind: 'withdrawal-check',
      reason: expected.reason,
      message: expected.message,
      approved: true,
    })
    // Signed once. Nothing sent, nothing noted as sent, nothing kept, no
    // word of it to the console, and nothing more asked of Quilltip.
    expect(h.deps.wallet.signTransaction).toHaveBeenCalledTimes(1)
    expect(traces(h)).toEqual({ sent: [], kept: [] })
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
    expect(h.calls.length).toBe(asked)
    for (const spy of said) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
    // The error carries the reason, and nothing of the signed request.
    expect(
      JSON.stringify([error, (error as StepError).failure, String(error)])
    ).not.toContain('SIGNED')
    return error as StepError
  }

  it('a withdrawal that is not the one agreed to when the wallet answers: approved, dropped, and nothing is sent', async () => {
    let asked = 0
    const h = harness({ refusal: async () => (asked++ === 0 ? changed : null) })
    await stoppedAfterApproval(h, changed)
    // The key's setup was left: the next request opens its own, and it is
    // a new request, built and signed again.
    const again = await h.services.prepare(addWithKey, READER)
    expect(await code(h.services.approve(again, READER))).toBe('no error')
    expect(h.deps.wallet.signTransaction).toHaveBeenCalledTimes(2)
    expect(h.sent).toEqual([])
  })

  it('a withdrawal that cannot be read when the wallet answers: approved, dropped, and nothing is sent', async () => {
    const h = harness({ refusal: unread })
    await stoppedAfterApproval(h, unread)
  })

  it('a check that fails: a withdrawal that could not be read, and nothing is sent', async () => {
    const h = harness({
      refusal: () => Promise.reject(new Error('the node could not be reached')),
    })
    await stoppedAfterApproval(h, unread)
  })

  it('a check that throws as it starts: the wallet may still be asked, and nothing is sent', async () => {
    const h = harness()
    vi.mocked(h.deps.withdrawalRefusal).mockImplementation(() => {
      throw new Error('no connection to make')
    })
    await stoppedAfterApproval(h, unread)
  })

  it('a check with no answer when the wallet has answered: it is waited for a bounded time, and then nothing is sent', async () => {
    let bound: () => void = () => {}
    let answer: (value: null) => void = () => {}
    const h = harness({
      refusal: () => new Promise<null>((resolve) => (answer = resolve)),
      checkBound: new Promise<void>((resolve) => (bound = resolve)),
    })
    const p = await h.services.prepare(moneyOnly, READER)
    let outcome: unknown = 'pending'
    const approving = h.services.approve(p, READER).then(
      (signed) => (outcome = signed),
      (error) => (outcome = error)
    )
    await vi.waitFor(() =>
      expect(h.deps.wallet.signTransaction).toHaveBeenCalledTimes(1)
    )
    await new Promise((done) => setTimeout(done, 0))
    // Signed, the check silent: held, and not sent.
    expect(outcome).toBe('pending')
    bound()
    await approving
    expect((outcome as StepError).failure).toEqual({
      kind: 'withdrawal-check',
      reason: 'unavailable',
      message: unread.message,
      approved: true,
    })
    // An answer that comes after the time is up changes nothing.
    answer(null)
    await new Promise((done) => setTimeout(done, 0))
    expect(traces(h)).toEqual({ sent: [], kept: [] })
    expect(WITHDRAWAL_CHECK_WAIT_MS).toBe(10_000)
  })

  it('a check that passes after the reader left the sheet: the signed request is dropped, and nothing is sent', async () => {
    let answer: (value: null) => void = () => {}
    let checks = 0
    const h = harness({
      // The first check is held; a later one answers at once.
      refusal: () =>
        checks++ === 0
          ? new Promise<null>((resolve) => (answer = resolve))
          : Promise.resolve(null),
    })
    const p = await h.services.prepare(addWithKey, READER)
    const approving = h.services.approve(p, READER)
    await vi.waitFor(() =>
      expect(h.deps.wallet.signTransaction).toHaveBeenCalledTimes(1)
    )
    // The sheet closes here. The check then passes, and the sheet drops
    // what the approval returns (AddMoneyFlow's `sign`).
    answer(null)
    h.services.drop(await approving)
    expect(traces(h)).toEqual({ sent: [], kept: [] })
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
    // Nothing holds the key's setup: a new request goes on.
    const again = await h.services.prepare(addWithKey, READER)
    expect(await code(h.services.approve(again, READER))).toBe('no error')
  })

  it('asks the wallet to sign and nothing else, so only this page can send what it signed', async () => {
    const h = harness()
    const used = new Set<string>()
    const wallet = h.deps.wallet
    h.deps.wallet = new Proxy(wallet, {
      get(target, name, receiver) {
        used.add(String(name))
        return Reflect.get(target, name, receiver)
      },
    })
    const services = createLiveServices(h.convex, h.deps)
    const p = await services.prepare(moneyOnly, READER)
    await services.approve(p, READER)
    expect([...used].sort()).toEqual(['getConnection', 'signTransaction'])
    // A mobile wallet is asked for the same: a signature on the envelope.
    // No method that signs and sends is requested of any wallet.
    expect(WALLETCONNECT_METHODS).toEqual({
      signXdr: 'stellar_signXDR',
      signMessage: 'stellar_signMessage',
    })
  })

  it('the wallet is asked inside the press: the check at the press is never awaited before it', async () => {
    let answer: (value: null) => void = () => {}
    const h = harness({
      refusal: () => new Promise<null>((resolve) => (answer = resolve)),
    })
    const p = await h.services.prepare(moneyOnly, READER)
    const approving = h.services.approve(p, READER)
    // The check has not answered, and the wallet is already asked.
    await vi.waitFor(() =>
      expect(h.deps.wallet.signTransaction).toHaveBeenCalledTimes(1)
    )
    let settled = false
    void approving.then(() => (settled = true))
    await Promise.resolve()
    await Promise.resolve()
    // Signed, and held back until the check has passed.
    expect(settled).toBe(false)
    answer(null)
    expect(await approving).toMatchObject({ kind: 'tx', signedXdr: 'SIGNED' })
  })

  it('a wallet that declines leaves no unhandled check behind', async () => {
    const h = harness({
      refusal: () => Promise.reject(new Error('the node could not be reached')),
    })
    vi.mocked(h.deps.wallet.signTransaction).mockRejectedValueOnce(
      new Error('declined')
    )
    const p = await h.services.prepare(moneyOnly, READER)
    expect(await code(h.services.approve(p, READER))).not.toBe('no error')
  })
})

describe('asking Quilltip to read the network soon', () => {
  it('asks once, with nothing in the request, and waits for nothing', async () => {
    const h = harness()
    expect(h.services.wake!()).toBeUndefined()
    expect(h.calls).toEqual([
      { name: 'tabs:refreshAfterWalletConfirmation', args: {} },
    ])
  })

  it('tells nobody when an older backend has no such function, or the request cannot be made', async () => {
    // Every rejection nothing took, as the page would report it.
    const unhandled: unknown[] = []
    const note = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', note)
    // A plain function, not a spy: a spy takes the rejections of what it
    // returns, and nothing would be left to see.
    const answering = (answer: () => Promise<unknown>) => {
      const h = harness()
      let asked = 0
      ;(h.convex as { mutation: unknown }).mutation = () => {
        asked += 1
        return answer()
      }
      return { wake: () => h.services.wake!(), asked: () => asked }
    }
    const settled = () => new Promise((done) => setTimeout(done, 0))
    try {
      const missing = answering(() =>
        Promise.reject(
          new Error(
            'Could not find public function for tabs:refreshAfterWalletConfirmation'
          )
        )
      )
      expect(missing.wake()).toBeUndefined()
      expect(missing.asked()).toBe(1)
      await settled()
      expect(unhandled).toEqual([])

      const offline = answering(() =>
        Promise.reject(new TypeError('Failed to fetch'))
      )
      expect(offline.wake()).toBeUndefined()
      await settled()
      expect(unhandled).toEqual([])

      const thrown = answering(() => {
        throw new Error('no client')
      })
      expect(() => thrown.wake()).not.toThrow()
      expect(thrown.asked()).toBe(1)
      await settled()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', note)
    }
  })
})

describe('whose request it is, asked at the press', () => {
  const asked = (session: unknown, page: { retired?: boolean } = {}) => {
    const watchQuery = vi.fn((fn: unknown) => ({
      localQueryResult() {
        expect(getFunctionName(fn as never)).toBe('balance:session')
        if (session instanceof Error) throw session
        return session
      },
    }))
    const { deps } = harness()
    return createLiveServices(
      { ...page, watchQuery } as unknown as ConvexReactClient,
      deps
    ).reader()
  }
  const wallet = { address: READER }

  it('is the client’s latest answer: the account and its linked wallet', () => {
    expect(asked({ userId: 'reader', wallet })).toEqual({
      userId: 'reader',
      address: READER,
    })
  })

  it('is nobody signed out, unlinked, not read, refused or on a page that lost its account', () => {
    expect(asked(null)).toBeNull()
    expect(asked({ userId: 'reader', wallet: null })).toBeNull()
    expect(asked(undefined)).toBeNull()
    expect(asked(new Error('the session ended'))).toBeNull()
    expect(asked({ userId: 'reader', wallet }, { retired: true })).toBeNull()
  })
})

describe('whose request it is, asked again after every wait', () => {
  /** This page's locks: the reader changes as the setup waits for one. */
  const changing = () => {
    const own = browser().open().locks
    const page = { same: true, changes: false }
    const locks = {
      request: (...args: Parameters<typeof own.request>) => {
        if (page.changes) page.same = false
        return own.request(...args)
      },
    } as LockManagerLike
    return { page, locks, still: () => page.same }
  }

  it('asks no wallet when the reader changes while the key’s setup opens', async () => {
    const { page, locks, still } = changing()
    const h = harness({ locks })
    const prepared = await h.services.prepare(addWithKey, READER)
    page.changes = true
    await expect(
      h.services.approve(prepared, READER, undefined, still)
    ).rejects.toBeInstanceOf(ReaderChanged)
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    // The setup is free again: the reader who comes back is not held up.
    Object.assign(page, { same: true, changes: false })
    await h.services.approve(prepared, READER, undefined, still)
    expect(h.deps.wallet.signTransaction).toHaveBeenCalledOnce()
  })

  it('sends nothing when the reader changes before the send, and the key stays unsent', async () => {
    const h = harness()
    const prepared = await h.services.prepare(addWithKey, READER)
    const signed = await h.services.approve(prepared, READER)
    await expect(
      h.services.submit(signed, prepared, () => false)
    ).rejects.toBeInstanceOf(ReaderChanged)
    expect(h.sent).toEqual([])
    const again = await h.services.prepare(addWithKey, READER)
    expect(again.key!.publicKey).toBe(prepared.key!.publicKey)
  })

  it('goes on with a request that is on its way, whoever is signed in', async () => {
    let same = true
    const h = harness({
      context: { currentLedger: 2_000, withdrawUnlockLedger: 2_000 },
    })
    const prepared = await h.services.prepare({ kind: 'withdraw' }, READER)
    const signed = await h.services.approve(prepared, READER)
    const tries = vi
      .fn<LiveDeps['send']>()
      .mockResolvedValueOnce({ status: 'TRY_AGAIN_LATER' })
      .mockResolvedValue({ status: 'PENDING', hash: 'aa'.repeat(32) })
    h.deps.send = tries
    h.deps.wait = async () => {
      same = false
    }
    expect(await h.services.submit(signed, prepared, () => same)).toBe(
      'aa'.repeat(32)
    )
    expect(tries).toHaveBeenCalledTimes(2)
  })
})

describe('the live services stop and retire keys', () => {
  it('stops a key in Quilltip first, then deletes this browser’s copy', async () => {
    const h = harness()
    const key = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 4, publicKey: key.info.publicKey },
    ])
    await h.services.stopKey(4, READER)
    expect(h.calls).toEqual([
      {
        name: 'tabs:prepareRevokeKey',
        args: { keyId: 4, readerAddress: READER },
      },
    ])
    expect(await h.store.get(h.scope, 4)).toBeNull()
  })

  it('keeps the key when Quilltip refuses the stop, in the reader’s words', async () => {
    const h = harness({
      refuse: {
        'tabs:prepareRevokeKey': {
          code: 'TAB_CHAIN_STATE_UNKNOWN',
          message: 'The tab ledger is not in step with the chain.',
        },
      },
    })
    const key = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 4, publicKey: key.info.publicKey },
    ])
    const error = await h.services.stopKey(4, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({
      kind: 'refused',
      message: refusalWords('TAB_CHAIN_STATE_UNKNOWN'),
    })
    expect(await h.store.get(h.scope, 4)).not.toBeNull()
  })

  // The sheet says why a key is not recorded yet, and whether it is still
  // on, from these: an answer that refuses is not the same as none.
  it('tells a refusal of a turn off from no answer', async () => {
    const failure = async (o: Parameters<typeof harness>[0], stop = false) => {
      const { services } = harness(o)
      const error = await (
        stop
          ? services.stopKey(4, READER)
          : services.prepare({ kind: 'turn-off', keyId: 4 }, READER)
      ).catch((e) => e)
      return (error as StepError).failure
    }
    expect(await failure({ silent: 'node' })).toMatchObject({ unreached: true })
    expect(await failure({ silent: 'server' }, true)).toMatchObject({
      unreached: true,
    })
    expect(await failure({ simulation: 'refused' })).toEqual({
      kind: 'refused',
      message: 'Stellar testnet would refuse this request.',
    })
    const high = (FEE_CEILING_STROOPS + BigInt(1)).toString()
    expect(await failure({ fee: high })).toMatchObject({
      kind: 'fee-too-high',
      feeStroops: high,
    })
  })

  it('keeps the key, and says the reader changed, when the server has another wallet', async () => {
    const h = harness({
      refuse: {
        'tabs:prepareRevokeKey': { code: 'TAB_READER_CHANGED', message: '' },
      },
    })
    const key = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 4, publicKey: key.info.publicKey },
    ])
    await expect(h.services.stopKey(4, READER)).rejects.toBeInstanceOf(
      ReaderChanged
    )
    expect(await h.store.get(h.scope, 4)).not.toBeNull()
  })

  it('retires every older key but the new one', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(h.calls).toEqual([
      {
        name: 'tabs:prepareRevokeKey',
        args: { keyId: 1, readerAddress: READER },
      },
    ])
    expect(await h.store.get(h.scope, 1)).toBeNull()
    expect(await h.store.get(h.scope, 2)).not.toBeNull()
  })

  it('never retires a key still confirming for a later request', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    // A later renewal, sent and not yet listed.
    const later = await h.store.generate(h.scope)
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: later.info.publicKey,
        hash: 'h',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(
      await h.store.getByPublicKey(h.scope, later.info.publicKey)
    ).not.toBeNull()
    expect(await h.store.get(h.scope, 1)).toBeNull()
  })

  it('keeps an older key whose stop Quilltip did not confirm, to try again', async () => {
    const h = harness({
      refuse: {
        'tabs:prepareRevokeKey': {
          code: 'TAB_CHAIN_STATE_UNKNOWN',
          message: '',
        },
      },
    })
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(await h.store.get(h.scope, 1)).not.toBeNull()
  })
})

describe('this device’s state', () => {
  const server = (keys: { keyId: number; publicKey: string | null }[] = []) =>
    keys.map((k) => ({
      ...k,
      validUntilLedger: 1_000_000,
      revoked: false,
    }))

  it('reads a key prepared for a review never sent as nothing', async () => {
    const h = harness()
    await h.services.prepare(addWithKey, READER)
    const stop = vi.fn(async () => {})
    const device = await readDevice(h.deps, stop, {
      address: READER,
      serverKeys: server(),
      ledger: { sequence: 1_000, closedAt: NOW },
    })
    expect(device.kind).toBe('none')
  })

  it('reads a sent key as confirming until it is listed, then retires the older one', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
    ])
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.submit(await h.services.approve(p, READER), p)
    const stop = vi.fn(async () => {})
    const ledger = { sequence: 1_000, closedAt: NOW }
    const confirming = await readDevice(h.deps, stop, {
      address: READER,
      serverKeys: server([{ keyId: 1, publicKey: old.info.publicKey }]),
      ledger,
    })
    // The old key still works while the new one is confirmed.
    expect(confirming.kind).toBe('ready')
    expect(stop).not.toHaveBeenCalled()
    // The setup stays until the sent key is bound.
    expect(openScopes(h.deps.locks())).toHaveLength(1)
    const listed = await readDevice(h.deps, stop, {
      address: READER,
      serverKeys: server([
        { keyId: 1, publicKey: old.info.publicKey },
        { keyId: 2, publicKey: p.key!.publicKey },
      ]),
      ledger,
    })
    expect(stop).toHaveBeenCalledWith(1)
    expect(listed).toMatchObject({ kind: 'ready', keyId: 2 })
    // Bound here: the setup ends.
    expect(openScopes(h.deps.locks())).toEqual([])
    expect(await h.store.get(h.scope, 1)).toBeNull()
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })

  it('reads a sent key as pending (confirming) when no other key works', async () => {
    const h = harness()
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.submit(await h.services.approve(p, READER), p)
    const device = await readDevice(
      h.deps,
      vi.fn(async () => {}),
      {
        address: READER,
        serverKeys: server(),
        ledger: { sequence: 1_000, closedAt: NOW },
      }
    )
    expect(device.kind).toBe('pending')
  })
})

describe('the server’s refusals in the reader’s words', () => {
  it('never shows the server’s own message', () => {
    const failure = asStep(
      Object.assign(new Error('x'), {
        data: {
          code: 'TAB_ACCOUNT_OTHER_USER',
          message: 'This address has a tab under another account.',
        },
      })
    ).failure
    expect(failure).toEqual({
      kind: 'refused',
      message: refusalWords('TAB_ACCOUNT_OTHER_USER'),
    })
  })

  it('explains when quick-tip setup refuses the key', () => {
    const error = Object.assign(new Error('setup refused'), {
      data: { code: 'TAB_KEY_UNPROTECTED' },
    })
    expect(asStep(error).failure).toEqual({
      kind: 'refused',
      message: 'Quick tips need a protected key. This key wasn’t accepted.',
    })
  })

  it('uses none of the words readers never see', () => {
    for (const code of [...ADD_MONEY_REFUSAL_CODES, 'SOMETHING_NEW'])
      expect(refusalWords(code)).not.toMatch(/\b(tab|ledger|contract)\b/i)
  })
})

describe('retiring keeps the newest key by the order sent', () => {
  it('keeps the key sent last, whichever page retires', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const first = await h.store.generate(h.scope)
    const second = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: first.info.publicKey },
      { keyId: 3, publicKey: second.info.publicKey },
    ])
    for (const [key, hash] of [
      [first, 'h1'],
      [second, 'h2'],
    ] as const)
      noteSentKey(
        TAB,
        READER,
        {
          publicKey: key.info.publicKey,
          hash,
          maxTime: Math.floor(NOW / 1000) + 300,
        },
        h.storage
      )
    // Retired by the sheet that sent the first key: the second is kept.
    await h.services.retireAfterBind(READER)
    expect(h.calls.map((c) => c.args.keyId).sort()).toEqual([1, 2])
    expect(await h.store.get(h.scope, 3)).not.toBeNull()
  })

  it('never deletes an unbound key that was sent, however late', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    const late = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    // Sent long ago, past its time bound and its grace, never listed.
    noteSentKey(
      TAB,
      READER,
      { publicKey: late.info.publicKey, hash: 'late', maxTime: 0 },
      h.storage
    )
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(
      await h.store.getByPublicKey(h.scope, late.info.publicKey)
    ).not.toBeNull()
  })
})

describe('the notes of sent keys', () => {
  it('drops none, however many requests are waiting', () => {
    const storage = memoryStorage()
    for (let i = 0; i < 25; i++)
      noteSentKey(
        TAB,
        READER,
        {
          publicKey: i.toString(16).padStart(64, '0'),
          hash: `h${i}`,
          maxTime: 0,
        },
        storage
      )
    expect(sentKeyRequests(TAB, READER, storage)).toHaveLength(25)
  })

  it('deletes this browser’s copy after a turn off confirmed on the network', async () => {
    const h = harness()
    const key = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 6, publicKey: key.info.publicKey },
    ])
    await h.services.forgetKey(6, READER)
    expect(await h.store.get(h.scope, 6)).toBeNull()
  })

  it('tells an old price in its own words', () => {
    expect(refusalWords('TAB_PRICE_UNAVAILABLE')).toBe(
      'Dollar amounts are not available right now. Try again in a few minutes.'
    )
  })
})

describe('a browser without locks adds money only', () => {
  it('reads the device as unable to keep a key, for want of locks', async () => {
    const h = harness({ locks: null })
    expect(
      await readDevice(h.deps, async () => null, {
        address: READER,
        serverKeys: [],
        ledger: { sequence: 1_000, closedAt: NOW },
      })
    ).toEqual({
      kind: 'storage-unavailable',
      keyId: null,
      here: [],
      cause: 'no-lock',
    })
  })

  it('makes no key and sends none', async () => {
    const h = harness({ locks: null })
    await expect(h.services.prepare(addWithKey, READER)).rejects.toMatchObject({
      failure: {
        kind: 'refused',
        message: 'This browser cannot use quick tips. An updated browser can.',
        retry: false,
      },
    })
    expect(await h.store.list(h.scope)).toEqual([])
    // A key prepared before the locks went is still never sent.
    const before = harness({ store: h.store, storage: h.storage })
    const p = await before.services.prepare(addWithKey, READER)
    await expect(h.services.approve(p, READER)).rejects.toMatchObject({
      failure: { kind: 'refused' },
    })
    expect(h.sent).toEqual([])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })

  it('still adds money without a key', async () => {
    const h = harness({ locks: null })
    const p = await h.services.prepare(
      { ...addWithKey, withQuickTips: false },
      READER
    )
    expect(p.key).toBeNull()
    expect(
      await h.services.submit(await h.services.approve(p, READER), p)
    ).toBe('aa'.repeat(32))
    expect(h.sent).toHaveLength(1)
  })
})

describe('one key setup at a time per reader', () => {
  const tick = () => new Promise((done) => setTimeout(done, 0))
  /** A wallet whose next signature waits until the test answers it. */
  function heldWallet(h: ReturnType<typeof harness>) {
    let sign: () => void = () => {}
    let decline: () => void = () => {}
    vi.mocked(h.deps.wallet.signTransaction).mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          sign = () => resolve({ signedTxXdr: 'SIGNED' } as never)
          decline = () => reject(new Error('declined'))
        })
    )
    return { sign: () => sign(), decline: () => decline() }
  }
  function twoTabs() {
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    return {
      b,
      one,
      two,
      a: harness({ store, storage: one.storage, locks: one.locks }),
      c: harness({
        store,
        storage: two.storage,
        locks: two.locks,
        hash: 'cc'.repeat(32),
      }),
    }
  }
  /** Lets the page's pending steps run until its wallet is asked. */
  async function untilAsked(h: ReturnType<typeof harness>) {
    const asked = () =>
      vi.mocked(h.deps.wallet.signTransaction).mock.calls.length > 0
    for (let i = 0; i < 100 && !asked(); i++)
      await vi.advanceTimersByTimeAsync(0)
  }
  /** With real timers: waits until the wallet was asked `n` times in all. */
  async function asked(h: ReturnType<typeof harness>, n = 1) {
    const calls = () =>
      vi.mocked(h.deps.wallet.signTransaction).mock.calls.length
    for (let i = 0; i < 500 && calls() < n; i++) await tick()
    expect(calls()).toBeGreaterThanOrEqual(n)
  }
  /** Moves past `ms`, then lets timers set on the way run too. */
  async function pass(ms: number) {
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1)
  }
  const refusedWith = async (promise: Promise<unknown>) =>
    ((await promise.catch((e) => e)) as StepError).failure
  /** All that the sheet says of a refusal, its ending included. */
  const told = async (promise: Promise<unknown>) =>
    failureView(await refusedWith(promise), { balance: null, verb: 'add' })

  it('refuses a second tab while one tab sets up, before its wallet opens', async () => {
    const t = twoTabs()
    const pa = await t.a.services.prepare(addWithKey, READER)
    const pc = await t.c.services.prepare(addWithKey, READER)
    heldWallet(t.a)
    void t.a.services.approve(pa, READER)
    await asked(t.a)
    t.two.sync()
    // Held until the other tab's time bound: Try again opens then.
    expect(await refusedWith(t.c.services.approve(pc, READER))).toEqual({
      kind: 'held-elsewhere',
      until: pa.maxTime * 1000,
    })
    expect(t.c.deps.wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('two tabs that prepare at the same moment send one key', async () => {
    const t = twoTabs()
    const [pa, pc] = await Promise.all([
      t.a.services.prepare(addWithKey, READER),
      t.c.services.prepare(addWithKey, READER),
    ])
    const results = await Promise.allSettled([
      t.a.services.approve(pa, READER).then((s) => t.a.services.submit(s, pa)),
      t.c.services.approve(pc, READER).then((s) => t.c.services.submit(s, pc)),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(t.a.sent.length + t.c.sent.length).toBe(1)
  })

  it('opening the quick tips sheet blocks no other tab', async () => {
    const t = twoTabs()
    // Tab one prepares (the sheet opened) and never approves.
    await t.a.services.prepare(addWithKey, READER)
    const pc = await t.c.services.prepare(addWithKey, READER)
    await t.c.services.submit(await t.c.services.approve(pc, READER), pc)
    expect(t.c.sent).toHaveLength(1)
  })

  it('a reader who leaves while the wallet is open blocks nothing once the page is gone', async () => {
    const t = twoTabs()
    const pa = await t.a.services.prepare(addWithKey, READER)
    heldWallet(t.a)
    void t.a.services.approve(pa, READER).catch(() => {})
    await asked(t.a)
    t.one.close()
    t.two.sync()
    expect(sentKeyRequests(TAB, READER, t.two.storage)).toEqual([])
    const pc = await t.c.services.prepare(addWithKey, READER)
    await t.c.services.submit(await t.c.services.approve(pc, READER), pc)
    expect(t.c.sent).toHaveLength(1)
  })

  it('a wallet prompt that never answers ends the setup at its time bound', async () => {
    let now = NOW
    const t = twoTabs()
    t.a.deps.now = () => now
    t.c.deps.now = () => now
    const pa = await t.a.services.prepare(addWithKey, READER)
    heldWallet(t.a)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      void t.a.services.approve(pa, READER).catch(() => {})
      await untilAsked(t.a)
      now = pa.maxTime * 1000
      await pass(pa.maxTime * 1000 - NOW + 1)
    } finally {
      vi.useRealTimers()
    }
    const pc = await t.c.services.prepare(addWithKey, READER)
    await t.c.services.submit(await t.c.services.approve(pc, READER), pc)
    expect(t.c.sent).toHaveLength(1)
  })

  it('a late signature after the deadline sends nothing, even with the device clock ahead, and says it came too late', async () => {
    // The device clock runs 2 minutes ahead of the ledger.
    let now = NOW + 120_000
    const page = browser().open()
    const h = harness({
      locks: page.locks,
      now: () => now,
      ledgerBehind: 120_000,
    })
    const p = await h.services.prepare(addWithKey, READER)
    const wallet = heldWallet(h)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let approving: Promise<unknown>
    try {
      approving = h.services.approve(p, READER)
      await untilAsked(h)
      // The ledger reaches the time bound: the setup ends.
      now = p.maxTime * 1000 + 120_000
      await pass(p.maxTime * 1000 - NOW + 1)
    } finally {
      vi.useRealTimers()
    }
    wallet.sign()
    const signed = (await approving!) as Awaited<
      ReturnType<typeof h.services.approve>
    >
    expect(await told(h.services.submit(signed, p))).toEqual({
      body: 'The approval came back too late. Try again and approve within a few minutes. No money was sent.',
      action: 'try-again',
    })
    expect(h.sent).toEqual([])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })

  it('a deadline that passes while the note waits for the reader’s lock writes nothing and sends nothing', async () => {
    let now = NOW
    const page = browser().open()
    const other = browser()
    void other
    const h = harness({ locks: page.locks, now: () => now })
    const p = await h.services.prepare(addWithKey, READER)
    const signed = await h.services.approve(p, READER)
    // Another flow of this page holds the reader's lock for a moment.
    let thaw: () => void = () => {}
    void page.locks.request(
      readerKeysLock(TAB, READER),
      {},
      () => new Promise<void>((done) => (thaw = done))
    )
    const sending = h.services.submit(signed, p)
    await tick()
    // The time bound passes while the note waits.
    now = p.maxTime * 1000 + 1
    thaw()
    expect(await code(sending)).toBe('refused')
    expect(h.sent).toEqual([])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })

  it('a confirmed request keeps the setup until its key is bound, so a tab whose storage lags never sends it again', async () => {
    const t = twoTabs()
    t.a.deps.poll = async () => 'SUCCESS'
    const pa = await t.a.services.prepare(addWithKey, READER)
    const pc = await t.c.services.prepare(addWithKey, READER)
    expect(pc.key!.publicKey).toBe(pa.key!.publicKey)
    const hash = await t.a.services.submit(
      await t.a.services.approve(pa, READER),
      pa
    )
    await t.a.services.poll(hash, pa.maxTime, new AbortController().signal)
    // Confirmed, not yet bound: the second tab is refused.
    expect(await code(t.c.services.approve(pc, READER))).toBe('held-elsewhere')
    // Bound: the setup ends, and the bound key is never sent again.
    await t.a.store.bindKeyIds(t.a.scope, [
      { keyId: 5, publicKey: pa.key!.publicKey },
    ])
    await t.a.services.retireAfterBind(READER)
    await tick()
    expect(await code(t.c.services.approve(pc, READER))).toBe('refused')
    expect(t.a.sent.length + t.c.sent.length).toBe(1)
  })

  it('a frozen holder past its recorded deadline is taken over after the longest a setup can last, and its own send is refused', async () => {
    let now = NOW
    const t = twoTabs()
    t.a.deps.now = () => now
    t.c.deps.now = () => now
    const pa = await t.a.services.prepare(addWithKey, READER)
    const wallet = heldWallet(t.a)
    const approving = t.a.services.approve(pa, READER)
    await asked(t.a)
    // Tab one froze: its timers never ran. The recorded deadline passes.
    now = pa.maxTime * 1000 + 1
    t.two.sync()
    // First seen held past its deadline: not taken over yet.
    const early = await t.c.services.prepare(addWithKey, READER)
    // Held until the sighting has passed.
    expect(await refusedWith(t.c.services.approve(early, READER))).toEqual({
      kind: 'held-elsewhere',
      until: now + SETUP_LONGEST_MS,
    })
    now += SETUP_LONGEST_MS
    const pc = await t.c.services.prepare(addWithKey, READER)
    await t.c.services.submit(await t.c.services.approve(pc, READER), pc)
    expect(t.c.sent).toHaveLength(1)
    // Tab one wakes, its wallet answers: nothing is sent from it.
    wallet.sign()
    const signed = await approving
    expect(await code(t.a.services.submit(signed, pa))).toBe('refused')
    expect(t.a.sent).toEqual([])
  })

  it('a page that closes after the note and before the send leaves a setup that reads as confirming, for at most the grace', async () => {
    let now = NOW
    const t = twoTabs()
    t.c.deps.now = () => now
    // The note is written, then the page closes before the send.
    t.a.deps.send = () => new Promise(() => {})
    const pa = await t.a.services.prepare(addWithKey, READER)
    void t.a.services.submit(await t.a.services.approve(pa, READER), pa)
    await tick()
    t.one.close()
    t.two.sync()
    const pc = await t.c.services.prepare(addWithKey, READER)
    // That earlier request can still land, and add its money: the ending
    // speaks of the new one only.
    expect(await told(t.c.services.approve(pc, READER))).toEqual({
      body: 'An earlier request for quick tips on this device is still being confirmed. This new request sent no money.',
      action: 'none',
    })
    // Past the time bound and the grace, a new key may be set up.
    now = pa.maxTime * 1000 + CONFIRM_GRACE_MS + 1
    const later = await t.c.services.prepare(addWithKey, READER)
    expect(later.key!.publicKey).not.toBe(pa.key!.publicKey)
    await t.c.services.submit(await t.c.services.approve(later, READER), later)
    expect(t.c.sent).toHaveLength(1)
  })

  it('a second flow of one page, after the first sent a key, is refused on this page and sends no second key', async () => {
    const page = browser().open()
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const a = harness({ locks: page.locks, storage: page.storage, store })
    const b = harness({
      locks: page.locks,
      storage: page.storage,
      store,
      hash: 'b2'.repeat(32),
    })
    const pa = await a.services.prepare(addWithKey, READER)
    await a.services.submit(await a.services.approve(pa, READER), pa)
    // A reading of this page that is behind offers the setup again.
    const pb = await b.services.prepare(addWithKey, READER)
    expect(await told(b.services.approve(pb, READER))).toEqual({
      body: 'Quick tips are already being set up on this page. Finish that first. This new request sent no money.',
      action: 'none',
    })
    expect(b.deps.wallet.signTransaction).not.toHaveBeenCalled()
    expect(a.sent.length + b.sent.length).toBe(1)
    expect(sentKeyRequests(TAB, READER, page.storage)).toHaveLength(1)
  })

  it('a request approved by another flow of this page opens the setup at the send, and notes it', async () => {
    const page = browser().open()
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const a = harness({ locks: page.locks, storage: page.storage, store })
    const b = harness({ locks: page.locks, storage: page.storage, store })
    const p = await a.services.prepare(addWithKey, READER)
    const signed = await a.services.approve(p, READER)
    a.services.drop(signed)
    await tick()
    // Sent by a flow that did not approve it: its setup opens now.
    await b.services.submit(signed, p)
    expect(b.sent).toHaveLength(1)
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([
      expect.objectContaining({ publicKey: p.key!.publicKey.toLowerCase() }),
    ])
    expect(openScopes(page.locks)).toEqual([
      { tab: TAB, reader: READER, sent: true },
    ])
  })

  it('on a device clock 10 minutes ahead, the rule uses the ledger and the time shown moves by the offset', async () => {
    const b = browser()
    const [holder, page] = [b.open(), b.open()]
    // A tab this page cannot see holds the setup.
    expect(await holdCrossTabLock(setupLock(TAB, READER), holder.locks)).toBe(
      'taken'
    )
    const ahead = 10 * 60_000
    const h = harness({
      locks: page.locks,
      storage: page.storage,
      now: () => NOW + ahead,
      ledgerBehind: ahead,
    })
    const p = await h.services.prepare(addWithKey, READER)
    expect(await refusedWith(h.services.approve(p, READER))).toEqual({
      kind: 'held-elsewhere',
      until: NOW + SETUP_LONGEST_MS + ahead,
    })
    // The sighting is kept in ledger time.
    expect(
      JSON.parse(
        page.storage.getItem(`quilltip-tab-key-setup:${TAB}|${READER}`)!
      ).seenHeldUntil
    ).toBe(NOW + SETUP_LONGEST_MS)
  })

  it('a key noted by another request after prepare is refused before the wallet opens', async () => {
    const h = harness()
    const p = await h.services.prepare(addWithKey, READER)
    // Another page sent it meanwhile; that request can no longer land.
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: p.key!.publicKey.toLowerCase(),
        hash: 'bb'.repeat(32),
        maxTime: Math.floor(NOW / 1000) - 3_600,
      },
      h.storage
    )
    expect(await told(h.services.approve(p, READER))).toEqual({
      body: 'Quick tips are being set up in another Quilltip tab. Finish there, or close that tab. This new request sent no money.',
      action: 'none',
    })
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
  })

  it('a note that cannot be written sends nothing, and says so plainly', async () => {
    const h = harness()
    const p = await h.services.prepare(addWithKey, READER)
    const signed = await h.services.approve(p, READER)
    h.storage.setItem = () => {
      throw new Error('quota')
    }
    expect(await told(h.services.submit(signed, p))).toEqual({
      body: 'This browser could not save what quick tips need. No money was sent.',
      action: 'try-again',
    })
    expect(h.sent).toEqual([])
    // A second failure in a row: this browser cannot save, with no Try
    // again. No other request is under way.
    const q = await h.services.prepare(addWithKey, READER)
    expect(await told(h.services.approve(q, READER))).toEqual({
      body: 'This browser cannot save what quick tips need on this device. Allowing site data for Quilltip, or another browser, may fix this. No money was sent.',
      action: 'none',
    })
    expect(h.sent).toEqual([])
  })

  it('a failed lock request is busy, never “cannot use quick tips”', async () => {
    const page = browser().open()
    const failing: LockManagerLike = {
      request: (name, options, callback) =>
        name === setupLock(TAB, READER)
          ? Promise.reject(new Error('refused'))
          : page.locks.request(name, options, callback),
    }
    const h = harness({ locks: failing, storage: page.storage })
    const p = await h.services.prepare(addWithKey, READER)
    expect(await told(h.services.approve(p, READER))).toEqual({
      body: 'Another Quilltip tab is busy with quick tips. This new request sent no money.',
      action: 'try-again',
    })
  })

  it('a second attempt in one page joins the setup; a late prompt never frees what the other sent', async () => {
    for (const late of ['signs', 'declines'] as const) {
      const page = browser().open()
      const h = harness({ locks: page.locks })
      const p = await h.services.prepare(addWithKey, READER)
      const wallet = heldWallet(h)
      const first = h.services.approve(p, READER)
      await asked(h)
      const signed = await h.services.approve(p, READER)
      await h.services.submit(signed, p)
      if (late === 'signs') {
        wallet.sign()
        h.services.drop(await first)
      } else {
        wallet.decline()
        await first.catch(() => {})
      }
      await tick()
      expect(sentKeyRequests(TAB, READER, h.storage), late).toHaveLength(1)
      expect(page.holding(), late).toContain(setupLock(TAB, READER))
    }
  })

  it('three attempts at one request: the one that sent keeps its note, whatever the others do', async () => {
    const page = browser().open()
    const h = harness({ locks: page.locks })
    const p = await h.services.prepare(addWithKey, READER)
    const w1 = heldWallet(h)
    const one = h.services.approve(p, READER)
    await asked(h, 1)
    const w2 = heldWallet(h)
    const two = h.services.approve(p, READER)
    await asked(h, 2)
    await h.services.submit(await h.services.approve(p, READER), p)
    w1.decline()
    w2.sign()
    await one.catch(() => {})
    h.services.drop(await two)
    await tick()
    expect(sentKeyRequests(TAB, READER, h.storage)).toHaveLength(1)
    expect(h.sent).toHaveLength(1)
  })

  it('two readers never share a setup or a note', async () => {
    const page = browser().open()
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const one = harness({ locks: page.locks, storage: page.storage, store })
    const two = harness({
      locks: page.locks,
      storage: page.storage,
      store,
      connected: OTHER,
      source: OTHER,
      hash: 'dd'.repeat(32),
      context: { readerAddress: OTHER },
    })
    const p1 = await one.services.prepare(addWithKey, READER)
    heldWallet(one)
    void one.services.approve(p1, READER).catch(() => {})
    await asked(one)
    const p2 = await two.services.prepare(addWithKey, OTHER)
    await two.services.submit(await two.services.approve(p2, OTHER), p2)
    expect(two.sent).toHaveLength(1)
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
  })

  it('an earlier version’s tab: its setup lock excludes this one, and its approving note left by a closed page counts as nothing', async () => {
    const t = twoTabs()
    // An earlier version's tab holds the same setup lock name.
    expect(await holdCrossTabLock(setupLock(TAB, READER), t.one.locks)).toBe(
      'taken'
    )
    const pc = await t.c.services.prepare(addWithKey, READER)
    expect(await code(t.c.services.approve(pc, READER))).toBe('held-elsewhere')
    // That tab closes, leaving a note it wrote while a wallet was open.
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: 'ee'.repeat(32),
        hash: 'h-old',
        maxTime: Math.floor(NOW / 1000) + 300,
        approving: true,
      },
      t.two.storage
    )
    t.one.close()
    await tick()
    await t.c.services.submit(await t.c.services.approve(pc, READER), pc)
    expect(t.c.sent).toHaveLength(1)
  })

  it('sign-out waits for a setup whose request may still land, and ends one that sent nothing at once', async () => {
    const page = browser().open()
    const h = harness({ locks: page.locks })
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.submit(await h.services.approve(p, READER), p)
    let settled = false
    const waiting = settleKeySetups(5_000, page.locks).then((landing) => {
      settled = true
      return landing
    })
    await tick()
    expect(settled).toBe(false)
    // The key is bound: the setup ends, and sign-out goes on.
    await h.store.bindKeyIds(h.scope, [
      { keyId: 8, publicKey: p.key!.publicKey },
    ])
    await h.services.retireAfterBind(READER)
    expect(await waiting).toEqual([])
    // A setup that sent nothing ends at once.
    const q = await h.services.prepare(addWithKey, READER)
    heldWallet(h)
    void h.services.approve(q, READER).catch(() => {})
    await asked(h)
    expect(await settleKeySetups(5_000, page.locks)).toEqual([])
    expect(openScopes(page.locks)).toEqual([])
  })
})
