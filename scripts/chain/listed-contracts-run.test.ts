/// <reference types="vite/client" />
/**
 * The scheduled settler run as it is deployed (`tabSettler.settleDue`), on a
 * deployment that lists a second balance contract: which contract it signs
 * for, the time its RPC calls may take, and a withdrawal, which sends from
 * the same Stellar account. Only the RPC is fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Account,
  Address,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  type Transaction,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { api, internal } from '../../convex/_generated/api'
import {
  createBackendRpcClient,
  type GetTransactionResult,
  type RawRpcEvent,
} from '../../convex/lib/chain/rpc'
import {
  EXTRA_CALL_MS,
  EXTRA_TX_WINDOW_SECONDS,
  MAX_SETTLE_BATCH,
  SETTLE_TX_WINDOW_SECONDS,
  settledContract,
  type CycleResult,
} from '../../convex/lib/chain/settler'
import { AUTHOR, OTHER_CONTRACT } from './fixtures'
import { LEDGER, PASSPHRASE, SETTLER, T0, TAB, type T } from './tab-kit'
import {
  BAD_LISTS,
  LIST,
  USDC_TAB,
  XLM_SAC,
  addPair,
  contractEventXdr,
  deployment,
  errors,
  logged,
  nameOf,
  paidEvent,
  pass,
  run,
  settlementsOf,
  voucherOf,
  withTwoContracts,
} from './two-contract-kit'

vi.mock('../../convex/lib/chain/rpc', { spy: true })
withTwoContracts()
beforeEach(() => {
  vi.stubEnv('TAB_WITHDRAW_ENABLED', 'true')
  vi.stubGlobal('fetch', async () => {
    throw new Error('Unexpected network call')
  })
})

const CREDIT = BigInt(975_000)

type Sent = {
  /** Such as `usdc settle`. */
  call: string
  hash: string
  envelope: string
  /** Seconds from the send to the end of its time bounds. */
  window: number
}

const callOf = (tx: Parameters<rpc.Server['simulateTransaction']>[0]) => {
  const op = (tx as Transaction).operations[0]
  if (
    op?.type !== 'invokeHostFunction' ||
    op.func.type !== 'hostFunctionTypeInvokeContract'
  )
    throw new Error('Unexpected operation')
  return op.func.invokeContract
}

