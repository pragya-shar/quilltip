/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import {
  Account,
  Address,
  Asset,
  Keypair,
  Operation,
  rpc,
  StrKey,
  SorobanDataBuilder,
  TransactionBuilder,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { describe, it, expect, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  claim,
  current,
  dispatch as dispatchAndWake,
  release,
  reserve,
  result,
  stop,
  byRequest,
  closeUnreleased,
  specForAdd,
  type Add,
  type Choice,
  type SignerPolicy,
} from '../../convex/lib/sponsor/fundingStore'
import {
  activeFunding,
  checkCommit,
  dayCommitted,
  utcDay,
  FUNDING_SLOTS,
} from '../../convex/sponsorStore'
import { ARTICLE_SCHEMA } from '../../convex/lib/chain/ids'
import {
  balanceCallArgs,
  checkSignedMatchesPrepared,
  contractFn,
  sponsorConfig,
} from '../../convex/lib/sponsor/policy'
import {
  checkAdd,
  prepareAdd,
  submitAdd,
} from '../../convex/lib/sponsor/fundingRun'
import {
  readExecution,
  readFee,
  type DecodeReceipt,
} from '../../convex/lib/sponsor/fundingProof'
import {
  reconcile,
  fundingWindow,
  endFeeReview,
} from '../../convex/lib/sponsor/fundingReconcile'
import { operationEventId } from '../../convex/lib/chain/ownEvents'
import * as chainRpc from '../../convex/lib/chain/rpc'
import * as chainEnv from '../../convex/lib/chain/env'
import * as fundingRun from '../../convex/lib/sponsor/fundingRun'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import type { SponsorServer } from '../../convex/lib/sponsor/run'
import {
  bytes,
  ev,
  i128,
  ingestAnyOrder,
  tabEvent,
  u32,
  LEDGER,
  modules,
  PASSPHRASE,
  seed,
  SESSION_PUBLIC,
  TAB,
  VALID_UNTIL,
  withTabEnv,
  XLM,
} from './tab-kit'

import {
  alertOverdue,
  due,
  FUNDING_CHECK,
  needsAttention,
  retryAt,
} from '../../convex/lib/sponsor/fundingQueue'
import { claimed } from '../../convex/lib/sponsor/fundingCheckArgs'

withTabEnv()

// Older store tests advance the clock to deliver evidence manually. Only
// the worker tests below should let a scheduled job perform its own read.
const dispatch = (...[ctx, ...rest]: Parameters<typeof dispatchAndWake>) =>
  dispatchAndWake(
    { ...ctx, scheduler: { ...ctx.scheduler, runAfter: vi.fn() } },
    ...rest
  )
const reader = StrKey.encodeContract(Buffer.alloc(32, 9))
const sponsorKey = Keypair.random()
const source = sponsorKey.publicKey()
const choice: Choice = {
  call: 'deposit',
  intentId: 'ab'.repeat(16),
  previousId: null,
  amount: XLM.toString(),
  expectedUnlock: 0,
  cancelWithdrawal: false,
  key: null,
}
const session: Choice = {
  ...choice,
  call: 'open_session',
  key: {
    publicKey: SESSION_PUBLIC,
    validUntil: VALID_UNTIL,
    spendLimit: XLM.toString(),
    extractable: false,
  },
}
const another = { ...choice, intentId: 'cd'.repeat(16) }
const hash = 'be'.repeat(32)
async function setup() {
  vi.stubEnv('CHECKED_TAB_FUNDING', 'true')
  vi.stubEnv('TOKEN_CONTRACT_ID', Asset.native().contractId(PASSPHRASE))
  vi.stubEnv('SPONSOR_ENABLED', 'true')
  vi.stubEnv('SPONSOR_ACCOUNT_WASM_HASH', 'ff'.repeat(32))
  vi.stubEnv('SPONSOR_ACCOUNT_VERIFIER', TAB)
  vi.stubEnv('SPONSOR_PUBLIC_KEY', source)
  const t = convexTest(schema, modules)
  const { readerId: userId } = await seed(t, { open: false })
  const { parentId, a, b } = await t.run(async ({ db }) => {
    await db.patch(userId, { stellarAddress: reader })
    const now = Date.now()
    const parentId = await db.insert('passkeyCredentials', {
      userId,
      credentialId: 'bound-signer',
      userHandle: 'holder',
      counter: 1,
      publicKey: 'cose',
      publicKeyRaw: 'point',
      rpId: 'example.test',
      backupEligible: true,
      backedUp: true,
      aaguid: 'test',
      createdAt: now,
      lastUsedAt: now,
      account: {
        contractId: reader,
        salt: '00'.repeat(32),
        deployer: source,
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        updatedAt: now,
      },
    })
    const newSession = () =>
      db.insert('authSessions', { userId, expirationTime: now + 86400000 })
    return { parentId, a: await newSession(), b: await newSession() }
  })
  const first = t.withIdentity({ subject: `${userId}|${a}` })
  const second = t.withIdentity({ subject: `${userId}|${b}` })
  const signer = {
    parentId,
    credentialId: 'bound-signer',
    generation: 1,
    mayFund: true,
  }
  const policy: SignerPolicy = async () => signer
  const start = (c: Choice = choice, as = first) =>
    as.run((ctx) => reserve(ctx, policy, c, LEDGER))
  const begin = async (c: Choice = choice) => {
    const r = await start(c)
    if (r.kind !== 'reserved') throw new Error(JSON.stringify(r))
    return r.row
  }
  const publish = (id: string, as = first) =>
    as.run(async (ctx) =>
      release(
        ctx,
        policy,
        id,
        [authorization(await byRequest(ctx, id)).toXdr('base64')],
        LEDGER
      )
    )
  const take = (id: string, as = first) =>
    as.run((ctx) => claim(ctx, policy, id))
  const send = (id: string) =>
    first.run((ctx) =>
      dispatch(
        ctx,
        policy,
        id,
        hash,
        '1000000',
        Math.floor(Date.now() / 1000) + 120,
        source
      )
    )
  const rows = () => t.run((ctx) => ctx.db.query('sponsoredCalls').collect())
  return {
    t,
    first,
    second,
    userId,
    signer,
    policy,
    a,
    b,
    begin,
    start,
    publish,
    take,
    send,
    rows,
  }
}

describe('one reader and one review', () => {
  it('serializes two choices, replays the original before limits and reveals no approval to another phone', async () => {
    const { first, second, policy, start, rows, publish, take, send, a } =
      await setup()
    const answers = await Promise.all([
      start(),
      start(choice, second),
      start(another, second),
    ])
    expect(answers.filter((r) => r.kind === 'reserved')).toHaveLength(1)
    const [row] = await rows()
    expect(await rows()).toHaveLength(1)
    const id = row!.requestId
    const winner = row!.funding!.binding!.sessionId
    const owner = winner === a ? first : second
    const other = owner === first ? second : first
    await publish(id, owner)
    await expect(publish(id, owner)).rejects.toThrow()
    await expect(take(id, other)).rejects.toThrow()
    for (let i = 0; i < 8; i++) {
      const duplicate = await start(
        row!.fundingIntentId === choice.intentId ? choice : another,
        other
      )
      expect(duplicate).toMatchObject({
        kind: 'found',
        request: { state: 'review-released', next: 'check' },
      })
      expect(JSON.stringify(duplicate)).not.toMatch(
        /private-entry|bound-signer|sessionId|generation|binding|entries/i
      )
    }
    expect(await other.run((ctx) => current(ctx, policy))).toMatchObject({
      kind: 'current',
      open: { requestId: id },
    })
    const claims = await Promise.allSettled([take(id, owner), take(id, owner)])
    expect(claims.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    if (owner === first) {
      await send(id)
      await expect(send(id)).rejects.toThrow()
    }
  })
  it('a stop beats a delayed prepare, and the second deliberate add must name the result seen', async () => {
    const { second, policy, begin, publish, start, rows } = await setup()
    const row = await begin()
    expect(
      await second.run((ctx) => stop(ctx, policy, row.requestId))
    ).toMatchObject({ request: { state: 'not-added', reason: 'stopped' } })
    await expect(publish(row.requestId)).rejects.toThrow()
    expect(await start()).toMatchObject({
      kind: 'found',
      request: { state: 'not-added' },
    })
    expect(await start(another)).toMatchObject({
      kind: 'current',
      latestTerminalRequestId: row.requestId,
    })
    await begin({ ...another, previousId: row.requestId })
    expect(await rows()).toHaveLength(2)
    expect(
      await second.run((ctx) => result(ctx, policy, choice.intentId))
    ).toMatchObject({ request: { state: 'not-added' } })
  })
  it('the review winner beats a delayed stop even across devices', async () => {
    const { second, policy, begin, publish, take, send } = await setup()
    const row = await begin(session)
    await publish(row.requestId)
    expect(
      await second.run((ctx) => stop(ctx, policy, row.requestId))
    ).toMatchObject({ request: { state: 'review-released' } })
    await take(row.requestId)
    await send(row.requestId)
    await expect(send(row.requestId)).rejects.toThrow()
  })
  it('refuses changed terms, missing cancellation consent, a wider key and older clients', async () => {
    const { first, begin, start, rows, userId } = await setup()
    await expect(start({ ...choice, expectedUnlock: 1024 })).rejects.toThrow()
    await expect(
      start({
        ...session,
        key: { ...session.key!, spendLimit: (XLM + BigInt(1)).toString() },
      } as Choice)
    ).rejects.toThrow()
    for (const c of [choice, session]) {
      const args = { call: c.call, amount: c.amount, key: c.key, keyId: null }
      await expect(first.action(api.sponsor.prepare, args)).rejects.toThrow()
      await expect(
        first.mutation(internal.sponsorStore.reserve, {
          ...args,
          userId,
          passphrase: PASSPHRASE,
          dailyBudgetStroops: '100000000',
          now: Date.now(),
        })
      ).rejects.toThrow()
    }
    expect(await rows()).toHaveLength(0)
    const row = await begin()
    await expect(start({ ...choice, amount: '1' })).rejects.toThrow()
    await expect(start(session)).rejects.toThrow()
    expect(row.funding.reference.slice(0, 8)).toBe(
      (LEDGER + 120).toString(16).padStart(8, '0')
    )
  })
  it('keeps a prior unscoped deposit under review and fences an old prepared submission', async () => {
    const { first, userId, start, policy, rows } = await setup()
    const now = Date.now()
    const old = {
      userId,
      call: 'deposit' as const,
      amount: '1',
      key: null,
      keyId: null,
      passphrase: PASSPHRASE,
      dailyBudgetStroops: '100000000',
      now,
    }
    vi.stubEnv('CHECKED_TAB_FUNDING', 'false')
    await expect(start()).rejects.toThrow()
    const { requestId } = await first.mutation(
      internal.sponsorStore.reserve,
      old
    )
    await first.mutation(internal.sponsorStore.recordPrepared, {
      requestId,
      entries: [],
      maxExpiration: 2000,
      commitStroops: '1',
      dailyBudgetStroops: old.dailyBudgetStroops,
      now,
    })
    vi.stubEnv('CHECKED_TAB_FUNDING', 'true')
    await expect(
      first.mutation(internal.sponsorStore.claim, {
        requestId,
        userId,
        kind: 'balance',
      })
    ).rejects.toThrow()
    expect(await first.run((ctx) => current(ctx, policy))).toEqual({
      kind: 'blocked',
      reason: 'prior-add',
    })
    expect(await start()).toEqual({ kind: 'blocked', reason: 'prior-add' })
    expect(await rows()).toHaveLength(1)
  })
  it('holds new and legacy approvals on rollback without losing a receipt', async () => {
    const { first, userId, start, policy, begin, publish } = await setup()
    const row = await begin()
    for (const mode of ['hold', 'false', undefined]) {
      vi.stubEnv('CHECKED_TAB_FUNDING', mode)
      await expect(publish(row.requestId)).rejects.toThrow()
      await expect(
        first.mutation(internal.sponsorStore.reserve, {
          userId,
          call: 'deposit',
          amount: '1',
          key: null,
          keyId: null,
          passphrase: PASSPHRASE,
          dailyBudgetStroops: '100000000',
          now: Date.now(),
        })
      ).rejects.toThrow()
      expect(await start()).toMatchObject({
        kind: 'found',
        request: { state: 'preparing' },
      })
    }
    await first.run((ctx) => stop(ctx, policy, row.requestId))
    expect(await start()).toMatchObject({
      kind: 'found',
      request: { state: 'not-added' },
    })
    for (const mode of ['false', undefined]) {
      vi.stubEnv('CHECKED_TAB_FUNDING', mode)
      await expect(
        first.mutation(internal.sponsorStore.reserve, {
          userId,
          call: 'deposit',
          amount: '1',
          key: null,
          keyId: null,
          passphrase: PASSPHRASE,
          dailyBudgetStroops: '100000000',
          now: Date.now(),
        })
      ).rejects.toThrow(/This funding route is unavailable/)
    }
  })
  it('rechecks the initiating session, signer generation, gates and network before dispatch', async () => {
    const { t, first, second, a, begin, policy, publish, take, send, signer } =
      await setup()
    const { requestId: id } = await begin()
    signer.mayFund = false
    await expect(publish(id)).rejects.toThrow()
    signer.mayFund = true
    await publish(id)
    signer.generation++
    await expect(take(id)).rejects.toThrow()
    signer.generation--
    await take(id)
    vi.stubEnv('CHAIN_EPOCH', 'new')
    await expect(send(id)).rejects.toThrow()
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      kind: 'blocked',
    })
    vi.stubEnv('CHAIN_EPOCH', 'testnet-tab')
    await t.run((ctx) => ctx.db.delete(a))
    await expect(send(id)).rejects.toThrow()
    expect(await first.run((ctx) => current(ctx, policy))).toMatchObject({
      kind: 'blocked',
    })
    expect(
      await second.run((ctx) => result(ctx, policy, choice.intentId))
    ).toMatchObject({ request: { state: 'checking' } })
    expect((await t.run((ctx) => byRequest(ctx, id))).txHash).toBeUndefined()
  })
  it('a pending hash survives the day boundary and cannot be closed by the generic sponsor', async () => {
    const { t, begin, publish, take, send } = await setup()
    const { requestId } = await begin()
    await publish(requestId)
    await take(requestId)
    await send(requestId)
    vi.advanceTimersByTime(86400000)
    await t.mutation(internal.sponsorStore.fail, {
      requestId,
      error: 'timeout',
      force: true,
      now: Date.now(),
    })
    expect(await t.run((ctx) => dayCommitted(ctx, utcDay(Date.now())))).toBe(
      BigInt(1000000)
    )
    expect(
      await t.query(internal.sponsorStore.openRows, {
        now: Date.now(),
        olderThanMs: 0,
      })
    ).toEqual({ pending: [], abandoned: [] })
  })
})

// The server injects fundingAppliedOf when the checked Tab is composed.
// Here the fixtures only contain maps in the contract's wire format.
const decode: DecodeReceipt = (e) => ({
  reader: e.topics[1],
  reference: e.topics[2],
  amount: BigInt(e.data.amount),
  expectedUnlock: e.data.expected_unlock,
  lastValid: e.data.last_valid,
  keyId: e.data.key_id,
})

type Change =
  | 'amount'
  | 'deadline'
  | 'wait'
  | 'extra'
  | 'argument'
  | 'transfer'
  | 'expiry'
  | 'too-early'
  | 'ordinary'
  | 'credentials'
  | 'mixed'
  | 'unsigned'
  | 'signed-deadline'
  | 'duplicate-field'

function callSpec(row: Add, change?: Change) {
  const spec = specForAdd(row)
  if (change === 'ordinary') delete spec.funding
  return spec
}

function authorization(row: Add, signed = false, nonce = 9, change?: Change) {
  const spec = callSpec(row, change)
  const built = balanceCallArgs(spec)
  const transfer = contractFn(spec.tokenContractId, 'transfer', [
    new Address(reader).toScVal(),
    new Address(TAB).toScVal(),
    i128(change === 'transfer' ? XLM + BigInt(1) : XLM),
  ])
  const root = new xdr.SorobanAuthorizedInvocation({
    function: contractFn(TAB, built.function, built.args),
    subInvocations: [
      new xdr.SorobanAuthorizedInvocation({
        function: transfer,
        subInvocations: [],
      }),
    ],
  })
  const credentials = new xdr.SorobanAddressCredentials({
    address: new Address(reader).toScAddress(),
    nonce: BigInt(nonce),
    signatureExpirationLedger: signed
      ? row.funding.lastValid +
        Number(change === 'expiry' || change === 'mixed') -
        Number(change === 'too-early')
      : 0,
    signature:
      signed && change !== 'unsigned'
        ? bytes('ab'.repeat(32))
        : xdr.ScVal.scvVoid(),
  })
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      change === 'credentials' || change === 'mixed'
        ? xdr.SorobanCredentials.sorobanCredentialsAddress(credentials)
        : xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials),
    rootInvocation: root,
  })
}

function transaction(
  row: Add,
  payer: string,
  nonce = 9,
  change?: Change,
  applicationOrder = 1,
  operation?: xdr.Operation
) {
  const invoke = balanceCallArgs(callSpec(row, change))
  if (change === 'argument') invoke.args[1] = i128(XLM + BigInt(1))
  const tx = new TransactionBuilder(new Account(payer, '5'), {
    networkPassphrase: PASSPHRASE,
    fee: '1000000',
  })
    .addOperation(
      operation ??
        Operation.invokeContractFunction({
          ...invoke,
          auth: [authorization(row, true, nonce, change)],
        })
    )
    .setTimebounds(0, Math.floor(Date.now() / 1000) + 120)
    .build()
  const txHash = Buffer.from(tx.hash()).toString('hex')
  const f = row.funding
  const ledger = f.lastValid
  const receipt = tabEvent(
    'funding_applied',
    [reader],
    [
      ['amount', i128(change === 'amount' ? XLM + BigInt(1) : XLM)],
      ['expected_unlock', u32(f.expectedUnlock + Number(change === 'wait'))],
      [
        'last_valid',
        change === 'signed-deadline'
          ? xdr.ScVal.scvI32(f.lastValid)
          : u32(f.lastValid + Number(change === 'deadline')),
      ],
      ...(change === 'duplicate-field'
        ? [['last_valid', u32(f.lastValid)] as [string, xdr.ScVal]]
        : []),
      ...(row.key ? [['key_id', u32(0)] as [string, xdr.ScVal]] : []),
    ]
  )
  receipt.topic.push(bytes(f.reference).toXdr('base64'))
  const events = [
    ...(f.expectedUnlock
      ? [tabEvent('withdraw_cancelled', [reader], [['balance', i128(XLM)]])]
      : []),
    ev.deposited(reader, XLM, XLM),
    ...(change === 'extra' ? [ev.deposited(reader, XLM, XLM)] : []),
    ...(row.key ? [ev.keyRegistered(reader, 0, VALID_UNTIL, XLM)] : []),
    ...(change === 'ordinary' ? [] : [receipt]),
  ].map((e, i) => ({
    ...e,
    txHash,
    ledger,
    id: operationEventId(ledger, applicationOrder, 0, i),
  }))
  const contractEventsXdr = [
    events.map(
      (e) =>
        new xdr.ContractEvent({
          ext: xdr.ExtensionPoint.v0(),
          contractId: new xdr.ContractId(StrKey.decodeContract(TAB)),
          type: xdr.ContractEventType.contract,
          body: xdr.ContractEventBody.v0(
            new xdr.ContractEventV0({
              topics: e.topic.map((t) => xdr.ScVal.fromXdr(t, 'base64')),
              data: xdr.ScVal.fromXdr(e.value, 'base64'),
            })
          ),
        })
    ),
  ]
  return {
    events,
    answer: {
      status: 'SUCCESS',
      ledger,
      txHash,
      applicationOrder,
      envelopeXdr: tx.toEnvelope(),
      resultXdr: { feeCharged: BigInt(7654) },
      events: { contractEventsXdr },
    },
  }
}
function page(events: RawRpcEvent[] = [], from = LEDGER, to = LEDGER + 124) {
  return {
    latestLedger: to,
    oldestLedger: from,
    latestLedgerCloseTime: Math.floor(Date.now() / 1000) + 601,
    oldestLedgerCloseTime: Math.floor(Date.now() / 1000) - 60,
    cursor: operationEventId(to, 3, 0, 0),
    events,
  }
}

function observeTransaction(
  row: Add,
  tx: ReturnType<typeof transaction>,
  answer: unknown = tx.answer
) {
  return readExecution(
    row,
    { getEvents: async () => page([tx.events.at(-1)!]) },
    { getTransaction: vi.fn().mockResolvedValue(answer) },
    PASSPHRASE,
    decode
  )
}

type FundingTest = Awaited<ReturnType<typeof setup>>['t']

async function advanceIndex(
  t: FundingTest,
  lastLedger = LEDGER + 120,
  chainEpoch = 'testnet-tab'
) {
  await t.run(async (ctx) => {
    const cursor = await ctx.db.query('chainCursor').unique()
    await ctx.db.patch(cursor!._id, {
      lastLedger,
      latestLedger: lastLedger,
      chainEpoch,
    })
  })
}
async function published(c: Choice) {
  const setupResult = await setup()
  const { first, begin, policy, t } = setupResult
  const row = await begin(c)
  const id = row.requestId
  await first.run((ctx) =>
    release(ctx, policy, id, [authorization(row).toXdr('base64')], LEDGER)
  )
  const get = () => t.run((ctx) => byRequest(ctx, id))
  return { ...setupResult, get, id }
}

