import {
  Account,
  Networks,
  SorobanDataBuilder,
  xdr,
  nativeToScVal,
  scValToNative,
  type Transaction,
} from '@stellar/stellar-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcLike } from '@/lib/stellar/v2/tx'
import { liveTabSend } from '@/lib/tab-ui/liveSend'
import {
  depositWithdrawalRefusal,
  readDepositWithdrawal,
} from '@/lib/tab-ui/depositWithdrawal'
import type { TabCallRequest } from '@/lib/tab-ui/types'
import { READER, TAB } from '../tab/helpers'

const wallet = vi.hoisted(() => ({
  signTransaction: vi.fn(async (signedTxXdr: string) => ({ signedTxXdr })),
}))
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet }))
vi.mock('@/lib/stellar/v2/config', () => ({
  v2Config: () => ({ tokenContractId: 'CTOKEN' }),
}))
afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

const wait = 51900
const key = { publicKey: 'ab'.repeat(32), validUntil: 400, spendLimit: '100' }
function account(unlock: number) {
  return nativeToScVal(
    { balance: BigInt(1000), next_key_id: 1, withdraw_unlock: unlock },
    {
      type: {
        balance: ['symbol', 'i128'],
        next_key_id: ['symbol', 'u32'],
        withdraw_unlock: ['symbol', 'u32'],
      },
    }
  )
}
function simulation(retval: xdr.ScVal, latestLedger = 60) {
  return {
    id: '1',
    latestLedger,
    _parsed: true as const,
    events: [],
    transactionData: new SorobanDataBuilder(),
    minResourceFee: '0',
    result: { auth: [], retval },
  }
}
function probe(
  call: TabCallRequest['call'],
  view: () => unknown,
  simulationLedger = 60
) {
  const steps: string[] = []
  const sendTransaction = vi.fn(async () => ({
    hash: '',
    status: 'PENDING' as const,
    latestLedger: 61,
    latestLedgerCloseTime: 3_000,
  }))
  const beforeSend = vi.fn(async () => {})
  const reads: Transaction[] = []
  let first = true
  const server: RpcLike = {
    getAccount: async (id) => new Account(id, '10'),
    simulateTransaction: async (tx) => {
      if (first) {
        first = false
        return simulation(xdr.ScVal.scvVoid(), simulationLedger)
      }
      reads.push(tx as Transaction)
      return (await view()) as Awaited<
        ReturnType<RpcLike['simulateTransaction']>
      >
    },
    sendTransaction,
    getTransaction: vi.fn(),
  }
  const result = liveTabSend(
    () => server,
    {
      call,
      source: READER,
      networkPassphrase: Networks.TESTNET,
      tabContractId: TAB,
      maxTime: 2_000_000_000,
    },
    (step) => steps.push(step),
    beforeSend
  )
  return { result, reads, steps, sendTransaction, beforeSend }
}

