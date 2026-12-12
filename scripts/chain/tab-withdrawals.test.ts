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
import type { MutationCtx } from '../../convex/_generated/server'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import {
  networkIdOf,
  voucherPayloadBytes,
} from '../../convex/lib/chain/voucher'
import { ingestEvents } from '../../convex/lib/chain/indexerStore'
import {
  createBackendRpcClient,
  type GetTransactionResult,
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
type FinishMode = 'paid' | 'failed' | 'zero'
type Tx = { envelope: string; hash: string; sentAt: number; maxTime: number }
const OUTSIDE = 'ab'.repeat(32)

function resultXdr(status: 'SUCCESS' | 'FAILED') {
  const result =
    status === 'SUCCESS'
      ? xdr.TransactionResultResult.txSuccess([])
      : xdr.TransactionResultResult.txFailed([])
  return new xdr.TransactionResult({
    feeCharged: BigInt(7_500),
    result,
    ext: xdr.TransactionResultExt.v0(),
  }).toXdr('base64')
}

function topic(value: string, type: 'symbol' | 'address') {
  return nativeToScVal(value, { type })
}

function claimEvent(amount: bigint, address = AUTHOR) {
  const data = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: topic('amount', 'symbol'),
      val: nativeToScVal(amount, { type: 'i128' }),
    }),
  ])
  const topics = [topic('claimed', 'symbol'), topic(address, 'address')]
  return { data, topics }
}

function claimEventXdr(amount: bigint, address = AUTHOR) {
  const { data, topics } = claimEvent(amount, address)
  return new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(TAB)),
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
    status: () => writer.client.query(api.tabWithdraw.status, {}),
    allowance: () => t.query(internal.tabWithdraw.allowance, {}),
    run: () => t.action(internal.tabSettler.settleDue, {}),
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

async function seedFeeChecks(t: T, userId: Id<'users'>, count: number) {
  await t.run(async (ctx) => {
    for (let index = 0; index < count; index++) {
      await ctx.db.insert('tabWithdrawals', {
        userId,
        address: AUTHOR,
        verifiedAt: NOW,
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
        token: TOKEN,
        indexedThroughAtRequest: LEDGER,
        state: 'held',
        active: false,
        sequenceOpen: false,
        dispatched: true,
        source: SETTLER.publicKey(),
        txHash: index.toString(16).padStart(64, '0'),
        maxTime: NOW / 1000 + 60,
        firstPossibleLedger: LEDGER + 1,
        feeCheckAt: NOW - count + index,
        updatedAt: NOW,
      })
    }
  })
}