async function localRuntime() {
  const data = await setup()
  const { first, policy } = data
  const limits = {
    ledger: LEDGER,
    paused: false,
    token: Asset.native().contractId(PASSPHRASE),
    unlock: 0,
    minDeposit: XLM,
    maxBalance: XLM * BigInt(2),
    balanceIncludingGift: XLM,
    availableAtAddress: XLM,
    maxKeyLimit: XLM,
  }
  const sends: string[] = []
  const verifySigner = vi.fn(async () => {})
  let loseReview = false
  const runtime: Parameters<typeof prepareAdd>[0] = {
    latestLedger: async () => LEDGER,
    store: {
      reserve: (c, n) => first.run((ctx) => reserve(ctx, policy, c, n)),
      release: async (id, entries, n) => {
        await first.run((ctx) => release(ctx, policy, id, entries, n))
        if (loseReview) throw new Error('review reply lost')
      },
      refuseUnreleased: (id) =>
        first.run((ctx) => closeUnreleased(ctx, id, 'refused')),
      claim: (id) => first.run((ctx) => claim(ctx, policy, id)),
      dispatch: (id, h, fee, time, payer) =>
        first.run((ctx) => dispatch(ctx, policy, id, h, fee, time, payer)),
    },
    verifySigner,
    ready: async (row) => {
      const server = {
        getAccount: async (id: string) => new Account(id, '5'),
        getAccountEntry: async () => ({ balance: '100000000000' }),
        getLedgerEntries: async () => ({
          entries: [
            {
              val: {
                value: {
                  val: {
                    type: 'scvContractInstance',
                    value: {
                      executable: {
                        type: 'contractExecutableWasm',
                        value: { toXDR: () => Buffer.alloc(32, 255) },
                      },
                    },
                  },
                },
              },
            },
          ],
        }),
        simulateTransaction: async () => ({
          _parsed: true,
          id: '1',
          latestLedger: LEDGER,
          events: [],
          minResourceFee: '100000',
          transactionData: new SorobanDataBuilder().setResourceFee(
            BigInt(100000)
          ),
          result: { auth: [authorization(row)], retval: xdr.ScVal.scvVoid() },
        }),
        sendTransaction: async (tx: Transaction) => {
          sends.push(Buffer.from(tx.hash()).toString('hex'))
          throw new Error('lost send response')
        },
      } as unknown as SponsorServer
      return {
        deps: {
          server,
          passphrase: PASSPHRASE,
          cfg: sponsorConfig(),
          sponsor: sponsorKey,
        },
        limits,
      }
    },
  }
  return {
    ...data,
    runtime,
    limits,
    sends,
    verifySigner,
    drop: () => {
      loseReview = true
    },
  }
}

describe('the checked sponsor orchestration', () => {
  it('never releases another review after losing its reply, including during an RPC outage', async () => {
    const { runtime, drop, rows } = await localRuntime()
    drop()
    await expect(prepareAdd(runtime, choice)).rejects.toThrow(
      'review reply lost'
    )
    runtime.latestLedger = async () => {
      throw new Error('offline')
    }
    const replay = await prepareAdd(runtime, choice)
    expect(replay).toMatchObject({
      kind: 'found',
      request: { state: 'review-released' },
    })
    expect(replay).not.toHaveProperty('entries')
    expect(await rows()).toHaveLength(1)
  })
  it('refuses a changed wait and includes the gift in total balance before releasing a review', async () => {
    for (const changed of [
      { unlock: LEDGER - 1 },
      { balanceIncludingGift: XLM + BigInt(1) },
      { availableAtAddress: XLM - BigInt(1) },
      { paused: true },
    ]) {
      const { runtime, limits, rows, sends } = await localRuntime()
      Object.assign(limits, changed)
      await expect(prepareAdd(runtime, choice)).rejects.toThrow()
      expect(await rows()).toMatchObject([
        { fundingOpen: false, entries: [], funding: { reason: 'refused' } },
      ])
      expect(sends).toEqual([])
    }
  })
  for (const c of [choice, session])
    it(
      c.call + ' stores one hash through a lost send and two submits',
      async () => {
        const { runtime, t, second, policy, sends, verifySigner } =
          await localRuntime()
        const review = await prepareAdd(runtime, c)
        if (review.kind !== 'review') throw Error('Review unavailable')
        const id = review.requestId
        const row = await t.run((ctx) => byRequest(ctx, id))
        const signed = [authorization(row, true).toXdr('base64')]
        const replies = await Promise.allSettled([
          submitAdd(runtime, id, signed),
          submitAdd(runtime, id, signed),
        ])
        expect(replies.map((r) => r.status)).toEqual(['rejected', 'rejected'])
        expect(verifySigner).toHaveBeenCalledOnce()
        expect(sends).toHaveLength(1)
        expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
          open: { state: 'checking', sponsorTxHash: sends[0] },
        })
        await expect(submitAdd(runtime, id, signed)).rejects.toThrow()
        expect(sends).toHaveLength(1)
      }
    )
})

// Base has no companion handler. Model only that handler's done flag.
// All account, cancellation and key effects use their real handlers.
async function indexCompanion(
  t: Awaited<ReturnType<typeof setup>>['t'],
  id: string
) {
  await t.run(async (ctx) => {
    const doc = await ctx.db
      .query('chainEvents')
      .withIndex('by_event_id', (q) => q.eq('eventId', id))
      .unique()
    if (doc?.handled === 'pending')
      await ctx.db.patch(doc._id, { handled: 'done' })
  })
}

async function relayedAdd(c: Choice) {
  const data = await published(c)
  const { id, t, take, send, get } = data
  await take(id)
  await send(id)
  const row = await get()
  const payer = Keypair.random().publicKey()
  const winner = transaction(row, payer, 10)
  const proof = await readExecution(
    row,
    { getEvents: async () => page([winner.events.at(-1)!]) },
    { getTransaction: vi.fn().mockResolvedValue(winner.answer) },
    PASSPHRASE,
    decode
  )
  expect(proof).toMatchObject({
    kind: 'found',
    proof: {
      execution: {
        txHash: winner.answer.txHash,
        authorization: 'different-nonce',
      },
    },
  })
  // The same entry must still be refused on the send path.
  expect(() =>
    checkSignedMatchesPrepared(
      row.entries,
      [authorization(row, true, 10).toXdr('base64')],
      row.maxExpiration
    )
  ).toThrow(/do not match/)
  await t.run((ctx) => reconcile(ctx, row, proof, { kind: 'unknown' }, decode))
  expect((await get()).fundingOpen).toBe(true)
  await ingestAnyOrder(t, ...winner.events)
  await indexCompanion(t, winner.events.at(-1)!.id)
  return { ...data, winner, prior: await get() }
}

describe('independent reader and sponsor outcomes', () => {
  for (const c of [choice, session])
    it(`closes a matching ${c.call} with a new nonce before a late fee and preserves the receipt`, async () => {
      const { t, id, get, prior, policy, second, start, winner } =
        await relayedAdd(c)
      await t.run((ctx) =>
        reconcile(ctx, prior, { kind: 'waiting' }, { kind: 'unknown' }, decode)
      )
      const receipt = await get()
      expect(receipt).toMatchObject({
        fundingOpen: false,
        status: 'pending',
        entries: [],
        funding: {
          feeState: 'open',
          execution: { authorization: 'different-nonce' },
        },
      })
      expect(receipt.funding.binding).toBeUndefined()
      const read = () => second.run((ctx) => result(ctx, policy, c.intentId))
      const paid = await read()
      expect(paid).toMatchObject({
        request: {
          state: 'added',
          requestId: id,
          execution: {
            authorization: 'different-nonce',
            txHash: winner.answer.txHash,
          },
        },
      })
      expect(await start({ ...another, previousId: id }, second)).toMatchObject(
        { kind: 'reserved' }
      )
      vi.advanceTimersByTime(31000)
      expect(await t.run((ctx) => due(ctx))).toEqual([receipt._id])
      const late = () =>
        t.run((ctx) =>
          reconcile(
            ctx,
            receipt,
            { kind: 'waiting' },
            {
              kind: 'paid',
              checkedAt: Date.now(),
              hash,
              fee: '7654',
              ledger: LEDGER + 120,
              success: false,
            },
            decode
          )
        )
      await late()
      await late()
      expect(await read()).toEqual(paid)
      expect((await get()).funding.feeState).toBe('paid')
      expect(await t.run((ctx) => due(ctx))).toEqual([])
      expect(
        await t.run((ctx) => ctx.db.query('sponsorDays').collect())
      ).toMatchObject([{ day: receipt.day, spentStroops: '7654' }])
      expect(
        await t.run((ctx) => ctx.db.query('tabAccounts').collect())
      ).toMatchObject([{ confirmedBalance: XLM.toString() }])
    })

  it('keeps different-nonce execution open when the indexed amount differs', async () => {
    const { t, prior, get, start } = await relayedAdd(choice)
    await t.run(async (ctx) => {
      const deposit = await ctx.db
        .query('chainEvents')
        .withIndex('by_event_id', (q) =>
          q.eq('eventId', prior.funding.receipt!.depositEventId)
        )
        .unique()
      await ctx.db.patch(deposit!._id, {
        data: { ...deposit!.data, amount: '1' },
      })
      await reconcile(
        ctx,
        prior,
        { kind: 'waiting' },
        { kind: 'unknown' },
        decode
      )
    })
    expect((await get()).fundingOpen).toBe(true)
    expect(await start(another)).toMatchObject({
      kind: 'current',
      open: { state: 'confirmed' },
    })
  })

  for (const change of ['amount', 'wait', 'deadline', 'extra'] as const)
    it(`keeps a changed ${change} in a fresh authorization under review`, async () => {
      const { t, get } = await published(choice)
      const row = await get()
      const tx = transaction(row, source, 10, change)
      const proof = await readExecution(
        row,
        { getEvents: async () => page([tx.events.at(-1)!]) },
        { getTransaction: vi.fn().mockResolvedValue(tx.answer) },
        PASSPHRASE,
        decode
      )
      expect(proof.kind).toBe('contradiction')
      await t.run((ctx) =>
        reconcile(ctx, row, proof, { kind: 'unknown' }, decode)
      )
      expect(await get()).toMatchObject({
        fundingOpen: true,
        funding: {
          uncertain: true,
          evidence: { first: { txHash: tx.answer.txHash } },
        },
      })
      expect((await get()).funding.conflict).toBeUndefined()
      vi.advanceTimersByTime(30000)
      const pending = await get()
      const again = await observeTransaction(pending, tx)
      await t.run((ctx) =>
        reconcile(ctx, pending, again, { kind: 'unknown' }, decode)
      )
      expect(await get()).toMatchObject({
        fundingOpen: true,
        funding: { conflict: true },
      })
    })

  it('ends a reviewed lost fee at its maximum on the original day only', async () => {
    const { t, get, prior } = await relayedAdd(choice)
    await t.run((ctx) =>
      reconcile(ctx, prior, { kind: 'waiting' }, { kind: 'unknown' }, decode)
    )
    const credited = await get()
    expect(await t.run((ctx) => endFeeReview(ctx, credited))).toBe(false)
    vi.advanceTimersByTime(121000)
    expect(
      await t.run((ctx) =>
        endFeeReview(ctx, { ...credited, txHash: '00'.repeat(32) })
      )
    ).toBe(false)
    expect(await t.run((ctx) => endFeeReview(ctx, credited))).toBe(true)
    expect(await t.run((ctx) => endFeeReview(ctx, credited))).toBe(false)
    await t.run((ctx) =>
      reconcile(
        ctx,
        credited,
        { kind: 'waiting' },
        {
          kind: 'paid',
          checkedAt: Date.now(),
          hash,
          fee: '7654',
          ledger: LEDGER + 120,
          success: false,
        },
        decode
      )
    )
    expect(await get()).toMatchObject({
      fundingOpen: false,
      status: 'pending',
      funding: { feeState: 'unprovable' },
    })
    expect((await get()).fundingCommitUntil).toBeUndefined()
    expect(await t.run((ctx) => ctx.db.query('sponsorDays').collect())).toEqual(
      []
    )
    await t.run((ctx) =>
      checkCommit(ctx, credited.day, BigInt(1), BigInt(1000001))
    )
    await expect(
      t.run((ctx) => checkCommit(ctx, credited.day, BigInt(1), BigInt(1000000)))
    ).rejects.toThrow(/SPONSOR_BUDGET_REACHED/)
    expect(await t.run((ctx) => due(ctx))).toEqual([])
    expect(await t.run((ctx) => dayCommitted(ctx, credited.day))).toBe(
      BigInt(1000000)
    )
    expect(
      (await t.query(internal.windowCounts.read, {})).sponsor
    ).toMatchObject({
      unprovableFees: 1,
      committedStroops: '1000000',
      spentStroops: '0',
    })
    vi.advanceTimersByTime(86400000)
    expect(await t.run((ctx) => dayCommitted(ctx, utcDay(Date.now())))).toBe(
      BigInt(0)
    )
    expect(
      (await t.query(internal.windowCounts.read, {})).sponsor.committedStroops
    ).toBe('0')
  })
})

describe('recovery uses the actual execution and the independently charged fee', () => {
  for (const c of [choice, session])
    for (const unlock of [0, LEDGER - 5]) {
      it(`${c.call} at the inclusive deadline with unlock ${unlock}, lost reply, reordered effects and another relayer`, async () => {
        const { id, t, first, second, policy, get, take, start } =
          await published({
            ...c,
            expectedUnlock: unlock,
            cancelWithdrawal: unlock !== 0,
          })
        const prepared = await get()
        const sponsor = transaction(prepared, source)
        const relay = transaction(prepared, Keypair.random().publicKey())
        const across = unlock !== 0
        const winner = across ? relay : sponsor
        const server = {
          getTransaction: async (h: string) =>
            h === winner.answer.txHash
              ? winner.answer
              : { ...sponsor.answer, status: 'FAILED' },
        } as unknown as SponsorServer
        await take(id)
        await first.run((ctx) =>
          dispatch(
            ctx,
            policy,
            id,
            sponsor.answer.txHash,
            '1000000',
            Math.floor(Date.now() / 1000) + 120,
            source
          )
        )
        const snapshot = await get()
        const resultOnChain = await readExecution(
          snapshot,
          {
            getEvents: async (params) => {
              expect(params.startLedger).toBe(LEDGER + 1)
              expect(params.filters[0]!.topics![0]).toEqual(
                winner.events.at(-1)!.topic
              )
              return page([winner.events.at(-1)!])
            },
          },
          server,
          PASSPHRASE,
          decode
        )
        expect(resultOnChain.kind).toBe('found')
        const fee = await readFee(snapshot, server, PASSPHRASE)
        expect(fee).toMatchObject({
          kind: 'paid',
          success: !across,
          fee: '7654',
        })
        // A lost reply, then a fee answer with the receipt still unindexed.
        const record = () =>
          t.run((ctx) => reconcile(ctx, snapshot, resultOnChain, fee, decode))
        expect(await record()).toEqual({ pollIndex: true })
        await record()
        const read = () => second.run((ctx) => result(ctx, policy, c.intentId))
        expect(await read()).toMatchObject({
          request: {
            state: 'confirmed',
            execution: { txHash: winner.answer.txHash },
          },
        })
        expect(await start(another, second)).toMatchObject({
          kind: 'current',
          open: { state: 'confirmed' },
        })
        vi.advanceTimersByTime(86400000)
        expect(await t.run((ctx) => due(ctx))).toEqual([prepared._id])
        for (const event of [...winner.events].reverse()) {
          await ingestAnyOrder(t, event)
          if (event.id === winner.events.at(-1)!.id)
            await indexCompanion(t, event.id)
          const prior = await get()
          await t.run((ctx) =>
            reconcile(
              ctx,
              prior,
              { kind: 'waiting' },
              { kind: 'unknown' },
              decode
            )
          )
          if (event !== winner.events[0])
            expect((await get()).fundingOpen).toBe(true)
        }
        expect(await read()).toMatchObject({
          kind: 'blocked',
          reason: 'sign-in',
        })
        const renewed = await t.run((ctx) =>
          ctx.db.insert('authSessions', {
            userId: prepared.userId,
            expirationTime: Date.now() + 3600000,
          })
        )
        const reopened = t.withIdentity({
          subject: `${prepared.userId}|${renewed}`,
        })
        expect(
          await reopened.run((ctx) => result(ctx, policy, c.intentId))
        ).toMatchObject({
          request: {
            state: 'added',
            keyId: c.key ? 0 : null,
            sponsorTxHash: sponsor.answer.txHash,
            execution: { txHash: winner.answer.txHash, ledger: LEDGER + 120 },
          },
        })
        await ingestAnyOrder(t, ...winner.events)
        await record()
        expect(
          await t.run((ctx) => ctx.db.query('sponsorDays').collect())
        ).toMatchObject([{ spentStroops: '7654' }])
        expect(
          await t.run((ctx) => ctx.db.query('tabAccounts').collect())
        ).toMatchObject([{ confirmedBalance: XLM.toString() }])
        expect(
          await t.run((ctx) => ctx.db.query('tabSessionKeys').collect())
        ).toHaveLength(c.key ? 1 : 0)
      })
    }

  it('tracks an alternate relay before sponsor dispatch and requests indexing only for the winning transaction', async () => {
    const { t, get, id, take, second, policy } = await published(choice)
    const row = await get()
    const tx = transaction(row, Keypair.random().publicKey())
    const pollIndex = vi.fn(async () => {})
    await checkAdd(row, {
      events: { getEvents: async () => page([tx.events.at(-1)!]) },
      server: {
        getTransaction: async () => tx.answer,
      } as unknown as SponsorServer,
      decode,
      pollIndex,
      window: (prior) => t.run((ctx) => fundingWindow(ctx, prior)),
      record: (prior, proof, fee) =>
        t.run((ctx) => reconcile(ctx, prior, proof, fee, decode)),
    })
    expect(pollIndex).toHaveBeenCalledOnce()
    await expect(take(id)).rejects.toThrow()
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: {
        state: 'confirmed',
        sponsorTxHash: null,
        execution: { txHash: tx.answer.txHash },
      },
    })
    expect(await t.run((ctx) => ctx.db.query('sponsorDays').collect())).toEqual(
      []
    )
  })
  it('holds on a gap or partial page and closes only on full absence', async () => {
    const { t, get, id, second, policy } = await published(choice)
    const row = await get()
    const tx = transaction(row, Keypair.random().publicKey())
    const server = {
      getTransaction: async () => tx.answer,
    } as unknown as SponsorServer
    const observe = (p: ReturnType<typeof page>) =>
      readExecution(
        row,
        { getEvents: async () => p },
        server,
        PASSPHRASE,
        decode
      )
    expect((await observe(page([tx.events.at(-1)!]))).kind).toBe('found')
    expect(
      (await observe(page([tx.events.at(-1)!, tx.events.at(-1)!]))).kind
    ).toBe('found')
    expect((await observe(page([], LEDGER, LEDGER + 120))).kind).toBe('waiting')
    const gap = await observe(page([], LEDGER + 2))
    expect(gap.kind).toBe('gap')
    expect(
      (
        await observe({
          ...page(),
          cursor: operationEventId(LEDGER + 119, 1, 0, 0),
        })
      ).kind
    ).toBe('gap')
    vi.advanceTimersByTime(600000)
    await t.run((ctx) => reconcile(ctx, row, gap, { kind: 'unknown' }, decode))
    const lookup = await second.run((ctx) => current(ctx, policy))
    expect(lookup).toMatchObject({
      open: { state: 'unresolved', requestId: id },
    })
    expect(lookup).not.toHaveProperty('open.reference')
    const now = await get()
    await advanceIndex(t)
    const absent = await observe(page())
    await t.run((ctx) =>
      reconcile(ctx, now, absent, { kind: 'unknown' }, decode)
    )
    expect(
      await second.run((ctx) => result(ctx, policy, choice.intentId))
    ).toMatchObject({ request: { state: 'not-added', reason: 'expired' } })
  })
})