/** An RPC for both contracts. A sent call lands unless `stuck` names it. */
function fakeNetwork(t: T) {
  const net = {
    ledger: LEDGER,
    stuck: new Set<string>(),
    sends: [] as Sent[],
    /** The time limit of the server that each `getAccount` came from. */
    limits: [] as Array<number | undefined>,
    health: 0,
    /** Runs before the n-th health answer, from 1, and before each lookup. */
    onHealth: undefined as ((n: number) => Promise<never> | void) | undefined,
    onLookup: undefined as (() => Promise<never> | void) | undefined,
    later(seconds: number) {
      pass(seconds * 1000)
      net.ledger += Math.ceil(seconds / 5)
    },
  }
  const landed = new Map<string, { ledger: number; events: string[] }>()
  const window = () => ({
    latestLedger: net.ledger,
    latestLedgerCloseTime: Math.floor(Date.now() / 1000),
    oldestLedger: LEDGER - 1_000,
    oldestLedgerCloseTime: T0 / 1000 - 5_000,
  })
  const eventsOf = async (call: string, hash: string) => {
    if (call === 'xlm claim')
      return [
        contractEventXdr(TAB, {
          topic: [
            nativeToScVal('claimed', { type: 'symbol' }).toXDR('base64'),
            nativeToScVal(AUTHOR, { type: 'address' }).toXDR('base64'),
          ],
          value: nativeToScVal(
            { amount: CREDIT },
            { type: { amount: ['symbol', 'i128'] } }
          ).toXDR('base64'),
        } as RawRpcEvent),
      ]
    return run(t, async ({ db }) => {
      const row = (await db.query('tabSettlements').collect()).find(
        (s) => s.txHash === hash
      )!
      const vouchers = await Promise.all(row.voucherIds.map((id) => db.get(id)))
      return vouchers.map((v) =>
        paidEvent(row.tabContractId!, {
          reader: v!.readerAddress,
          writer: v!.writerAddress,
          keyId: v!.keyId,
          cumulative: BigInt(v!.cumulative),
        })
      )
    })
  }
  vi.mocked(createBackendRpcClient).mockReturnValue({
    getHealth: async () => {
      net.health++
      await net.onHealth?.(net.health)
      return { ...window(), status: 'healthy', ledgerRetentionWindow: 1_000 }
    },
    getTransaction: async (txHash: string) => {
      await net.onLookup?.()
      const found = landed.get(txHash)
      return {
        ...window(),
        status: found ? 'SUCCESS' : 'NOT_FOUND',
        txHash,
        ledger: found?.ledger ?? null,
        createdAt: null,
        applicationOrder: null,
        feeBump: false,
        contractEventsXdr: found ? [found.events] : [],
        resultXdr: null,
      } satisfies GetTransactionResult
    },
  } as unknown as ReturnType<typeof createBackendRpcClient>)

  const server = rpc.Server.prototype
  vi.spyOn(server, 'getAccount').mockImplementation(async function (
    this: rpc.Server,
    source: string
  ) {
    net.limits.push(this.httpClient.defaults.timeout)
    return new Account(source, '42')
  })
  vi.spyOn(server, 'getAccountEntry').mockResolvedValue({
    balance: BigInt(900_000_000),
  } as unknown as Awaited<ReturnType<rpc.Server['getAccountEntry']>>)
  vi.spyOn(server, 'simulateTransaction').mockImplementation(async (tx) => {
    const name = String(callOf(tx).functionName)
    const config = { token: XLM_SAC, treasury: OTHER_CONTRACT }
    const field: ['symbol', 'address'] = ['symbol', 'address']
    return {
      id: 'fixture',
      latestLedger: net.ledger,
      _parsed: true,
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee(BigInt(8_156)),
      minResourceFee: '8156',
      result: {
        auth: [],
        retval:
          name === 'config'
            ? nativeToScVal(config, { type: { token: field, treasury: field } })
            : nativeToScVal(CREDIT, { type: 'i128' }),
      },
    } as unknown as rpc.Api.SimulateTransactionSuccessResponse
  })
  vi.spyOn(server, 'sendTransaction').mockImplementation(async (tx) => {
    const { contractAddress, functionName } = callOf(tx)
    const hash = Buffer.from(tx.hash()).toString('hex')
    const on = Address.fromScAddress(contractAddress).toString()
    const call = `${nameOf(on)} ${String(functionName)}`
    if (!net.stuck.has(call)) {
      const events = await eventsOf(call, hash)
      landed.set(hash, { ledger: net.ledger, events })
    }
    net.sends.push({
      call,
      hash,
      envelope: tx.toXDR(),
      window:
        Number((tx as Transaction).timeBounds!.maxTime) - Date.now() / 1000,
    })
    return {
      status: 'PENDING',
      hash,
      latestLedger: net.ledger,
      latestLedgerCloseTime: Math.floor(Date.now() / 1000),
    }
  })
  return Object.assign(net, {
    calls: () => net.sends.map((s) => s.call),
  })
}

type RunResult = CycleResult & { reason?: string }

/** The real clock's: the fake one is put in place before each test. */
const realTimeout = setTimeout

/**
 * One run of the action. When it waits, for its next look at a transaction
 * or for a call that does not answer, the fake clock goes to the end of that
 * wait; nothing else takes time.
 */
async function settle(t: T, args: { requested?: boolean } = {}) {
  let done = false
  const running = (
    t.action(internal.tabSettler.settleDue, args) as Promise<RunResult>
  ).finally(() => {
    done = true
  })
  while (!done) {
    await new Promise((resolve) => realTimeout(resolve, 0))
    if (!done && vi.getTimerCount()) await vi.advanceTimersToNextTimerAsync()
  }
  return running
}

/** A writer with a verified wallet who asks for a withdrawal. */
async function aWithdrawal(t: T) {
  await t.mutation(internal.tabWithdraw.setAllowance, {
    granted: 5,
    userId: null,
  })
  const { userId, sessionId } = await run(t, async ({ db }) => {
    const userId = await db.insert('users', {
      username: 'writer',
      createdAt: T0,
      updatedAt: T0,
      stellarAddress: AUTHOR,
      stellarAddressVerifiedAt: T0,
      stellarAddressVerifiedNetwork: PASSPHRASE,
    })
    const sessionId = await db.insert('authSessions', {
      userId,
      expirationTime: T0 + 3_600_000,
    })
    return { userId, sessionId }
  })
  const writer = t.withIdentity({ subject: `${userId}|${sessionId}` })
  const { jobId } = await writer.mutation(api.tabWithdraw.request, {
    address: AUTHOR,
    expectedUserId: userId,
  })
  // The run the request schedules: each test starts its own.
  vi.clearAllTimers()
  return () =>
    run(t, async ({ db }) => (await db.get(jobId!))!).then((job) => job.state)
}

// ---------------------------------------------------------------------------

