/// <reference types="vite/client" />
import {
  Account,
  Asset,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { WithdrawalChange } from '../../convex/schema/tabWithdrawals'
import type { MutationCtx } from '../../convex/_generated/server'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import {
  networkIdOf,
  voucherPayloadBytes,
} from '../../convex/lib/chain/voucher'
import { ingestEvents } from '../../convex/lib/chain/indexerStore'
import { withdrawalWorker } from '../../convex/lib/chain/withdrawalWorker'
import {
  createBackendRpcClient,
  parseGetTransaction,
  type GetHealthResult,
} from '../../convex/lib/chain/rpc'
import schema from '../../convex/schema'
import { rpcEventId } from './coreEvents'
import { AUTHOR, CORE, OTHER_AUTHOR, OTHER_CONTRACT } from './fixtures'

vi.mock('../../convex/lib/chain/rpc', { spy: true })
const modules = import.meta.glob('../../convex/**/*.ts')
const EPOCH = 'testnet-withdrawals'
const TAB = CORE
const TOKEN = Asset.native().contractId(Networks.TESTNET)
const NOW = Date.UTC(2026, 11, 12, 12)
const LEDGER = 7_000_000
const SETTLER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(79))
const AMOUNT = BigInt(975_000)
const REFILL = AMOUNT + BigInt(2_000)

type T = ReturnType<typeof convexTest<typeof schema.tables>>
type FinishMode = 'paid' | 'failed' | 'empty'
type Tx = { envelope: string; hash: string; sentAt: number; maxTime: number }
const OUTSIDE = 'ab'.repeat(32)

function topic(value: string, type: 'symbol' | 'address') {
  return nativeToScVal(value, { type })
}

function claimEvent(amount: bigint, address = AUTHOR, name = 'claimed') {
  const data = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: topic('amount', 'symbol'),
      val: nativeToScVal(amount, { type: 'i128' }),
    }),
  ])
  const topics = [topic(name, 'symbol'), topic(address, 'address')]
  return { data, topics }
}

function claimEventXdr(
  amount: bigint,
  address = AUTHOR,
  contract = TAB,
  name = 'claimed'
) {
  const { data, topics } = claimEvent(amount, address, name)
  return new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(contract)),
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
  }).toXdr('base64')
}

async function seedWriter(t: T, address = AUTHOR, name = 'writer') {
  const ids = await t.run(async (ctx: MutationCtx) => {
    const userId = await ctx.db.insert('users', {
      username: name,
      createdAt: NOW,
      updatedAt: NOW,
      stellarAddress: address,
      stellarAddressVerifiedAt: NOW,
      stellarAddressVerifiedNetwork: Networks.TESTNET,
    })
    const sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: NOW + 60_000,
    })
    return { userId, sessionId }
  })
  return {
    ...ids,
    client: t.withIdentity({ subject: `${ids.userId}|${ids.sessionId}` }),
  }
}

async function fixture(granted = 2, address = AUTHOR) {
  const t = convexTest(schema, modules)
  const writer = await seedWriter(t, address)
  await t.run(async (ctx) => {
    await ctx.db.insert('chainCursor', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      lastLedger: LEDGER,
      lastLedgerCloseTime: NOW / 1000,
      latestLedger: LEDGER,
      oldestLedger: LEDGER - 100,
      lagLedgers: 0,
      status: 'OK',
      updatedAt: NOW,
    })
  })
  if (granted) {
    await t.mutation(internal.tabWithdraw.setAllowance, {
      granted,
      userId: null,
    })
  }
  return {
    t,
    writer,
    request: () =>
      writer.client.mutation(api.tabWithdraw.request, {
        address,
        expectedUserId: writer.userId,
      }),
    status: (jobId?: Id<'tabWithdrawals'> | null) =>
      writer.client.query(api.tabWithdraw.status, jobId ? { jobId } : {}),
    allowance: () => t.query(internal.tabWithdraw.allowance, {}),
    run: (args: { withdrawalWake?: boolean } = {}) =>
      t.action(internal.tabSettler.settleDue, args),
  }
}

async function indexedCredit(
  t: T,
  userId: Id<'users'>,
  address: string,
  amount: bigint
) {
  return t.run(async (ctx) => {
    const tabAccountId = await ctx.db.insert('tabAccounts', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      userId,
      readerAddress: OTHER_AUTHOR,
      status: 'OPEN',
      confirmedBalance: '0',
      outstanding: '0',
      acceptedToday: '0',
      acceptedDay: '2026-12-12',
      settledSinceBalance: [],
      pendingKeys: [],
      createdAt: NOW,
      updatedAt: NOW,
    })
    return ctx.db.insert('tabVouchers', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabAccountId,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      readerAddress: OTHER_AUTHOR,
      writerAddress: address,
      authorId: userId,
      keyId: 0,
      cumulative: amount.toString(),
      receiptsRoot: '',
      leafHashes: [],
      signature: '',
      acceptance: { acceptor: '', signature: '' },
      seq: 1,
      paidOnChain: amount.toString(),
      unsettled: false,
      state: 'ACTIVE',
      settleQueue: 'done',
      earnedNet: amount.toString(),
      pendingNet: '0',
      acceptedAt: NOW,
      updatedAt: NOW,
    })
  })
}

async function seedDueVoucher(t: T, userId: Id<'users'>) {
  const id = await indexedCredit(t, userId, AUTHOR, AMOUNT)
  const signer = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(84))
  const publicKey = bytesToHex(signer.rawPublicKey())
  const receiptsRoot = 'ab'.repeat(32)
  const signature = bytesToHex(
    signer.sign(
      voucherPayloadBytes({
        tab: TAB,
        networkId: networkIdOf(Networks.TESTNET),
        reader: OTHER_AUTHOR,
        writer: AUTHOR,
        keyId: 0,
        publicKey: hexToBytes(publicKey),
        cumulative: AMOUNT,
        receiptsRoot: hexToBytes(receiptsRoot),
      })
    )
  )
  await t.run(async (ctx) => {
    const voucher = (await ctx.db.get(id))!
    const settleBy = LEDGER + 10_000
    await ctx.db.insert('tabSessionKeys', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabAccountId: voucher.tabAccountId,
      keyId: 0,
      publicKey,
      validUntilLedger: settleBy,
      spendLimit: AMOUNT.toString(),
      spentOnChain: '0',
      acceptedTotal: AMOUNT.toString(),
      revoked: false,
      extractable: false,
      createdAt: NOW,
      updatedAt: NOW,
    })
    await ctx.db.patch(id, {
      paidOnChain: '0',
      earnedNet: '0',
      pendingNet: AMOUNT.toString(),
      unsettled: true,
      settleQueue: 'ready',
      settleBy,
      receiptsRoot,
      signature,
      oldestUnsettledAt: NOW - 60_000,
    })
  })
  return id
}

function submittedSettlement(t: T) {
  return t.run((ctx) =>
    ctx.db.insert('tabSettlements', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      status: 'SUBMITTED',
      reference: OUTSIDE,
      txHash: OUTSIDE,
      maxTime: NOW / 1000 + 60,
      voucherIds: [],
      gross: '0',
      fee: '0',
      createdAt: NOW,
      updatedAt: NOW,
    })
  )
}