describe('incomplete or conflicting evidence', () => {
  it('requires both the approval and the envelope history before reporting no add', async () => {
    const { t, get, id, take, send, second, policy } = await published(choice)
    await take(id)
    await send(id)
    const row = await get()
    const missing = (window: ReturnType<typeof page>) =>
      ({
        getTransaction: async () => ({
          ...window,
          status: 'NOT_FOUND',
          txHash: hash,
        }),
      }) as unknown as SponsorServer
    const full = page()
    const absent = await readExecution(
      row,
      { getEvents: async () => full },
      missing(full),
      PASSPHRASE,
      decode
    )
    expect(absent.kind).toBe('absent')
    for (const window of [
      { ...full, oldestLedger: LEDGER + 2 },
      { ...full, oldestLedgerCloseTime: row.signedAt! + 1 },
      { ...full, latestLedgerCloseTime: row.maxTime! },
      { ...full, latestLedger: row.funding.lastValid },
    ]) {
      const fee = await readFee(row, missing(window), PASSPHRASE)
      expect(fee.kind).toBe('unknown')
      const currentRow = await get()
      await t.run((ctx) => reconcile(ctx, currentRow, absent, fee, decode))
      expect((await get()).fundingOpen).toBe(true)
    }
    await advanceIndex(t)
    const done = await readFee(row, missing(full), PASSPHRASE)
    expect(done).toEqual({ kind: 'absent', hash, checkedAt: Date.now() })
    const latest = await get()
    await t.run((ctx) => reconcile(ctx, latest, absent, done, decode))
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: null,
      recent: [{ state: 'not-added', reason: 'expired' }],
    })
    expect(await t.run((ctx) => ctx.db.query('sponsorDays').collect())).toEqual(
      []
    )
  })

  it('an earlier scan cannot erase a hash committed before it returned', async () => {
    const { t, get, id, take, send } = await published(choice)
    await take(id)
    const stale = await get()
    await send(id)
    await t.run((ctx) =>
      reconcile(
        ctx,
        stale,
        { kind: 'absent', checkedAt: Date.now() },
        { kind: 'unknown' },
        decode
      )
    )
    expect(await get()).toMatchObject({
      fundingOpen: true,
      status: 'pending',
      txHash: hash,
    })
  })

  it('an unrelated transfer of the same amount with a different reference cannot complete this review', async () => {
    const { t, get, second, policy } = await published(choice)
    const row = await get()
    const other = {
      ...row,
      funding: {
        ...row.funding,
        reference: row.funding.reference.slice(0, 8) + '09'.repeat(28),
      },
    }
    const tx = transaction(other, source)
    const server = {
      getTransaction: async () => tx.answer,
    } as unknown as SponsorServer
    const mismatch = await readExecution(
      row,
      { getEvents: async () => page([tx.events.at(-1)!]) },
      server,
      PASSPHRASE,
      decode
    )
    expect(mismatch.kind).toBe('gap')
    const correct = transaction(row, source).events.at(-1)!
    expect(
      await readExecution(
        row,
        { getEvents: async () => page([correct, tx.events.at(-1)!]) },
        server,
        PASSPHRASE,
        decode
      )
    ).toEqual({ kind: 'gap' })
    await t.run((ctx) =>
      reconcile(ctx, row, mismatch, { kind: 'unknown' }, decode)
    )
    const fresh = await get()
    expect(fresh.funding.uncertain).toBe(true)
    await advanceIndex(t)
    expect(fresh.funding.conflict).toBeUndefined()
    await t.run((ctx) =>
      reconcile(
        ctx,
        fresh,
        { kind: 'absent', checkedAt: Date.now() },
        { kind: 'unknown' },
        decode
      )
    )
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: null,
      recent: [{ state: 'not-added' }],
    })
  })

  it('keeps contradictory matching receipts open across a later empty read', async () => {
    const { t, get, second, policy } = await published(choice)
    const row = await get()
    const winners = [source, Keypair.random().publicKey()].map((payer, i) =>
      transaction(row, payer, 9, undefined, i + 1)
    )
    const server = {
      getTransaction: vi.fn(
        async (id: string) =>
          winners.find((w) => w.answer.txHash === id)!.answer
      ),
    } as unknown as SponsorServer
    const read = (r: Add) =>
      readExecution(
        r,
        { getEvents: async () => page(winners.map((w) => w.events.at(-1)!)) },
        server,
        PASSPHRASE,
        decode
      )
    const evidence = await read(row)
    expect(evidence.kind).toBe('contradiction')
    await t.run((ctx) =>
      reconcile(ctx, row, evidence, { kind: 'unknown' }, decode)
    )
    const once = await get()
    expect(once.funding.conflict).toBeUndefined()
    expect(once.funding.evidence).toEqual({
      first: {
        checkedAt: Date.now(),
        txHash: winners[0]!.answer.txHash,
        eventId: winners[0]!.events.at(-1)!.id,
        otherTxHash: winners[1]!.answer.txHash,
        otherEventId: winners[1]!.events.at(-1)!.id,
      },
    })
    vi.advanceTimersByTime(30000)
    // Neither a repeated write nor an old in-flight check is a second read.
    await t.run((ctx) =>
      reconcile(ctx, once, evidence, { kind: 'unknown' }, decode)
    )
    expect((await get()).funding.conflict).toBeUndefined()
    winners.reverse()
    const next = await get()
    const secondRead = await read(next)
    await t.run((ctx) =>
      reconcile(ctx, row, secondRead, { kind: 'unknown' }, decode)
    )
    expect((await get()).funding.conflict).toBeUndefined()
    await t.run((ctx) =>
      reconcile(ctx, next, secondRead, { kind: 'unknown' }, decode)
    )
    const fresh = await get()
    expect(fresh.funding.evidence?.second).toEqual({
      ...once.funding.evidence!.first,
      checkedAt: Date.now(),
    })
    await advanceIndex(t)
    expect(fresh.funding.conflict).toBe(true)
    await t.run((ctx) =>
      reconcile(
        ctx,
        fresh,
        { kind: 'absent', checkedAt: Date.now() },
        { kind: 'unknown' },
        decode
      )
    )
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: { state: 'under-review' },
    })
  })
})

async function emptyScan(
  t: FundingTest,
  row: Add,
  answer?: unknown,
  beforeWrite?: () => Promise<void>
) {
  const getTransaction = vi.fn().mockResolvedValue(answer)
  const outcome = await checkAdd(row, {
    events: { getEvents: async () => page() },
    server: { getTransaction },
    window: (prior) => t.run((ctx) => fundingWindow(ctx, prior)),
    record: async (prior, execution, fee) => {
      await beforeWrite?.()
      return t.run((ctx) => reconcile(ctx, prior, execution, fee, decode))
    },
    decode,
    pollIndex: vi.fn(),
  })
  return { outcome, getTransaction }
}

async function localEvents(
  t: FundingTest,
  count: number,
  {
    type = 'deposited',
    who = reader,
    chainEpoch = 'testnet-tab',
    contractId = TAB,
    order = 1,
  } = {}
) {
  await t.run(async ({ db }) => {
    for (let i = 0; i < count; i++) {
      await db.insert('chainEvents', {
        network: 'TESTNET',
        chainEpoch,
        contractId,
        ledger: LEDGER + 2,
        ledgerCloseTime: 1,
        eventId: operationEventId(LEDGER + 2, order + i, 0, 0),
        txHash: hash,
        type,
        topics: [type, who],
        data: {},
        handled: 'pending',
      })
    }
  })
}

// Direct treasury invocations use the same argument positions as practice.ts.
// The reader's own add is still only a prepared request during the gift.
function practiceDeposit(
  row: Add,
  name: 'grant_session' | 'grant_gift',
  to = reader,
  companion = false
) {
  const args = [
    new Address(source).toScVal(),
    new Address(to).toScVal(),
    i128(XLM),
  ]
  if (name === 'grant_session')
    args.push(bytes(SESSION_PUBLIC), u32(VALID_UNTIL), i128(XLM))
  else args.push(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Raise'), u32(0)]))
  const op = Operation.invokeContractFunction({
    contract: TAB,
    function: name,
    args,
  })
  return transaction(row, source, 10, companion ? undefined : 'ordinary', 1, op)
}

describe('checking an empty funding window', () => {
  for (const name of ['grant_session', 'grant_gift'] as const)
    it(`recognizes our direct ${name} only from its own recorded transaction`, async () => {
      const { t, get } = await published(choice)
      const row = await get()
      const gift = practiceDeposit(row, name)
      await advanceIndex(t)
      await ingestAnyOrder(t, gift.events[0]!)
      const wrong = practiceDeposit(row, name, source)
      await emptyScan(t, row, wrong.answer)
      expect((await get()).fundingOpen).toBe(true)
      const { getTransaction } = await emptyScan(t, await get(), gift.answer)
      expect(getTransaction).toHaveBeenCalledExactlyOnceWith(gift.answer.txHash)
      expect(await get()).toMatchObject({
        fundingOpen: false,
        funding: { reason: 'expired' },
      })
      expect((await get()).funding.execution).toBeUndefined()
    })

  for (const variant of [
    'wrapper',
    'unknown function',
    'another recipient',
    'companion',
  ] as const)
    it(`holds the deposit for review on ${variant}`, async () => {
      const { t, get } = await published(choice)
      const row = await get()
      const direct = balanceCallArgs(callSpec(row, 'ordinary'))
      let tx: ReturnType<typeof transaction>
      if (variant === 'another recipient')
        tx = practiceDeposit(row, 'grant_session', source)
      else if (variant === 'companion')
        tx = practiceDeposit(row, 'grant_gift', reader, true)
      else
        tx = transaction(
          row,
          source,
          10,
          'ordinary',
          1,
          Operation.invokeContractFunction({
            ...direct,
            contract:
              variant === 'wrapper'
                ? StrKey.encodeContract(Buffer.alloc(32, 7))
                : TAB,
            function:
              variant === 'unknown function' ? 'other_call' : direct.function,
          })
        )
      await advanceIndex(t)
      await ingestAnyOrder(t, tx.events[0]!)
      await emptyScan(t, row, tx.answer)
      expect((await get()).fundingOpen).toBe(true)
    })

  for (const mismatch of ['reader', 'reference'] as const)
    it(`holds an unrelated checked call with another companion ${mismatch}`, async () => {
      const { t, get } = await published(choice)
      const row = await get()
      const different = {
        ...row,
        funding: {
          ...row.funding,
          reference: row.funding.reference.slice(0, 8) + '01'.repeat(28),
        },
      }
      const other = transaction(different, source)
      const topics =
        other.answer.events.contractEventsXdr[0]!.at(-1)!.body.v0.topics
      if (mismatch === 'reader') topics[1] = new Address(source).toScVal()
      else topics[2] = bytes(row.funding.reference)
      await advanceIndex(t)
      await ingestAnyOrder(t, other.events[0]!)
      await emptyScan(t, row, other.answer)
      expect((await get()).fundingOpen).toBe(true)
    })

  it('ignores a funding event from another network in the same epoch', async () => {
    const { t, get } = await published(choice)
    await advanceIndex(t)
    await localEvents(t, 1, { type: 'funding_applied' })
    await t.run(async ({ db }) => {
      const event = (await db
        .query('chainEvents')
        .withIndex('by_type_ledger', (q) => q.eq('type', 'funding_applied'))
        .unique())!
      await db.patch(event._id, {
        network: 'MAINNET',
        topics: [
          'funding_applied',
          reader,
          (await db.query('sponsoredCalls').unique())!.funding!.reference,
        ],
      })
    })
    await emptyScan(t, await get())
    expect((await get()).fundingOpen).toBe(false)
  })

  // A one-element array coerces to valid hex in RegExp.test. The type check matters.
  for (const bad of [['ab'.repeat(32)], 'abcd'])
    it(`holds a malformed local reference ${bad}`, async () => {
      const { t, get } = await published(choice)
      await advanceIndex(t)
      await localEvents(t, 1, { type: 'funding_applied' })
      await t.run(async ({ db }) => {
        const event = (await db
          .query('chainEvents')
          .withIndex('by_type_ledger', (q) => q.eq('type', 'funding_applied'))
          .unique())!
        await db.patch(event._id, { topics: ['funding_applied', reader, bad] })
      })
      await emptyScan(t, await get())
      expect((await get()).fundingOpen).toBe(true)
    })

  it('requires the current cursor to reach the deadline again inside the closing mutation', async () => {
    const { t, get } = await published(choice)
    const row = await get()
    const { lastValid } = row.funding
    await advanceIndex(t)
    await emptyScan(t, row, undefined, () => advanceIndex(t, lastValid - 1))
    expect((await get()).fundingOpen).toBe(true)
    await advanceIndex(t, lastValid + 0.1)
    await emptyScan(t, await get())
    expect((await get()).fundingOpen).toBe(true)
    await advanceIndex(t, lastValid, 'previous')
    await emptyScan(t, await get())
    expect((await get()).fundingOpen).toBe(true)
    await advanceIndex(t, lastValid)
    await emptyScan(t, await get())
    expect((await get()).fundingOpen).toBe(false)
  })

  for (const status of [
    'RESET_DETECTED',
    'BEHIND_RETENTION',
    'missing',
  ] as const)
    it(`holds when the cursor is ${status}`, async () => {
      const { t, get } = await published(choice)
      await advanceIndex(t)
      await t.run(async ({ db }) => {
        const cursor = await db.query('chainCursor').unique()
        if (status === 'missing') await db.delete(cursor!._id)
        else await db.patch(cursor!._id, { status })
      })
      await emptyScan(t, await get())
      expect((await get()).fundingOpen).toBe(true)
    })

  for (const who of [reader, new Address(reader).toScVal().toXdr('base64')])
    it(`holds an undecodable event naming the reader in ${who === reader ? 'decoded' : 'raw'} topics`, async () => {
      const { t, get } = await published(choice)
      await advanceIndex(t)
      await localEvents(t, 1, { type: 'undecodable', who })
      await emptyScan(t, await get())
      expect((await get()).fundingOpen).toBe(true)
    })

  it('ignores other readers and other contracts and epochs even in a busy window', async () => {
    const { t, get } = await published(choice)
    await advanceIndex(t)
    const other = StrKey.encodeContract(Buffer.alloc(32, 7))
    await localEvents(t, 129, { who: other })
    await localEvents(t, 1, { who: other, type: 'undecodable', order: 130 })
    await localEvents(t, 1, { contractId: other, order: 131 })
    await localEvents(t, 1, { chainEpoch: 'previous', order: 132 })
    const { getTransaction } = await emptyScan(t, await get())
    expect(getTransaction).not.toHaveBeenCalled()
    expect((await get()).fundingOpen).toBe(false)
  })

  it('reports overflow instead of declaring absence from a truncated window', async () => {
    const { t, get } = await published(choice)
    await advanceIndex(t)
    await localEvents(t, 2001, {
      who: StrKey.encodeContract(Buffer.alloc(32, 7)),
    })
    const { outcome } = await emptyScan(t, await get())
    expect(outcome).toEqual({ pollIndex: false, overflow: true })
    expect((await get()).fundingOpen).toBe(true)
  })

  it('reports too many same-reader lookups before querying any transactions', async () => {
    const { t, get } = await published(choice)
    await advanceIndex(t)
    await localEvents(t, 21)
    const { outcome, getTransaction } = await emptyScan(t, await get())
    expect(outcome).toEqual({ pollIndex: false, overflow: true })
    expect(getTransaction).not.toHaveBeenCalled()
    expect((await get()).fundingOpen).toBe(true)
  })

  for (const c of [choice, session])
    it(`excludes an ordinary ${c.call} only after checking its transaction`, async () => {
      const { t, get } = await published(c)
      const row = await get()
      const other = transaction(row, source, 10, 'ordinary')
      await advanceIndex(t)
      await ingestAnyOrder(t, ...other.events)
      const { getTransaction } = await emptyScan(t, row, other.answer)
      expect(getTransaction).toHaveBeenCalledExactlyOnceWith(
        other.answer.txHash
      )
      expect(await get()).toMatchObject({
        fundingOpen: false,
        funding: { reason: 'expired' },
      })
    })

  it('holds an unpaired deposit if the transaction is unavailable or does not match', async () => {
    const { t, get } = await published(choice)
    const row = await get()
    const other = transaction(row, source, 10, 'ordinary')
    await advanceIndex(t)
    await ingestAnyOrder(t, ...other.events)
    for (const change of [
      { status: 'NOT_FOUND' },
      { status: 'FAILED' },
      { txHash: hash },
      { ledger: LEDGER },
      { applicationOrder: 2 },
      { envelopeXdr: transaction(row, source).answer.envelopeXdr },
      { events: { contractEventsXdr: [[]] } },
    ]) {
      const { getTransaction } = await emptyScan(t, await get(), {
        ...other.answer,
        ...change,
      })
      expect(getTransaction).toHaveBeenCalledExactlyOnceWith(
        other.answer.txHash
      )
      expect((await get()).fundingOpen).toBe(true)
    }
    await emptyScan(t, await get(), other.answer, () => localEvents(t, 1))
    expect((await get()).fundingOpen).toBe(true)
  })

  it('holds the matching checked call even when the index lacks the companion', async () => {
    const { t, get } = await published(choice)
    const row = await get()
    const own = transaction(row, source)
    await advanceIndex(t)
    await ingestAnyOrder(t, own.events[0]!)
    await emptyScan(t, row, own.answer)
    expect((await get()).fundingOpen).toBe(true)
  })

  it('excludes a different checked reference only on its matching companion', async () => {
    const { t, get } = await published(choice)
    const row = await get()
    const other = transaction(
      {
        ...row,
        funding: {
          ...row.funding,
          reference: row.funding.reference.slice(0, 8) + '01'.repeat(28),
        },
      },
      source
    )
    await advanceIndex(t)
    await ingestAnyOrder(t, ...other.events)
    await emptyScan(t, row, {
      ...other.answer,
      events: {
        contractEventsXdr: [
          other.answer.events.contractEventsXdr[0]!.slice(0, 1),
        ],
      },
    })
    expect((await get()).fundingOpen).toBe(true)
    await emptyScan(t, await get(), other.answer)
    expect((await get()).fundingOpen).toBe(false)
  })
})

async function dispatchedAdd() {
  const data = await published(choice)
  const { get, take, first, policy, id } = data
  const tx = transaction(await get(), source)
  await take(id)
  await first.run((ctx) =>
    dispatch(
      ctx,
      policy,
      id,
      tx.answer.txHash,
      '1000000',
      Math.floor(Date.now() / 1000) + 120,
      source
    )
  )
  return { ...data, row: await get(), tx }
}

describe('separate funding and fee evidence', () => {
  for (const success of [true, false])
    it(`reports a booked ${success ? 'success with a different winner' : 'failure with the same winner'} immediately and once`, async () => {
      const { t, row, tx, get, second, policy } = await dispatchedAdd()
      const fee = await readFee(
        row,
        {
          getTransaction: vi.fn().mockResolvedValue({
            ...tx.answer,
            status: success ? 'SUCCESS' : 'FAILED',
          }),
        },
        PASSPHRASE
      )
      await t.run((ctx) =>
        reconcile(ctx, row, { kind: 'waiting' }, fee, decode)
      )
      const booked = await get()
      expect(booked).toMatchObject({
        fundingOpen: true,
        status: success ? 'sent' : 'failed',
        feeStroops: '7654',
        funding: { feeState: 'paid' },
      })
      vi.advanceTimersByTime(30000)
      const winner = success
        ? transaction(booked, Keypair.random().publicKey(), 10, undefined, 2)
        : tx
      const proof = await observeTransaction(booked, winner)
      expect(proof.kind).toBe('found')
      await ingestAnyOrder(t, ...winner.events)
      await indexCompanion(t, winner.events.at(-1)!.id)
      const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const record = () =>
          t.run((ctx) =>
            reconcile(ctx, booked, proof, { kind: 'unknown' }, decode)
          )
        expect(await record()).toEqual({ pollIndex: false, conflict: true })
        await record()
        const settled = await get()
        expect(settled).toMatchObject({
          fundingOpen: false,
          feeStroops: '7654',
          funding: {
            conflict: true,
            feeState: 'paid',
            execution: { txHash: winner.answer.txHash },
          },
        })
        expect(settled.funding.evidence).toEqual({
          first: {
            checkedAt: Date.now(),
            txHash: tx.answer.txHash,
            otherTxHash: winner.answer.txHash,
            otherEventId: winner.events.at(-1)!.id,
          },
        })
        expect(settled.fundingNextCheckAt).toBeUndefined()
        expect(
          await t.query(internal.sponsorStore.listFundingReviews, {
            list: 'conflict',
            cursor: null,
          })
        ).toEqual({
          complete: true,
          cursor: null,
          rows: [
            {
              requestId: row.requestId,
              parked: null,
              conflict: true,
              overdue: false,
              acknowledged: false,
              needsAttention: false,
            },
          ],
        })
        expect(
          await t.action(internal.sponsor.reviewFunding, {
            requestId: row.requestId,
          })
        ).toEqual({ status: 'unproven' })
        expect(await get()).toEqual(settled)
        expect(
          await second.run((ctx) => result(ctx, policy, choice.intentId))
        ).toMatchObject({
          request: {
            state: 'added',
            execution: { txHash: winner.answer.txHash },
          },
        })
        expect(alert).toHaveBeenCalledExactlyOnceWith(
          '[sponsor] FUNDING_CONFLICT',
          row.requestId
        )
        expect(
          await t.run((ctx) => ctx.db.query('sponsorDays').collect())
        ).toMatchObject([{ day: row.day, spentStroops: '7654' }])
      } finally {
        alert.mockRestore()
      }
    })

  it('keeps the maximum and slot for an absent fee on another Tab', async () => {
    const { t, row, tx, get } = await dispatchedAdd()
    await advanceIndex(t)
    vi.stubEnv('TAB_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 7)))
    const answer = { ...page(), status: 'NOT_FOUND', txHash: tx.answer.txHash }
    await emptyScan(t, row, answer)
    expect(await get()).toMatchObject({
      status: 'pending',
      fundingOpen: true,
      feeStroops: '1000000',
      funding: { feeState: 'open' },
    })
    expect(
      await t.run((ctx) => activeFunding(ctx, Date.now()).take(2))
    ).toHaveLength(1)
    expect(await t.run((ctx) => dayCommitted(ctx, '2027-01-01'))).toBe(
      BigInt(1000000)
    )
  })

  it('requires a clear window before reporting a successful sponsor without an event', async () => {
    const { t, row, tx, get } = await dispatchedAdd()
    await emptyScan(t, row, tx.answer)
    const sent = await get()
    expect(sent.status).toBe('sent')
    expect(sent.funding.evidence).toBeUndefined()
    expect(sent.fundingOpen).toBe(true)
  })

  it('preserves an execution disagreement across an empty scan with a successful sponsor', async () => {
    const { t, row, tx, get } = await dispatchedAdd()
    const disagreement = await observeTransaction(
      row,
      transaction(row, source, 10, 'amount')
    )
    const fee = await readFee(
      row,
      { getTransaction: vi.fn().mockResolvedValue(tx.answer) },
      PASSPHRASE
    )
    await t.run((ctx) => reconcile(ctx, row, disagreement, fee, decode))
    const prior = await get()
    expect(prior.funding.evidence?.first.eventId).toBeDefined()
    vi.advanceTimersByTime(30000)
    await advanceIndex(t)
    await emptyScan(t, prior)
    expect((await get()).funding.evidence).toEqual(prior.funding.evidence)
  })

  it('requires a new clear read for a landed sponsor without an event', async () => {
    const { t, row, tx, get } = await dispatchedAdd()
    await advanceIndex(t)
    await emptyScan(t, row, tx.answer)
    const first = await get()
    await emptyScan(t, first)
    expect((await get()).funding.conflict).toBeUndefined()
    vi.advanceTimersByTime(30000)
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await emptyScan(t, await get())
      const held = await get()
      expect(held.funding.conflict).toBe(true)
      expect(held.funding.evidence?.second).toEqual({
        txHash: row.txHash,
        checkedAt: Date.now(),
      })
      expect(held.fundingOpen).toBe(true)
      expect(alert).toHaveBeenCalledExactlyOnceWith(
        '[sponsor] FUNDING_CONFLICT',
        row.requestId
      )
    } finally {
      alert.mockRestore()
    }
  })

  it('keeps a found result under review after a stored execution conflict', async () => {
    const { t, get } = await published(choice)
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const sameTransaction = transaction(await get(), source, 10, 'amount')
      for (let i = 0; i < 2; i++) {
        const row = await get()
        const bad = await observeTransaction(row, sameTransaction)
        await t.run((ctx) =>
          reconcile(ctx, row, bad, { kind: 'unknown' }, decode)
        )
        vi.advanceTimersByTime(30000)
      }
      const prior = await get()
      expect(prior.funding.conflict).toBe(true)
      const tx = transaction(prior, source)
      const good = await observeTransaction(prior, tx)
      expect(good.kind).toBe('found')
      await ingestAnyOrder(t, ...tx.events)
      await indexCompanion(t, tx.events.at(-1)!.id)
      await t.run((ctx) =>
        reconcile(ctx, prior, good, { kind: 'unknown' }, decode)
      )
      const held = await get()
      expect(held.fundingOpen).toBe(true)
      expect(held.funding.execution).toBeUndefined()
      expect(held.funding.evidence).toEqual(prior.funding.evidence)
    } finally {
      alert.mockRestore()
    }
  })

  it('closes a verified add through a fee dispute and clears that dispute on a consistent answer', async () => {
    const { t, prior, second, policy, get } = await relayedAdd(choice)
    const paid = {
      kind: 'paid' as const,
      hash,
      success: true,
      fee: '7654',
      checkedAt: Date.now(),
      ledger: LEDGER + 120,
    }
    await t.run((ctx) =>
      reconcile(ctx, prior, { kind: 'waiting' }, paid, decode)
    )
    const first = await get()
    expect(first.fundingOpen).toBe(false)
    expect(first.funding.feeState).toBe('open')
    expect(first.funding.evidence?.first.txHash).toBe(hash)
    const read = () => second.run((ctx) => result(ctx, policy, choice.intentId))
    const added = await read()
    expect(added).toMatchObject({ request: { state: 'added' } })
    vi.advanceTimersByTime(30000)
    const correct = { ...paid, checkedAt: Date.now(), success: false }
    await t.run((ctx) =>
      reconcile(ctx, first, { kind: 'waiting' }, correct, decode)
    )
    const after = await get()
    expect(after.funding.evidence).toBeUndefined()
    expect(after.funding.conflict).toBeUndefined()
    expect(after.funding.feeState).toBe('paid')
    expect(await read()).toEqual(added)
    expect(
      await t.run((ctx) => ctx.db.query('sponsorDays').collect())
    ).toMatchObject([{ day: first.day, spentStroops: '7654' }])
  })

  for (const archive of [false, true])
    it(`keeps the maximum for the winning sponsor despite ${archive ? 'archival review' : 'repeated fee absence'} and closes the add`, async () => {
      const { t, get, id, row, tx, second, policy } = await dispatchedAdd()
      const proof = await observeTransaction(row, tx)
      const absent = {
        kind: 'absent' as const,
        hash: tx.answer.txHash,
        checkedAt: Date.now(),
      }
      await t.run((ctx) => reconcile(ctx, row, proof, absent, decode))
      const first = await get()
      expect(first.fundingOpen).toBe(true)
      expect(first.funding.execution?.txHash).toBe(tx.answer.txHash)
      expect(first.funding.evidence?.first.txHash).toBe(tx.answer.txHash)
      expect(first.funding.feeState).toBe('open')
      const read = () =>
        second.run((ctx) => result(ctx, policy, choice.intentId))
      expect(await read()).toMatchObject({ request: { state: 'confirmed' } })
      vi.advanceTimersByTime(121000)
      if (archive)
        expect(await t.run((ctx) => endFeeReview(ctx, first))).toBe(true)
      await ingestAnyOrder(t, ...tx.events)
      await indexCompanion(t, tx.events.at(-1)!.id)
      const current = await get()
      const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await t.run((ctx) =>
          reconcile(
            ctx,
            current,
            { kind: 'waiting' },
            archive
              ? { kind: 'unknown' }
              : { ...absent, checkedAt: Date.now() },
            decode
          )
        )
        const after = await get()
        expect(after).toMatchObject({
          fundingOpen: false,
          status: 'pending',
          feeStroops: '1000000',
          funding: { feeState: archive ? 'unprovable' : 'open' },
        })
        expect(await read()).toMatchObject({ request: { state: 'added' } })
        expect(after.fundingCommitUntil).toBe(
          archive ? undefined : Number.MAX_SAFE_INTEGER
        )
        expect(await t.run((ctx) => dayCommitted(ctx, row.day))).toBe(
          BigInt(1000000)
        )
        expect(
          await t.run((ctx) => ctx.db.query('sponsorDays').collect())
        ).toEqual([])
        if (!archive) {
          expect(after.funding.conflict).toBe(true)
          expect(alert).toHaveBeenCalledExactlyOnceWith(
            '[sponsor] FUNDING_CONFLICT',
            id
          )
        }
      } finally {
        alert.mockRestore()
      }
    })

  it('records a successful sponsor with no matching event as evidence', async () => {
    const { t, get, row, tx } = await dispatchedAdd()
    await advanceIndex(t)
    await emptyScan(t, row, tx.answer)
    const after = await get()
    expect(after).toMatchObject({
      fundingOpen: true,
      status: 'sent',
      funding: {
        uncertain: true,
        evidence: {
          first: { txHash: tx.answer.txHash, checkedAt: Date.now() },
        },
      },
    })
    expect(after.funding.conflict).toBeUndefined()
  })

  it('does not release the fee maximum on a negative read before the index catches up', async () => {
    const { t, get, row, tx } = await dispatchedAdd()
    const answer = { ...page(), status: 'NOT_FOUND', txHash: tx.answer.txHash }
    await emptyScan(t, row, answer)
    const pending = await get()
    expect(pending).toMatchObject({
      fundingOpen: true,
      status: 'pending',
      feeStroops: '1000000',
    })
    await advanceIndex(t)
    await emptyScan(t, pending, answer)
    expect(await get()).toMatchObject({
      fundingOpen: false,
      status: 'failed',
      feeStroops: '0',
    })
  })

  it('holds an otherwise clear absence on one contradictory execution read', async () => {
    const { t, get } = await published(choice)
    const row = await get()
    const bad = await observeTransaction(
      row,
      transaction(row, source, 9, 'amount')
    )
    expect(bad.kind).toBe('contradiction')
    await t.run((ctx) => reconcile(ctx, row, bad, { kind: 'unknown' }, decode))
    const first = await get()
    expect(first.funding.evidence).toBeDefined()
    expect(first.funding.conflict).toBeUndefined()
    await advanceIndex(t)
    await emptyScan(t, first)
    expect((await get()).fundingOpen).toBe(true)
  })

  it('holds an indexed winner on contradictory execution evidence', async () => {
    const { t, prior, get } = await relayedAdd(choice)
    const bad = await observeTransaction(
      prior,
      transaction(prior, source, 9, 'amount', 2)
    )
    expect(bad.kind).toBe('contradiction')
    await t.run((ctx) =>
      reconcile(ctx, prior, bad, { kind: 'unknown' }, decode)
    )
    expect((await get()).fundingOpen).toBe(true)
  })

  it('does not accept a found execution outside the original token scope', async () => {
    const { t, get } = await published(choice)
    const row = await get()
    const proof = await observeTransaction(row, transaction(row, source))
    expect(proof.kind).toBe('found')
    vi.stubEnv('TOKEN_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 7)))
    await t.run((ctx) =>
      reconcile(ctx, row, proof, { kind: 'unknown' }, decode)
    )
    expect((await get()).funding.execution).toBeUndefined()
  })

  it('does not close an indexed receipt outside the original Tab scope', async () => {
    const { t, prior, get } = await relayedAdd(choice)
    vi.stubEnv('TAB_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 7)))
    await t.run((ctx) =>
      reconcile(ctx, prior, { kind: 'waiting' }, { kind: 'unknown' }, decode)
    )
    expect((await get()).fundingOpen).toBe(true)
  })
})