describe('a scheduled run', () => {
  it('signs one settlement for each listed contract, XLM first', async () => {
    const t = await deployment()
    const net = fakeNetwork(t)
    const usdc = await addPair(t, USDC_TAB)
    const xlm = await addPair(t, TAB)
    expect(await settle(t)).toMatchObject({
      status: 'confirmed',
      settled: 1,
      extras: [{ tabContractId: USDC_TAB, status: 'confirmed', settled: 1 }],
    })
    expect(net.sends).toMatchObject([
      { call: 'xlm settle', window: SETTLE_TX_WINDOW_SECONDS },
      { call: 'usdc settle', window: EXTRA_TX_WINDOW_SECONDS },
    ])
    expect(net.sends.map((s) => settledContract(s.envelope))).toEqual([
      TAB,
      USDC_TAB,
    ])
    // Both are signed by the one settler account.
    for (const { envelope } of net.sends) {
      const tx = TransactionBuilder.fromXDR(envelope, PASSPHRASE) as Transaction
      expect(tx.source).toBe(SETTLER.publicKey())
      expect(
        SETTLER.verify(
          tx.hash(),
          tx.signatures[0]!.signature as unknown as Buffer
        )
      ).toBe(true)
    }
    for (const pair of [xlm, usdc])
      expect((await voucherOf(t, pair)).settleQueue).toBe('done')
  })

  it.each(['', undefined, ...BAD_LISTS])(
    'settles XLM as ever with %j as the list',
    async (list) => {
      const settled = async (value: string | undefined) => {
        vi.setSystemTime(T0)
        vi.stubEnv('BALANCE_CONTRACTS', value)
        const t = await deployment()
        const net = fakeNetwork(t)
        await addPair(t, USDC_TAB)
        await addPair(t, TAB)
        const spy = errors()
        const result = await settle(t)
        expect(spy).not.toHaveBeenCalled()
        return { result, calls: net.calls(), health: net.health }
      }
      const { result, calls, health } = await settled(list)
      expect(result).toMatchObject({ status: 'confirmed', settled: 1 })
      expect(result).not.toHaveProperty('extras')
      expect(calls).toEqual(['xlm settle'])
      // At the start, and beside the lookup of the XLM transaction.
      expect(health).toBe(2)
    }
  )

  it('asks for no run of its own for USDC pairs left due', async () => {
    const t = await deployment()
    const net = fakeNetwork(t)
    for (let i = 0; i < MAX_SETTLE_BATCH + 1; i++) await addPair(t, USDC_TAB)
    expect(await settle(t, { requested: true })).toMatchObject({
      status: 'nothing_due',
      extras: [{ status: 'confirmed', settled: MAX_SETTLE_BATCH }],
    })
    expect(net.calls()).toEqual(['usdc settle'])
    const scheduled = await run(t, ({ db }) =>
      db.system.query('_scheduled_functions').collect()
    )
    expect(scheduled).toEqual([])
  })
})

// ---------------------------------------------------------------------------

describe('an RPC call for USDC', () => {
  const never = () => new Promise<never>(() => {})

  it('has a limit of 5 seconds, and one for XLM has none, as before', async () => {
    const t = await deployment()
    const net = fakeNetwork(t)
    await addPair(t, TAB)
    await addPair(t, USDC_TAB)
    await settle(t)
    // A simulation and a signing for each contract.
    expect(net.limits.slice(0, 2).map((ms) => ms ?? 0)).toEqual([0, 0])
    expect(net.limits.slice(2)).toEqual([EXTRA_CALL_MS, EXTRA_CALL_MS])
    expect(EXTRA_CALL_MS).toBe(5_000)
  })

  it('that does not answer ends the USDC cycle alone: the first call', async () => {
    const t = await deployment()
    const net = fakeNetwork(t)
    const usdc = await addPair(t, USDC_TAB)
    const spy = errors()
    net.onHealth = (n) => (n === 2 ? never() : undefined)
    expect(await settle(t)).toMatchObject({
      status: 'nothing_due',
      extras: [{ tabContractId: USDC_TAB, status: 'error' }],
    })
    expect(Date.now() - T0).toBe(EXTRA_CALL_MS)
    expect(logged(spy)).toEqual([
      {
        code: 'TAB_SETTLER_RUN_FAILED',
        tabContractId: USDC_TAB,
        message: 'RPC getHealth took more than 5000 ms',
      },
    ])
    expect((await voucherOf(t, usdc)).settleQueue).toBe('ready')
    net.onHealth = undefined
    expect(await settle(t)).toMatchObject({
      extras: [{ status: 'confirmed' }],
    })
  })

  it('that does not answer leaves a sent transaction to the next run', async () => {
    const t = await deployment()
    const net = fakeNetwork(t)
    const usdc = await addPair(t, USDC_TAB)
    net.onLookup = never
    expect(await settle(t)).toMatchObject({
      status: 'nothing_due',
      extras: [{ status: 'pending' }],
    })
    expect(Date.now() - T0).toBeLessThan(35_000)
    net.onLookup = undefined
    expect(await settle(t)).toMatchObject({ resumed: 1, extras: [{}] })
    expect((await voucherOf(t, usdc)).settleQueue).toBe('done')
    expect(net.calls()).toEqual(['usdc settle'])
  })
})