function fakeRpc(t: T) {
  let credit = AMOUNT
  let balance = BigInt(900_000_000)
  let ledger = LEDGER
  let closeTime = NOW / 1000
  let oldestLedger = LEDGER - 100
  let treasury = OTHER_CONTRACT
  let resourceFee = BigInt(8_156)
  let onHealth: ((health: GetHealthResult) => GetHealthResult) | undefined
  let onPrepare: (() => Promise<unknown>) | undefined
  let onLookup: (() => void) | undefined
  let onBalance: (() => void) | undefined
  let onSend: ((tx: Tx) => Promise<unknown>) | undefined
  const available: string[] = []
  const sends: Tx[] = []
  const settlementSends: Tx[] = []
  const proofs = new Map<string, Record<string, unknown>>()
  const window = () => ({
    latestLedger: ledger,
    latestLedgerCloseTime: closeTime,
    oldestLedger,
    oldestLedgerCloseTime: closeTime - 500,
  })
  let laggedWindow: ReturnType<typeof window> | undefined
  const missing = (txHash: string) => ({
    ...(laggedWindow ?? window()),
    status: 'NOT_FOUND',
    txHash,
    ledger: null,
    createdAt: null,
    applicationOrder: null,
    feeBump: false,
    events: { contractEventsXdr: [] },
    resultXdr: null,
  })
  vi.mocked(createBackendRpcClient).mockReturnValue({
    getHealth: async () => {
      const health = {
        ...window(),
        status: 'healthy',
        ledgerRetentionWindow: 100,
      }
      return onHealth ? onHealth(health) : health
    },
    getTransaction: async (hash, options) => {
      onLookup?.()
      return parseGetTransaction(
        hash,
        proofs.get(hash) ?? missing(hash),
        options
      )
    },
  } as ReturnType<typeof createBackendRpcClient>)

  const account = vi
    .spyOn(rpc.Server.prototype, 'getAccount')
    .mockImplementation(async (source) => new Account(source, '42'))
  vi.spyOn(rpc.Server.prototype, 'getAccountEntry').mockImplementation(
    async () => {
      onBalance?.()
      return { balance } as Awaited<ReturnType<rpc.Server['getAccountEntry']>>
    }
  )
  const simulate = vi
    .spyOn(rpc.Server.prototype, 'simulateTransaction')
    .mockImplementation(async (tx) => {
      if ('innerTransaction' in tx) throw new Error('Unexpected fee bump')
      const op = tx.operations[0]
      if (
        op?.type !== 'invokeHostFunction' ||
        op.func.type !== 'hostFunctionTypeInvokeContract'
      ) {
        throw new Error('Unexpected operation')
      }
      const invoke = op.func.invokeContract
      const name = String(invoke.functionName)
      available.push(name)
      if (name !== 'config' && name !== 'settle') {
        const recipient = String(scValToNative(invoke.args[0]!))
        if (name === 'claim') await onPrepare?.()
        else if (name !== 'claimable')
          throw new Error('Unexpected contract call')
        if (recipient !== AUTHOR && recipient !== OTHER_AUTHOR)
          throw new Error('Unexpected recipient')
      }
      return {
        id: 'fixture',
        latestLedger: ledger,
        _parsed: true,
        events: [],
        transactionData: new SorobanDataBuilder().setResourceFee(resourceFee),
        minResourceFee: '8156',
        result: {
          retval:
            name === 'config'
              ? nativeToScVal(
                  { token: TOKEN, treasury },
                  {
                    type: {
                      token: ['symbol', 'address'],
                      treasury: ['symbol', 'address'],
                    },
                  }
                )
              : nativeToScVal(credit, { type: 'i128' }),
          auth: [],
        },
      }
    })
  vi.spyOn(rpc.Server.prototype, 'sendTransaction').mockImplementation(
    async (tx) => {
      const sent = {
        envelope: tx.toXDR(),
        hash: Buffer.from(tx.hash()).toString('hex'),
        sentAt: closeTime,
        maxTime: 'timeBounds' in tx ? Number(tx.timeBounds?.maxTime) : 0,
      }
      const op = 'operations' in tx ? tx.operations[0] : undefined
      const settlement =
        op?.type === 'invokeHostFunction' &&
        op.func.type === 'hostFunctionTypeInvokeContract' &&
        String(op.func.invokeContract.functionName) === 'settle'
      if (settlement) {
        settlementSends.push(sent)
      } else {
        const durable = await t.run(async (ctx) =>
          ctx.db
            .query('tabWithdrawals')
            .withIndex('by_contract_tx', (q) =>
              q
                .eq('chainEpoch', EPOCH)
                .eq('tabContractId', TAB)
                .eq('txHash', sent.hash)
            )
            .unique()
        )
        if (!durable?.dispatched || durable.envelopeXdr !== sent.envelope) {
          throw new Error('Envelope was not durable before send')
        }
        sends.push(sent)
      }
      await onSend?.(sent)
      return {
        status: 'PENDING',
        hash: sent.hash,
        latestLedger: ledger,
        latestLedgerCloseTime: closeTime,
      }
    }
  )
  return {
    sends,
    settlementSends,
    available,
    simulate,
    account,
    setBalance: (amount: bigint) => {
      balance = amount
    },
    setCredit: (amount: bigint) => {
      credit = amount
    },
    setTreasury: (address: string) => {
      treasury = address
    },
    setFee: (amount: bigint) => {
      resourceFee = amount
    },
    duringPrepare: (fn: typeof onPrepare) => {
      onPrepare = fn
    },
    duringSend: (fn: typeof onSend) => {
      onSend = fn
    },
    duringHealth: (fn: typeof onHealth) => {
      onHealth = fn
    },
    duringLookup: (fn: typeof onLookup) => {
      onLookup = fn
    },
    duringBalance: (fn: typeof onBalance) => {
      onBalance = fn
    },
    closeNextLedger: () => {
      ledger++
      closeTime += 5
    },
    closeEnvelope: (opts: { covered: boolean }) => {
      laggedWindow = undefined
      ledger += 20
      closeTime += 100
      if (!opts.covered) oldestLedger = ledger - 1
    },
    lagTransactionReadPastExpiry: () => {
      laggedWindow = window()
      ledger += 20
      closeTime += 100
    },
    overrideProof: (hash: string, fields: Record<string, unknown>) => {
      proofs.set(hash, { ...proofs.get(hash), ...fields })
    },
    finish: (hash: string, mode: FinishMode, events?: string[][]) => {
      ledger++
      closeTime += 5
      const status = mode === 'failed' ? 'FAILED' : 'SUCCESS'
      const amount = mode === 'paid' ? credit : BigInt(0)
      proofs.set(hash, {
        ...missing(hash),
        status,
        ledger,
        createdAt: closeTime,
        events: {
          contractEventsXdr:
            events ?? (mode === 'paid' ? [[claimEventXdr(amount)]] : []),
        },
      })
      if (mode === 'paid') credit = BigInt(0)
      return { amount, ledger }
    },
  }
}