describe('bounded funding reads', () => {
  it('keeps malformed timestamps and references out of dispute evidence', async () => {
    const { t, get } = await published(choice)
    const read = {
      checkedAt: Date.now(),
      txHash: hash,
      eventId: operationEventId(LEDGER + 1, 1, 0, 0),
      otherTxHash: '11'.repeat(32),
      otherEventId: operationEventId(LEDGER + 1, 2, 0, 0),
    }
    for (const bad of [
      { checkedAt: 0 },
      { checkedAt: 1.5 },
      { txHash: 'bad' },
      { eventId: 'bad' },
      { otherTxHash: 'bad' },
      { otherEventId: 'bad' },
    ]) {
      const row = await get()
      await t.run((ctx) =>
        reconcile(
          ctx,
          row,
          { kind: 'contradiction', read: { ...read, ...bad } },
          { kind: 'unknown' },
          decode
        )
      )
      expect(
        (await get()).funding.evidence,
        JSON.stringify(bad)
      ).toBeUndefined()
    }
  })

  it('rejects oversized pages and duplicate event IDs with inconsistent content', async () => {
    const { get } = await published(choice)
    const row = await get()
    const tx = transaction(row, source)
    const event = tx.events.at(-1)!
    const getTransaction = vi.fn().mockResolvedValue(tx.answer)
    for (const events of [
      [event, event, event],
      [event, { ...event, value: 'different' }],
      [event, { ...event, ledger: event.ledger - 1 }],
      [event, { ...event, txHash: hash }],
    ]) {
      const answer = await readExecution(
        row,
        { getEvents: async () => page(events) },
        { getTransaction },
        PASSPHRASE,
        decode
      )
      expect(answer.kind).toBe('gap')
      expect(getTransaction).not.toHaveBeenCalled()
    }
  })

  it('rejects a signature that expired before the execution ledger', async () => {
    const { get } = await published(choice)
    const row = await get()
    expect(
      (await observeTransaction(row, transaction(row, source, 9, 'too-early')))
        .kind
    ).toBe('gap')
  })
})

describe('funding evidence across reads', () => {
  for (const change of ['argument', 'transfer'] as const)
    it(`rejects a changed ${change} even with unchanged events`, async () => {
      const { get, t } = await published(session)
      const row = await get()
      const correct = transaction(row, source, 10)
      const altered = transaction(row, source, 10, change)
      expect(altered.events.map((e) => [e.topic, e.value])).toEqual(
        correct.events.map((e) => [e.topic, e.value])
      )
      expect((await observeTransaction(row, correct)).kind).toBe('found')
      const answer = await observeTransaction(row, altered)
      expect(answer.kind).toBe(change === 'transfer' ? 'gap' : 'contradiction')
      await t.run((ctx) =>
        reconcile(ctx, row, answer, { kind: 'unknown' }, decode)
      )
      const after = await get()
      expect(after.fundingOpen).toBe(true)
      expect(after.funding.execution).toBeUndefined()
      expect(after.funding.conflict).toBeUndefined()
    })

  for (const change of ['expiry', 'credentials', 'mixed'] as const)
    it(`observes ${change} only on the matching indexed transaction`, async () => {
      const { get, t, second, policy } = await published(session)
      const row = await get()
      const nonce = change === 'mixed' ? 10 : 9
      const tx = transaction(row, source, nonce, change)
      expect(() =>
        checkSignedMatchesPrepared(
          row.entries,
          [authorization(row, true, nonce, change).toXdr('base64')],
          row.maxExpiration
        )
      ).toThrow()
      const answer = await observeTransaction(row, tx)
      expect(answer.kind).toBe('found')
      await ingestAnyOrder(t, ...tx.events)
      await indexCompanion(t, tx.events.at(-1)!.id)
      await t.run((ctx) =>
        reconcile(ctx, row, answer, { kind: 'unknown' }, decode)
      )
      expect(
        await second.run((ctx) => result(ctx, policy, session.intentId))
      ).toMatchObject({
        request: {
          state: 'added',
          execution: {
            txHash: tx.answer.txHash,
            authorization:
              change === 'expiry'
                ? 'different-expiry'
                : 'different-credentials',
          },
        },
      })
      expect(
        await t.run((ctx) => ctx.db.query('tabAccounts').collect())
      ).toMatchObject([{ confirmedBalance: XLM.toString() }])
    })

  it('reads incomplete or unverified transaction answers again without recording a conflict', async () => {
    const { get, t } = await published(choice)
    const row = await get()
    const tx = transaction(row, source)
    const other = transaction(row, Keypair.random().publicKey())
    const { answer } = tx
    for (const partial of [
      { events: undefined },
      { events: { contractEventsXdr: [] } },
      { events: { contractEventsXdr: [[]] } },
      {
        events: {
          contractEventsXdr: [answer.events.contractEventsXdr[0]!.slice(0, 1)],
        },
      },
      { envelopeXdr: undefined },
      { resultXdr: undefined },
      { envelopeXdr: other.answer.envelopeXdr },
      { txHash: other.answer.txHash },
      { status: 'FAILED' },
      { ledger: answer.ledger - 1 },
      { applicationOrder: 2 },
    ]) {
      expect(
        (await observeTransaction(row, tx, { ...answer, ...partial })).kind
      ).toBe('gap')
    }
    const incomplete = await observeTransaction(
      row,
      transaction(row, source, 9, 'unsigned')
    )
    expect(incomplete.kind).toBe('gap')
    await t.run((ctx) =>
      reconcile(ctx, row, incomplete, { kind: 'unknown' }, decode)
    )
    const pending = await get()
    expect(pending.funding.evidence).toBeUndefined()
    expect(pending.funding.conflict).toBeUndefined()
    const full = await observeTransaction(pending, tx)
    await t.run((ctx) =>
      reconcile(ctx, pending, full, { kind: 'unknown' }, decode)
    )
    expect((await get()).funding.execution?.txHash).toBe(answer.txHash)
  })

  it('keeps only the current disagreement and resolves a single bad read on a verified match', async () => {
    const { get, t } = await published(choice)
    const row = await get()
    for (const payer of [source, Keypair.random().publicKey()]) {
      const tx = transaction(row, payer, 10, 'amount')
      const prior = await get()
      const mismatch = await observeTransaction(prior, tx)
      await t.run((ctx) =>
        reconcile(ctx, prior, mismatch, { kind: 'unknown' }, decode)
      )
      expect((await get()).funding.evidence).toEqual({
        first: {
          checkedAt: Date.now(),
          txHash: tx.answer.txHash,
          eventId: tx.events.at(-1)!.id,
        },
      })
      vi.advanceTimersByTime(30000)
    }
    const prior = await get()
    const good = transaction(prior, source)
    const full = await observeTransaction(prior, good)
    await ingestAnyOrder(t, ...good.events)
    await indexCompanion(t, good.events.at(-1)!.id)
    await t.run((ctx) =>
      reconcile(ctx, prior, full, { kind: 'unknown' }, decode)
    )
    const final = await get()
    expect(final.fundingOpen).toBe(false)
    expect(final.funding.evidence).toBeUndefined()
    expect(final.funding.execution?.txHash).toBe(good.answer.txHash)
  })

  for (const type of ['deposited', 'funding_applied'] as const)
    it(`holds an empty RPC scan when local ${type} evidence exists at the boundary`, async () => {
      const { get, t, second, policy, start } = await published(choice)
      const row = await get()
      const tx = transaction(row, source)
      const first = row.funding.firstLedger
      const event =
        type === 'deposited'
          ? {
              ...tx.events[0]!,
              ledger: first,
              id: operationEventId(first, 1, 0, 0),
            }
          : tx.events.at(-1)!
      await advanceIndex(t)
      await ingestAnyOrder(t, event)
      await t.run((ctx) =>
        reconcile(
          ctx,
          row,
          { kind: 'absent', checkedAt: Date.now() },
          { kind: 'unknown' },
          decode
        )
      )
      expect(
        await second.run((ctx) => result(ctx, policy, choice.intentId))
      ).toMatchObject({ request: { state: 'unresolved', next: 'check' } })
      expect(await start(another)).toMatchObject({
        kind: 'current',
        open: { requestId: row.requestId },
      })
      expect((await get()).funding.conflict).toBeUndefined()
    })

  it('reports an archived unknown without an automatic retry or a negative receipt', async () => {
    const { get, t, second, policy, start } = await published(choice)
    const row = await get()
    // Fixture only. An archive decision is not part of the polling worker.
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        fundingOpen: false,
        fundingNextCheckAt: undefined,
        funding: { ...row.funding, reason: 'unknown', binding: undefined },
        entries: [],
      })
    )
    const lookup = await second.run((ctx) =>
      result(ctx, policy, choice.intentId)
    )
    expect(lookup).toMatchObject({
      request: {
        state: 'unknown',
        next: 'none',
        message: 'Quilltip could not confirm this add.',
      },
    })
    expect(lookup).not.toHaveProperty('request.reason')
    expect(lookup).not.toHaveProperty('request.evidence')
    expect(
      await start({ ...another, previousId: row.requestId }, second)
    ).toMatchObject({ kind: 'current', recent: [{ state: 'unknown' }] })
  })

  for (const variable of ['TAB_CONTRACT_ID', 'TOKEN_CONTRACT_ID'])
    it(`settles a fee on the original UTC day after midnight despite a changed ${variable}`, async () => {
      vi.setSystemTime(Date.UTC(2026, 11, 31, 23, 59, 45))
      const { get, t, take, id, first, policy } = await published(choice)
      const sponsor = transaction(await get(), source)
      await take(id)
      await first.run((ctx) =>
        dispatch(
          ctx,
          policy,
          id,
          sponsor.answer.txHash,
          '1000000',
          Math.floor(Date.now() / 1000) + 120,
          source
        )
      )
      const prior = await get()
      expect(prior.day).toBe('2026-12-31')
      vi.advanceTimersByTime(30000)
      expect(utcDay(Date.now())).toBe('2027-01-01')
      vi.stubEnv(variable, StrKey.encodeContract(Buffer.alloc(32, 7)))
      const fee = await readFee(
        prior,
        {
          getTransaction: vi
            .fn()
            .mockResolvedValue({ ...sponsor.answer, status: 'FAILED' }),
        },
        PASSPHRASE
      )
      const record = () =>
        t.run((ctx) =>
          reconcile(
            ctx,
            prior,
            { kind: 'absent', checkedAt: Date.now() },
            fee,
            decode
          )
        )
      await record()
      await record()
      expect(await get()).toMatchObject({
        status: 'failed',
        fundingOpen: true,
        funding: { feeState: 'paid', uncertain: true },
      })
      expect((await get()).fundingCommitUntil).toBeUndefined()
      expect(
        await t.run((ctx) => ctx.db.query('sponsorDays').collect())
      ).toMatchObject([{ day: '2026-12-31', spentStroops: '7654' }])
      expect(await t.run((ctx) => dayCommitted(ctx, '2027-01-01'))).toBe(
        BigInt(0)
      )
    })

  it('reports a contradictory late fee once after a new read and preserves the closed receipt', async () => {
    const { t, id, get, second, policy, prior } = await relayedAdd(choice)
    await t.run((ctx) =>
      reconcile(ctx, prior, { kind: 'waiting' }, { kind: 'unknown' }, decode)
    )
    const credited = await get()
    const read = () => second.run((ctx) => result(ctx, policy, choice.intentId))
    const before = await read()
    expect(before).toMatchObject({ request: { state: 'added' } })
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fee = {
        kind: 'paid' as const,
        success: true,
        hash,
        ledger: LEDGER + 120,
        fee: '7654',
        checkedAt: Date.now(),
      }
      const record = (row: Add, checkedAt: number) =>
        t.run((ctx) =>
          reconcile(
            ctx,
            row,
            { kind: 'waiting' },
            { ...fee, checkedAt },
            decode
          )
        )
      await record(credited, fee.checkedAt)
      const once = await get()
      expect(once.funding.conflict).toBeUndefined()
      expect(once.funding.evidence?.first.txHash).toBe(hash)
      expect(once.funding.feeState).toBe('open')
      expect(await read()).toEqual(before)
      vi.advanceTimersByTime(30000)
      await record(once, fee.checkedAt)
      expect(alert).not.toHaveBeenCalled()
      expect(await record(once, Date.now())).toBeNull()
      expect(await record(await get(), Date.now())).toEqual({
        pollIndex: false,
        conflict: true,
      })
      await record(once, Date.now())
      expect(alert).toHaveBeenCalledExactlyOnceWith(
        '[sponsor] FUNDING_CONFLICT',
        id
      )
      const after = await get()
      expect(after.funding.evidence?.second?.checkedAt).toBe(Date.now())
      expect(after.funding.conflict).toBe(true)
      expect(after.funding.feeState).toBe('paid')
      expect(after.fundingNextCheckAt).toBeUndefined()
      expect(await read()).toEqual(before)
      expect(
        await t.run((ctx) => ctx.db.query('sponsorDays').collect())
      ).toMatchObject([{ day: credited.day, spentStroops: '7654' }])
    } finally {
      alert.mockRestore()
    }
  })
})

