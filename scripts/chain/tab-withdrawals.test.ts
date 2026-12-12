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
type Tx = { envelope: string; hash: string }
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
  if (granted) await t.mutation(internal.tabWithdraw.setAllowance, { granted })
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
  await t.run(async (ctx) => {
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
    await ctx.db.insert('tabVouchers', {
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

function fakeRpc(t: T) {
  let credit = AMOUNT
  let balance = BigInt(900_000_000)
  let ledger = LEDGER
  let closeTime = NOW / 1000
  let oldestLedger = LEDGER - 100
  let treasury = OTHER_AUTHOR
  let resourceFee = BigInt(8_156)
  let onPrepare: (() => Promise<unknown>) | undefined
  let onSend: ((tx: Tx) => Promise<unknown>) | undefined
  const available: string[] = []
  const sends: Tx[] = []
  const proofs = new Map<string, GetTransactionResult>()
  const window = () => ({
    latestLedger: ledger,
    latestLedgerCloseTime: closeTime,
    oldestLedger,
    oldestLedgerCloseTime: closeTime - 500,
  })
  const missing = (txHash: string): GetTransactionResult => ({
    ...window(),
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
    getTransaction: async (hash) => proofs.get(hash) ?? missing(hash),
  } as ReturnType<typeof createBackendRpcClient>)

  const account = vi
    .spyOn(rpc.Server.prototype, 'getAccount')
    .mockImplementation(async (source) => new Account(source, '42'))
  vi.spyOn(rpc.Server.prototype, 'getAccountEntry').mockImplementation(
    async () =>
      ({ balance }) as Awaited<ReturnType<rpc.Server['getAccountEntry']>>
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
      if (name !== 'config') {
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
      }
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
    closeEnvelope: (opts: { covered: boolean }) => {
      ledger += 20
      closeTime += 100
      if (!opts.covered) oldestLedger = ledger - 1
    },
    finish: (hash: string, mode: FinishMode) => {
      ledger++
      closeTime += 5
      const status = mode === 'failed' ? 'FAILED' : 'SUCCESS'
      const amount = mode === 'paid' ? credit : BigInt(0)
      proofs.set(hash, {
        ...missing(hash),
        status,
        ledger,
        contractEventsXdr:
          amount > BigInt(0) ? [[claimEventXdr(amount)]] : [[]],
        resultXdr: resultXdr(status),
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
    expect((await f.status()).state).toBe('checking')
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
    // The settlement submitter and claim worker see the same fake transaction lookup.
    const open = await f.t.run((ctx) =>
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
