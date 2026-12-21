/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import {
  Account,
  Address,
  Asset,
  Keypair,
  Operation,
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
  dispatch,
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
import { checkCommit, dayCommitted, utcDay } from '../../convex/sponsorStore'
import {
  balanceCallArgs,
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
import { reconcile, due } from '../../convex/lib/sponsor/fundingReconcile'
import { operationEventId } from '../../convex/lib/chain/ownEvents'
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

withTabEnv()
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
    const { first, begin, start, rows, userId, t } = await setup()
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
        t.mutation(internal.sponsorStore.reserve, {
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
    const { t, first, userId, start, policy, rows } = await setup()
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
    const { requestId } = await t.mutation(internal.sponsorStore.reserve, old)
    await t.mutation(internal.sponsorStore.recordPrepared, {
      requestId,
      entries: [],
      maxExpiration: 2000,
      commitStroops: '1',
      dailyBudgetStroops: old.dailyBudgetStroops,
      now,
    })
    vi.stubEnv('CHECKED_TAB_FUNDING', 'true')
    await expect(
      t.mutation(internal.sponsorStore.claim, {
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
    const { t, first, userId, start, policy, begin, publish } = await setup()
    const row = await begin()
    for (const mode of ['hold', 'false']) {
      vi.stubEnv('CHECKED_TAB_FUNDING', mode)
      await expect(publish(row.requestId)).rejects.toThrow()
      await expect(
        t.mutation(internal.sponsorStore.reserve, {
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

function authorization(row: Add, signed = false) {
  const spec = specForAdd(row)
  const built = balanceCallArgs(spec)
  const transfer = contractFn(spec.tokenContractId, 'transfer', [
    new Address(reader).toScVal(),
    new Address(TAB).toScVal(),
    i128(XLM),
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
    nonce: BigInt(9),
    signatureExpirationLedger: signed ? row.funding.lastValid : 0,
    signature: signed ? bytes('ab'.repeat(32)) : xdr.ScVal.scvVoid(),
  })
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials),
    rootInvocation: root,
  })
}

function transaction(row: Add, payer: string) {
  const invoke = balanceCallArgs(specForAdd(row))
  const tx = new TransactionBuilder(new Account(payer, '5'), {
    networkPassphrase: PASSPHRASE,
    fee: '1000000',
  })
    .addOperation(
      Operation.invokeContractFunction({
        ...invoke,
        auth: [authorization(row, true)],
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
      ['amount', i128(XLM)],
      ['expected_unlock', u32(f.expectedUnlock)],
      ['last_valid', u32(f.lastValid)],
      ...(row.key ? [['key_id', u32(0)] as [string, xdr.ScVal]] : []),
    ]
  )
  receipt.topic.push(bytes(f.reference).toXdr('base64'))
  const events = [
    ...(f.expectedUnlock
      ? [tabEvent('withdraw_cancelled', [reader], [['balance', i128(XLM)]])]
      : []),
    ev.deposited(reader, XLM, XLM),
    ...(row.key ? [ev.keyRegistered(reader, 0, VALID_UNTIL, XLM)] : []),
    receipt,
  ].map((e, i) => ({
    ...e,
    txHash,
    ledger,
    id: operationEventId(ledger, 1, 0, i),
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
      applicationOrder: 1,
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
        expect(
          (await t.run((ctx) => due(ctx))).map((row) => row.requestId)
        ).toEqual([id])
        for (const event of [...winner.events].reverse()) {
          await ingestAnyOrder(t, event)
          // Base has no companion handler. Model only that handler's done
          // flag. All account, cancellation and key effects are real handlers.
          if (event.id === winner.events.at(-1)!.id)
            await t.run(async (ctx) => {
              const doc = await ctx.db
                .query('chainEvents')
                .withIndex('by_event_id', (q) => q.eq('eventId', event.id))
                .unique()
              if (doc?.handled === 'pending')
                await ctx.db.patch(doc._id, { handled: 'done' })
            })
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
    ).toBe('conflict')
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
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: { state: 'unresolved', reference: id },
    })
    const now = await get()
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
      await t.run((ctx) => reconcile(ctx, row, absent, fee, decode))
      expect((await get()).fundingOpen).toBe(true)
    }
    const done = await readFee(row, missing(full), PASSPHRASE)
    expect(done).toEqual({ kind: 'absent', hash })
    await t.run((ctx) => reconcile(ctx, row, absent, done, decode))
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
      reconcile(ctx, stale, { kind: 'absent' }, { kind: 'unknown' }, decode)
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
    expect(mismatch.kind).toBe('conflict')
    await t.run((ctx) =>
      reconcile(ctx, row, mismatch, { kind: 'unknown' }, decode)
    )
    const fresh = await get()
    await t.run((ctx) =>
      reconcile(ctx, fresh, { kind: 'absent' }, { kind: 'unknown' }, decode)
    )
    expect(await second.run((ctx) => current(ctx, policy))).toMatchObject({
      open: { state: 'unresolved' },
    })
  })
})

describe('funding record boundaries', () => {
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
    const pending = await read()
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
        { kind: 'absent' },
        { kind: 'absent', hash },
        decode
      )
    )
    const closed = await read()
    expect(closed.fundingOpen).toBe(false)
    expect(closed.fundingNextCheckAt).toBeUndefined()
  })

  it('treats only the canonical zero as empty in earlier decimal amounts', async () => {
    const { t, first, userId, policy } = await setup()
    vi.stubEnv('CHECKED_TAB_FUNDING', 'false')
    const { requestId } = await t.mutation(internal.sponsorStore.reserve, {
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