describe('funding record boundaries', () => {
  it('scopes the latest terminal receipt without losing it behind other history', async () => {
    const { t, first, begin, start, policy, signer } = await setup()
    const original = await begin()
    await first.run((ctx) => stop(ctx, policy, original.requestId))
    const old = await t.run((ctx) => byRequest(ctx, original.requestId))
    const otherParent = await t.run(async (ctx) => {
      const source = await ctx.db.get(signer.parentId)
      const { _id, _creationTime, ...copy } = source!
      return ctx.db.insert('passkeyCredentials', {
        ...copy,
        credentialId: 'other',
      })
    })
    const { _id, _creationTime, ...copy } = old
    for (const delta of [
      { chainEpoch: 'old' },
      { tabContractId: 'old-tab' },
      { tokenContractId: 'old-asset' },
      { parentId: otherParent },
    ]) {
      await t.run(async (ctx) => {
        for (let i = 0; i < 11; i++) {
          const requestId = 'other-' + JSON.stringify(delta) + i
          await ctx.db.insert('sponsoredCalls', {
            ...copy,
            requestId,
            fundingIntentId: requestId,
            funding: { ...old.funding, ...delta },
          })
        }
      })
      expect(await first.run((ctx) => current(ctx, policy))).toMatchObject({
        kind: 'current',
        open: null,
        latestTerminalRequestId: original.requestId,
        recent: [{ requestId: original.requestId }],
      })
    }
    vi.stubEnv('CHAIN_EPOCH', 'new')
    expect(await first.run((ctx) => current(ctx, policy))).toMatchObject({
      kind: 'current',
      recent: [],
      latestTerminalRequestId: null,
    })
    expect(
      await first.run((ctx) => result(ctx, policy, choice.intentId))
    ).toEqual({ kind: 'blocked', reason: 'account' })
    vi.stubEnv('CHAIN_EPOCH', 'testnet-tab')
    expect(
      (await start({ ...another, previousId: original.requestId })).kind
    ).toBe('reserved')
  })

  it('never applies a replacement epoch’s answers to an unresolved original', async () => {
    const { t, id, get, take, send, start } = await published(choice)
    await take(id)
    await send(id)
    const snapshot = await get()
    vi.stubEnv('CHAIN_EPOCH', 'new')
    expect(await start(another)).toEqual({
      kind: 'blocked',
      reason: 'prior-add',
    })
    await t.run((ctx) =>
      reconcile(
        ctx,
        snapshot,
        { kind: 'absent', checkedAt: Date.now() },
        { kind: 'absent', hash, checkedAt: Date.now() },
        decode
      )
    )
    expect(await get()).toMatchObject({
      fundingOpen: true,
      funding: { uncertain: true, feeState: 'open' },
    })
    await advanceIndex(t)
    vi.stubEnv('CHAIN_EPOCH', 'testnet-tab')
    const prior = await get()
    await t.run((ctx) =>
      reconcile(
        ctx,
        prior,
        { kind: 'absent', checkedAt: Date.now() },
        { kind: 'absent', hash, checkedAt: Date.now() },
        decode
      )
    )
    // Restoring the label alone must not undo a retired epoch.
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingParked: 'epoch',
      fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
      funding: { feeState: 'open', uncertain: true },
    })
  })

  it('keeps all other sponsor services open at the funding ceiling and ignores expired reviews', async () => {
    const { t, userId, first, begin, start, policy } = await setup()
    const row = await begin()
    await first.run((ctx) => stop(ctx, policy, row.requestId))
    const next = { ...another, previousId: row.requestId }
    const now = Date.now()
    const dailyBudgetStroops = '20000000000'
    const day = utcDay(now - 90 * 86400000)
    const { _id, _creationTime, ...copy } = row
    const fill = async (expired: boolean, count: number) =>
      t.run(async (ctx) => {
        for (let i = 0; i < count; i++) {
          const requestId = (expired ? 'expired-' : 'pending-') + i
          await ctx.db.insert('sponsoredCalls', {
            ...copy,
            day,
            reader: requestId,
            requestId,
            fundingIntentId: requestId,
            feeStroops: '1000',
            status: expired ? 'prepared' : 'pending',
            expiresAt: now - 1,
            fundingCommitUntil: expired ? now - 1 : Number.MAX_SAFE_INTEGER,
            funding: { ...row.funding, feeState: expired ? undefined : 'open' },
            fundingOpen: expired,
            maxTime: expired ? undefined : Math.floor(now / 1000) - 86400,
            txHash: expired ? undefined : i.toString(16).padStart(64, '0'),
          })
        }
      })
    expect(FUNDING_SLOTS).toBe(256)
    await fill(true, 257)
    expect(await t.run((ctx) => dayCommitted(ctx, utcDay(now)))).toBe(BigInt(0))
    await fill(false, 256)
    const replay = await start(choice)
    expect(replay).toMatchObject({
      kind: 'found',
      request: {
        requestId: row.requestId,
        state: 'not-added',
        reason: 'stopped',
      },
    })
    expect(
      await first.run((ctx) => result(ctx, policy, choice.intentId))
    ).toEqual(replay)
    await expect(start(next)).rejects.toThrow(
      /No money was sent. Please try again later/
    )
    const carried = await t.run((ctx) => dayCommitted(ctx, utcDay(now)))
    expect(carried).toBe(BigInt(256000))
    expect(
      (await t.query(internal.windowCounts.read, {})).sponsor.committedStroops
    ).toBe('256000')
    await expect(
      t.run((ctx) => checkCommit(ctx, utcDay(now), BigInt(1), carried))
    ).rejects.toThrow(/SPONSOR_BUDGET_REACHED/)
    const db = internal.sponsorStore
    await t.mutation(db.reserveDeploy, {
      reader: 'new-account',
      dailyBudgetStroops,
      now,
      commitStroops: '400100',
    })
    const regular = await first.mutation(db.reserve, {
      userId,
      call: 'revoke_key',
      amount: '0',
      key: null,
      keyId: 0,
      passphrase: PASSPHRASE,
      dailyBudgetStroops,
      now,
    })
    await first.mutation(db.recordPrepared, {
      requestId: regular.requestId,
      entries: ['entry'],
      maxExpiration: LEDGER + 1,
      commitStroops: '400100',
      dailyBudgetStroops,
      now,
    })
    vi.stubEnv('CORE_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 7)))
    const articleId = await t.run((ctx) =>
      ctx.db.insert('articles', {
        authorId: userId,
        authorUsername: 'reader',
        slug: 'first',
        title: 'First',
        published: true,
        content: { type: 'doc', content: [] },
        contentHash: hash,
        contentHashSchema: ARTICLE_SCHEMA,
        contentVersion: 1,
        createdAt: now,
        updatedAt: now,
      })
    )
    const registration = await first.mutation(db.reserveRegistration, {
      userId,
      articleId,
      contentVersion: 1,
      contentHash: hash,
      arweaveId: null,
      dailyBudgetStroops,
      now,
    })
    expect(registration.alreadyOn).toBe(false)
    const rows = await t.run((ctx) =>
      ctx.db
        .query('sponsoredCalls')
        .withIndex('by_day_status', (q) => q.eq('day', utcDay(now)))
        .collect()
    )
    expect(rows.map((r) => r.call).sort()).toEqual([
      'deploy',
      'deposit',
      'register_article',
      'revoke_key',
    ])
    await t.run(async (ctx) => {
      const active = await byRequest(ctx, 'pending-0')
      expect(await endFeeReview(ctx, active)).toBe(true)
    })
    expect((await start(next)).kind).toBe('reserved')
  })

  it('excludes older ordinary records from both funding indexes and binds the fee state to dispatch', async () => {
    const { t, begin, publish, take, send } = await setup()
    const now = Date.now()
    await t.run(async (ctx) => {
      for (let i = 0; i < 400; i++)
        await ctx.db.insert('sponsoredCalls', {
          requestId: 'ordinary-' + i,
          reader,
          call: 'deploy',
          amount: '0',
          key: null,
          keyId: null,
          day: utcDay(now - 86400000),
          status: 'pending',
          entries: [],
          maxExpiration: 0,
          txHash: i.toString(16).padStart(64, '0'),
          feeStroops: '1',
          createdAt: now - 1,
          updatedAt: now - 1,
          expiresAt: now - 1,
        })
    })
    expect(await t.run((ctx) => activeFunding(ctx, now).collect())).toEqual([])
    expect(await t.run((ctx) => due(ctx))).toEqual([])
    const { requestId } = await begin()
    await publish(requestId)
    await take(requestId)
    const read = () => t.run((ctx) => byRequest(ctx, requestId))
    expect((await read()).funding.feeState).toBeUndefined()
    await send(requestId)
    const sent = await read()
    expect(sent).toMatchObject({ txHash: hash, funding: { feeState: 'open' } })
    expect(await t.run((ctx) => activeFunding(ctx, now).collect())).toEqual([
      sent,
    ])
    vi.setSystemTime(sent.fundingNextCheckAt! - 1)
    expect(await t.run((ctx) => due(ctx))).toEqual([])
    vi.advanceTimersByTime(1)
    expect(await t.run((ctx) => due(ctx))).toEqual([sent._id])
    await t.run((ctx) =>
      ctx.db.patch(sent._id, {
        funding: { ...sent.funding, feeState: undefined },
      })
    )
    await expect(read()).rejects.toThrow(/Missing funding record/)
  })

  it('schedules every open transition, clears the time on closure and skips a damaged row with no date', async () => {
    const { t, first, policy, begin, publish, take, send } = await setup()
    const row = await begin()
    const read = () => t.run((ctx) => byRequest(ctx, row.requestId))
    const check = async () => {
      expect(await read()).toMatchObject({
        fundingOpen: true,
        fundingNextCheckAt: expect.any(Number),
      })
    }
    await check()
    await publish(row.requestId)
    await check()
    await take(row.requestId)
    await check()
    await send(row.requestId)
    await check()
    await advanceIndex(t)
    const pending = await read()
    vi.setSystemTime(pending.fundingNextCheckAt!)
    expect(await t.run((ctx) => due(ctx))).toHaveLength(1)
    await t.run((ctx) =>
      ctx.db.patch(row._id, { fundingNextCheckAt: undefined })
    )
    expect(await t.run((ctx) => due(ctx))).toEqual([])
    // A damaged schedule must not make a second add possible.
    expect(await first.run((ctx) => current(ctx, policy))).toMatchObject({
      open: { state: 'checking' },
    })
    await t.run((ctx) =>
      reconcile(
        ctx,
        pending,
        { kind: 'absent', checkedAt: Date.now() },
        { kind: 'absent', hash, checkedAt: Date.now() },
        decode
      )
    )
    // Removing the schedule invalidates the outstanding read too.
    expect(await read()).toMatchObject({
      fundingOpen: true,
      funding: { feeState: 'open' },
    })
    expect((await read()).fundingNextCheckAt).toBeUndefined()
  })

  it('treats only the canonical zero as empty in earlier decimal amounts', async () => {
    const { t, first, userId, policy } = await setup()
    vi.stubEnv('CHECKED_TAB_FUNDING', 'false')
    const { requestId } = await first.mutation(internal.sponsorStore.reserve, {
      userId,
      call: 'deposit',
      amount: '1',
      key: null,
      keyId: null,
      passphrase: PASSPHRASE,
      dailyBudgetStroops: '100000000',
      now: Date.now(),
    })
    const prior = await t.run((ctx) =>
      ctx.db
        .query('sponsoredCalls')
        .withIndex('by_request', (q) => q.eq('requestId', requestId))
        .unique()
    )
    vi.stubEnv('CHECKED_TAB_FUNDING', 'true')
    for (const amount of [
      '0',
      '1',
      '9',
      '10',
      '1000000000000000000',
      '00',
      '0.0',
      '-1',
      '',
      ' 1',
    ]) {
      await t.run((ctx) => ctx.db.patch(prior!._id, { amount }))
      const state = await first.run((ctx) => current(ctx, policy))
      if (amount === '0') expect(state.kind).toBe('current')
      else expect(state).toEqual({ kind: 'blocked', reason: 'prior-add' })
    }
  })

  it('checks every sponsored transaction for a duplicate hash and replays a status without granting another dispatch', async () => {
    const { t, first, begin, publish, take, send, second, policy } =
      await setup()
    const row = await begin()
    await publish(row.requestId)
    await take(row.requestId)
    await t.run((ctx) =>
      ctx.db.insert('sponsoredCalls', {
        reader,
        call: 'register_key',
        amount: '0',
        key: null,
        keyId: null,
        requestId: 'unrelated',
        txHash: hash,
        entries: [],
        status: 'sent',
        maxExpiration: 1,
        day: utcDay(Date.now()),
        feeStroops: '5',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        expiresAt: Date.now(),
      })
    )
    await expect(send(row.requestId)).rejects.toThrow()
    const sendNew = () =>
      first.run((ctx) =>
        dispatch(
          ctx,
          policy,
          row.requestId,
          '77'.repeat(32),
          '1000000',
          Math.floor(Date.now() / 1000) + 120,
          source
        )
      )
    await sendNew()
    await expect(sendNew()).rejects.toThrow()
    for (let i = 0; i < 2; i++) {
      expect(
        await second.run((ctx) => result(ctx, policy, choice.intentId))
      ).toMatchObject({
        request: { state: 'checking', sponsorTxHash: '77'.repeat(32) },
      })
    }
  })

  it('orders budget days over a year boundary and denies new approvals while commitments do not fit', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 31, 23, 59, 59))
    const { t, begin, publish, take, send } = await setup()
    const row = await begin()
    await publish(row.requestId)
    await take(row.requestId)
    await send(row.requestId)
    vi.advanceTimersByTime(2000)
    const today = utcDay(Date.now())
    expect([row.day, today]).toEqual(['2026-12-31', '2027-01-01'])
    expect(await t.run((ctx) => dayCommitted(ctx, today))).toBe(BigInt(1000000))
    await expect(
      t.run((ctx) => checkCommit(ctx, today, BigInt(1), BigInt(1000000)))
    ).rejects.toThrow(/SPONSOR_BUDGET_REACHED/)
  })

  it('losing the initiating credential does not erase pending evidence or permit a new claim', async () => {
    const { t, get, id, take, second, policy } = await published(choice)
    const row = await get()
    await t.run((ctx) => ctx.db.delete(row.funding.parentId))
    await expect(take(id)).rejects.toThrow()
    expect(await second.run((ctx) => current(ctx, policy))).toEqual({
      kind: 'blocked',
      reason: 'account',
    })
    expect((await get()).fundingOpen).toBe(true)
    vi.advanceTimersByTime(30001)
    expect(await t.run((ctx) => due(ctx))).toHaveLength(1)
  })
})

function nodeAnswers() {
  // Never perform external reads, even if the implementation changes clients.
  vi.stubEnv('STELLAR_RPC_URL', 'http://127.0.0.1:1')
  const getEvents = vi.fn().mockResolvedValue(page())
  const getNetwork = vi
    .spyOn(rpc.Server.prototype, 'getNetwork')
    .mockResolvedValue({ passphrase: PASSPHRASE, protocolVersion: '23' })
  const getHealth = vi.fn().mockRejectedValue(new Error('offline'))
  const getTransaction = vi
    .spyOn(rpc.Server.prototype, 'getTransaction')
    .mockRejectedValue(new Error('offline'))
  vi.spyOn(chainRpc, 'createBackendRpcClient').mockReturnValue({
    getEvents,
    getHealth,
  } as unknown as chainRpc.RpcClient)
  return { getNetwork, getHealth, getEvents, getTransaction }
}