// ---------------------------------------------------------------------------

describe('a withdrawal', () => {
  it('sends the same envelope whether a USDC contract is listed or not, and USDC waits', async () => {
    const sent = async (list: string) => {
      vi.setSystemTime(T0)
      vi.stubEnv('BALANCE_CONTRACTS', list)
      const t = await deployment()
      const net = fakeNetwork(t)
      const usdc = await addPair(t, USDC_TAB)
      const state = await aWithdrawal(t)
      const result = await settle(t)
      expect(result.status).toBe('pending')
      expect(await state()).toBe('prepared')
      expect((await voucherOf(t, usdc)).settleQueue).toBe('ready')
      return { result, sends: net.sends, t, net, state }
    }
    const without = await sent('')
    expect(without.sends.map((s) => s.call)).toEqual(['xlm claim'])
    const listed = await sent(LIST)
    expect(listed.sends).toEqual(without.sends)
    expect(listed.result).toEqual({
      ...without.result,
      extras: [
        expect.objectContaining({ tabContractId: USDC_TAB, status: 'waiting' }),
      ],
    })
    // The next run proves the withdrawal, then settles USDC.
    expect(await settle(listed.t)).toMatchObject({
      extras: [{ status: 'confirmed' }],
    })
    expect(await listed.state()).toBe('awaiting_index')
    expect(listed.net.calls()).toEqual(['xlm claim', 'usdc settle'])
  })

  it.each([
    ['lands', 0, 'CONFIRMED'],
    ['runs out of time', 100, 'EXPIRED'],
  ])(
    'waits for an open USDC transaction, and sends once that one %s',
    async (_how, seconds, ended) => {
      const t = await deployment()
      const net = fakeNetwork(t)
      await addPair(t, USDC_TAB)
      net.stuck.add('usdc settle')
      expect(await settle(t)).toMatchObject({
        extras: [{ status: 'pending' }],
      })
      const [open] = await settlementsOf(t)
      expect(open).toMatchObject({
        tabContractId: USDC_TAB,
        status: 'SUBMITTED',
      })
      const state = await aWithdrawal(t)
      const spy = errors()
      if (!seconds) net.stuck.clear()
      // This run sends the open transaction again: it is not a new one.
      expect(await settle(t)).toMatchObject({
        status: 'pending',
        settlementId: open!._id,
        extras: [{ status: 'waiting' }],
      })
      expect(logged(spy)).toEqual([
        {
          code: 'TAB_SETTLER_WAITING',
          tabContractId: USDC_TAB,
          settlementId: open!._id,
          maxTime: open!.maxTime,
        },
      ])
      expect(net.calls()).toEqual(['usdc settle', 'usdc settle'])
      expect(net.sends[1]!.envelope).toBe(net.sends[0]!.envelope)
      expect(await state()).toBe('queued')
      net.later(seconds)
      expect(await settle(t)).toMatchObject({ status: 'pending' })
      expect(net.calls().slice(2)).toEqual(['xlm claim'])
      expect((await settlementsOf(t))[0]!.status).toBe(ended)
      expect(await state()).toBe('prepared')
      await settle(t)
      expect(await state()).toBe('awaiting_index')
    }
  )

  it('with its own transaction open goes before USDC until that one ends', async () => {
    const t = await deployment()
    const net = fakeNetwork(t)
    net.stuck.add('xlm claim')
    await addPair(t, USDC_TAB)
    const state = await aWithdrawal(t)
    for (let i = 0; i < 2; i++)
      expect(await settle(t)).toMatchObject({
        status: 'pending',
        extras: [{ status: 'waiting' }],
      })
    net.later(100)
    expect(await settle(t)).toMatchObject({
      status: 'nothing_due',
      extras: [{ status: 'confirmed' }],
    })
    expect(net.calls()).toEqual(['xlm claim', 'xlm claim', 'usdc settle'])
    expect(await state()).toBe('not_sent')
  })
})