function fakeRpc(t: T) {
  let credit = AMOUNT
  let balance = BigInt(900_000_000)
  let ledger = LEDGER
  let closeTime = NOW / 1000
  let oldestLedger = LEDGER - 100
  let treasury = OTHER_CONTRACT
  let resourceFee = BigInt(8_156)
  let onPrepare: (() => Promise<unknown>) | undefined
  let onLookup: (() => void) | undefined
  let onBalance: (() => void) | undefined
  let onSend: ((tx: Tx) => Promise<unknown>) | undefined
  const available: string[] = []
  const sends: Tx[] = []
  const settlementSends: Tx[] = []
  const proofs = new Map<string, GetTransactionResult>()
  const window = () => ({
    latestLedger: ledger,
    latestLedgerCloseTime: closeTime,
    oldestLedger,
    oldestLedgerCloseTime: closeTime - 500,
  })
  let laggedWindow: ReturnType<typeof window> | undefined
  const missing = (txHash: string): GetTransactionResult => ({
    ...(laggedWindow ?? window()),
    status: 'NOT_FOUND',
    txHash,
    ledger: null,
    createdAt: null,
    applicationOrder: null,
    feeBump: false,
    contractEventsXdr: [],
    resultXdr: null,
  })
  vi.mocked(createBackendRpcClient).mockReturnValue({
    getHealth: async () => ({
      ...window(),
      status: 'healthy',
      ledgerRetentionWindow: 100,
    }),
    getTransaction: async (hash) => {
      onLookup?.()
      return proofs.get(hash) ?? missing(hash)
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
    catchUpTransactionRead: () => {
      laggedWindow = undefined
    },
    closeTransactionReadWindow: () => {
      laggedWindow = undefined
      oldestLedger = ledger
      closeTime += 1_000
    },
    finish: (
      hash: string,
      mode: FinishMode,
      options: {
        missingFee?: boolean
        includedLedger?: number
      } = {}
    ) => {
      ledger++
      closeTime += 5
      const status = mode === 'failed' ? 'FAILED' : 'SUCCESS'
      const amount = mode === 'paid' ? credit : BigInt(0)
      const includedLedger = options.includedLedger ?? ledger
      proofs.set(hash, {
        ...missing(hash),
        status,
        ledger: includedLedger,
        contractEventsXdr:
          amount > BigInt(0) ? [[claimEventXdr(amount)]] : [[]],
        resultXdr: options.missingFee ? null : resultXdr(status),
      })
      if (mode === 'paid') credit = BigInt(0)
      return { amount, ledger: includedLedger }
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
  it('coalesces two tabs and rejects an expired or switched session', async () => {
    const f = await fixture()
    const [a, b] = await Promise.all([f.request(), f.request()])
    expect(a).toMatchObject({ state: 'sending', address: AUTHOR })
    expect(a).toEqual(b)
    await f.t.run(async (ctx) => ctx.db.delete(f.writer.sessionId))
    expect((await f.request()).reason).toBe('account_changed')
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
    ).toMatchObject({ state: 'held', reason: 'allowance_unavailable' })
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
    await f.request()
    await f.t.mutation(internal.tabWithdraw.setAllowance, {
      granted: 1,
      userId: second.userId,
    })
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'held',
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
    await f.t.run((ctx) => ctx.db.patch(settlement, { status: 'FAILED' }))
    const saved = await f.t.mutation(internal.tabWithdraw.advance, {
      ...args,
      change: {
        kind: 'prepare',
        envelopeXdr: 'fixture',
        txHash: 'ba'.repeat(32),
        firstPossibleLedger: LEDGER + 1,
        maxTime: NOW / 1000 + 60,
        maximumFee: '9156',
        amount: AMOUNT.toString(),
      },
    })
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
    await f.request()
    rpc.duringPrepare(() =>
      f.t.run((ctx) =>
        ctx.db.patch(f.writer.userId, { stellarAddressVerifiedAt: NOW + 1 })
      )
    )
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'held',
      address: AUTHOR,
      reason: 'wallet_changed',
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 0,
      outstandingMaximumStroops: '0',
    })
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
    await f.request()
    rpc.setBalance(BigInt(500_019_999))
    await f.run()
    expect((await f.status()).reason).toBe('source_balance')
    expect(rpc.account).not.toHaveBeenCalled()
    rpc.setBalance(BigInt(900_000_000))
    rpc.setFee(BigInt(19_001))
    await f.request()
    await f.run()
    expect((await f.status()).reason).toBe('fee_ceiling')
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 0,
      outstandingMaximumStroops: '0',
    })
    expect(rpc.sends).toHaveLength(0)
  })

  it('keeps a linked treasury address out of the writer payout path', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    rpc.setTreasury(AUTHOR)
    await f.request()
    await f.run()
    expect((await f.status()).reason).toBe('tab_config_changed')
    expect(rpc.account).not.toHaveBeenCalled()
    expect(rpc.sends).toHaveLength(0)
    expect((await f.allowance()).unitsUsed).toBe(0)
  })

  it('waits for its own index record after a successful send times out and claims the refill amount', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    await f.request()
    let paid: { amount: bigint; ledger: number } | undefined
    rpc.duringSend(async ({ hash }) => {
      rpc.setCredit(REFILL)
      paid = rpc.finish(hash, 'paid')
      throw new Error('RPC acknowledgement lost')
    })
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'checking',
      amountBaseUnits: AMOUNT.toString(),
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      outstandingMaximumStroops: '9156',
    })
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'checking',
      amountBaseUnits: REFILL.toString(),
    })
    expect(rpc.sends).toHaveLength(1)
    const { hash } = rpc.sends[0]!
    await indexClaim(f.t, OUTSIDE, AMOUNT, LEDGER + 2, OTHER_AUTHOR)
    await f.run()
    expect((await f.status()).state).toBe('checking')
    // Payout attribution follows the persisted writer after the wallet is relinked.
    await f.t.run((ctx) =>
      ctx.db.patch(f.writer.userId, {
        stellarAddress: OTHER_AUTHOR,
        stellarAddressVerifiedAt: NOW + 1,
      })
    )
    await indexClaim(f.t, hash, paid!.amount, paid!.ledger)
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'received',
      address: AUTHOR,
      amountBaseUnits: REFILL.toString(),
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '7500',
      outstandingMaximumStroops: '0',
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
    expect((await f.status()).state).toBe('received')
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

  it('reads a charged outcome while off and frees an expired envelope only after ledger proof', async () => {
    const f = await fixture(2)
    const rpc = fakeRpc(f.t)
    const first = await f.request()
    await f.run()
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
    rpc.finish(rpc.sends[0]!.hash, 'failed')
    await f.run()
    expect(
      await f.writer.client.query(api.tabWithdraw.status, {
        jobId: first.jobId!,
      })
    ).toMatchObject({ state: 'failed', canRequest: false })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '7500',
      outstandingMaximumStroops: '0',
    })
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'true')
    await f.request()
    await f.run()
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
    await f.run()
    expect((await f.allowance()).outstandingMaximumStroops).toBe('9156')
    rpc.closeEnvelope({ covered: true })
    await f.run()
    expect(rpc.sends).toHaveLength(2)
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 2,
      chargedStroops: '7500',
      outstandingMaximumStroops: '0',
    })
  })

  it('reconciles an outside claim first and accounts for the zero-payout fee', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await f.request()
    await f.run()
    const { ledger } = rpc.finish(rpc.sends[0]!.hash, 'zero')
    await indexClaim(f.t, OUTSIDE, AMOUNT, ledger)
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'claimed_elsewhere',
      amountBaseUnits: AMOUNT.toString(),
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '7500',
    })
  })

  it('excludes claims indexed before the request from a fresh zero outcome', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await indexClaim(f.t, OUTSIDE, AMOUNT, LEDGER)
    rpc.setCredit(BigInt(0))
    await f.request()
    await f.run()
    expect(await f.status()).toMatchObject({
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
        state: 'held',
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
        state: 'held',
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
        maximumFee: '9156',
        amount: AMOUNT.toString(),
      },
    })
    expect(result?.reason).toBe('duplicate_envelope')
    expect(result?.envelopeXdr).toBeUndefined()
    expect((await f.allowance()).outstandingMaximumStroops).toBe('0')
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
      state: 'prepared',
      maxTime: NOW / 1000 + 80 + 60,
      firstPossibleLedger: LEDGER + 17,
    })
    expect(prepared?.dispatched).toBeUndefined()
    expect(rpc.sends.length).toBe(0)
    expect((await f.allowance()).unitsUsed).toBe(0)
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'held',
      reason: 'envelope_expired',
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 0,
      outstandingMaximumStroops: '0',
    })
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

  it('dispatches before fee reads and caps the read-only batch per run', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await seedFeeChecks(f.t, f.writer.userId, 9)
    const checkpoints: number[] = []
    rpc.duringLookup(() => {
      checkpoints.push(rpc.sends.length)
      rpc.closeNextLedger()
      rpc.closeNextLedger()
    })
    await f.request()
    await f.run()
    expect(checkpoints).toEqual(Array(8).fill(1))
    expect(rpc.sends[0]!.maxTime - rpc.sends[0]!.sentAt).toBe(60)
    expect((await f.allowance()).unitsUsed).toBe(1)
  })

  it('releases a source at ledger expiry despite lookup errors and lets settlement resume', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await f.request()
    await f.run()
    rpc.duringLookup(() => {
      throw new Error('Transaction read unavailable')
    })
    for (let i = 0; i < 2; i++) {
      rpc.closeNextLedger()
      expect((await f.run()).status).toBe('pending')
    }
    expect(rpc.sends.length).toBe(1)
    rpc.closeEnvelope({ covered: true })
    await f.run()
    const work = await f.t.query(internal.tabWithdraw.work, {
      source: SETTLER.publicKey(),
    })
    expect(work.open).toBeNull()
    expect(work.feeChecks.length).toBe(1)
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      outstandingMaximumStroops: '9156',
    })
    await seedDueVoucher(f.t, f.writer.userId)
    rpc.duringSend(async () => {
      throw new Error('RPC acknowledgement lost')
    })
    expect((await f.run()).status).toBe('pending')
    expect(rpc.settlementSends.length).toBe(1)
    expect(rpc.sends.length).toBe(1)
  })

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

  it('keeps a late fee check through missing and partial reads without reopening the withdrawal', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    const jobId = tap.jobId!
    const job = () => f.t.run((ctx) => ctx.db.get(jobId))
    await f.run()
    const initial = (await job())!
    const { hash } = rpc.sends[0]!
    rpc.lagTransactionReadPastExpiry()
    await f.run()
    await f.run()
    expect((await job())?.feeCheckAt).toBeDefined()
    rpc.finish(hash, 'paid', { includedLedger: LEDGER + 1, missingFee: true })
    await f.run()
    expect((await job())?.feeCheckAt).toBeDefined()
    expect((await job())?.state).toBe('held')
    expect((await f.allowance()).outstandingMaximumStroops).toBe('9156')
    await indexClaim(f.t, hash, AMOUNT, LEDGER + 1)
    await f.run()
    expect((await job())?.feeCheckAt).toBeDefined()
    expect((await job())?.state).toBe('received')
    rpc.finish(hash, 'paid', { includedLedger: LEDGER + 1 })
    await f.run()
    await f.run()
    const final = (await job())!
    expect(final).toMatchObject({
      state: 'received',
      sequenceOpen: false,
      active: false,
      dispatched: true,
      maxTime: initial.maxTime,
      chargedFee: '7500',
    })
    expect(
      final.envelopeXdr === initial.envelopeXdr &&
        final.txHash === initial.txHash
    ).toBe(true)
    expect(final.feeCheckAt).toBeUndefined()
    expect(rpc.sends.length).toBe(1)
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '7500',
      outstandingMaximumStroops: '0',
    })
  })

  it('retains the fee reserve when the indexed payout contradicts covered absence at expiry', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    await indexClaim(f.t, rpc.sends[0]!.hash, AMOUNT, LEDGER + 1)
    rpc.closeEnvelope({ covered: true })
    await f.run()
    const job = await f.t.run((ctx) => ctx.db.get(tap.jobId!))
    expect(job).toMatchObject({
      state: 'received',
      active: false,
      sequenceOpen: false,
    })
    expect(job?.feeCheckAt).toBeDefined()
    expect(job?.chargedFee).toBeUndefined()
    expect((await f.allowance()).outstandingMaximumStroops).toBe('9156')
    expect(rpc.sends.length).toBe(1)
  })

  it('clears the reserve when a later lookup proves covered absence', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const tap = await f.request()
    await f.run()
    rpc.lagTransactionReadPastExpiry()
    await f.run()
    expect((await f.allowance()).outstandingMaximumStroops).toBe('9156')
    rpc.catchUpTransactionRead()
    await f.run()
    const job = await f.t.run((ctx) => ctx.db.get(tap.jobId!))
    expect(job).toMatchObject({
      state: 'held',
      active: false,
      sequenceOpen: false,
      chargedFee: '0',
    })
    expect(job?.feeCheckAt).toBeUndefined()
    expect((await f.allowance()).outstandingMaximumStroops).toBe('0')
    expect(rpc.sends.length).toBe(1)
  })

  it('reads a late successful transaction after the health clock releases the source', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const requested = await f.request()
    await f.run()
    const { hash } = rpc.sends[0]!
    rpc.lagTransactionReadPastExpiry()
    await f.run()
    const jobId = requested.jobId!
    const status = () =>
      f.writer.client.query(api.tabWithdraw.status, { jobId })
    expect(await status()).toMatchObject({
      state: 'held',
      reason: 'fee_unverified',
    })
    expect(
      (
        await f.t.query(internal.tabWithdraw.work, {
          source: SETTLER.publicKey(),
        })
      ).open
    ).toBeNull()
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
    rpc.finish(hash, 'paid', { includedLedger: LEDGER + 1 })
    await f.run()
    expect(await status()).toMatchObject({
      state: 'held',
      amountBaseUnits: AMOUNT.toString(),
      reason: 'fee_unverified',
    })
    await indexClaim(f.t, hash, AMOUNT, LEDGER + 1)
    await f.run()
    expect(await status()).toMatchObject({
      state: 'received',
      amountBaseUnits: AMOUNT.toString(),
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '7500',
      outstandingMaximumStroops: '0',
    })
    expect(rpc.sends.length).toBe(1)
  })

  it('recognizes an indexed payout when the expired envelope is still missing from transaction lookup', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const requested = await f.request()
    await f.run()
    const { hash } = rpc.sends[0]!
    rpc.lagTransactionReadPastExpiry()
    await f.run()
    const jobId = requested.jobId!
    const status = () =>
      f.writer.client.query(api.tabWithdraw.status, { jobId })
    expect(await status()).toMatchObject({
      state: 'held',
      reason: 'fee_unverified',
    })
    vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
    await indexClaim(f.t, hash, AMOUNT, LEDGER + 1)
    expect(await status()).toMatchObject({
      state: 'received',
      amountBaseUnits: AMOUNT.toString(),
    })
    await f.run()
    const job = await f.t.run((ctx) => ctx.db.get(jobId))
    expect(job?.state).toBe('received')
    expect(job?.feeCheckAt).toBeDefined()
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '0',
      outstandingMaximumStroops: '9156',
    })
    expect(rpc.sends.length).toBe(1)
  })

  it('ends read-only fee checks after the entire execution window has left RPC history', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    const requested = await f.request()
    await f.run()
    rpc.lagTransactionReadPastExpiry()
    await f.run()
    rpc.closeTransactionReadWindow()
    await f.run()
    const job = await f.t.run((ctx) => ctx.db.get(requested.jobId!))
    expect(job).toMatchObject({
      state: 'held',
      reason: 'fee_unverified',
      sequenceOpen: false,
    })
    expect(job?.feeCheckAt).toBeUndefined()
    expect(job?.chargedFee).toBeUndefined()
    expect(await f.allowance()).toMatchObject({
      chargedStroops: '0',
      outstandingMaximumStroops: '0',
    })
    expect(rpc.sends.length).toBe(1)
  })

  it('holds a failed transfer with no result fee and frees the writer to request again', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    await indexedCredit(f.t, f.writer.userId, AUTHOR, AMOUNT)
    const first = await f.request()
    await f.run()
    rpc.finish(rpc.sends[0]!.hash, 'failed', { missingFee: true })
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'held',
      reason: 'transfer_fee_unverified',
      canRequest: true,
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '0',
      outstandingMaximumStroops: '9156',
    })
    const second = await f.request()
    expect(second.state).toBe('sending')
    expect(second.jobId !== first.jobId).toBe(true)
    expect(rpc.sends.length).toBe(1)
  })

  it('records a failed transfer and confirms the writer credit remains', async () => {
    const f = await fixture(1)
    const rpc = fakeRpc(f.t)
    await f.request()
    await f.run()
    rpc.finish(rpc.sends[0]!.hash, 'failed')
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'failed',
      amountBaseUnits: AMOUNT.toString(),
      canRequest: false,
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '7500',
      outstandingMaximumStroops: '0',
    })
    expect(rpc.available).toEqual(['claimable', 'config', 'claim', 'claimable'])
  })

  it('holds the source slot for an open settlement and then for the signed withdrawal', async () => {
    const f = await fixture()
    const rpc = fakeRpc(f.t)
    const open = await submittedSettlement(f.t)
    await f.request()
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
    // Reconciliation frees the sequence without forgetting the unproved fee.
    rpc.closeEnvelope({ covered: false })
    await f.run()
    expect(await f.status()).toMatchObject({
      state: 'held',
      reason: 'fee_unverified',
    })
    expect(await f.allowance()).toMatchObject({
      unitsUsed: 1,
      chargedStroops: '0',
      outstandingMaximumStroops: '9156',
    })
    const slot = await f.t.query(internal.tabWithdraw.work, {
      source: SETTLER.publicKey(),
    })
    expect(slot.open).toBeNull()
  })
})