describe('withdrawal consent before the wallet signs a deposit', () => {
  it('distinguishes a different wait from an unavailable read for a new review', async () => {
    const input = {
      reader: READER,
      tabContractId: TAB,
      networkPassphrase: Networks.TESTNET,
      simulationLedger: 60,
    }
    const server = {
      simulateTransaction: async () => simulation(account(wait)),
    }
    expect(await readDepositWithdrawal(server, input)).toEqual({
      ok: true,
      account: true,
      unlockLedger: wait,
    })
    // The withdrawal can have started, moved or ended: the words name all.
    expect(await depositWithdrawalRefusal(server, input)).toEqual({
      reason: 'changed',
      message:
        'A withdrawal of your balance just started, changed or ended. Check your balance before you try again.',
    })
    expect(
      await depositWithdrawalRefusal(server, { ...input, simulationLedger: 61 })
    ).toMatchObject({ reason: 'unavailable' })
    expect(
      await depositWithdrawalRefusal(server, {
        ...input,
        simulationLedger: NaN,
      })
    ).toMatchObject({ reason: 'unavailable' })
  })
  it('tells a reader with no account from one with no wait, and lets both deposit', async () => {
    const input = {
      reader: READER,
      tabContractId: TAB,
      networkPassphrase: Networks.TESTNET,
      simulationLedger: 60,
    }
    for (const [view, answer, refusal] of [
      [xdr.ScVal.scvVoid(), { account: false, unlockLedger: null }, null],
      [account(0), { account: true, unlockLedger: null }, null],
      [
        account(wait),
        { account: true, unlockLedger: wait },
        { reason: 'changed' },
      ],
    ] as const) {
      const server = { simulateTransaction: async () => simulation(view) }
      expect(await readDepositWithdrawal(server, input)).toEqual({
        ok: true,
        ...answer,
      })
      const refused = await depositWithdrawalRefusal(server, input)
      if (refusal) expect(refused).toMatchObject(refusal)
      else expect(refused).toBeNull()
    }
  })
  const add = { method: 'deposit', amount: '100' } as const
  const open = { method: 'open_session', amount: '100', key } as const
  for (const call of [add, open]) {
    it(
      'stops ' +
        call.method +
        ' against a stale open balance before the prompt',
      async () => {
        const p = probe(call, () => simulation(account(wait)))
        await expect(p.result).rejects.toThrow(/withdrawal/)
        expect(p.steps).toEqual(['simulating'])
        expect(wallet.signTransaction).not.toHaveBeenCalled()
        expect(p.beforeSend).not.toHaveBeenCalled()
        expect(p.sendTransaction).not.toHaveBeenCalled()
      }
    )
  }
  for (const [label, approve, live] of [
    ['no tab', undefined, null],
    ['no wait', undefined, 0],
    ['explicit cancellation', wait, wait],
  ] as const) {
    it(
      'allows ' + label + ' with one read of this account and one prompt',
      async () => {
        const p = probe({ ...add, cancelUnlockLedger: approve }, () =>
          simulation(live === null ? xdr.ScVal.scvVoid() : account(live), 61)
        )
        await expect(p.result).resolves.toMatchObject({ status: 'sent' })
        expect(p.steps).toEqual(['simulating', 'signing', 'sending'])
        expect(wallet.signTransaction).toHaveBeenCalledOnce()
        expect(p.beforeSend).toHaveBeenCalledOnce()
        expect(p.sendTransaction).toHaveBeenCalledOnce()
        expect(p.reads).toHaveLength(1)
        const op = p.reads[0]!.operations[0]!
        if (
          op.type !== 'invokeHostFunction' ||
          op.func.type !== 'hostFunctionTypeInvokeContract'
        )
          throw Error('expected contract view')
        const invoke = op.func.invokeContract
        expect(invoke.functionName.toString()).toBe('account')
        expect(
          scValToNative(xdr.ScVal.scvAddress(invoke.contractAddress))
        ).toBe(TAB)
        expect(scValToNative(invoke.args[0]!)).toBe(READER)
        expect(p.reads[0]!.networkPassphrase).toBe(Networks.TESTNET)
      }
    )
  }
  it.each([wait + 1, 0, null])(
    'never transfers agreement to another or missing wait (%s)',
    async (live) => {
      const p = probe({ ...add, cancelUnlockLedger: wait }, () =>
        simulation(live === null ? xdr.ScVal.scvVoid() : account(live))
      )
      await expect(p.result).rejects.toThrow(/withdrawal/)
      expect(wallet.signTransaction).not.toHaveBeenCalled()
    }
  )
  it.each([
    ['older read', () => simulation(account(0), 59)],
    ['missing ledger', () => simulation(account(0), 0)],
    ['bad value', () => simulation(xdr.ScVal.scvU32(0))],
    [
      'missing unlock',
      () => simulation(nativeToScVal({ balance: BigInt(100) })),
    ],
    [
      'restore',
      () => ({
        ...simulation(account(0)),
        restorePreamble: { transactionData: new SorobanDataBuilder() },
      }),
    ],
    [
      'network failure',
      () => {
        throw new Error('network failure')
      },
    ],
    ['simulation error', () => ({ latestLedger: 65, error: 'RPC failure' })],
  ] as const)('stops a %s with a way back', async (_, read) => {
    const p = probe(add, read)
    await expect(p.result).rejects.toThrow(/couldn’t check/)
    expect(p.steps).toEqual(['simulating'])
    expect(wallet.signTransaction).not.toHaveBeenCalled()
    expect(p.sendTransaction).not.toHaveBeenCalled()
  })
  it('does not wait forever for a silent network', async () => {
    vi.useFakeTimers()
    const p = probe(add, () => new Promise(() => {}))
    const stopped = expect(p.result).rejects.toThrow(/couldn’t check/)
    await vi.advanceTimersByTimeAsync(15_000)
    await stopped
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })
  it.each([{ method: 'withdraw_start' }, { ...open, amount: '0' }] as const)(
    'keeps $method without a deposit to one simulation',
    async (call) => {
      const p = probe(call, () => {
        throw new Error('unexpected extra read')
      })
      await expect(p.result).resolves.toMatchObject({ status: 'sent' })
      expect(p.reads).toHaveLength(0)
      expect(wallet.signTransaction).toHaveBeenCalledOnce()
    }
  )
})