async function indexClaim(
  t: T,
  hash: string,
  amount: bigint,
  ledger: number,
  address = AUTHOR
) {
  const { data, topics } = claimEvent(amount, address)
  return t.run(async (ctx) => {
    const outcome = await ingestEvents(ctx, {
      roles: { tab: TAB },
      network: 'TESTNET',
      chainEpoch: EPOCH,
      now: NOW,
      events: [
        {
          type: 'contract',
          ledger,
          ledgerClosedAt: new Date(NOW + 5_000).toISOString(),
          contractId: TAB,
          id: rpcEventId(ledger, 1, 0, 1),
          txHash: hash,
          topic: topics.map((value) => value.toXDR('base64')),
          value: data.toXDR('base64'),
          inSuccessfulContractCall: true,
        },
      ],
    })
    const cursor = await ctx.db.query('chainCursor').first()
    await ctx.db.patch(cursor!._id, {
      lastLedger: ledger,
      latestLedger: ledger,
    })
    return outcome
  })
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  for (const [key, value] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    NETWORK_PASSPHRASE: Networks.TESTNET,
    CHAIN_EPOCH: EPOCH,
    TAB_CONTRACT_ID: TAB,
    TOKEN_CONTRACT_ID: TOKEN,
    STELLAR_RPC_URL: 'https://withdrawal.invalid',
    SETTLEMENT_ENABLED: 'true',
    TAB_WITHDRAW_ENABLED: 'true',
    TAB_SETTLER_SECRET: SETTLER.secret(),
  }))
    vi.stubEnv(key, value)
  vi.stubGlobal('fetch', async () => {
    throw new Error('Unexpected network call')
  })
})