describe('checked add worker', () => {
  const store = internal.sponsorStore
  const health = (t: FundingTest) =>
    t.query(api.chain.config.getChainConfig, { health: true })
  const counts = (t: FundingTest) => t.query(internal.windowCounts.funding, {})
  async function flush(t: FundingTest) {
    // A transaction may be pinned a millisecond beyond the fake wall clock.
    vi.advanceTimersByTime(5)
    await t.finishInProgressScheduledFunctions()
  }

  it('preserves the reviewed quote on either phone without changing the transfer', async () => {
    const { begin, second, policy, start } = await setup()
    for (const quotedCents of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1])
      await expect(start({ ...choice, quotedCents })).rejects.toThrow()
    const quoted = { ...choice, quotedCents: 1000 }
    const row = await begin(quoted)
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: {
        quotedCents: 1000,
        amountStroops: XLM.toString(),
        createdAt: row.createdAt,
      },
    })
    expect(await start(quoted, second)).toMatchObject({
      kind: 'found',
      request: { quotedCents: 1000 },
    })
    await expect(
      start({ ...quoted, quotedCents: 990 }, second)
    ).rejects.toThrow()
    await expect(start(choice, second)).rejects.toThrow()
  })

  it('does no work on an empty queue and exposes neither counts nor identity', async () => {
    const { t } = await setup()
    const node = nodeAnswers()
    expect(await t.mutation(store.sweepFunding, {})).toBe(0)
    expect(
      await t.run((ctx) =>
        ctx.db.system.query('_scheduled_functions').collect()
      )
    ).toEqual([])
    expect(await counts(t)).toEqual({
      open: 0,
      overdue: 0,
      parked: 0,
      capped: false,
    })
    const ordinary = await t.query(api.chain.config.getChainConfig, {})
    expect(ordinary).not.toHaveProperty('needsAttention')
    expect(await health(t)).toEqual({
      ...ordinary,
      needsAttention: false,
      lookedUntil: null,
    })
    expect(node.getNetwork).not.toHaveBeenCalled()
    expect(node.getHealth).not.toHaveBeenCalled()
    expect(node.getEvents).not.toHaveBeenCalled()
    expect(node.getTransaction).not.toHaveBeenCalled()
  })

  for (const c of [choice, session])
    it(
      'dispatch wakes exactly this ' +
        c.call +
        ' and recovers its applied result with admissions off',
      async () => {
        const { t, get, take, id, first, second, policy } = await published(c)
        const row = await get()
        const tx = transaction(row, source)
        const node = nodeAnswers()
        node.getEvents.mockResolvedValue(page([tx.events.at(-1)!]))
        node.getTransaction.mockResolvedValue(tx.answer as never)
        await take(id)
        const sentAt = Date.now()
        await first.run((ctx) =>
          dispatchAndWake(
            ctx,
            policy,
            id,
            tx.answer.txHash,
            '1000000',
            Math.floor(Date.now() / 1000) + 120,
            source
          )
        )
        const jobs = await t.run((ctx) =>
          ctx.db.system.query('_scheduled_functions').collect()
        )
        expect(jobs).toMatchObject([
          { name: 'sponsor:checkFunding', args: [{ id: row._id }] },
        ])
        const dueAt = (await get()).fundingNextCheckAt!
        expect(dueAt - sentAt).toBeGreaterThanOrEqual(10_000)
        expect(dueAt - sentAt).toBeLessThan(10_010)
        expect(Math.abs(jobs[0]!.scheduledTime - dueAt)).toBeLessThan(10)
        vi.advanceTimersByTime(9_999)
        expect(await t.mutation(store.sweepFunding, {})).toBe(0)
        expect(node.getEvents).not.toHaveBeenCalled()
        await ingestAnyOrder(t, ...tx.events)
        await indexCompanion(t, tx.events.at(-1)!.id)
        vi.stubEnv('CHECKED_TAB_FUNDING', 'false')
        vi.stubEnv('SPONSOR_ENABLED', 'false')
        vi.advanceTimersByTime(10)
        await flush(t)
        expect(await get()).toMatchObject({
          fundingOpen: false,
          status: 'sent',
          funding: { feeState: 'paid', receipt: { keyId: c.key ? 0 : null } },
        })
        expect(
          await second.run((ctx) => result(ctx, policy, c.intentId))
        ).toMatchObject({ request: { state: 'added', quotedCents: null } })
        await t.action(internal.sponsor.checkFunding, { id: row._id })
        expect(await t.mutation(store.sweepFunding, {})).toBe(0)
        expect(node.getEvents).toHaveBeenCalledTimes(1)
        expect(node.getTransaction).toHaveBeenCalledTimes(2)
        expect(
          await t.run((ctx) => ctx.db.query('sponsorDays').collect())
        ).toMatchObject([{ day: row.day, spentStroops: '7654' }])
        expect(
          await t.run((ctx) => ctx.db.query('tabAccounts').collect())
        ).toMatchObject([{ confirmedBalance: XLM.toString() }])
      }
    )

  it('reports a different winner after an overdue alert even when the receipt closes', async () => {
    const { t, row, get, tx } = await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = () => t.action(internal.sponsor.checkFunding, { id: row._id })
    node.getTransaction.mockResolvedValue(tx.answer as never)
    node.getEvents.mockRejectedValue(new Error('offline'))
    vi.advanceTimersByTime(10_010)
    await run()
    expect((await get()).funding.feeState).toBe('paid')
    vi.setSystemTime(row.createdAt + 900_000)
    await run()
    const overdue = await get()
    const winner = transaction(
      overdue,
      Keypair.random().publicKey(),
      10,
      undefined,
      2
    )
    await ingestAnyOrder(t, ...winner.events)
    await indexCompanion(t, winner.events.at(-1)!.id)
    node.getEvents.mockResolvedValue(page([winner.events.at(-1)!]))
    node.getTransaction.mockResolvedValue(winner.answer as never)
    vi.setSystemTime(overdue.fundingNextCheckAt!)
    await run()
    await run()
    expect(await get()).toMatchObject({
      fundingOpen: false,
      fundingAlertedAt: row.createdAt + 900_000,
      funding: { conflict: true, execution: { txHash: winner.answer.txHash } },
    })
    expect(alert.mock.calls).toEqual([
      ['[sponsor] FUNDING_OVERDUE', row.requestId],
      ['[sponsor] FUNDING_CONFLICT', row.requestId],
    ])
  })

  it('logs a parked conflict once across repeated fee checks', async () => {
    const { t, row, get } = await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    const other = transaction(row, Keypair.random().publicKey(), 10, 'argument')
    node.getEvents.mockResolvedValue(page([other.events.at(-1)!]))
    node.getTransaction.mockImplementation(async (hash) => {
      if (hash === other.answer.txHash) return other.answer as never
      throw new Error('Fee unavailable')
    })
    const check = async () => {
      vi.setSystemTime((await get()).fundingNextCheckAt!)
      await t.action(internal.sponsor.checkFunding, { id: row._id })
    }
    await check()
    expect(alert).not.toHaveBeenCalled()
    await check()
    expect(await get()).toMatchObject({
      fundingParked: 'conflict',
      funding: { conflict: true, feeState: 'open' },
    })
    node.getTransaction.mockClear()
    for (let i = 0; i < 3; i++) await check()
    expect(node.getEvents).toHaveBeenCalledTimes(2)
    expect(node.getTransaction.mock.calls).toEqual(Array(3).fill([row.txHash]))
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_CONFLICT',
      row.requestId
    )
  })

  it('suppresses overdue alerts for either a parked row or a stored conflict', async () => {
    const { row } = await dispatchedAdd()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    const now = row.createdAt + 900_000
    expect(
      alertOverdue({ ...row, fundingParked: 'scope' }, now)
    ).toBeUndefined()
    const funding = { ...row.funding, conflict: true }
    expect(alertOverdue({ ...row, funding }, now)).toBeUndefined()
    expect(alert).not.toHaveBeenCalled()
    expect(alertOverdue(row, now)).toBe(now)
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_OVERDUE',
      row.requestId
    )
  })

  it('alerts on a change of parking reason without consuming the overdue stamp', async () => {
    const { t, row, get } = await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = () => t.action(internal.sponsor.checkFunding, { id: row._id })
    vi.stubEnv('TAB_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 76)))
    vi.advanceTimersByTime(10_010)
    await run()
    vi.setSystemTime((await get()).fundingNextCheckAt!)
    vi.stubEnv('CHAIN_EPOCH', 'retired')
    await run()
    await run()
    expect(alert.mock.calls).toEqual([
      ['[sponsor] FUNDING_SCOPE', row.requestId],
      ['[sponsor] FUNDING_EPOCH', row.requestId],
    ])
    expect((await get()).fundingAlertedAt).toBeUndefined()
    expect(node.getTransaction).toHaveBeenCalledOnce()
  })

  it('keeps the same approval usable when the event search fails before dispatch', async () => {
    const { t, get, id, take, send, second, policy } = await published(choice)
    const row = await get()
    const node = nodeAnswers()
    node.getEvents.mockRejectedValue(new Error('offline'))
    const check = async () => {
      vi.setSystemTime((await get()).fundingNextCheckAt!)
      await t.action(internal.sponsor.checkFunding, { id: row._id })
    }
    await check()
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: { requestId: id, state: 'review-released' },
    })
    await take(id)
    await check()
    await send(id)
    await expect(send(id)).rejects.toThrow()
    await check()
    expect(node.getEvents).toHaveBeenCalledTimes(3)
    expect(await get()).toMatchObject({
      status: 'pending',
      txHash: hash,
      fundingOpen: true,
      funding: { uncertain: true, feeState: 'open' },
    })
  })

  it('does not clear a previously observed gap when a later search fails', async () => {
    const { t, get, take, id } = await published(choice)
    const row = await get()
    const node = nodeAnswers()
    node.getEvents
      .mockResolvedValueOnce(page([transaction(row, source).events.at(-1)!]))
      .mockRejectedValueOnce(new Error('offline'))
    for (let attempt = 0; attempt < 2; attempt++) {
      vi.setSystemTime((await get()).fundingNextCheckAt!)
      await t.action(internal.sponsor.checkFunding, { id: row._id })
      expect((await get()).funding.uncertain).toBe(true)
      await expect(take(id)).rejects.toThrow()
    }
    expect(node.getTransaction).toHaveBeenCalledOnce()
  })

  it('keeps a failed search unresolved at expiry and never accepts a late approval', async () => {
    const { t, get, take, id } = await published(choice)
    const row = await get()
    nodeAnswers().getEvents.mockRejectedValue(new Error('offline'))
    vi.setSystemTime(row.expiresAt)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(await get()).toMatchObject({
      fundingOpen: true,
      funding: { uncertain: true },
    })
    await expect(take(id)).rejects.toThrow()
  })

  it('discards an in-flight answer when only the approval status changes', async () => {
    const { t, get, take, id, send } = await published(choice)
    const row = await get()
    vi.setSystemTime(row.fundingNextCheckAt!)
    const prior = await t.mutation(store.claimFunding, { id: row._id })
    await take(id)
    const signing = await get()
    expect(signing.fundingNextCheckAt).toBe(prior!.fundingNextCheckAt)
    await t.mutation(store.finishFunding, {
      key: claimed(prior!),
      evidence: { execution: { kind: 'gap' }, fee: { kind: 'unknown' } },
    })
    expect(await get()).toEqual(signing)
    await send(id)
  })

  it('wakes the indexer once for a verified winner still missing its indexed effects', async () => {
    const { t, get, row, tx } = await dispatchedAdd()
    vi.advanceTimersByTime(10_010)
    const prior = await t.mutation(store.claimFunding, { id: row._id })
    const execution = await observeTransaction(row, tx)
    expect(execution.kind).toBe('found')
    const finish = () =>
      t.mutation(store.finishFunding, {
        key: claimed(prior!),
        evidence: { execution, fee: { kind: 'unknown' } },
      })
    await finish()
    await finish()
    expect(await get()).toMatchObject({
      fundingOpen: true,
      funding: { execution: { txHash: tx.answer.txHash } },
    })
    expect(
      await t.run((ctx) =>
        ctx.db.system.query('_scheduled_functions').collect()
      )
    ).toMatchObject([{ name: 'chain/indexer:pollEvents', args: [{}] }])
  })

  it('rejects stale scope, fee and execution data even with the same claim time', async () => {
    const { t, get, row } = await dispatchedAdd()
    vi.setSystemTime(row.fundingNextCheckAt!)
    const current = await t.mutation(store.claimFunding, { id: row._id })
    const key = claimed(current!)
    const before = await get()
    for (const change of [
      { requestId: 'other' },
      { reference: 'fe'.repeat(32) },
      { open: false },
      { feeHash: hash },
      { feeState: 'paid' },
      { parked: 'scope' },
      { firstRead: Date.now() },
      { disputed: true },
      { winner: hash },
    ]) {
      await t.mutation(store.finishFunding, {
        key: { ...key, ...change },
        evidence: {
          execution: { kind: 'waiting' },
          fee: {
            kind: 'paid',
            success: true,
            hash: row.txHash!,
            ledger: LEDGER + 120,
            fee: '7654',
            checkedAt: Date.now(),
          },
        },
      })
      expect(await get(), JSON.stringify(change)).toEqual(before)
    }
    expect(await t.run((ctx) => ctx.db.query('sponsorDays').collect())).toEqual(
      []
    )
  })

  it('reclaims an interrupted check after two minutes and refuses late and duplicate closes', async () => {
    const { t, row, get, tx } = await dispatchedAdd()
    const claim = () => t.mutation(store.claimFunding, { id: row._id })
    vi.advanceTimersByTime(10_010)
    const prior = await claim()
    expect(prior!.fundingNextCheckAt).toBe(Date.now() + 120000)
    const fee = {
      kind: 'paid' as const,
      success: true,
      hash: tx.answer.txHash,
      ledger: LEDGER + 120,
      fee: '7654',
      checkedAt: Date.now(),
    }
    const finish = (r: Add) =>
      t.mutation(store.finishFunding, {
        key: claimed(r),
        evidence: { execution: { kind: 'waiting' }, fee },
      })
    vi.advanceTimersByTime(119999)
    expect(await claim()).toBeNull()
    vi.advanceTimersByTime(1)
    const fresh = await claim()
    expect(fresh).not.toBeNull()
    await finish(prior!)
    expect((await get()).funding.feeState).toBe('open')
    await Promise.all([finish(fresh!), finish(fresh!)])
    expect((await get()).funding.feeState).toBe('paid')
    expect(
      await t.run((ctx) => ctx.db.query('sponsorDays').collect())
    ).toMatchObject([{ spentStroops: '7654' }])
  })

  it('allows no result at the sixty second limit and backs off even on an exception', async () => {
    const { t, row, get } = await dispatchedAdd()
    const claim = () => t.mutation(store.claimFunding, { id: row._id })
    vi.advanceTimersByTime(10_010)
    const before = await claim()
    vi.advanceTimersByTime(60_000)
    await t.mutation(store.finishFunding, {
      key: claimed(before!),
      evidence: {
        execution: { kind: 'waiting' },
        fee: {
          kind: 'paid',
          success: true,
          hash: row.txHash!,
          ledger: LEDGER + 120,
          fee: '7654',
          checkedAt: Date.now(),
        },
      },
    })
    expect(await get()).toMatchObject({
      fundingNextCheckAt: Date.now() + 30_000,
      funding: { feeState: 'open' },
    })
    vi.advanceTimersByTime(600000)
    const next = await claim()
    await t.mutation(store.finishFunding, {
      key: claimed(next!),
      evidence: null,
    })
    expect((await get()).fundingNextCheckAt).toBe(
      Date.now() + Math.floor((Date.now() - row.createdAt) / 10)
    )
    expect(retryAt(0, 10 * 86400_000)).toBe(10 * 86400_000 + 6 * 3600_000)
    expect(FUNDING_CHECK.reads).toBe(24)
  })
  for (const field of ['date', 'ledger', 'signature'] as const)
    it(
      'parks a damaged ' + field + ' before any fee or event read',
      async () => {
        const { t, get, row } = await dispatchedAdd()
        const node = nodeAnswers()
        const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
        const bad = {
          date: { createdAt: row.createdAt + 60_000 },
          ledger: {
            funding: { ...row.funding, firstLedger: row.funding.lastValid + 1 },
          },
          signature: { signedAt: undefined },
        }
        await t.run((ctx) => ctx.db.patch(row._id, bad[field]))
        vi.setSystemTime(row.fundingNextCheckAt!)
        await t.action(internal.sponsor.checkFunding, { id: row._id })
        expect(await get()).toMatchObject({
          fundingOpen: true,
          fundingParked: 'damaged',
          fundingCommitUntil: Number.MAX_SAFE_INTEGER,
          funding: { feeState: 'open' },
        })
        expect(alert).toHaveBeenCalledExactlyOnceWith(
          '[sponsor] FUNDING_DAMAGED',
          row.requestId
        )
        expect(node.getEvents).not.toHaveBeenCalled()
        expect(node.getTransaction).not.toHaveBeenCalled()
      }
    )

  it('moves twenty damaged rows aside four at a time without starving a healthy review', async () => {
    const { t, begin, rows } = await setup()
    const node = nodeAnswers()
    const good = await begin()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.run(async ({ db }) => {
      const { _id, _creationTime, ...base } = good
      for (let i = 0; i < 20; i++)
        await db.insert('sponsoredCalls', {
          ...base,
          requestId: 'damaged-' + i,
          fundingIntentId: undefined,
          funding: undefined,
          fundingNextCheckAt: Date.now(),
        })
    })
    vi.setSystemTime(good.expiresAt)
    for (let i = 0; i < 5; i++) {
      expect(await t.mutation(store.sweepFunding, {})).toBe(4)
      await flush(t)
    }
    expect(await t.mutation(store.sweepFunding, {})).toBe(1)
    await flush(t)
    expect(await t.mutation(store.sweepFunding, {})).toBe(0)
    expect(alert).toHaveBeenCalledTimes(20)
    expect(
      (await rows()).filter(
        (r) =>
          r.fundingParked === 'damaged' &&
          r.fundingNextCheckAt === Number.MAX_SAFE_INTEGER &&
          r.fundingAlertedAt === undefined
      )
    ).toHaveLength(20)
    expect(await t.run((ctx) => byRequest(ctx, good.requestId))).toMatchObject({
      fundingOpen: false,
      funding: { reason: 'expired' },
    })
    expect(await counts(t)).toEqual({
      open: 20,
      parked: 20,
      overdue: 0,
      capped: false,
    })
    expect((await health(t)).needsAttention).toBe(true)
    expect(node.getEvents).not.toHaveBeenCalled()
    expect(node.getTransaction).not.toHaveBeenCalled()
  })

  it('still alerts once when configuration cannot be read', async () => {
    const { t, get, row } = await dispatchedAdd()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('TAB_CONTRACT_ID', 'invalid')
    vi.setSystemTime(row.createdAt + 900_000)
    for (let i = 0; i < 2; i++) {
      expect(await t.mutation(store.claimFunding, { id: row._id })).toBeNull()
      vi.setSystemTime((await get()).fundingNextCheckAt!)
    }
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_OVERDUE',
      row.requestId
    )
    expect((await get()).funding.feeState).toBe('open')
  })

  it('alerts once at fifteen minutes before any read even if the worker dies', async () => {
    const { t, row, get } = await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.setSystemTime(row.createdAt + 899999)
    expect((await health(t)).needsAttention).toBe(false)
    vi.advanceTimersByTime(1)
    expect(await counts(t)).toEqual({
      open: 1,
      overdue: 1,
      parked: 0,
      capped: false,
    })
    expect((await health(t)).needsAttention).toBe(true)
    const claim = () => t.mutation(store.claimFunding, { id: row._id })
    await claim()
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_OVERDUE',
      row.requestId
    )
    expect(node.getEvents).not.toHaveBeenCalled()
    expect(node.getTransaction).not.toHaveBeenCalled()
    vi.advanceTimersByTime(120000)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(alert).toHaveBeenCalledTimes(1)
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingAlertedAt: row.createdAt + 900000,
      fundingNextCheckAt: Date.now() + 102000,
    })
    expect(node.getEvents).toHaveBeenCalledTimes(1)
    expect(node.getTransaction).toHaveBeenCalledTimes(1)
  })

  it('parks an overflowing window, checks just the fee after midnight and keeps both phones on the same review', async () => {
    const { t, row, get, tx, first, second, policy, start } =
      await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    await advanceIndex(t)
    await localEvents(t, 21)
    vi.advanceTimersByTime(10_010)
    const run = () => t.action(internal.sponsor.checkFunding, { id: row._id })
    await run()
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingParked: 'overflow',
      fundingNextCheckAt: Date.now() + 30000,
      funding: { feeState: 'open', uncertain: true },
    })
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_OVERFLOW',
      row.requestId
    )
    vi.advanceTimersByTime(86400000)
    node.getTransaction.mockResolvedValue(tx.answer as never)
    await run()
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingParked: 'overflow',
      fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
      funding: { feeState: 'paid', uncertain: true },
    })
    expect(node.getEvents).toHaveBeenCalledTimes(1)
    expect(node.getTransaction).toHaveBeenCalledTimes(2)
    expect(alert).toHaveBeenCalledTimes(1)
    expect(await t.mutation(store.sweepFunding, {})).toBe(0)
    expect(
      await t.run((ctx) => ctx.db.query('sponsorDays').collect())
    ).toMatchObject([{ day: row.day, spentStroops: '7654' }])
    const renewed = await t.run((ctx) =>
      ctx.db.insert('authSessions', {
        userId: row.userId,
        expirationTime: Date.now() + 100000,
      })
    )
    const device = t.withIdentity({ subject: row.userId + '|' + renewed })
    const view = await device.run((ctx) => result(ctx, policy, choice.intentId))
    expect(view).toMatchObject({
      request: {
        state: 'under-review',
        next: 'check',
        createdAt: row.createdAt,
        requestId: row.requestId,
      },
    })
    expect(JSON.stringify(view)).not.toContain('overflow')
    expect(await start(another, device)).toMatchObject({
      kind: 'current',
      open: { state: 'under-review' },
    })
    for (const old of [first, second])
      expect(await old.run((ctx) => current(ctx, policy))).toMatchObject({
        kind: 'blocked',
        reason: 'sign-in',
      })
  })

  it('skips the read if the epoch changes between the claim and the action', async () => {
    const { t, row, get } = await dispatchedAdd()
    const node = nodeAnswers()
    const original = chainEnv.readChainEnv()
    vi.spyOn(chainEnv, 'readChainEnv').mockImplementationOnce(() => {
      vi.stubEnv('CHAIN_EPOCH', 'replacement')
      return original
    })
    vi.setSystemTime(row.fundingNextCheckAt!)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    const after = await get()
    expect(after.fundingParked).toBeUndefined()
    expect(after.funding.feeState).toBe('open')
    expect(node.getEvents).not.toHaveBeenCalled()
    expect(node.getTransaction).not.toHaveBeenCalled()
  })

  it('logs an epoch change during a check and preserves the original hold', async () => {
    const { t, row, get, tx } = await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    node.getTransaction.mockImplementationOnce(async () => {
      vi.stubEnv('CHAIN_EPOCH', 'replacement')
      return tx.answer as never
    })
    vi.setSystemTime(row.fundingNextCheckAt!)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(node.getTransaction).toHaveBeenCalledWith(row.txHash)
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_EPOCH',
      row.requestId
    )
    expect(await get()).toMatchObject({
      fundingParked: 'epoch',
      fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
      fundingCommitUntil: Number.MAX_SAFE_INTEGER,
      funding: { chainEpoch: row.funding.chainEpoch, feeState: 'open' },
    })
  })

  it('never asks a replacement epoch about an old envelope', async () => {
    const { t, row, get } = await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.advanceTimersByTime(10_010)
    vi.stubEnv('CHAIN_EPOCH', 'other')
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(node.getEvents).not.toHaveBeenCalled()
    expect(node.getTransaction).not.toHaveBeenCalled()
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_EPOCH',
      row.requestId
    )
    expect(await get()).toMatchObject({
      fundingParked: 'epoch',
      fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
      fundingCommitUntil: Number.MAX_SAFE_INTEGER,
      funding: { feeState: 'open' },
    })
  })

  it('consumes a claim even when the retry would have the same due time', async () => {
    const { t, row, get } = await dispatchedAdd()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.setSystemTime(row.createdAt + 1_200_000)
    const current = await t.mutation(store.claimFunding, { id: row._id })
    const key = claimed(current!)
    expect(key.next).toBe(retryAt(row.createdAt, Date.now()))
    await t.mutation(store.finishFunding, { key, evidence: null })
    const after = await get()
    expect(after.fundingNextCheckAt).toBe(key.next + 1)
    await t.mutation(store.finishFunding, {
      key,
      evidence: {
        execution: { kind: 'waiting' },
        fee: {
          kind: 'paid',
          success: true,
          hash: row.txHash!,
          fee: '7654',
          ledger: LEDGER + 120,
          checkedAt: Date.now(),
        },
      },
    })
    expect(await get()).toEqual(after)
  })

  for (const limit of ['duration', 'reads'] as const)
    it('stops before the next RPC at the limit on ' + limit, async () => {
      const { t, get, row, tx } = await dispatchedAdd()
      const node = nodeAnswers()
      node.getTransaction.mockResolvedValue(tx.answer as never)
      node.getEvents.mockImplementationOnce(async () => {
        if (limit === 'duration') vi.setSystemTime(Date.now() + 60_000)
        return page([], LEDGER, LEDGER + 100)
      })
      vi.setSystemTime(row.fundingNextCheckAt!)
      // Exercise the same limit without needing a page larger than the
      // worker's normal worst case. The production budget is checked above.
      const reads = FUNDING_CHECK.reads
      // The network identity and event page each consume one read.
      if (limit === 'reads') FUNDING_CHECK.reads = 2
      try {
        await t.action(internal.sponsor.checkFunding, { id: row._id })
      } finally {
        FUNDING_CHECK.reads = reads
      }
      expect(node.getNetwork).toHaveBeenCalledOnce()
      expect(node.getEvents).toHaveBeenCalledOnce()
      expect(node.getTransaction).not.toHaveBeenCalled()
      expect(await get()).toMatchObject({
        fundingOpen: true,
        fundingCommitUntil: Number.MAX_SAFE_INTEGER,
        funding: { feeState: 'open' },
      })
    })

  it('ends the whole check at sixty seconds even after both RPCs finish', async () => {
    const { t, row, get, tx } = await dispatchedAdd()
    const node = nodeAnswers()
    node.getTransaction.mockResolvedValue(tx.answer as never)
    const started = Promise.withResolvers<void>()
    const late = Promise.withResolvers<'hold'>()
    // Stall only the local index query, outside both per-RPC timers.
    const read = fundingRun.readAdd
    vi.spyOn(fundingRun, 'readAdd').mockImplementationOnce((add, deps) =>
      read(add, {
        ...deps,
        window: () => {
          started.resolve()
          return late.promise
        },
      })
    )
    vi.setSystemTime(row.fundingNextCheckAt!)
    const start = Date.now()
    const job = t.action(internal.sponsor.checkFunding, { id: row._id })
    try {
      await started.promise
      expect(node.getEvents).toHaveBeenCalledOnce()
      expect(node.getTransaction).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(59_999)
      expect((await get()).fundingNextCheckAt).toBe(start + 120_000)
      await vi.advanceTimersByTimeAsync(1)
      expect(await get()).toMatchObject({
        fundingOpen: true,
        funding: { feeState: 'open' },
        fundingCommitUntil: Number.MAX_SAFE_INTEGER,
        fundingNextCheckAt: start + 60_000 + 30_000,
      })
    } finally {
      late.resolve('hold')
      await job
    }
    await vi.advanceTimersByTimeAsync(1)
    expect((await get()).funding.feeState).toBe('open')
  })

  it('holds the maximum and stops a stuck read without a signing retry', async () => {
    const { t, row, get } = await dispatchedAdd()
    const node = nodeAnswers()
    const started = Promise.withResolvers<void>()
    const late = Promise.withResolvers<ReturnType<typeof page>>()
    node.getEvents.mockImplementation(() => {
      started.resolve()
      return late.promise
    })
    vi.advanceTimersByTime(10_010)
    const job = t.action(internal.sponsor.checkFunding, { id: row._id })
    await started.promise
    await vi.advanceTimersByTimeAsync(10_000)
    await job
    const after = await get()
    expect(after).toMatchObject({
      fundingOpen: true,
      funding: { uncertain: true, feeState: 'open' },
      fundingCommitUntil: Number.MAX_SAFE_INTEGER,
      fundingNextCheckAt: Date.now() + 30_000,
    })
    late.resolve(page())
    await vi.advanceTimersByTimeAsync(1)
    expect(await get()).toEqual(after)
    expect(node.getEvents).toHaveBeenCalledOnce()
    expect(node.getTransaction).toHaveBeenCalledOnce()
  })

  it('uses only the fee after a Tab replacement, never an empty search to release the slot', async () => {
    const { t, row, get, tx } = await dispatchedAdd()
    const node = nodeAnswers()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('TAB_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 76)))
    vi.advanceTimersByTime(121000)
    node.getTransaction.mockResolvedValue({
      ...page(),
      status: 'NOT_FOUND',
    } as never)
    const run = () => t.action(internal.sponsor.checkFunding, { id: row._id })
    await run()
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingParked: 'scope',
      fundingCommitUntil: Number.MAX_SAFE_INTEGER,
      funding: { feeState: 'open', uncertain: true },
    })
    vi.advanceTimersByTime(30_000)
    node.getTransaction.mockResolvedValue(tx.answer as never)
    await run()
    expect(await get()).toMatchObject({
      fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
      fundingOpen: true,
      fundingParked: 'scope',
      funding: { feeState: 'paid', uncertain: true },
    })
    expect(node.getEvents).not.toHaveBeenCalled()
    expect(node.getTransaction).toHaveBeenCalledTimes(2)
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      '[sponsor] FUNDING_SCOPE',
      row.requestId
    )
  })

  it('returns unknown when the funding count cannot be read', async () => {
    const { t } = await setup()
    const result = await t.run((ctx) =>
      needsAttention({
        ...ctx,
        db: {
          ...ctx.db,
          query: () => {
            throw new Error('unavailable')
          },
        },
      })
    )
    expect(result).toBeNull()
  })

  it('returns unknown instead of a false all clear when the internal count is capped', async () => {
    const { t, begin } = await setup()
    const { _id, _creationTime, ...sample } = await begin()
    await t.run(async ({ db }) => {
      for (let i = 0; i < 400; i++)
        await db.insert('sponsoredCalls', { ...sample, requestId: 'more-' + i })
    })
    expect(await counts(t)).toEqual({
      open: 400,
      overdue: 0,
      parked: 0,
      capped: true,
    })
    expect((await health(t)).needsAttention).toBeNull()
    vi.advanceTimersByTime(16 * 60_000)
    expect((await health(t)).needsAttention).toBe(true)
  })

  for (const change of ['signed-deadline', 'duplicate-field'] as const)
    it('keeps malformed wire evidence pending for ' + change, async () => {
      const { get, t } = await published(choice)
      const row = await get()
      const winner = transaction(row, source, 9, change)
      const node = nodeAnswers()
      node.getEvents.mockResolvedValue(page([winner.events.at(-1)!]))
      node.getTransaction.mockResolvedValue(winner.answer as never)
      vi.advanceTimersByTime(31000)
      await t.action(internal.sponsor.checkFunding, { id: row._id })
      expect(node.getTransaction).toHaveBeenCalledOnce()
      expect((await get()).funding.execution).toBeUndefined()
      expect((await get()).fundingOpen).toBe(true)
    })
})