afterEach(() => {
  vi.mocked(createBackendRpcClient).mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('server withdrawals', () => {
  it('stops an uncommitted withdrawal when its session ends before dispatch', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.t.run((ctx) => ctx.db.delete(f.writer.sessionId))
    await f.run()
    expect(await f.t.run((ctx) => ctx.db.get(tap.jobId!))).toMatchObject({
      state: 'not_sent',
      reason: 'request_expired',
    })
    expect(rpc.sends).toHaveLength(0)
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('coalesces two tabs and rejects an expired or switched session', async () => {
    const f = await fixture()
    const [a, b] = await Promise.all([f.request(), f.request()])
    expect(a).toMatchObject({ state: 'sending', address: AUTHOR })
    expect(a).toEqual(b)
    await f.t.run(async (ctx) => ctx.db.delete(f.writer.sessionId))
    await expect(f.request()).rejects.toThrow('SESSION_RETIRED')
    const another = await seedWriter(f.t, OTHER_AUTHOR, 'another')
    expect(
      (
        await another.client.mutation(api.tabWithdraw.request, {
          expectedUserId: f.writer.userId,
          address: AUTHOR,
        })
      ).reason
    ).toBe('account_changed')
    expect(
      await f.t.run((ctx) => ctx.db.query('tabWithdrawals').collect())
    ).toHaveLength(1)
  })

  it('refuses an absent allowance, a different allowance pin, a contract address and an off switch', async () => {
    const f = await fixture(0)
    expect((await f.request()).reason).toBe('allowance_unavailable')
    const another = await seedWriter(f.t, OTHER_AUTHOR, 'another')
    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: another.userId,
    })
    expect((await f.request()).reason).toBe('allowance_unavailable')
    const contract = await fixture(1, OTHER_CONTRACT)
    expect((await contract.request()).reason).toBe('classic_wallet_required')
    vi.stubEnv('TAB_WITHDRAW_ENABLED', '')
    expect((await f.request()).state).toBe('off')
    expect(
      await f.t.run((ctx) => ctx.db.query('tabWithdrawals').collect())
    ).toHaveLength(0)
    expect(
      await contract.t.run((ctx) => ctx.db.query('tabWithdrawals').collect())
    ).toHaveLength(0)
  })

  it('reads wallet_unverified for a missing, unproven, other-network or shared wallet', async () => {
    const f = await fixture()
    const verified = {
      stellarAddress: AUTHOR,
      stellarAddressVerifiedAt: NOW,
      stellarAddressVerifiedNetwork: Networks.TESTNET,
    }
    const reasonWith = async (patch: Partial<typeof verified>) => {
      await f.t.run(async (ctx) => {
        await ctx.db.patch(f.writer.userId, verified)
        await ctx.db.patch(f.writer.userId, patch)
      })
      return (await f.status()).reason
    }
    // Another user holds the same address verified: it is nobody's payout.
    const other = await seedWriter(f.t, AUTHOR, 'other')
    expect(await reasonWith({})).toBe('wallet_unverified')
    await f.t.run((ctx) =>
      ctx.db.patch(other.userId, { stellarAddressVerifiedAt: undefined })
    )
    expect(await reasonWith({})).not.toBe('wallet_unverified')
    // The wallet is read before the chain.
    vi.stubEnv('TAB_CONTRACT_ID', '')
    expect(await reasonWith({})).toBe('chain_unavailable')
    for (const patch of [
      {
        stellarAddress: undefined,
        stellarAddressVerifiedAt: undefined,
        stellarAddressVerifiedNetwork: undefined,
      },
      { stellarAddressVerifiedAt: undefined },
      { stellarAddressVerifiedNetwork: Networks.PUBLIC },
    ]) {
      expect(await reasonWith(patch)).toBe('wallet_unverified')
    }
    expect(
      await f.t.run((ctx) => ctx.db.query('tabWithdrawals').collect())
    ).toHaveLength(0)
  })

  it('reads off with the same diagnostic for closed, pinned and exhausted allowance', async () => {
    const f = await fixture(0)
    const off = {
      state: 'off',
      reason: 'allowance_unavailable',
      jobId: null,
      canRequest: false,
    }
    expect(await f.status()).toMatchObject(off)
    expect(await f.request()).toMatchObject(off)

    const other = await seedWriter(f.t, OTHER_AUTHOR, 'another')
    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: other.userId,
    })
    expect(await f.status()).toMatchObject(off)
    expect(await f.request()).toMatchObject(off)

    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: null,
    })
    const rpc = fakeRpc(f.t)
    await f.request()
    await f.run()
    rpc.finish(rpc.sends[0]!.hash, 'failed')
    await f.run()
    expect(await f.status()).toMatchObject(off)
    expect(await f.request()).toMatchObject(off)
  })

  it('rejects a mismatched destination for the signed-in writer before creating a job', async () => {
    const f = await fixture()
    const refused = await f.writer.client.mutation(api.tabWithdraw.request, {
      expectedUserId: f.writer.userId,
      address: OTHER_AUTHOR,
    })
    expect(refused).toMatchObject({
      state: 'not_eligible',
      reason: 'wallet_changed',
      jobId: null,
    })
    expect(
      (await f.t.run((ctx) => ctx.db.query('tabWithdrawals').collect())).length
    ).toBe(0)
  })

  it('spends one unpinned allowance unit across two already queued writers', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const second = await seedWriter(f.t, OTHER_AUTHOR, 'another')
    await f.request()
    const queued = await second.client.mutation(api.tabWithdraw.request, {
      expectedUserId: second.userId,
      address: OTHER_AUTHOR,
    })
    expect(queued.state).toBe('sending')
    await f.run()
    rpc.finish(rpc.sends[0]!.hash, 'failed')
    await f.run()
    expect(rpc.sends.length).toBe(1)
    expect(
      await second.client.query(api.tabWithdraw.status, {
        jobId: queued.jobId!,
      })
    ).toMatchObject({ state: 'not_sent', reason: 'allowance_unavailable' })
    expect((await f.allowance()).unitsUsed).toBe(1)
  })

  it('honors a moved allowance pin when dispatching a queued request', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const second = await seedWriter(f.t, OTHER_AUTHOR, 'another')
    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: f.writer.userId,
    })
    const tap = await f.request()
    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: second.userId,
    })
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'not_sent',
      reason: 'allowance_unavailable',
    })
    expect(rpc.sends.length).toBe(0)
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('requires an explicit allowance pin or an explicit null', async () => {
    const f = await fixture(1)
    const other = await seedWriter(f.t, OTHER_AUTHOR, 'another')
    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: f.writer.userId,
    })
    await expect(
      f.t.mutation(internal.tabWithdraw.setAllowance, { granted: 1 } as never)
    ).rejects.toThrow()
    const request = () =>
      other.client.mutation(api.tabWithdraw.request, {
        expectedUserId: other.userId,
        address: OTHER_AUTHOR,
      })
    expect((await request()).reason).toBe('allowance_unavailable')
    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: null,
    })
    expect((await request()).state).toBe('sending')
  })

  it('sends a due settlement before preparing a queued withdrawal', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await seedDueVoucher(f.t, f.writer.userId)
    const queued = await f.request()
    rpc.duringSend(async () => {
      throw new Error('RPC acknowledgement lost')
    })
    expect((await f.run()).status).toBe('pending')
    expect(rpc.settlementSends.length).toBe(1)
    expect(rpc.sends.length).toBe(0)
    expect(rpc.available).toEqual(['settle', 'settle'])
    const job = await f.t.run((ctx) => ctx.db.get(queued.jobId!))
    expect(job?.state).toBe('queued')
    expect(job?.envelopeXdr).toBeUndefined()
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('leaves parked pairs for the fallback when a tap wakes the settler', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    rpc.setCredit(BigInt(0))
    vi.stubEnv('TAB_SETTLE_DUE_AGE_MS', '600000')
    const id = await seedDueVoucher(f.t, f.writer.userId)
    await f.t.run((ctx) =>
      ctx.db.patch(id, {
        settleQueue: 'blocked',
        settleBy: LEDGER + 1_000_000,
        parked: {
          since: NOW - 120_000,
          returns: 0,
          retryAt: NOW - 1,
          reason: 'STALE',
        },
      })
    )
    await f.request()
    const scheduled = await f.t.run((ctx) =>
      ctx.db.system.query('_scheduled_functions').collect()
    )
    expect(scheduled.map((run) => run.args)).toContainEqual([
      { withdrawalWake: true },
    ])
    await f.run({ withdrawalWake: true })
    const parked = () => f.t.run(async (ctx) => (await ctx.db.get(id))?.parked)
    expect(await parked()).toMatchObject({ returns: 0, retryAt: NOW - 1 })
    await f.run()
    expect(await parked()).toMatchObject({ returns: 1, retryAt: null })
    expect(rpc.settlementSends.length).toBe(0)
  })

  it('refuses to validate or authorize a withdrawal while a settlement is submitted', async () => {
    const f = await fixture()
    const queued = await f.request()
    const holder = 'fixture-settler'
    const source = SETTLER.publicKey()
    expect(
      await f.t.mutation(internal.tabSettlement.acquireSettlerLease, { holder })
    ).toBe(true)
    const args = { jobId: queued.jobId!, source, holder }
    const settlement = await submittedSettlement(f.t)
    expect(
      await f.t.mutation(internal.tabWithdraw.advance, {
        ...args,
        change: { kind: 'validate' },
      })
    ).toBeNull()
    const prepare = {
      ...args,
      change: {
        kind: 'prepare' as const,
        envelopeXdr: 'fixture',
        txHash: 'ba'.repeat(32),
        firstPossibleLedger: LEDGER + 1,
        maxTime: NOW / 1000 + 60,
        amount: AMOUNT.toString(),
      },
    }
    const refused = await f.t.mutation(internal.tabWithdraw.advance, prepare)
    expect(refused?.state).toBe('queued')
    expect(refused?.envelopeXdr).toBeUndefined()
    await f.t.run((ctx) => ctx.db.patch(settlement, { status: 'FAILED' }))
    const saved = await f.t.mutation(internal.tabWithdraw.advance, prepare)
    expect(saved?.state).toBe('prepared')
    await f.t.run((ctx) => ctx.db.patch(settlement, { status: 'SUBMITTED' }))
    const result = await f.t.mutation(internal.tabWithdraw.advance, {
      ...args,
      change: { kind: 'authorize', ledgerCloseTime: NOW / 1000 },
    })
    expect(result === null).toBe(true)
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('checks the wallet version again after RPC simulation and before signing', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    rpc.duringPrepare(() =>
      f.t.run((ctx) =>
        ctx.db.patch(f.writer.userId, { stellarAddressVerifiedAt: NOW + 1 })
      )
    )
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'not_sent',
      address: AUTHOR,
      reason: 'wallet_changed',
    })
    expect((await f.allowance()).unitsUsed).toBe(0)
    expect(rpc.sends).toHaveLength(0)
  })

  it('uses a fresh zero read without signing or spending allowance', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    rpc.setCredit(BigInt(0))
    await f.request()
    await f.run()
    expect((await f.status()).state).toBe('nothing_ready')
    expect(rpc.available).toEqual(['claimable'])
    expect(rpc.account).not.toHaveBeenCalled()
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('preserves the source floor and refuses an assembled fee above the ceiling', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const low = await f.request()
    rpc.setBalance(BigInt(501_499_999))
    await f.run()
    expect((await f.status(low.jobId)).reason).toBe('source_balance')
    expect(rpc.account).not.toHaveBeenCalled()
    rpc.setBalance(BigInt(900_000_000))
    rpc.setFee(BigInt(1_499_001))
    const highFee = await f.request()
    await f.run()
    expect((await f.status(highFee.jobId)).reason).toBe('fee_ceiling')
    // More than any transaction can carry.
    rpc.setFee(BigInt(4_605_604_383))
    const most = await f.request()
    await f.run()
    expect((await f.status(most.jobId)).reason).toBe('fee_ceiling')
    expect((await f.allowance()).unitsUsed).toBe(0)
    expect(rpc.sends).toHaveLength(0)
  })

  it('keeps a linked treasury address out of the writer payout path', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    rpc.setTreasury(AUTHOR)
    const tap = await f.request()
    await f.run()
    expect((await f.status(tap.jobId)).reason).toBe('tab_config_changed')
    expect(rpc.account).not.toHaveBeenCalled()
    expect(rpc.sends).toHaveLength(0)
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('waits for its own index record after a successful send times out and claims the refill amount', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    let paid: { amount: bigint; ledger: number } | undefined
    rpc.duringSend(async ({ hash }) => {
      rpc.setCredit(REFILL)
      paid = rpc.finish(hash, 'paid')
      throw new Error('RPC acknowledgement lost')
    })
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'checking',
      amountBaseUnits: AMOUNT.toString(),
    })
    expect((await f.allowance()).unitsUsed).toBe(1)
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'checking',
      amountBaseUnits: AMOUNT.toString(),
    })
    expect(rpc.sends).toHaveLength(1)
    const { hash } = rpc.sends[0]!
    await indexClaim(f.t, OUTSIDE, AMOUNT, LEDGER + 2, OTHER_AUTHOR)
    await f.run()
    expect((await f.status(tap.jobId)).state).toBe('checking')
    // Payout attribution follows the persisted writer after the wallet is relinked.
    await f.t.run((ctx) =>
      ctx.db.patch(f.writer.userId, {
        stellarAddress: OTHER_AUTHOR,
        stellarAddressVerifiedAt: NOW + 1,
      })
    )
    await indexClaim(f.t, hash, paid!.amount, paid!.ledger)
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'received',
      address: AUTHOR,
      amountBaseUnits: REFILL.toString(),
    })
    expect(await f.allowance()).toEqual({
      allowanceGranted: 1,
      unitsUsed: 1,
      envelopeCeilingStroops: '1500000',
    })
  })

  it('reads current-address credit and keeps an owned receipt available after another tip or switch-off', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await indexedCredit(f.t, f.writer.userId, OTHER_AUTHOR, REFILL)
    expect((await f.status()).state).toBe('nothing_ready')
    await indexedCredit(f.t, f.writer.userId, AUTHOR, AMOUNT)
    expect(await f.status()).toMatchObject({
      state: 'ready',
      address: AUTHOR,
      amountBaseUnits: AMOUNT.toString(),
    })
    const request = await f.request()
    await f.run()
    const sent = rpc.sends[0]!
    const paid = rpc.finish(sent.hash, 'paid')
    await indexClaim(f.t, sent.hash, paid.amount, paid.ledger)
    await f.run()
    expect((await f.status()).state).toBe('nothing_ready')
    expect((await f.status(request.jobId)).state).toBe('received')
    await indexedCredit(f.t, f.writer.userId, AUTHOR, REFILL)
    expect(await f.status()).toMatchObject({
      state: 'ready',
      amountBaseUnits: REFILL.toString(),
    })
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
    const jobId = request.jobId!
    expect((await f.status()).state).toBe('off')
    expect(
      await f.writer.client.query(api.tabWithdraw.status, { jobId })
    ).toMatchObject({
      state: 'received',
      amountBaseUnits: AMOUNT.toString(),
      canRequest: false,
    })
    const stranger = await seedWriter(f.t, OTHER_AUTHOR, 'stranger')
    expect(
      await stranger.client.query(api.tabWithdraw.status, { jobId })
    ).toMatchObject({
      state: 'not_eligible',
      reason: 'withdrawal_unavailable',
      jobId: null,
    })
  })

  it('retries the identical stored envelope and stops all broadcasts with the switch off', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    rpc.duringSend(async () => {
      throw new Error('RPC acknowledgement lost')
    })
    await f.request()
    await f.run()
    rpc.closeNextLedger()
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
    await f.run()
    expect(rpc.sends).toHaveLength(1)
    expect((await f.status()).state).toBe('checking')
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'true')
    await f.run()
    expect(rpc.sends).toHaveLength(2)
    expect(rpc.sends[1]!.envelope === rpc.sends[0]!.envelope).toBe(true)
    expect(rpc.account).toHaveBeenCalledTimes(1)
    expect((await f.allowance()).unitsUsed).toBe(1)
  })

  it('finishes a successful zero-payout transaction as claimed elsewhere and then reads live credit', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await indexedCredit(f.t, f.writer.userId, AUTHOR, AMOUNT)
    const tap = await f.request()
    await f.run()
    const proof = rpc.finish(rpc.sends[0]!.hash, 'empty')
    await indexClaim(f.t, OUTSIDE, AMOUNT, proof.ledger)
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'claimed_elsewhere',
      amountBaseUnits: null,
      jobId: tap.jobId,
    })
    expect(await f.status()).toMatchObject({
      state: 'nothing_ready',
      jobId: null,
    })
    await indexedCredit(f.t, f.writer.userId, AUTHOR, REFILL)
    expect(await f.status()).toMatchObject({
      state: 'ready',
      amountBaseUnits: REFILL.toString(),
    })
  })

  it.each([
    ['zero amount', claimEventXdr(BigInt(0))],
    ['another recipient', claimEventXdr(AMOUNT, OTHER_AUTHOR)],
    ['another contract', claimEventXdr(AMOUNT, AUTHOR, OTHER_CONTRACT)],
    ['another event name', claimEventXdr(AMOUNT, AUTHOR, TAB, 'settled')],
  ])(
    'finishes as claimed elsewhere when a success event names %s',
    async (_name, event) => {
      const f = await fixture()
      const rpc = fakeRpc(f.t)
      const tap = await f.request()
      await f.run()
      rpc.finish(rpc.sends[0]!.hash, 'empty', [[event]])
      await f.run()
      expect((await f.status(tap.jobId)).state).toBe('claimed_elsewhere')
    }
  )

  it('finds a matching payout after unrelated events in earlier operation groups', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    rpc.finish(rpc.sends[0]!.hash, 'paid', [
      [claimEventXdr(AMOUNT, AUTHOR, TAB, 'settled')],
      [],
      [claimEventXdr(AMOUNT)],
    ])
    await f.run()
    expect((await f.status(tap.jobId)).state).toBe('checking')
    const released = await f.t.run((ctx) => ctx.db.get(tap.jobId!))
    expect(released).toMatchObject({
      state: 'awaiting_index',
      active: false,
      sequenceOpen: false,
    })
  })

  it.each([
    ['the events field is absent', undefined],
    ['the event list is absent', {}],
    ['the event object is malformed', null],
    ['the group list is malformed', { contractEventsXdr: {} }],
    ['a group is malformed', { contractEventsXdr: [null] }],
    ['an entry is not a string', { contractEventsXdr: [[17]] }],
    ['an entry is corrupt XDR', { contractEventsXdr: [['AA==']] }],
    [
      'a corrupt entry follows a payout',
      { contractEventsXdr: [[claimEventXdr(AMOUNT)], ['AA==']] },
    ],
  ])(
    'releases a successful transaction as unconfirmed when %s',
    async (_name, events) => {
      const f = await fixture()
      const rpc = fakeRpc(f.t)
      const tap = await f.request()
      const jobId = tap.jobId!
      await f.run()
      const { hash } = rpc.sends[0]!
      const { ledger, amount } = rpc.finish(hash, 'paid')
      rpc.overrideProof(hash, { events })
      await f.run()
      expect(await f.status(jobId)).toMatchObject({
        state: 'unconfirmed',
        reason: 'transaction_events_unavailable',
      })
      expect(await f.t.run((ctx) => ctx.db.get(jobId))).toMatchObject({
        active: false,
        sequenceOpen: false,
      })
      expect(rpc.sends.length).toBe(1)
      await indexClaim(f.t, hash, amount, ledger)
      expect(await f.status(jobId)).toMatchObject({
        state: 'received',
        amountBaseUnits: amount.toString(),
      })
    }
  )

  it('still rejects malformed event data on a strict transaction read', () => {
    expect(() =>
      parseGetTransaction(OUTSIDE, {
        status: 'SUCCESS',
        latestLedger: LEDGER,
        ledger: LEDGER,
        createdAt: NOW / 1000,
        events: { contractEventsXdr: [null] },
      })
    ).toThrow('not a string list')
  })

  it('keeps a proven failure when its event list is malformed', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    const jobId = tap.jobId!
    await f.run()
    const { hash } = rpc.sends[0]!
    rpc.finish(hash, 'failed')
    rpc.overrideProof(hash, { events: { contractEventsXdr: [null] } })
    await f.run()
    expect(await f.status(jobId)).toMatchObject({
      state: 'not_sent',
      reason: 'transaction_failed',
    })
    expect(await f.t.run((ctx) => ctx.db.get(jobId))).toMatchObject({
      active: false,
      sequenceOpen: false,
    })
  })

  it('does not release the source on a verdict for a different transaction', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    const jobId = tap.jobId!
    await f.run()
    const { hash } = rpc.sends[0]!
    rpc.finish(hash, 'paid')
    rpc.overrideProof(hash, { txHash: OUTSIDE })
    await f.run()
    expect(await f.t.run((ctx) => ctx.db.get(jobId))).toMatchObject({
      state: 'prepared',
      active: true,
      sequenceOpen: true,
    })
    expect(rpc.sends.length).toBe(1)
    rpc.overrideProof(hash, { txHash: hash })
    await f.run()
    expect(await f.t.run((ctx) => ctx.db.get(jobId))).toMatchObject({
      state: 'awaiting_index',
      active: false,
      sequenceOpen: false,
    })
  })

  it('classifies an indexed outside claim before authorizing a withdrawal', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    rpc.closeNextLedger()
    await indexClaim(f.t, OUTSIDE, AMOUNT, LEDGER + 1)
    rpc.setCredit(BigInt(0))
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'claimed_elsewhere',
      amountBaseUnits: AMOUNT.toString(),
    })
    expect(rpc.sends.length).toBe(0)
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('excludes claims indexed before the request from a fresh zero outcome', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await indexClaim(f.t, OUTSIDE, AMOUNT, LEDGER)
    rpc.setCredit(BigInt(0))
    const tap = await f.request()
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'nothing_ready',
      amountBaseUnits: '0',
    })
    expect(rpc.sends.length).toBe(0)
  })

  it('indexes one dispatched withdrawal when a historical unsigned job has the same transaction hash', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const other = await seedWriter(f.t, OTHER_AUTHOR, 'another')
    const legacy = await f.t.run((ctx) =>
      ctx.db.insert('tabWithdrawals', {
        userId: other.userId,
        address: AUTHOR,
        verifiedAt: NOW,
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
        token: TOKEN,
        indexedThroughAtRequest: LEDGER,
        state: 'not_sent',
        active: false,
        updatedAt: NOW,
        dispatched: false,
      })
    )
    const queued = await f.request()
    await f.run()
    const { hash } = rpc.sends[0]!
    await f.t.run((ctx) => ctx.db.patch(legacy, { txHash: hash }))
    await f.t.run((ctx) =>
      ctx.db.patch(f.writer.userId, {
        stellarAddress: OTHER_CONTRACT,
        stellarAddressVerifiedAt: NOW + 1,
      })
    )
    const result = await indexClaim(f.t, hash, AMOUNT, LEDGER + 1)
    expect(result.byResult).toEqual({ done: 1 })
    expect(
      await f.writer.client.query(api.tabWithdraw.status, {
        jobId: queued.jobId!,
      })
    ).toMatchObject({ state: 'received', amountBaseUnits: AMOUNT.toString() })
    expect(
      (await f.t.run((ctx) => ctx.db.query('tabClaims').first()))?.userId
    ).toBe(f.writer.userId)
  })

  it('refuses to persist a second envelope with a previously recorded transaction hash', async () => {
    const f = await fixture()
    const txHash = 'cd'.repeat(32)
    await f.t.run((ctx) =>
      ctx.db.insert('tabWithdrawals', {
        userId: f.writer.userId,
        address: AUTHOR,
        verifiedAt: NOW,
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
        token: TOKEN,
        indexedThroughAtRequest: LEDGER,
        state: 'not_sent',
        active: false,
        updatedAt: NOW,
        txHash,
      })
    )
    const requested = await f.request()
    const holder = 'fixture-settler'
    await f.t.mutation(internal.tabSettlement.acquireSettlerLease, { holder })
    const result = await f.t.mutation(internal.tabWithdraw.advance, {
      jobId: requested.jobId!,
      source: SETTLER.publicKey(),
      holder,
      change: {
        kind: 'prepare',
        envelopeXdr: 'fixture',
        txHash,
        firstPossibleLedger: LEDGER + 1,
        maxTime: NOW / 1000 + 60,
        amount: AMOUNT.toString(),
      },
    })
    expect(result?.reason).toBe('duplicate_envelope')
    expect(result?.envelopeXdr).toBeUndefined()
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('uses the ledger after simulation for signing and rejects expiry during the balance read', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    const ledgerStep = () => {
      for (let i = 0; i < 16; i++) rpc.closeNextLedger()
    }
    rpc.duringPrepare(async () => {
      ledgerStep()
    })
    let balanceReads = 0
    rpc.duringBalance(() => {
      if (++balanceReads === 2) ledgerStep()
    })
    await f.run()
    const prepared = await f.t.run((ctx) => ctx.db.get(tap.jobId!))
    expect(prepared).toMatchObject({
      state: 'not_sent',
      maxTime: NOW / 1000 + 80 + 60,
      firstPossibleLedger: LEDGER + 17,
    })
    expect(prepared?.dispatched).toBeUndefined()
    expect(rpc.sends.length).toBe(0)
    expect((await f.allowance()).unitsUsed).toBe(0)
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'not_sent',
      reason: 'envelope_expired',
    })
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('refuses to resend when the ledger advances past the signed bound during recovery', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await f.request()
    await f.run()
    rpc.duringBalance(() => rpc.closeEnvelope({ covered: true }))
    await f.run()
    expect(rpc.sends.length).toBe(1)
    expect((await f.allowance()).unitsUsed).toBe(1)
  })

  it('keeps the slot on a resend with time left and makes a due settlement wait', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    for (let index = 0; index < 8; index++) rpc.closeNextLedger()
    await seedDueVoucher(f.t, f.writer.userId)
    rpc.duringSend(async () => {
      throw new Error('RPC acknowledgement lost')
    })
    expect((await f.run()).status).toBe('pending')
    expect(rpc.sends.length).toBe(2)
    expect(rpc.sends[1]!.envelope === rpc.sends[0]!.envelope).toBe(true)
    expect(rpc.settlementSends.length).toBe(0)
    expect(
      (
        await f.t.query(internal.tabWithdraw.work, {
          source: SETTLER.publicKey(),
        })
      ).open?._id
    ).toBe(tap.jobId)
    expect((await f.allowance()).unitsUsed).toBe(1)
  })

  it('does not release a dispatched envelope on an unhealthy clock during a lookup outage', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    rpc.closeEnvelope({ covered: true })
    rpc.duringHealth((health) => ({ ...health, status: 'unhealthy' }))
    rpc.duringLookup(() => {
      throw new Error('Transaction lookup unavailable')
    })
    await seedDueVoucher(f.t, f.writer.userId)
    rpc.duringSend(async () => {
      throw new Error('RPC acknowledgement lost')
    })
    expect((await f.run()).status).toBe('pending')
    expect(rpc.settlementSends.length).toBe(0)
    expect(rpc.sends.length).toBe(1)
    expect(
      (
        await f.t.query(internal.tabWithdraw.work, {
          source: SETTLER.publicKey(),
        })
      ).open?._id
    ).toBe(tap.jobId)
  })

  it('refuses a stop after the envelope was dispatched', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    await f.t.run((ctx) => ctx.db.delete(f.writer.sessionId))
    const holder = 'fixture-settler'
    await f.t.mutation(internal.tabSettlement.acquireSettlerLease, { holder })
    const result = await f.t.mutation(internal.tabWithdraw.advance, {
      jobId: tap.jobId!,
      source: SETTLER.publicKey(),
      holder,
      change: { kind: 'stop', reason: 'withdrawal_off' },
    })
    expect(result === null).toBe(true)
    expect(await f.t.run((ctx) => ctx.db.get(tap.jobId!))).toMatchObject({
      state: 'prepared',
      active: true,
      sequenceOpen: true,
      dispatched: true,
    })
    expect(rpc.sends.length).toBe(1)
  })

  it('honors switch-off between authorization and broadcast', async () => {
    const f = await fixture()
    fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    const job = (await f.t.run((ctx) => ctx.db.get(tap.jobId!)))!
    const send = vi.fn(async () => ({ status: 'sent' as const }))
    const advance = vi.fn(async () => {
      vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
      return job
    })
    const worker = withdrawalWorker({
      keypair: SETTLER,
      passphrase: Networks.TESTNET,
      server: new rpc.Server('https://withdrawals.invalid'),
      rpcClient: createBackendRpcClient(),
      submitter: { balance: async () => BigInt(900_000_000), send },
      work: async () => ({ open: job, queued: null }),
      advance,
    })
    await worker.recover({
      sequence: LEDGER,
      closeTime: NOW / 1000,
      healthy: true,
    })
    expect(advance).toHaveBeenCalledWith(job._id, {
      kind: 'authorize',
      ledgerCloseTime: NOW / 1000,
    })
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['zero amount', 'another writer'] as const)(
    'ignores an applied receipt with %s',
    async (caseName) => {
      const f = await fixture()
      const rpc = fakeRpc(f.t)
      const other = await seedWriter(f.t, OTHER_AUTHOR, 'another')
      const tap = await f.request()
      await f.run()
      const { hash } = rpc.sends[0]!
      const { ledger } = rpc.finish(hash, 'paid')
      await f.t.run((ctx) =>
        ctx.db.insert('tabClaims', {
          chainEpoch: EPOCH,
          eventId: rpcEventId(ledger, 1, 0, 1),
          userId:
            caseName === 'another writer' ? other.userId : f.writer.userId,
          token: TOKEN,
          recipient: AUTHOR,
          txHash: hash,
          ledger,
          amount: caseName === 'zero amount' ? '0' : AMOUNT.toString(),
          source: 'applied',
          createdAt: NOW,
          network: 'TESTNET',
        })
      )
      await f.run()
      expect((await f.status(tap.jobId)).state).toBe('checking')
    }
  )

  it('does not treat a seeded claim record as a withdrawal receipt', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    const { hash } = rpc.sends[0]!
    const { ledger } = rpc.finish(hash, 'paid')
    await f.t.run((ctx) =>
      ctx.db.insert('tabClaims', {
        chainEpoch: EPOCH,
        eventId: rpcEventId(ledger, 1, 0, 1),
        userId: f.writer.userId,
        token: TOKEN,
        recipient: AUTHOR,
        txHash: hash,
        ledger,
        amount: AMOUNT.toString(),
        source: 'seeded',
        createdAt: NOW,
        network: 'TESTNET',
      })
    )
    await f.run()
    const result = await f.writer.client.query(api.tabWithdraw.status, {
      jobId: tap.jobId!,
    })
    expect(result.state).toBe('checking')
  })

  it.each(['awaiting_index', 'not_sent', 'unconfirmed'] as const)(
    'releases a %s job and never processes it again',
    async (state) => {
      const f = await fixture()
      const rpc = fakeRpc(f.t)
      const request = await f.request()
      const jobId = request.jobId!
      await f.run()
      const { hash } = rpc.sends[0]!
      if (state === 'unconfirmed') rpc.lagTransactionReadPastExpiry()
      else rpc.finish(hash, state === 'awaiting_index' ? 'paid' : 'failed')
      await f.run()

      const released = await f.t.run((ctx) => ctx.db.get(jobId))
      expect(released).toMatchObject({
        state,
        active: false,
        sequenceOpen: false,
      })
      expect(
        (
          await f.t.query(internal.tabWithdraw.work, {
            source: SETTLER.publicKey(),
          })
        ).open
      ).toBeNull()
      expect(
        await f.writer.client.query(api.tabWithdraw.status, { jobId })
      ).toMatchObject({
        state: state === 'awaiting_index' ? 'checking' : state,
      })

      const holder = 'fixture-settler'
      await f.t.mutation(internal.tabSettlement.acquireSettlerLease, { holder })
      const changes: WithdrawalChange[] = [
        { kind: 'validate' },
        {
          kind: 'prepare',
          envelopeXdr: 'fixture',
          txHash: OUTSIDE,
          firstPossibleLedger: LEDGER + 1,
          maxTime: NOW / 1000 + 60,
          amount: AMOUNT.toString(),
        },
        { kind: 'authorize', ledgerCloseTime: NOW / 1000 },
        { kind: 'stop', reason: 'request_expired' },
        { kind: 'empty', ledger: LEDGER + 1 },
        { kind: 'complete', outcome: 'paid' },
        { kind: 'complete', outcome: 'empty' },
        { kind: 'complete', outcome: 'failed' },
        { kind: 'expire', absenceProven: true },
      ]
      for (const change of changes) {
        const result = await f.t.mutation(internal.tabWithdraw.advance, {
          jobId,
          source: SETTLER.publicKey(),
          holder,
          change,
        })
        expect(result === null).toBe(true)
      }
      await f.t.mutation(internal.tabSettlement.releaseSettlerLease, { holder })
      let lookups = 0
      rpc.duringLookup(() => {
        lookups++
      })
      const simulations = rpc.available.length
      for (let index = 0; index < 3; index++) {
        rpc.closeNextLedger()
        await f.run()
      }
      const after = await f.t.run((ctx) => ctx.db.get(jobId))
      expect(JSON.stringify(after) === JSON.stringify(released)).toBe(true)
      expect(lookups).toBe(0)
      expect(rpc.available.length).toBe(simulations)
      expect(rpc.account).toHaveBeenCalledTimes(1)
      expect(rpc.sends.length).toBe(1)
      expect((await f.allowance()).unitsUsed).toBe(1)
    }
  )

  it.each([
    ['paid', 'checking'],
    ['failed', 'not_sent'],
    ['expired', 'unconfirmed'],
    ['empty', 'claimed_elsewhere'],
    ['no credit', 'nothing_ready'],
  ] as const)(
    'shows fresh credit after a finished %s job',
    async (outcome, state) => {
      const f = await fixture()
      const rpc = fakeRpc(f.t)
      if (outcome === 'no credit') rpc.setCredit(BigInt(0))
      const tap = await f.request()
      await f.run()
      if (outcome === 'expired') rpc.lagTransactionReadPastExpiry()
      else if (outcome !== 'no credit') rpc.finish(rpc.sends[0]!.hash, outcome)
      await f.run()
      expect((await f.status(tap.jobId)).state).toBe(state)
      expect(await f.status()).toMatchObject({
        state: 'nothing_ready',
        jobId: null,
      })
      await indexedCredit(f.t, f.writer.userId, AUTHOR, REFILL)
      expect(await f.status()).toMatchObject({
        state: 'ready',
        jobId: null,
        canRequest: true,
      })
      expect(await f.status(tap.jobId)).toMatchObject({
        state,
        jobId: tap.jobId,
      })
    }
  )

  it('accepts another tap immediately after a proven success without waiting for its index record', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await indexedCredit(f.t, f.writer.userId, AUTHOR, AMOUNT)
    const first = await f.request()
    await f.run()
    rpc.finish(rpc.sends[0]!.hash, 'paid')
    await f.run()
    const result = await f.writer.client.query(api.tabWithdraw.status, {
      jobId: first.jobId!,
    })
    expect(result).toMatchObject({ state: 'checking', canRequest: true })
    const next = await f.request()
    expect(next.state).toBe('sending')
    expect(next.jobId !== first.jobId).toBe(true)
  })

  it('releases at the first healthy reading past expiry during a transaction lookup outage', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    rpc.duringLookup(() => {
      throw new Error('Transaction read unavailable')
    })
    expect((await f.run()).status).toBe('pending')
    rpc.closeEnvelope({ covered: true })
    let healthReads = 0
    rpc.duringHealth((health) => {
      if (++healthReads > 1) throw new Error('Later ledger read unavailable')
      return health
    })
    await f.run()
    expect(healthReads).toBe(1)
    const job = await f.t.run((ctx) => ctx.db.get(tap.jobId!))
    expect(job).toMatchObject({
      state: 'unconfirmed',
      active: false,
      sequenceOpen: false,
    })
    rpc.duringHealth(undefined)
    await seedDueVoucher(f.t, f.writer.userId)
    rpc.duringSend(async () => {
      throw new Error('RPC acknowledgement lost')
    })
    expect((await f.run()).status).toBe('pending')
    expect(rpc.settlementSends.length).toBe(1)
    expect(rpc.sends.length).toBe(1)
  })

  it('reads an applied receipt for an unconfirmed withdrawal without modifying the job', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    rpc.lagTransactionReadPastExpiry()
    await f.run()
    const jobId = tap.jobId!
    const status = () =>
      f.writer.client.query(api.tabWithdraw.status, { jobId })
    expect((await status()).state).toBe('unconfirmed')
    const released = await f.t.run((ctx) => ctx.db.get(jobId))
    await indexClaim(f.t, rpc.sends[0]!.hash, AMOUNT, LEDGER + 1)
    expect(await status()).toMatchObject({
      state: 'received',
      amountBaseUnits: AMOUNT.toString(),
    })
    expect(
      JSON.stringify(await f.t.run((ctx) => ctx.db.get(jobId))) ===
        JSON.stringify(released)
    ).toBe(true)
  })

  it('reports not sent when expiry and covering history prove absence', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    rpc.closeEnvelope({ covered: true })
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'not_sent',
      reason: 'envelope_expired',
    })
    expect((await f.allowance()).unitsUsed).toBe(1)
  })

  it.each([false, true])(
    'skips authorization inside the five-second margin, resend %s',
    async (resend) => {
      const f = await fixture()
      const rpc = fakeRpc(f.t)
      await f.request()
      const enterMargin = () => {
        for (let i = 0; i < 11; i++) rpc.closeNextLedger()
      }
      if (resend) {
        await f.run()
        enterMargin()
      } else {
        let balanceReads = 0
        rpc.duringBalance(() => {
          if (++balanceReads === 2) enterMargin()
        })
      }
      await f.run()
      expect(rpc.sends.length).toBe(resend ? 1 : 0)
      expect((await f.allowance()).unitsUsed).toBe(resend ? 1 : 0)
    }
  )

  it.each([
    ['an unhealthy reply', { status: 'unhealthy' }],
    ['a regressed ledger sequence', { latestLedger: LEDGER - 1 }],
    [
      'a regressed ledger close time',
      { latestLedgerCloseTime: NOW / 1000 - 1 },
    ],
  ] as const)('does not sign using %s', async (_name, override) => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    let reads = 0
    rpc.duringHealth((health) =>
      ++reads === 2 ? { ...health, ...override } : health
    )
    const tap = await f.request()
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'not_sent',
      reason: 'ledger_clock_unavailable',
    })
    expect((await f.allowance()).unitsUsed).toBe(0)
    expect(rpc.sends.length).toBe(0)
  })

  it('holds the source slot for an open settlement and then for the signed withdrawal', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const open = await submittedSettlement(f.t)
    const tap = await f.request()
    expect((await f.run()).status).toBe('pending')
    expect(rpc.account).not.toHaveBeenCalled()
    await f.t.run((ctx) => ctx.db.patch(open, { status: 'FAILED' }))
    await f.run()
    expect(rpc.sends).toHaveLength(1)
    await expect(
      f.t.mutation(internal.tabSettlement.begin, {
        voucherIds: [],
        cumulatives: [],
        submitter: 'localKey',
        maxTime: NOW / 1000 + 60,
        source: SETTLER.publicKey(),
      })
    ).rejects.toThrow('A withdrawal holds the settlement source')
    // Expiry frees the sequence even if history cannot prove absence.
    rpc.closeEnvelope({ covered: false })
    await f.run()
    expect(await f.status(tap.jobId)).toMatchObject({
      state: 'unconfirmed',
      reason: 'transaction_unconfirmed',
    })
    expect((await f.allowance()).unitsUsed).toBe(1)
    const slot = await f.t.query(internal.tabWithdraw.work, {
      source: SETTLER.publicKey(),
    })
    expect(slot.open).toBeNull()
  })
})