describe('funding operator', () => {
  const list = (
    t: FundingTest,
    list: 'parked' | 'conflict',
    cursor: string | null = null
  ) => t.query(internal.sponsorStore.listFundingReviews, { list, cursor })
  async function all(t: FundingTest, name: 'parked' | 'conflict') {
    let page = await list(t, name)
    const rows = [...page.rows]
    const seen = new Set()
    while (!page.complete) {
      if (!page.cursor || seen.has(page.cursor))
        throw new Error('Bad review cursor')
      seen.add(page.cursor)
      page = await list(t, name, page.cursor)
      rows.push(...page.rows)
    }
    expect(page.cursor).toBeNull()
    return rows
  }

  async function acknowledgment(t: FundingTest, requestId: string) {
    const result = await t.action(internal.sponsor.reviewFunding, { requestId })
    if (
      result.status !== 'unproven' ||
      result.plan?.decision !== 'acknowledged'
    )
      throw new Error('No acknowledgement')
    const plan = result.plan
    return {
      plan,
      apply: () =>
        t.action(internal.sponsor.reviewFunding, { requestId, approve: plan }),
    }
  }

  async function parked(c: Choice = choice) {
    const data = await published(c)
    const { t, get, id } = data
    const original = await get()
    const node = nodeAnswers()
    const tx = transaction(original, source)
    await t.run((ctx) =>
      ctx.db.patch(original._id, {
        fundingParked: 'scope',
        fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
        funding: { ...original.funding, uncertain: true },
      })
    )
    const review = () =>
      t.action(internal.sponsor.reviewFunding, { requestId: id })
    const preview = async () => {
      const result = await review()
      expect(result.status).toBe('preview')
      if (result.status !== 'preview') throw new Error('No preview')
      return {
        plan: result.plan,
        apply: () =>
          t.action(internal.sponsor.reviewFunding, {
            requestId: id,
            approve: result.plan,
          }),
      }
    }
    const index = async () => {
      node.getEvents.mockResolvedValue(page([tx.events.at(-1)!]))
      node.getTransaction.mockResolvedValue(tx.answer as never)
      await ingestAnyOrder(t, ...tx.events)
      await indexCompanion(t, tx.events.at(-1)!.id)
    }
    return { ...data, node, tx, index, review, preview, row: await get() }
  }

  it('lists exactly the alerts across empty pages, plus disputes and acknowledged requests', async () => {
    const { t, row, id } = await parked()
    expect(await (await acknowledgment(t, id)).apply()).toEqual({
      status: 'applied',
    })
    const overdueId = 'fa'.repeat(16),
      conflictId = 'fb'.repeat(16),
      bothId = 'fc'.repeat(16)
    const counts = () => t.query(internal.windowCounts.funding, {})
    const now = Date.now()
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = row
      const fresh = {
        ...rest,
        fundingParked: undefined,
        fundingNextCheckAt: now,
      }
      for (let n = 0; n < 51; n++)
        await ctx.db.insert('sponsoredCalls', {
          ...fresh,
          requestId: n.toString(16).padStart(32, '0'),
        })
      const old = {
        ...fresh,
        fundingNextCheckAt: now + 1,
        createdAt: now - FUNDING_CHECK.overdue + 1000,
      }
      await ctx.db.insert('sponsoredCalls', { ...old, requestId: overdueId })
      const disputed = { ...old, funding: { ...row.funding, conflict: true } }
      await ctx.db.insert('sponsoredCalls', {
        ...disputed,
        requestId: conflictId,
      })
      await ctx.db.insert('sponsoredCalls', {
        ...disputed,
        requestId: bothId,
        fundingParked: 'scope',
      })
    })
    expect(await counts()).toEqual({
      open: 55,
      overdue: 0,
      parked: 1,
      capped: false,
    })
    vi.advanceTimersByTime(1000)
    const rows = [...(await all(t, 'parked')), ...(await all(t, 'conflict'))]
    expect(rows).toHaveLength(4)
    expect(rows.find((r) => r.requestId === id)).toMatchObject({
      acknowledged: true,
      needsAttention: false,
    })
    const alerts = rows.filter((r) => r.needsAttention)
    expect(alerts.map((r) => r.requestId).sort()).toEqual([
      overdueId,
      conflictId,
      bothId,
    ])
    expect(await counts()).toEqual({
      open: 55,
      overdue: alerts.filter((r) => r.overdue).length,
      parked: alerts.filter((r) => r.parked).length,
      capped: false,
    })
    expect(await t.run(needsAttention)).toBe(true)
  })

  it('keeps ordinary overdue work with the worker and rechecks a lost window on approval', async () => {
    const { t, id, get } = await published(choice)
    const row = await get()
    const node = nodeAnswers()
    vi.setSystemTime(row.createdAt + FUNDING_CHECK.overdue)
    const review = () =>
      t.action(internal.sponsor.reviewFunding, { requestId: id })
    expect(await review()).toEqual({ status: 'checking' })
    node.getEvents.mockRejectedValue(new Error('start ledger unavailable'))
    const retained = { ...page([], row.funding.firstLedger), status: 'healthy' }
    node.getHealth.mockResolvedValue(retained)
    expect(await review()).toEqual({ status: 'checking' })
    const lost = { ...retained, oldestLedger: row.funding.firstLedger + 1 }
    for (const invalid of [
      { ...lost, status: 'unhealthy' },
      { ...lost, latestLedger: LEDGER },
    ]) {
      node.getHealth.mockResolvedValue(invalid)
      expect(await review()).toEqual({ status: 'checking' })
    }
    node.getHealth.mockResolvedValue(lost)
    const { apply } = await acknowledgment(t, id)
    node.getHealth.mockResolvedValue(retained)
    expect(await apply()).toEqual({ status: 'changed' })
    await advanceIndex(t)
    node.getEvents.mockResolvedValue(page())
    expect(await review()).toEqual({ status: 'checking' })
    expect(await get()).toEqual(row)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(await get()).toMatchObject({
      fundingOpen: false,
      funding: { reason: 'expired' },
    })
  })

  it('does not offer a second acknowledgement for the same unresolved review', async () => {
    const { t, id, review, get } = await parked()
    expect(await (await acknowledgment(t, id)).apply()).toEqual({
      status: 'applied',
    })
    const held = await get()
    expect(await review()).toEqual({ status: 'unproven' })
    expect(await get()).toEqual(held)
  })

  for (const fact of ['stored execution', 'known fee'])
    it(
      'keeps overdue work with a ' + fact + ' out of acknowledgement',
      async () => {
        const { t, id, row, tx, get } = await dispatchedAdd()
        const node = nodeAnswers()
        vi.setSystemTime(row.createdAt + FUNDING_CHECK.overdue)
        node.getEvents.mockResolvedValue(page([], row.funding.firstLedger + 1))
        if (fact === 'stored execution') {
          const found = await observeTransaction(row, tx)
          if (found.kind !== 'found') throw new Error('Missing proof')
          await t.run((ctx) =>
            ctx.db.patch(row._id, {
              funding: { ...row.funding, ...found.proof },
            })
          )
        } else node.getTransaction.mockResolvedValue(tx.answer as never)
        const before = await get()
        expect(
          await t.action(internal.sponsor.reviewFunding, { requestId: id })
        ).toEqual({ status: 'checking' })
        expect(await get()).toEqual(before)
      }
    )

  for (const reason of ['scope', 'overdue'] as const)
    for (const success of [true, false])
      it(`books a late fee once without resolving or alerting an acknowledged ${reason} add (success=${success})`, async () => {
        const { t, id, row, tx, get, start, second } = await dispatchedAdd()
        const node = nodeAnswers()
        const days = () => t.run((ctx) => ctx.db.query('sponsorDays').collect())
        const committed = () => t.run((ctx) => dayCommitted(ctx, row.day))
        vi.setSystemTime(row.createdAt + FUNDING_CHECK.overdue)
        node.getEvents.mockResolvedValue(page([], row.funding.firstLedger + 1))
        if (reason === 'scope')
          await t.run((ctx) =>
            ctx.db.patch(row._id, { fundingParked: 'scope' })
          )
        expect(await (await acknowledgment(t, id)).apply()).toEqual({
          status: 'applied',
        })
        const held = await get()
        expect(await days()).toEqual([])
        expect(await committed()).toBe(BigInt(1000000))
        const claim = await t.mutation(internal.sponsorStore.claimFunding, {
          id: row._id,
        })
        const answer = { ...tx.answer, status: success ? 'SUCCESS' : 'FAILED' }
        node.getTransaction.mockResolvedValue(answer as never)
        const fee = await readFee(held, node, PASSPHRASE)
        expect(fee.kind).toBe('paid')
        // The first worker vanished. Give the next one the same fee proof.
        vi.setSystemTime(claim!.fundingNextCheckAt!)
        const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
          await t.action(internal.sponsor.checkFunding, { id: row._id })
          const booked = await get()
          expect(booked).toMatchObject({
            fundingOpen: true,
            status: success ? 'sent' : 'failed',
            feeStroops: '7654',
            funding: {
              feeState: 'paid',
              sponsorLedger: tx.answer.ledger,
              history: held.funding.history,
            },
          })
          expect(booked.fundingParked).toBe(held.fundingParked)
          expect(booked.fundingCommitUntil).toBeUndefined()
          expect(await committed()).toBe(BigInt(0))
          expect(await t.run(needsAttention)).toBe(false)
          expect(await all(t, 'parked')).toMatchObject([
            { requestId: id, acknowledged: true, needsAttention: false },
          ])
          expect(await start(another, second)).toMatchObject({
            kind: 'current',
            open: { requestId: id, state: 'under-review' },
          })
          await t.mutation(internal.sponsorStore.finishFunding, {
            key: claimed(claim!),
            evidence: { execution: { kind: 'gap' }, fee },
          })
          expect(await get()).toEqual(booked)
          await t.run((ctx) =>
            reconcile(ctx, booked, { kind: 'gap' }, fee, decode)
          )
          expect(alert).not.toHaveBeenCalled()
        } finally {
          alert.mockRestore()
        }
        expect(await days()).toMatchObject([
          { day: row.day, spentStroops: '7654' },
        ])
        await advanceIndex(t)
        if (success) {
          node.getEvents.mockResolvedValue(page([tx.events.at(-1)!]))
          await ingestAnyOrder(t, ...tx.events)
          await indexCompanion(t, tx.events.at(-1)!.id)
        } else node.getEvents.mockResolvedValue(page())
        const review = await t.action(internal.sponsor.reviewFunding, {
          requestId: id,
        })
        if (review.status !== 'preview') throw new Error('No preview')
        expect(review.plan.decision).toBe(success ? 'added' : 'not-added')
        expect(
          await t.action(internal.sponsor.reviewFunding, {
            requestId: id,
            approve: review.plan,
          })
        ).toEqual({ status: 'applied' })
        expect((await get()).fundingOpen).toBe(false)
        expect(await days()).toMatchObject([
          { day: row.day, spentStroops: '7654' },
        ])
      })

  for (const outcome of ['added', 'not-added'])
    it(
      'holds the original add across devices even after new proof of ' +
        outcome,
      async () => {
        const { t, id, get, row, tx, policy, second, start } =
          await dispatchedAdd()
        const node = nodeAnswers()
        node.getEvents.mockResolvedValue(page([], row.funding.firstLedger + 1))
        vi.setSystemTime(row.createdAt + FUNDING_CHECK.overdue)
        const claim = await t.mutation(internal.sponsorStore.claimFunding, {
          id: row._id,
        })
        const before = await get()
        const { plan, apply } = await acknowledgment(t, id)
        expect(plan).toMatchObject({
          requestId: id,
          reason: 'overdue',
          txHash: row.txHash,
        })
        expect(await get()).toEqual(before)
        expect(
          (await Promise.all([apply(), apply()])).map((r) => r.status).sort()
        ).toEqual(['applied', 'changed'])
        const held = await get()
        expect(held).toEqual({
          ...before,
          funding: {
            ...before.funding,
            history: [
              {
                at: expect.any(Number),
                reason: 'overdue',
                decision: 'acknowledged',
                txHash: row.txHash,
                conflict: false,
              },
            ],
          },
        })
        await t.mutation(internal.sponsorStore.finishFunding, {
          key: claimed(claim!),
          evidence: null,
        })
        expect(await get()).toEqual(held)
        expect(await t.query(internal.windowCounts.funding, {})).toEqual({
          open: 1,
          overdue: 0,
          parked: 0,
          capped: false,
        })
        expect(await t.run(needsAttention)).toBe(false)
        expect(await all(t, 'parked')).toEqual([
          {
            requestId: id,
            parked: null,
            overdue: true,
            conflict: false,
            acknowledged: true,
            needsAttention: false,
          },
        ])
        expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
          open: { requestId: id, state: 'under-review', next: 'check' },
        })
        expect(await start(another, second)).toMatchObject({
          kind: 'current',
          open: { requestId: id, state: 'under-review' },
        })
        await advanceIndex(t)
        if (outcome === 'added') {
          node.getEvents.mockResolvedValue(page([tx.events.at(-1)!]))
          node.getTransaction.mockResolvedValue(tx.answer as never)
          await ingestAnyOrder(t, ...tx.events)
          await indexCompanion(t, tx.events.at(-1)!.id)
        } else {
          node.getEvents.mockResolvedValue(page())
          node.getTransaction.mockResolvedValue({
            ...tx.answer,
            status: 'FAILED',
          } as never)
        }
        vi.setSystemTime(held.fundingNextCheckAt!)
        await t.action(internal.sponsor.checkFunding, { id: row._id })
        expect(await get()).toMatchObject({
          fundingOpen: true,
          fundingParked: 'evidence',
          status: outcome === 'added' ? 'sent' : 'failed',
          feeStroops: '7654',
          funding: { feeState: 'paid', history: held.funding.history },
        })
        expect((await get()).fundingCommitUntil).toBeUndefined()
        expect(
          await t.run((ctx) => ctx.db.query('sponsorDays').collect())
        ).toMatchObject([{ day: row.day, spentStroops: '7654' }])
        expect(await t.run(needsAttention)).toBe(true)
        expect(await all(t, 'parked')).toMatchObject([
          { requestId: id, acknowledged: false, needsAttention: true },
        ])
        expect(
          await t.action(internal.sponsor.reviewFunding, { requestId: id })
        ).toMatchObject({
          status: 'preview',
          plan: { decision: outcome },
        })
      }
    )

  it('requires a new acknowledgement for a new conflict or park reason without clearing either', async () => {
    const { t, id, row, get } = await parked()
    const first = await acknowledgment(t, id)
    expect(await first.apply()).toEqual({ status: 'applied' })
    expect(await t.run(needsAttention)).toBe(false)
    const held = await get()
    await t.run((ctx) =>
      ctx.db.patch(row._id, { funding: { ...held.funding, conflict: true } })
    )
    expect(await t.run(needsAttention)).toBe(true)
    expect(await first.apply()).toEqual({ status: 'changed' })
    expect(await (await acknowledgment(t, id)).apply()).toEqual({
      status: 'applied',
    })
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingParked: 'scope',
      funding: { conflict: true },
    })
    expect(await t.run(needsAttention)).toBe(false)
    expect(await all(t, 'parked')).toMatchObject([
      { requestId: id, conflict: true, acknowledged: true },
    ])
    await t.run((ctx) => ctx.db.patch(row._id, { fundingParked: 'epoch' }))
    expect(await t.run(needsAttention)).toBe(true)
    expect((await get()).funding.history).toHaveLength(2)
  })

  it('keeps the original hold and reader guard through a testnet reset', async () => {
    const { t, id, row, get, start, second } = await dispatchedAdd()
    const node = nodeAnswers()
    vi.stubEnv('CHAIN_EPOCH', 'new-testnet')
    vi.setSystemTime(row.createdAt + FUNDING_CHECK.overdue)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(await t.run(needsAttention)).toBe(true)
    const { plan, apply } = await acknowledgment(t, id)
    expect(plan.reason).toBe('epoch')
    expect(await apply()).toEqual({ status: 'applied' })
    expect(await t.run(needsAttention)).toBe(false)
    expect(await t.run((ctx) => endFeeReview(ctx, row))).toBe(false)
    expect(await start(another, second)).toMatchObject({
      kind: 'blocked',
      reason: 'prior-add',
    })
    expect(await get()).toMatchObject({
      fundingParked: 'epoch',
      fundingOpen: true,
      fundingCommitUntil: Number.MAX_SAFE_INTEGER,
      funding: {
        feeState: 'open',
        history: [{ reason: 'epoch', decision: 'acknowledged' }],
      },
    })
    expect(await t.mutation(internal.sponsorStore.sweepFunding, {})).toBe(0)
    expect(node.getNetwork).not.toHaveBeenCalled()
  })

  it('compares the actual contradiction across reads taken at different times', async () => {
    const { t, row, id, get, node } = await parked()
    function answer(change: 'amount' | 'wait') {
      const tx = transaction(row, source, 10, change)
      node.getEvents.mockResolvedValue(page([tx.events.at(-1)!]))
      node.getTransaction.mockResolvedValue(tx.answer as never)
    }
    answer('amount')
    const first = await acknowledgment(t, id)
    answer('wait')
    expect(await first.apply()).toEqual({ status: 'changed' })
    expect(await get()).toEqual(row)
    const second = await acknowledgment(t, id)
    vi.advanceTimersByTime(60_000)
    expect(await second.apply()).toEqual({ status: 'applied' })
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingParked: 'scope',
    })
    expect(await t.run(needsAttention)).toBe(false)
  })

  it('can acknowledge damage without reconstructing a missing funding object', async () => {
    const { t, id, row, node } = await parked()
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        fundingParked: 'damaged',
        funding: undefined,
        fundingIntentId: undefined,
      })
    )
    const read = () => t.run((ctx) => ctx.db.get(row._id))
    const before = await read()
    const { apply } = await acknowledgment(t, id)
    expect(await apply()).toEqual({ status: 'applied' })
    expect(await apply()).toEqual({ status: 'changed' })
    expect(await read()).toEqual({
      ...before,
      fundingDamageHistory: [
        {
          at: expect.any(Number),
          reason: 'damaged',
          decision: 'acknowledged',
          txHash: null,
          conflict: false,
        },
      ],
    })
    expect(await all(t, 'parked')).toMatchObject([
      { requestId: id, acknowledged: true },
    ])
    expect(await t.run(needsAttention)).toBe(false)
    expect(node.getNetwork).not.toHaveBeenCalled()
  })

  for (const mode of ['wrong', 'missing', 'failed'])
    it(
      'stops the review and worker before evidence when the network response is ' +
        mode,
      async () => {
        const { t, row, id, get } = await dispatchedAdd()
        const node = nodeAnswers()
        vi.setSystemTime(row.createdAt + FUNDING_CHECK.overdue)
        node.getEvents.mockResolvedValue(page([], row.funding.firstLedger + 1))
        const { apply } = await acknowledgment(t, id)
        if (mode === 'failed')
          node.getNetwork.mockRejectedValue(new Error('offline'))
        else
          node.getNetwork.mockResolvedValue(
            (mode === 'wrong' ? { passphrase: 'other' } : undefined) as never
          )
        node.getEvents.mockClear()
        node.getTransaction.mockClear()
        node.getNetwork.mockClear()
        const before = await get()
        expect(
          await t.action(internal.sponsor.reviewFunding, { requestId: id })
        ).toEqual({ status: 'unproven' })
        expect(await apply()).toEqual({ status: 'unproven' })
        expect(await get()).toEqual(before)
        await t.action(internal.sponsor.checkFunding, { id: row._id })
        expect(await get()).toEqual({
          ...before,
          fundingAlertedAt: expect.any(Number),
          fundingNextCheckAt: expect.any(Number),
        })
        expect(node.getNetwork).toHaveBeenCalledTimes(3)
        expect(node.getHealth).not.toHaveBeenCalled()
        expect(node.getEvents).not.toHaveBeenCalled()
        expect(node.getTransaction).not.toHaveBeenCalled()
      }
    )

  it('refuses a negative scan against a booked successful sponsor fee', async () => {
    const { t, row, id, get, tx } = await dispatchedAdd()
    const node = nodeAnswers()
    node.getTransaction.mockResolvedValue(tx.answer as never)
    node.getEvents.mockRejectedValue(new Error('offline'))
    vi.advanceTimersByTime(FUNDING_CHECK.firstDelay + 10)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(await get()).toMatchObject({
      status: 'sent',
      funding: { feeState: 'paid' },
    })
    await t.run((ctx) => ctx.db.patch(row._id, { fundingParked: 'scope' }))
    node.getEvents.mockResolvedValue(page())
    await advanceIndex(t)
    const before = await get()
    expect(
      await t.action(internal.sponsor.reviewFunding, { requestId: id })
    ).toMatchObject({ status: 'unproven', plan: { decision: 'acknowledged' } })
    expect(await get()).toEqual(before)
  })

  it('refuses a stored conflict even with a matching indexed receipt', async () => {
    const { t, row, index, review } = await parked()
    await index()
    expect(await review()).toMatchObject({
      status: 'preview',
      plan: { decision: 'added' },
    })
    await t.run((ctx) =>
      ctx.db.patch(row._id, { funding: { ...row.funding, conflict: true } })
    )
    expect(await review()).toMatchObject({
      status: 'unproven',
      plan: { decision: 'acknowledged' },
    })
  })

  it('refuses a stored balance that disagrees with the indexed receipt', async () => {
    const { t, row, index, review, tx } = await parked()
    const found = await observeTransaction(row, tx)
    if (found.kind !== 'found') throw new Error('Missing proof')
    await index()
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        funding: { ...row.funding, ...found.proof, balanceAfter: '1' },
      })
    )
    expect(await review()).toMatchObject({
      status: 'unproven',
      plan: { decision: 'acknowledged' },
    })
  })

  it('refuses a failed dispatch with a fee and no transaction hash', async () => {
    const { t, row, index, review } = await parked()
    await index()
    await t.run((ctx) =>
      ctx.db.patch(row._id, { status: 'failed', feeStroops: '1' })
    )
    expect(await review()).toMatchObject({
      status: 'unproven',
      plan: { decision: 'acknowledged' },
    })
  })

  it('lists both reasons once and finds conflicts on closed receipts outside the due index', async () => {
    const { t, row, id, review } = await parked()
    await t.run(async (ctx) => {
      await ctx.db.patch(row._id, {
        funding: { ...row.funding, conflict: true },
      })
      const { _id, _creationTime, ...rest } = row
      for (let i = 0; i < 51; i++)
        await ctx.db.insert('sponsoredCalls', {
          ...rest,
          requestId: i.toString(16).padStart(32, '0'),
          fundingParked: 'overflow',
        })
      await ctx.db.insert('sponsoredCalls', {
        ...rest,
        requestId: 'ff'.repeat(16),
        fundingOpen: false,
        fundingNextCheckAt: undefined,
        fundingParked: undefined,
        funding: { ...row.funding, conflict: true },
      })
      await ctx.db.insert('sponsoredCalls', {
        ...rest,
        requestId: 'dd'.repeat(16),
        fundingNextCheckAt: undefined,
        fundingParked: undefined,
        funding: undefined,
        fundingOpen: undefined,
      })
    })
    const first = await list(t, 'parked')
    expect(first.complete).toBe(false)
    expect(first.cursor).toBeTruthy()
    const rows = await all(t, 'parked')
    expect(rows).toHaveLength(52)
    expect(new Set(rows.map((r) => r.requestId)).size).toBe(52)
    expect(rows.find((r) => r.requestId === id)).toEqual({
      requestId: id,
      parked: 'scope',
      conflict: true,
      needsAttention: true,
      overdue: false,
      acknowledged: false,
    })
    expect(await list(t, 'conflict')).toEqual({
      rows: [
        {
          requestId: 'ff'.repeat(16),
          parked: null,
          conflict: true,
          overdue: false,
          acknowledged: false,
          needsAttention: false,
        },
      ],
      complete: true,
      cursor: null,
    })
    expect(await review()).toMatchObject({
      status: 'unproven',
      plan: { decision: 'acknowledged' },
    })
  })

  for (const c of [choice, session])
    it(
      'replays and ends one indexed ' +
        c.call +
        ' without changing its credit or any other request',
      async () => {
        const {
          t,
          row,
          node,
          tx,
          index,
          preview,
          review,
          get,
          id,
          second,
          policy,
        } = await parked(c)
        const other = await t.run(async (ctx) => {
          const { _id, _creationTime, ...rest } = row
          return ctx.db.insert('sponsoredCalls', {
            ...rest,
            requestId: 'ff'.repeat(16),
            fundingIntentId: another.intentId,
            reader: source,
          })
        })
        const snapshot = () =>
          t.run(async (ctx) => ({
            account: await ctx.db.query('tabAccounts').collect(),
            keys: await ctx.db.query('tabSessionKeys').collect(),
            days: await ctx.db.query('sponsorDays').collect(),
            other: await ctx.db.get(other),
          }))
        expect(await t.run(needsAttention)).toBe(true)
        await index()
        const before = await snapshot()
        vi.stubEnv('CHECKED_TAB_FUNDING', 'false')
        vi.stubEnv('SPONSOR_ENABLED', 'false')
        const { plan, apply } = await preview()
        expect(plan).toEqual({
          requestId: id,
          reason: 'scope',
          decision: 'added',
          txHash: tx.answer.txHash,
          state: expect.stringMatching(/^[a-f0-9]{64}$/),
        })
        expect(await get()).toEqual(row)
        vi.advanceTimersByTime(60_000)
        const answers = await Promise.all([apply(), apply()])
        expect(answers.map((a) => a.status).sort()).toEqual([
          'applied',
          'changed',
        ])
        const done = await get()
        expect(done.fundingOpen).toBe(false)
        expect(done.fundingNextCheckAt).toBeUndefined()
        expect(done.fundingParked).toBeUndefined()
        expect(done.funding.history).toEqual([
          {
            at: expect.any(Number),
            reason: 'scope',
            decision: 'added',
            txHash: tx.answer.txHash,
          },
        ])
        expect(done.entries).toEqual([])
        expect(await review()).toEqual({ status: 'unproven' })
        expect(await apply()).toEqual({ status: 'changed' })
        expect(await get()).toEqual(done)
        expect(await snapshot()).toEqual(before)
        expect(node.getEvents.mock.calls.length).toBeGreaterThanOrEqual(2)
        expect(
          await second.run((ctx) => result(ctx, policy, c.intentId))
        ).toMatchObject({
          request: { state: 'added', keyId: c.key ? 0 : null },
        })
        expect((await list(t, 'parked')).rows).toHaveLength(1)
      }
    )

  it('clears the hourly failure only after a complete negative scan and explicit approval', async () => {
    const { t, id, row, review, preview, get, node } = await parked()
    expect(await review()).toMatchObject({
      status: 'unproven',
      plan: { decision: 'acknowledged' },
    })
    await advanceIndex(t)
    vi.advanceTimersByTime(FUNDING_CHECK.overdue)
    const { plan, apply } = await preview()
    expect(plan).toMatchObject({ decision: 'not-added', txHash: null })
    expect(await get()).toEqual(row)
    expect(await t.run(needsAttention)).toBe(true)
    expect(await apply()).toEqual({ status: 'applied' })
    expect(await get()).toMatchObject({
      fundingOpen: false,
      status: 'failed',
      funding: {
        reason: 'expired',
        history: [{ reason: 'scope', decision: 'not-added', txHash: null }],
      },
    })
    expect(await t.run(needsAttention)).toBe(false)
    expect(await all(t, 'parked')).toEqual([])
    expect(
      await t.action(internal.sponsor.reviewFunding, {
        requestId: id,
        approve: plan,
      })
    ).toEqual({ status: 'changed' })
    expect(node.getTransaction).not.toHaveBeenCalled()
  })

  for (const change of [
    'claim',
    'amount',
    'approval',
    'epoch',
    'gap',
    'late event',
    'cursor',
    'in flight',
  ])
    it('refuses a changed ' + change + ' after preview', async () => {
      const { t, id, row, node, preview, get } = await parked()
      await advanceIndex(t)
      const { plan, apply } = await preview()
      if (change === 'claim')
        await t.run((ctx) =>
          ctx.db.patch(row._id, { fundingNextCheckAt: Date.now() + 1 })
        )
      if (change === 'amount')
        await t.run((ctx) => ctx.db.patch(row._id, { amount: '1' }))
      if (change === 'approval') plan.decision = 'added'
      if (change === 'epoch') vi.stubEnv('CHAIN_EPOCH', 'other')
      if (change === 'gap')
        node.getEvents.mockResolvedValue(page([], LEDGER + 2))
      if (change === 'late event') await localEvents(t, 1)
      if (change === 'cursor') await advanceIndex(t, LEDGER)
      if (change === 'in flight')
        node.getEvents.mockImplementationOnce(async () => {
          await t.run((ctx) => ctx.db.patch(row._id, { day: '2025-12-31' }))
          return page()
        })
      const before = await get()
      expect((await apply()).status).not.toBe('applied')
      expect(await get()).toEqual(
        change === 'in flight' ? { ...before, day: '2025-12-31' } : before
      )
      expect(
        await t.action(internal.sponsor.reviewFunding, {
          requestId: id + '0',
          approve: plan,
        })
      ).toEqual({ status: 'changed' })
    })

  for (const condition of [
    'damaged',
    'conflict',
    'stored evidence',
    'eight decisions',
    'other token',
    'missing history',
    'overflow',
  ]) {
    it('remains read-only for ' + condition, async () => {
      const { t, row, node, review, get } = await parked()
      await advanceIndex(t)
      if (condition === 'damaged' || condition === 'conflict')
        await t.run((ctx) =>
          ctx.db.patch(row._id, { fundingParked: condition })
        )
      if (condition === 'stored evidence')
        await t.run((ctx) =>
          ctx.db.patch(row._id, {
            funding: {
              ...row.funding,
              evidence: { first: { checkedAt: Date.now(), txHash: hash } },
            },
          })
        )
      if (condition === 'eight decisions')
        await t.run((ctx) =>
          ctx.db.patch(row._id, {
            funding: {
              ...row.funding,
              history: Array.from({ length: 8 }, () => ({
                at: Date.now(),
                reason: 'epoch' as const,
                decision: 'resume-fee' as const,
                txHash: hash,
              })),
            },
          })
        )
      if (condition === 'other token') vi.stubEnv('TOKEN_CONTRACT_ID', TAB)
      if (condition === 'missing history')
        node.getEvents.mockRejectedValue(new Error('history gone'))
      if (condition === 'overflow') await localEvents(t, 21)
      const before = await get()
      const answer = await review()
      if (condition === 'eight decisions')
        expect(answer).toEqual({ status: 'unproven' })
      else
        expect(answer).toMatchObject({
          status: 'unproven',
          plan: { decision: 'acknowledged' },
        })
      expect(await get()).toEqual(before)
      expect(await t.run(needsAttention)).toBe(true)
      expect(node.getTransaction).not.toHaveBeenCalled()
    })
  }

  it('requires every indexed effect at apply even when the network repeats the same proof', async () => {
    const { t, row, index, preview, get } = await parked(session)
    await index()
    const { apply } = await preview()
    await t.run(async (ctx) => {
      const key = await ctx.db.query('tabSessionKeys').unique()
      await ctx.db.patch(key!._id, { registeredEventId: 'other' })
    })
    expect(await apply()).toEqual({ status: 'changed' })
    expect(await get()).toEqual(row)
  })

  it('accepts no new signature and preserves the original decision after a lost response', async () => {
    const { t, get, preview, take, id } = await parked()
    await advanceIndex(t)
    const { apply, plan } = await preview()
    // Drop the response *after* the real database mutation committed.
    const { reviewFunding } = await import('../../convex/sponsor')
    const action = (
      reviewFunding as unknown as {
        _handler(
          ctx: {
            runQuery: typeof t.query
            runMutation: (
              fn: typeof internal.sponsorStore.applyFundingReview,
              args: import('convex/server').FunctionArgs<
                typeof internal.sponsorStore.applyFundingReview
              >
            ) => Promise<never>
          },
          args: { requestId: string; approve: typeof plan }
        ): Promise<unknown>
      }
    )._handler
    expect(
      await action(
        {
          runQuery: t.query,
          runMutation: async (fn, args) => {
            await t.mutation(fn, args)
            throw new Error('reply lost')
          },
        },
        { requestId: id, approve: plan }
      )
    ).toEqual({ status: 'check-history' })
    const original = await get()
    expect(original.funding.history).toHaveLength(1)
    expect(await apply()).toEqual({ status: 'changed' })
    await expect(take(id)).rejects.toThrow()
    expect(await get()).toEqual(original)
  })

  it('leaves both decisions open when the successful fee belongs to a different execution', async () => {
    const { t, row, tx, id, get } = await dispatchedAdd()
    const winner = transaction(
      row,
      Keypair.random().publicKey(),
      10,
      undefined,
      2
    )
    const node = nodeAnswers()
    node.getEvents.mockResolvedValue(page([winner.events.at(-1)!]))
    node.getTransaction.mockImplementation(
      async (hash) =>
        (hash === tx.answer.txHash ? tx.answer : winner.answer) as never
    )
    await ingestAnyOrder(t, ...winner.events)
    await indexCompanion(t, winner.events.at(-1)!.id)
    await t.run((ctx) => ctx.db.patch(row._id, { fundingParked: 'scope' }))
    const before = await get()
    expect(
      await t.action(internal.sponsor.reviewFunding, { requestId: id })
    ).toMatchObject({ status: 'unproven', plan: { decision: 'acknowledged' } })
    expect(await get()).toEqual(before)
    expect(await t.run((ctx) => ctx.db.query('sponsorDays').collect())).toEqual(
      []
    )
  })

  it('returns a paid failure to the worker without releasing or booking its fee', async () => {
    const { t, row, tx, id, get } = await dispatchedAdd()
    const node = nodeAnswers()
    node.getTransaction.mockResolvedValue({
      ...tx.answer,
      status: 'FAILED',
    } as never)
    await advanceIndex(t)
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        fundingParked: 'epoch',
        fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
      })
    )
    const days = () => t.run((ctx) => ctx.db.query('sponsorDays').collect())
    const preview = await t.action(internal.sponsor.reviewFunding, {
      requestId: id,
    })
    if (preview.status !== 'preview') throw new Error('No preview')
    expect(preview.plan).toMatchObject({
      decision: 'resume-fee',
      txHash: tx.answer.txHash,
    })
    expect(
      await t.action(internal.sponsor.reviewFunding, {
        requestId: id,
        approve: preview.plan,
      })
    ).toEqual({ status: 'applied' })
    expect(await get()).toMatchObject({
      fundingOpen: true,
      fundingCommitUntil: Number.MAX_SAFE_INTEGER,
      funding: { feeState: 'open' },
    })
    expect(await days()).toEqual([])
    vi.advanceTimersByTime(10)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(await get()).toMatchObject({
      fundingOpen: false,
      status: 'failed',
      funding: {
        reason: 'failed',
        feeState: 'paid',
        history: [{ decision: 'resume-fee', txHash: tx.answer.txHash }],
      },
    })
    expect(await days()).toMatchObject([{ day: row.day, spentStroops: '7654' }])
    expect(await t.run((ctx) => ctx.db.query('tabAccounts').collect())).toEqual(
      []
    )
  })

  it('preserves the sponsor commitment after an indexed add until the worker books it once', async () => {
    const { t, row, tx, id, get } = await dispatchedAdd()
    const node = nodeAnswers()
    node.getEvents.mockResolvedValue(page([tx.events.at(-1)!]))
    node.getTransaction.mockResolvedValue(tx.answer as never)
    await ingestAnyOrder(t, ...tx.events)
    await indexCompanion(t, tx.events.at(-1)!.id)
    const park = () =>
      t.run((ctx) =>
        ctx.db.patch(row._id, {
          fundingParked: 'epoch',
          fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
        })
      )
    const days = () => t.run((ctx) => ctx.db.query('sponsorDays').collect())
    for (const decision of ['added', 'resume-fee']) {
      await park()
      const preview = await t.action(internal.sponsor.reviewFunding, {
        requestId: id,
      })
      expect(preview).toMatchObject({ status: 'preview', plan: { decision } })
      if (preview.status !== 'preview') throw new Error('No preview')
      const apply = () =>
        t.action(internal.sponsor.reviewFunding, {
          requestId: id,
          approve: preview.plan,
        })
      const before = await get()
      node.getTransaction.mockResolvedValue({
        ...tx.answer,
        resultXdr: { feeCharged: BigInt(9999) },
      } as never)
      expect(await apply()).toEqual({ status: 'changed' })
      expect(await get()).toEqual(before)
      node.getTransaction.mockResolvedValue(tx.answer as never)
      expect(await apply()).toEqual({ status: 'applied' })
      expect(await days()).toEqual([])
      expect(await get()).toMatchObject({
        fundingOpen: false,
        status: 'pending',
        feeStroops: '1000000',
        fundingCommitUntil: Number.MAX_SAFE_INTEGER,
        funding: { feeState: 'open' },
      })
      if (decision === 'resume-fee')
        expect((await get()).updatedAt).toBe(before.updatedAt)
    }
    vi.advanceTimersByTime(10)
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    await t.action(internal.sponsor.checkFunding, { id: row._id })
    expect(await days()).toMatchObject([{ day: row.day, spentStroops: '7654' }])
    expect((await get()).funding.history?.map((h) => h.decision)).toEqual([
      'added',
      'resume-fee',
    ])
    expect(await t.run(needsAttention)).toBe(false)
  })

  it('blocks a live session whose passkey binding fails liveIdentity checks', async () => {
    const { t, first, userId, a, signer, policy, start } = await setup()
    expect(await first.run((ctx) => current(ctx, policy))).toMatchObject({
      kind: 'current',
    })
    await t.run(async ({ db }) => {
      const sessionRow = await db.get(a)
      await db.insert('passkeySessionBindings', {
        sessionId: a,
        userId,
        parentId: signer.parentId,
        credentialId: signer.credentialId,
        generation: signer.generation,
        expiresAt: sessionRow!.expirationTime - 1000,
        verifiedAt: Date.now(),
      })
    })
    expect(await first.run((ctx) => current(ctx, policy))).toEqual({
      kind: 'blocked',
      reason: 'sign-in',
    })
    expect(await start()).toEqual({
      kind: 'blocked',
      reason: 'sign-in',
    })
  })
})
