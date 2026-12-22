/// <reference types="vite/client" />
/**
 * Two balance contracts beside each other: the XLM contract
 * (`TAB_CONTRACT_ID`) and a USDC contract that `BALANCE_CONTRACTS` lists.
 * The same reader, writer and key id exist in both, so a lookup that does
 * not name its contract finds the wrong row. An event, a settlement, a hold
 * or a read of one contract never reaches a row of the other.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import { AUTO_SCAN, CONTRACT_COUNT_SCAN } from '../../convex/chain/tabReconcile'
import {
  ingestEvents,
  redispatchPending,
} from '../../convex/lib/chain/indexerStore'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { fenceForRetry } from '../../convex/lib/chain/tabEventHandlers'
import { listedBalanceContract } from '../../convex/lib/chain/tokens'
import {
  EPOCH,
  LEDGER,
  READER,
  SESSION_PUBLIC,
  T0,
  TAB,
  TOKEN,
  VALID_UNTIL,
  WRITER,
  XLM,
  as,
  errorCode,
  ev,
  i128,
  ingest,
  modules,
  seed,
  tabEvent,
  tip,
  u32,
  useVectorClientRefs as vectorClientRefs,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

const USDC_TAB = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const UNLISTED = StrKey.encodeContract(Buffer.alloc(32, 9))
const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const LIST = `usdc:${USDC_TAB},xlm:${TAB}`
const FUNDER = Keypair.random().publicKey()
const SECOND_KEY = 'cd'.repeat(32)
const ZERO = BigInt(0)

beforeEach(() => {
  vi.stubEnv('TOKEN_CONTRACT_ID', XLM_SAC)
  vi.stubEnv('BALANCE_CONTRACTS', LIST)
})

// ---------------------------------------------------------------------------
// The two-contract world

/** The event as `contract` publishes it. */
const of = (contract: string, event: RawRpcEvent): RawRpcEvent => ({
  ...event,
  contractId: contract,
})

/** Events of one contract, in chain order, with that contract followed. */
function feed(t: T, contract: string, ...events: RawRpcEvent[]) {
  return t.run((ctx) =>
    ingestEvents(ctx as never, {
      events: events.map((e) => of(contract, e)),
      roles: { tab: contract },
      network: 'TESTNET',
      chainEpoch: EPOCH,
      now: Date.now(),
      inChainOrder: true,
    })
  )
}

const accountIn = (t: T, contract: string) =>
  t.run(
    async (ctx) =>
      (await ctx.db.query('tabAccounts').collect()).find(
        (a) => a.tabContractId === contract && a.readerAddress === READER
      ) ?? null
  )

async function patchAccount(
  t: T,
  contract: string,
  patch: Partial<Doc<'tabAccounts'>>
) {
  const row = (await accountIn(t, contract))!
  await t.run((ctx) => ctx.db.patch(row._id, patch))
}

/** The reader's account in the USDC contract: 5 USDC and key 0, as in XLM. */
async function openUsdc(t: T) {
  const five = BigInt(5) * XLM
  await feed(t, USDC_TAB, ev.deposited(READER, five, five))
  await patchAccount(t, USDC_TAB, {
    pendingKeys: [
      { publicKey: SESSION_PUBLIC, extractable: false, declaredAt: T0 },
    ],
  })
  await feed(t, USDC_TAB, ev.keyRegistered(READER, 0))
}

const bare = <R extends { _id: unknown; _creationTime: number }>(row: R) => {
  const { _id, _creationTime, ...rest } = row
  return rest
}

/**
 * The XLM pair again in the USDC contract: the same reader, writer, key id
 * and amounts, with its own voucher, receipt and tip row.
 */
async function copyPairToUsdc(t: T) {
  await t.run(async (ctx) => {
    const accounts = await ctx.db.query('tabAccounts').collect()
    const from = accounts.find((a) => a.tabContractId === TAB)!
    const to = accounts.find((a) => a.tabContractId === USDC_TAB)!
    const voucher = (await ctx.db.query('tabVouchers').first())!
    const receipt = (await ctx.db.query('tabReceipts').first())!
    const row = (await ctx.db.get(receipt.tipRowId as Id<'tips'>))!
    const tipRowId = await ctx.db.insert('tips', {
      ...bare(row),
      requestId: 'usdc-1',
      clientRef: 'ef'.repeat(16),
      tabPrepare: { ...row.tabPrepare!, tabAccountId: to._id },
      tokenContractId: USDC_SAC,
    })
    const receiptId = await ctx.db.insert('tabReceipts', {
      ...bare(receipt),
      tabAccountId: to._id,
      tipRowId,
      requestId: 'usdc-1',
      clientRef: 'ef'.repeat(16),
    })
    await ctx.db.patch(tipRowId, { tabReceiptId: receiptId })
    await ctx.db.insert('tabVouchers', {
      ...bare(voucher),
      tabAccountId: to._id,
      tabContractId: USDC_TAB,
      tokenContractId: USDC_SAC,
    })
    await ctx.db.patch(to._id, {
      outstanding: from.outstanding,
      reservedCents: from.reservedCents,
    })
    const key = (await ctx.db.query('tabSessionKeys').collect()).find(
      (k) => k.tabAccountId === to._id
    )!
    await ctx.db.patch(key._id, { acceptedTotal: voucher.cumulative })
  })
}

/** Both contracts open, with one accepted and unpaid tip in each. */
async function bothOpen(): Promise<{ t: T; s: Seeded; owed: bigint }> {
  const t = convexTest(schema, modules)
  // The USDC account is the older row: a lookup without the contract
  // returns it first.
  const s = await seed(t, { open: false })
  await openUsdc(t)
  const ten = BigInt(10) * XLM
  await ingest(t, ev.deposited(READER, ten, ten))
  await patchAccount(t, TAB, {
    pendingKeys: [
      { publicKey: SESSION_PUBLIC, extractable: false, declaredAt: T0 },
    ],
  })
  await ingest(t, ev.keyRegistered(READER, 0))
  await tip(t, s, { cents: 10 })
  await copyPairToUsdc(t)
  const owed = await t.run(async (ctx) =>
    BigInt((await ctx.db.query('tabVouchers').first())!.cumulative)
  )
  return { t, s, owed }
}

/** Every ledger row of one contract, with its claims and collected units. */
function ledgerOf(t: T, contract: string) {
  const sac = contract === TAB ? XLM_SAC : USDC_SAC
  return t.run(async (ctx) => {
    const { db } = ctx
    const accounts = (await db.query('tabAccounts').collect()).filter(
      (a) => a.tabContractId === contract
    )
    const ids = new Set<string | undefined>(accounts.map((a) => a._id))
    const ours = <R extends { tabAccountId?: string }>(rows: R[]) =>
      rows.filter((r) => ids.has(r.tabAccountId))
    const receipts = ours(await db.query('tabReceipts').collect())
    return {
      accounts,
      keys: ours(await db.query('tabSessionKeys').collect()),
      vouchers: ours(await db.query('tabVouchers').collect()),
      receipts,
      tips: await Promise.all(receipts.map((r) => db.get(r.tipRowId))),
      debits: ours(await db.query('tabBalanceDebits').collect()),
      giftDebits: ours(await db.query('tabGiftDebits').collect()),
      releases: ours(await db.query('tabReserveReleases').collect()),
      outside: ours(await db.query('tabOutsideEvents').collect()),
      claims: (await db.query('tabClaims').collect()).filter(
        (c) => c.token === sac
      ),
      collected: (await db.query('authorEarnings').collect()).map(
        (e) => e.collectedBaseUnits?.[sac] ?? '0'
      ),
    }
  })
}

const grantEvent = (
  name: 'session_granted' | 'gift_granted',
  keyId: number | null,
  amount: bigint,
  giftAfter: bigint,
  o = {}
) =>
  tabEvent(
    name,
    [FUNDER, READER],
    [
      ...(keyId === null
        ? []
        : ([
            ['key_id', u32(keyId)],
            ['spend_limit', i128(XLM)],
          ] as [string, ReturnType<typeof u32>][])),
      ['amount', i128(amount)],
      ['gift_after', i128(giftAfter)],
    ],
    o
  )

const fee = (gross: bigint) => (gross * BigInt(250)) / BigInt(10_000)

/** Every Tab event once, in chain order, for a pair that owes `owed`. */
function everyEvent(owed: bigint): RawRpcEvent[] {
  let ledger = LEDGER + 20
  const at = () => ({ ledger: ledger++, txHash: `${ledger}`.padStart(64, '0') })
  const twenty = BigInt(20) * XLM
  const left = twenty - owed
  return [
    ev.deposited(READER, XLM, twenty, at()),
    ev.keyRegistered(READER, 1, VALID_UNTIL, XLM, {
      publicKey: SECOND_KEY,
      ...at(),
    }),
    ev.voucherSkipped(owed, 4, at()),
    ev.tabSettled(
      { cumulative: owed, paidAfter: owed, gross: owed, fee: fee(owed) },
      at()
    ),
    ev.claimed(WRITER, owed - fee(owed), at()),
    grantEvent('session_granted', 1, XLM, XLM, at()),
    grantEvent('gift_granted', null, XLM, XLM + XLM, at()),
    tabEvent(
      'grant_key_raised',
      [READER],
      [
        ['key_id', u32(1)],
        ['spend_limit', i128(XLM + XLM)],
      ],
      at()
    ),
    ev.keyRevoked(READER, 0, LEDGER + 40, at()),
    ev.withdrawStarted(left, LEDGER + 99, at()),
    ev.withdrawCancelled(left, at()),
    ev.withdrawStarted(left, LEDGER + 99, at()),
    ev.withdrawn(left - XLM - XLM, at()),
  ]
}

const storedEvent = (t: T, event: RawRpcEvent) =>
  t.run(
    async (ctx) =>
      (await ctx.db.query('chainEvents').collect()).find(
        (r) => r.eventId === event.id
      )!
  )

const handledOf = (t: T, events: RawRpcEvent[]) =>
  t.run(async (ctx) => {
    const rows = await ctx.db.query('chainEvents').collect()
    return events.map((e) => rows.find((r) => r.eventId === e.id)?.handled)
  })

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

// ---------------------------------------------------------------------------

describe('events of one contract', () => {
  it.each([
    ['USDC', USDC_TAB, TAB],
    ['XLM', TAB, USDC_TAB],
  ])(
    'of %s change that contract only, event by event',
    async (_name, contract, other) => {
      quiet()
      const { t, owed } = await bothOpen()
      const untouched = await ledgerOf(t, other)
      expect(untouched.vouchers).toHaveLength(1)
      expect(untouched.keys).toHaveLength(1)
      const events = everyEvent(owed)
      for (const event of events) {
        const before = await ledgerOf(t, contract)
        await feed(t, contract, event)
        const name = (await storedEvent(t, event)).type
        expect(await ledgerOf(t, other), name).toEqual(untouched)
        expect(await ledgerOf(t, contract), name).not.toEqual(before)
      }
      expect(await handledOf(t, events)).toEqual(events.map(() => 'done'))
      const after = await ledgerOf(t, contract)
      // Withdrawn down to the gift, which is never withdrawn.
      expect(after.accounts[0]).toMatchObject({
        confirmedBalance: (XLM + XLM).toString(),
        gift: (XLM + XLM).toString(),
      })
      expect(after.accounts[0]!.orderFence).toBeUndefined()
      expect(after.vouchers[0]).toMatchObject({ paidOnChain: owed.toString() })
      expect(after.receipts[0]).toMatchObject({ status: 'SETTLED' })
      expect(after.collected).toEqual([(owed - fee(owed)).toString()])
    }
  )

  it('are in chain order by their own contract only', async () => {
    const { t } = await bothOpen()
    await feed(t, TAB, ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 50 }))
    // Older than the XLM deposit, and the newest of its own contract.
    await feed(
      t,
      USDC_TAB,
      ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 30 })
    )
    for (const contract of [TAB, USDC_TAB])
      expect((await accountIn(t, contract))!.orderFence).toBeUndefined()
  })

  it('that cannot be read, or are sent back after an error, fence the account of that contract only', async () => {
    quiet()
    const { t } = await bothOpen()
    const xlm = await accountIn(t, TAB)
    const bad = {
      ...ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 3 }),
      value: '!!!!',
    }
    await feed(t, USDC_TAB, bad)
    expect((await accountIn(t, USDC_TAB))!.orderFence).toMatchObject({
      reason: 'undecodable',
    })
    await patchAccount(t, USDC_TAB, { orderFence: undefined })
    const doc = await storedEvent(t, bad)
    await t.run((ctx) => fenceForRetry(ctx as never, doc, Date.now()))
    expect((await accountIn(t, USDC_TAB))!.orderFence).toMatchObject({
      reason: 'handler_error',
    })
    expect(await accountIn(t, TAB)).toEqual(xlm)
  })

  it('open an account only where the contract opens one', async () => {
    quiet()
    const t = convexTest(schema, modules)
    await seed(t)
    const opens = [
      'deposited',
      'key_registered',
      'session_granted',
      'gift_granted',
    ]
    const events = everyEvent(XLM)
    for (const event of events) {
      await feed(t, USDC_TAB, event)
      const type = (await storedEvent(t, event)).type
      const opened = await accountIn(t, USDC_TAB)
      expect(opened !== null, type).toBe(opens.includes(type))
      if (opened) await t.run((ctx) => ctx.db.delete(opened._id))
    }
    expect((await accountIn(t, TAB))!.status).toBe('OPEN')
  })

  it('a claim is booked in base units of the token its contract holds', async () => {
    const { t, s } = await bothOpen()
    const usdc = BigInt(1_234_567)
    const xlm = BigInt(7_654_321)
    await feed(t, USDC_TAB, ev.claimed(WRITER, usdc, { ledger: LEDGER + 5 }))
    await feed(t, TAB, ev.claimed(WRITER, xlm, { ledger: LEDGER + 6 }))
    const row = await t.run(async (ctx) =>
      (await ctx.db.query('authorEarnings').collect()).find(
        (e) => e.userId === s.authorId
      )
    )
    expect(row!.collectedBaseUnits).toEqual({
      [USDC_SAC]: usdc.toString(),
      [XLM_SAC]: xlm.toString(),
    })
    const claims = await t.run((ctx) => ctx.db.query('tabClaims').collect())
    expect(claims.map((c) => [c.token, c.amount])).toEqual([
      [USDC_SAC, usdc.toString()],
      [XLM_SAC, xlm.toString()],
    ])
  })

  it('a claim waits while its contract has no token setting', async () => {
    const { t } = await bothOpen()
    vi.stubEnv('BALANCE_CONTRACTS', '')
    vi.stubEnv('TOKEN_CONTRACT_ID', '')
    const claim = ev.claimed(WRITER, XLM, { ledger: LEDGER + 5 })
    await feed(t, TAB, claim)
    expect(await handledOf(t, [claim])).toEqual(['pending'])
    vi.stubEnv('TOKEN_CONTRACT_ID', XLM_SAC)
    await t.mutation(internal.chain.indexer.redispatch, {})
    expect(await handledOf(t, [claim])).toEqual(['done'])
  })
})

describe('an event of a contract the deployment does not list', () => {
  it('that is not followed is not stored', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const before = await t.run((ctx) => ctx.db.query('chainEvents').collect())
    const result = await ingest(t, of(UNLISTED, ev.deposited(READER, XLM, XLM)))
    expect(result).toMatchObject({ skipped: 1, stored: 0 })
    expect(await t.run((ctx) => ctx.db.query('chainEvents').collect())).toEqual(
      before
    )
  })

  it.each([
    ['one no setting names', UNLISTED, LIST],
    ['USDC with no list', USDC_TAB, ''],
    ['USDC with a malformed list', USDC_TAB, 'usdc'],
  ])(
    'changes no row and waits as pending: %s',
    async (_name, contract, list) => {
      const { t, owed } = await bothOpen()
      vi.stubEnv('BALANCE_CONTRACTS', list)
      const all = async () => ({
        xlm: await ledgerOf(t, TAB),
        usdc: await ledgerOf(t, USDC_TAB),
        accounts: await t.run((ctx) => ctx.db.query('tabAccounts').collect()),
        claims: await t.run((ctx) => ctx.db.query('tabClaims').collect()),
        outside: await t.run((ctx) =>
          ctx.db.query('tabOutsideEvents').collect()
        ),
        alerts: await t.run((ctx) =>
          ctx.db.query('practiceUnexplained').collect()
        ),
        earnings: await t.run((ctx) =>
          ctx.db.query('authorEarnings').collect()
        ),
      })
      const before = await all()
      const events = everyEvent(owed)
      const result = await feed(t, contract, ...events)
      expect(result.byResult).toEqual({ pending: events.length })
      expect(await all()).toEqual(before)
      expect(await handledOf(t, events)).toEqual(events.map(() => 'pending'))
    }
  )

  it('is handled once the contract is listed', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const deposit = ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 5 })
    await feed(t, USDC_TAB, deposit)
    expect(await accountIn(t, USDC_TAB)).toBeNull()
    vi.stubEnv('BALANCE_CONTRACTS', LIST)
    await t.run((ctx) =>
      redispatchPending(ctx as never, {
        roles: { tab: USDC_TAB },
        chainEpoch: EPOCH,
        limit: 10,
        now: Date.now(),
      })
    )
    expect(await handledOf(t, [deposit])).toEqual(['done'])
    expect(await accountIn(t, USDC_TAB)).toMatchObject({
      confirmedBalance: XLM.toString(),
    })
  })

  it('never holds back an XLM event: many wait, and one XLM deposit is handled in the same run', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const waiting = Array.from({ length: 60 }, (_, i) =>
      ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 1 + i })
    )
    await feed(t, UNLISTED, ...waiting)
    // In one page of the index: past all of them.
    const eleven = BigInt(11) * XLM
    const live = ev.deposited(READER, XLM, eleven, { ledger: LEDGER + 90 })
    await ingest(t, ...waiting.map((e) => of(UNLISTED, e)), live)
    expect(await handledOf(t, [live])).toEqual(['done'])
    // Dispatched again: an XLM deposit that waits behind more older rows of
    // the other contract than one page holds.
    const late = ev.deposited(READER, XLM, eleven + XLM, {
      ledger: LEDGER + 91,
    })
    await t.run(async (ctx) => {
      await ctx.db.insert('chainEvents', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        eventId: late.id,
        contractId: TAB,
        ledger: late.ledger,
        ledgerCloseTime: Math.floor(T0 / 1000),
        txHash: late.txHash,
        type: 'deposited',
        topics: ['deposited', READER],
        data: {
          amount: XLM.toString(),
          balance_after: (eleven + XLM).toString(),
        },
        handled: 'pending',
      })
    })
    expect(
      await t.mutation(internal.chain.indexer.redispatch, { limit: 5 })
    ).toEqual({ checked: 1, resolved: 1 })
    expect(await handledOf(t, [late])).toEqual(['done'])
    expect((await accountIn(t, TAB))!.confirmedBalance).toBe(
      (eleven + XLM).toString()
    )
    expect(await handledOf(t, waiting)).toEqual(waiting.map(() => 'pending'))
  })
})

describe('listedBalanceContract', () => {
  it('answers the token of each listed contract', () => {
    expect(listedBalanceContract(TAB)).toEqual({ tokenContractId: XLM_SAC })
    expect(listedBalanceContract(USDC_TAB)).toEqual({
      tokenContractId: USDC_SAC,
    })
  })

  it('answers null for a contract the deployment does not list', () => {
    expect(listedBalanceContract(UNLISTED)).toBeNull()
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(listedBalanceContract(USDC_TAB)).toBeNull()
    expect(listedBalanceContract(TAB)).toEqual({ tokenContractId: XLM_SAC })
    vi.stubEnv('TAB_CONTRACT_ID', '')
    expect(listedBalanceContract(TAB)).toBeNull()
  })

  it.each(['usdc', 'usdc:not-a-contract', `xlm:${UNLISTED}`, 'doge:x'])(
    'with the malformed list %s lists TAB_CONTRACT_ID only',
    (list) => {
      vi.stubEnv('BALANCE_CONTRACTS', list)
      expect(listedBalanceContract(TAB)).toEqual({ tokenContractId: XLM_SAC })
      expect(listedBalanceContract(USDC_TAB)).toBeNull()
    }
  )

  it('keeps a token the registry does not know, and an unset one as null', () => {
    vi.stubEnv('BALANCE_CONTRACTS', '')
    vi.stubEnv('TOKEN_CONTRACT_ID', TOKEN)
    expect(listedBalanceContract(TAB)).toEqual({ tokenContractId: TOKEN })
    vi.stubEnv('TOKEN_CONTRACT_ID', '')
    expect(listedBalanceContract(TAB)).toEqual({ tokenContractId: null })
  })
})

describe('the XLM contract alone', () => {
  /** One reader's whole XLM path, and every row and answer it leaves. */
  async function xlmPath(events: RawRpcEvent[], owed: bigint) {
    quiet()
    vectorClientRefs()
    vi.setSystemTime(T0)
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    const reader = as(t, s.readerId)
    const writer = as(t, s.authorId)
    await reader.mutation(api.tabs.prepareOpen, {
      amount: (BigInt(10) * XLM).toString(),
      publicKey: SESSION_PUBLIC,
      validUntil: VALID_UNTIL,
      spendLimit: (BigInt(50) * XLM).toString(),
      extractable: false,
    })
    await ingest(t, ...events.slice(0, 2))
    await tip(t, s, { cents: 10, requestId: 'req-path' })
    const reads = async () => ({
      tab: await reader.query(api.tabs.getMyTab, {}),
      session: await reader.query(api.balance.session, {}),
      tips: await reader.query(api.tabActivity.getMyTabTips, {}),
      earnings: await writer.query(api.tabActivity.getMyTabEarnings, {}),
      pending: await writer.query(api.tabs.getWriterPending, {}),
    })
    const accepted = await reads()
    expect(accepted.earnings!.pendingNet).toBe((owed - fee(owed)).toString())
    const voucher = (await t.run((ctx) => ctx.db.query('tabVouchers').first()))!
    const settlementId = await t.mutation(internal.tabSettlement.begin, {
      voucherIds: [voucher._id],
      cumulatives: [voucher.cumulative],
      submitter: READER,
      maxTime: Math.floor(T0 / 1000) + 300,
    })
    await t.mutation(internal.tabSettlement.finish, {
      settlementId,
      result: confirmed(owed),
    })
    await ingest(t, ...events.slice(2))
    const tables = await t.run(async ({ db }) => ({
      accounts: await db.query('tabAccounts').collect(),
      keys: await db.query('tabSessionKeys').collect(),
      vouchers: await db.query('tabVouchers').collect(),
      receipts: await db.query('tabReceipts').collect(),
      settlements: await db.query('tabSettlements').collect(),
      claims: await db.query('tabClaims').collect(),
      outside: await db.query('tabOutsideEvents').collect(),
      alerts: await db.query('practiceUnexplained').collect(),
      earnings: await db.query('authorEarnings').collect(),
      events: await db.query('chainEvents').collect(),
      tips: await db.query('tips').collect(),
    }))
    vi.restoreAllMocks()
    return { accepted, settled: await reads(), tables }
  }

  it('reads and writes the same with no list, with both contracts listed and with a malformed list', async () => {
    const owed = XLM / BigInt(10)
    const ten = BigInt(10) * XLM
    const events = [
      ev.deposited(READER, ten, ten),
      ev.keyRegistered(READER, 0),
      ...everyEvent(owed),
    ]
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const alone = await xlmPath(events, owed)
    expect(alone.tables.events.map((e) => e.handled)).toEqual(
      events.map(() => 'done')
    )
    expect(alone.tables.accounts).toHaveLength(1)
    for (const list of [LIST, 'usdc', `xlm:${UNLISTED}`]) {
      vi.stubEnv('BALANCE_CONTRACTS', list)
      expect(await xlmPath(events, owed), list).toEqual(alone)
    }
  })
})

// ---------------------------------------------------------------------------
// Settlement

const confirmed = (owed: bigint) => ({
  status: 'CONFIRMED' as const,
  txHash: 'ab'.repeat(32),
  ledger: LEDGER + 1,
  outcomes: [
    {
      kind: 'settled' as const,
      reader: READER,
      writer: WRITER,
      keyId: 0,
      cumulative: owed.toString(),
      paidAfter: owed.toString(),
      gross: owed.toString(),
      fee: fee(owed).toString(),
    },
  ],
})

/** A sent settlement of one contract's pair; `named` false: an old row. */
async function sentSettlement(t: T, contract: string, named = true) {
  return t.run(async (ctx) => {
    const voucher = (await ctx.db.query('tabVouchers').collect()).find(
      (v) => v.tabContractId === contract
    )!
    const settlementId = await ctx.db.insert('tabSettlements', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      ...(named ? { tabContractId: contract } : {}),
      voucherIds: [voucher._id],
      gross: '0',
      fee: '0',
      status: 'SUBMITTED',
      createdAt: T0,
      updatedAt: T0,
    })
    await ctx.db.patch(voucher._id, { settlementId, settleQueue: 'inflight' })
    return settlementId
  })
}

describe('a settlement result', () => {
  it.each([
    ['USDC', USDC_TAB, TAB],
    ['XLM', TAB, USDC_TAB],
  ])(
    'of %s pays the pair of the contract its row names',
    async (_name, contract, other) => {
      const { t, owed } = await bothOpen()
      const settlementId = await sentSettlement(t, contract)
      const before = await ledgerOf(t, other)
      await t.mutation(internal.tabSettlement.finish, {
        settlementId,
        result: confirmed(owed),
      })
      expect(await ledgerOf(t, other)).toEqual(before)
      const after = await ledgerOf(t, contract)
      expect(after.vouchers[0]).toMatchObject({ paidOnChain: owed.toString() })
      expect(after.accounts[0]).toMatchObject({
        outstanding: '0',
        settledUnindexed: owed.toString(),
      })
    }
  )

  it('of a row with no contract pays the XLM pair', async () => {
    const { t, owed } = await bothOpen()
    const settlementId = await sentSettlement(t, TAB, false)
    const usdc = await ledgerOf(t, USDC_TAB)
    await t.mutation(internal.tabSettlement.finish, {
      settlementId,
      result: confirmed(owed),
    })
    expect(await ledgerOf(t, USDC_TAB)).toEqual(usdc)
    expect((await ledgerOf(t, TAB)).vouchers[0]).toMatchObject({
      paidOnChain: owed.toString(),
    })
    expect(
      (await t.run((ctx) => ctx.db.get(settlementId)))!.tabContractId
    ).toBeUndefined()
  })

  it('of a row with no contract pays the pair of its own vouchers, also when the settings now name another contract and epoch', async () => {
    const { t, owed } = await bothOpen()
    const settlementId = await sentSettlement(t, TAB, false)
    const earlier = { chainEpoch: 'an-older-epoch' }
    const { accounts, vouchers } = await ledgerOf(t, TAB)
    await t.run(async (ctx) => {
      await ctx.db.patch(accounts[0]!._id, earlier)
      await ctx.db.patch(vouchers[0]!._id, earlier)
      // The first voucher it carried does not exist any more.
      const gone = await ctx.db.insert('tabVouchers', bare(vouchers[0]!))
      await ctx.db.delete(gone)
      await ctx.db.patch(settlementId, {
        ...earlier,
        voucherIds: [gone, vouchers[0]!._id],
      })
    })
    vi.stubEnv('TAB_CONTRACT_ID', USDC_TAB)
    vi.stubEnv('TOKEN_CONTRACT_ID', USDC_SAC)
    const usdc = await ledgerOf(t, USDC_TAB)
    await t.mutation(internal.tabSettlement.finish, {
      settlementId,
      result: confirmed(owed),
    })
    const xlm = await ledgerOf(t, TAB)
    expect(xlm.vouchers).toHaveLength(1)
    expect(xlm.vouchers[0]).toMatchObject({ paidOnChain: owed.toString() })
    expect(xlm.vouchers[0]!.parked).toBeUndefined()
    expect(xlm.accounts[0]).toMatchObject({ outstanding: '0' })
    expect(await ledgerOf(t, USDC_TAB)).toEqual(usdc)
  })

  it('of a row with no contract and no voucher left reads the contract of the settings', async () => {
    const { t, owed } = await bothOpen()
    const settlementId = await sentSettlement(t, TAB, false)
    const usdc = await ledgerOf(t, USDC_TAB)
    await t.run(async (ctx) => {
      const { voucherIds } = (await ctx.db.get(settlementId))!
      const voucher = (await ctx.db.get(voucherIds[0]!))!
      const gone = await ctx.db.insert('tabVouchers', bare(voucher))
      await ctx.db.delete(gone)
      await ctx.db.patch(settlementId, { voucherIds: [gone] })
    })
    await t.mutation(internal.tabSettlement.finish, {
      settlementId,
      result: confirmed(owed),
    })
    expect((await ledgerOf(t, TAB)).vouchers[0]).toMatchObject({
      paidOnChain: owed.toString(),
    })
    expect(await ledgerOf(t, USDC_TAB)).toEqual(usdc)
  })

  it('is recorded on a row that names its contract, in the one place that writes one', async () => {
    const { t } = await bothOpen()
    const voucher = (await t.run(async (ctx) =>
      (await ctx.db.query('tabVouchers').collect()).find(
        (v) => v.tabContractId === TAB
      )
    ))!
    const settlementId = await t.mutation(internal.tabSettlement.begin, {
      voucherIds: [voucher._id],
      cumulatives: [voucher.cumulative],
      submitter: READER,
      maxTime: Math.floor(T0 / 1000) + 300,
    })
    expect(
      (await t.run((ctx) => ctx.db.get(settlementId)))!.tabContractId
    ).toBe(TAB)
    const sources = import.meta.glob('../../convex/**/*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    const writers = Object.entries(sources).flatMap(([file, source]) =>
      [...source.matchAll(/insert\(\s*'tabSettlements'/g)].map(() => file)
    )
    expect(writers).toEqual(['../../convex/lib/chain/settlementStore.ts'])
  })
})

// ---------------------------------------------------------------------------
// Reads and requests of a signed-in user

describe('a read or request that names no token', () => {
  it('is of the XLM contract, also where the USDC account is older', async () => {
    const { t, s, owed } = await bothOpen()
    const reader = as(t, s.readerId)
    const ten = BigInt(10) * XLM
    expect(await reader.query(api.tabs.getMyTab, {})).toMatchObject({
      confirmedBalance: ten.toString(),
    })
    const session = (await reader.query(api.balance.session, {}))!
    expect(session).toMatchObject({ status: 'open', availableCents: 990 })
    expect(session.recentRequestIds).toHaveLength(1)
    const [requestId] = session.recentRequestIds
    expect(requestId).not.toBe('usdc-1')
    expect(
      await reader.query(api.balance.acceptedRequests, {
        requestIds: [requestId!, 'usdc-1'],
      })
    ).toEqual([requestId])
    const tips = (await reader.query(api.tabActivity.getMyTabTips, {}))!.tips
    const mine = await reader.query(api.activity.mine, {
      role: 'reader',
      paginationOpts: { numItems: 10, cursor: null },
    })
    const here = await reader.query(api.activity.mineOnArticle, {
      articleId: s.articleId,
    })
    expect(tips).toHaveLength(1)
    expect(mine.page.map((e) => e.requestId)).toEqual([requestId])
    expect(here.tips).toHaveLength(1)
    // A second tip spends the XLM balance only.
    const usdc = await ledgerOf(t, USDC_TAB)
    await tip(t, s, { cents: 10 })
    expect(await ledgerOf(t, USDC_TAB)).toEqual(usdc)
    expect((await accountIn(t, TAB))!.outstanding).toBe(
      (owed + owed).toString()
    )
  })

  it('finds no account where the reader has a USDC account only, and opens an XLM one beside it', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await openUsdc(t)
    const usdc = await ledgerOf(t, USDC_TAB)
    const reader = as(t, s.readerId)
    expect(await reader.query(api.tabs.getMyTab, {})).toBeNull()
    expect(await reader.query(api.tabActivity.getMyTabTips, {})).toBeNull()
    expect((await reader.query(api.balance.session, {}))!.status).toBe('none')
    expect(await errorCode(tip(t, s))).toBe('TAB_NO_ACCOUNT')
    await reader.mutation(api.tabs.prepareDeposit, {
      amount: (BigInt(10) * XLM).toString(),
    })
    expect(await accountIn(t, TAB)).toMatchObject({ confirmedBalance: '0' })
    expect(await ledgerOf(t, USDC_TAB)).toEqual(usdc)
  })

  it('is of the current epoch, also where the contract has an older row of an earlier one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await ingest(t, ev.deposited(READER, XLM, XLM))
    await patchAccount(t, TAB, { chainEpoch: 'an-older-epoch' })
    const reader = as(t, s.readerId)
    expect(await reader.query(api.tabs.getMyTab, {})).toBeNull()
    await ingest(t, ev.deposited(READER, XLM, XLM + XLM))
    expect(await reader.query(api.tabs.getMyTab, {})).toMatchObject({
      confirmedBalance: (XLM + XLM).toString(),
    })
  })

  it('is found behind twenty older rows of earlier epochs, and a deposit adds no second row', async () => {
    const t: T = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await feed(t, TAB, ev.deposited(READER, XLM, XLM))
    const account = (await accountIn(t, TAB))!
    const current = await t.run(async (ctx) => {
      await ctx.db.delete(account._id)
      for (let i = 0; i < 20; i++)
        await ctx.db.insert('tabAccounts', {
          ...bare(account),
          chainEpoch: `older-${i}`,
        })
      return ctx.db.insert('tabAccounts', bare(account))
    })
    const reader = as(t, s.readerId)
    expect(await reader.query(api.tabs.getMyTab, {})).toMatchObject({
      confirmedBalance: XLM.toString(),
    })
    for (const n of [2, 3]) {
      const balance = BigInt(n) * XLM
      const result = await feed(
        t,
        TAB,
        ev.deposited(READER, XLM, balance, { ledger: LEDGER + n })
      )
      expect(result.byResult).toEqual({ done: 1 })
      expect(await reader.query(api.tabs.getMyTab, {})).toMatchObject({
        confirmedBalance: balance.toString(),
      })
    }
    const rows = await t.run((ctx) => ctx.db.query('tabAccounts').collect())
    expect(rows).toHaveLength(21)
    expect(rows.filter((r) => r.chainEpoch === EPOCH)).toMatchObject([
      { _id: current, confirmedBalance: (BigInt(3) * XLM).toString() },
    ])
    for (const row of rows)
      if (row.chainEpoch !== EPOCH)
        expect(row.confirmedBalance).toBe(XLM.toString())
  })

  it('finds no account where the only row is of an epoch that sorts after the current one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await feed(t, TAB, ev.deposited(READER, XLM, XLM))
    const later = `${EPOCH}-2`
    expect(later > EPOCH).toBe(true)
    await patchAccount(t, TAB, { chainEpoch: later })
    expect(await as(t, s.readerId).query(api.tabs.getMyTab, {})).toBeNull()
  })

  it('of two rows with one key, the oldest is the account: the reader sees it and a deposit credits it', async () => {
    const { t, s } = await bothOpen()
    const oldest = (await accountIn(t, TAB))!
    const newer = await t.run(async (ctx) => {
      const id = await ctx.db.insert('tabAccounts', {
        ...bare(oldest),
        confirmedBalance: '1',
      })
      return (await ctx.db.get(id))!
    })
    const reader = as(t, s.readerId)
    expect(await reader.query(api.tabs.getMyTab, {})).toMatchObject({
      confirmedBalance: oldest.confirmedBalance,
    })
    const balance = BigInt(12) * XLM
    await feed(
      t,
      TAB,
      ev.deposited(READER, XLM, balance, { ledger: LEDGER + 9 })
    )
    expect(await t.run((ctx) => ctx.db.get(oldest._id))).toMatchObject({
      confirmedBalance: balance.toString(),
    })
    expect(await t.run((ctx) => ctx.db.get(newer._id))).toEqual(newer)
  })

  it('a deposit receipt answers for an XLM deposit, never for a USDC one', async () => {
    const { t, s } = await bothOpen()
    const reader = as(t, s.readerId)
    const usdcTx = '01'.repeat(32)
    const xlmTx = '02'.repeat(32)
    const at = { ledger: LEDGER + 5 }
    await feed(
      t,
      USDC_TAB,
      ev.deposited(READER, XLM, XLM, { ...at, txHash: usdcTx })
    )
    await feed(t, TAB, ev.deposited(READER, XLM, XLM, { ...at, txHash: xlmTx }))
    expect(
      await reader.query(api.balance.depositReceipt, { txHash: usdcTx })
    ).toBeNull()
    expect(
      await reader.query(api.balance.depositReceipt, { txHash: xlmTx })
    ).toMatchObject({ txHash: xlmTx, amount: XLM.toString() })
  })

  it("a writer's earnings are of the contract the answer names", async () => {
    const { t, s, owed } = await bothOpen()
    const writer = as(t, s.authorId)
    expect(
      await writer.query(api.tabActivity.getMyTabEarnings, {})
    ).toMatchObject({
      tabContractId: TAB,
      tokenContractId: XLM_SAC,
      pairs: 1,
      pendingNet: (owed - fee(owed)).toString(),
    })
    const events = everyEvent(owed)
    quiet()
    await feed(t, USDC_TAB, ...events.slice(0, 4))
    expect(
      await writer.query(api.tabActivity.getMyTabEarnings, {})
    ).toMatchObject({ pairs: 1, settledGross: '0', earnedNet: '0' })
  })
})

// ---------------------------------------------------------------------------
// Reconciliation and operator reads

describe('reconciliation', () => {
  const fenced = (over = {}) => ({
    since: T0 - 1000,
    reason: 'backfill',
    ...over,
  })

  it('reads the XLM account, and none where the reader has only another', async () => {
    const { t } = await bothOpen()
    const xlm = (await accountIn(t, TAB))!
    const args = { reader: READER }
    expect(
      await t.query(internal.chain.tabReconcile.snapshot, args)
    ).toMatchObject({ tabAccountId: xlm._id, tabContractId: TAB })
    expect(
      await t.query(internal.chain.tabReconcile.resumeAccountOf, args)
    ).toEqual({ tabAccountId: xlm._id, tabContractId: TAB })
    await t.run((ctx) => ctx.db.delete(xlm._id))
    expect(await t.query(internal.chain.tabReconcile.snapshot, args)).toBeNull()
    expect(
      await t.query(internal.chain.tabReconcile.resumeAccountOf, args)
    ).toBeNull()
  })

  it('a hold on the XLM account leaves an account of another contract with the same start time', async () => {
    const { t } = await bothOpen()
    const held = fenced({ autoRunStart: T0, autoRunUntil: T0 + 1000 })
    await patchAccount(t, TAB, { orderFence: held })
    await patchAccount(t, USDC_TAB, { orderFence: held })
    const usdc = await accountIn(t, USDC_TAB)
    const args = { reader: READER, autoRunStart: T0 }
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      ...args,
      until: T0 + 9000,
    })
    expect((await accountIn(t, TAB))!.orderFence).toEqual({
      ...held,
      autoRunUntil: T0 + 9000,
    })
    expect(await accountIn(t, USDC_TAB)).toEqual(usdc)
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, args)
    expect((await accountIn(t, TAB))!.orderFence).toEqual(fenced())
    expect(await accountIn(t, USDC_TAB)).toEqual(usdc)
  })

  it('starts for an XLM fence only; a fence of a contract that is not listed stays and takes no place in the page', async () => {
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    const { t } = await bothOpen()
    vi.stubEnv('BALANCE_CONTRACTS', '')
    await patchAccount(t, USDC_TAB, {
      orderFence: fenced({ autoTries: 1, autoAt: T0 - 900, autoDue: 1 }),
    })
    const usdc = (await accountIn(t, USDC_TAB))!
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [] })
    // Also one the job has not dated yet.
    await patchAccount(t, USDC_TAB, { orderFence: fenced() })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [] })
    expect((await accountIn(t, USDC_TAB))!.orderFence).toEqual(fenced())
    await patchAccount(t, USDC_TAB, { orderFence: usdc.orderFence })
    await t.run(async (ctx) => {
      for (let i = 0; i < AUTO_SCAN; i++)
        await ctx.db.insert('tabAccounts', {
          ...bare(usdc),
          readerAddress: StrKey.encodeContract(Buffer.alloc(32, i)),
        })
    })
    await patchAccount(t, TAB, { orderFence: fenced({ autoDue: 2 }) })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [READER] })
    expect((await accountIn(t, TAB))!.orderFence).toMatchObject({
      autoTries: 1,
    })
    const rows = await t.run((ctx) => ctx.db.query('tabAccounts').collect())
    for (const row of rows)
      if (row.tabContractId === USDC_TAB)
        expect(row.orderFence).toEqual(usdc.orderFence)
  })

  it('counts the accounts of the current epoch by contract, as numbers only', async () => {
    const { t } = await bothOpen()
    const count = () =>
      t.query(internal.chain.tabReconcile.countAccountContracts, {})
    const usdc = (await accountIn(t, USDC_TAB))!
    expect(await count()).toEqual({
      tabContract: 1,
      otherContract: 1,
      truncated: 0,
    })
    await t.run(async (ctx) => {
      await ctx.db.insert('tabAccounts', {
        ...bare(usdc),
        chainEpoch: 'an-older-epoch',
      })
      await ctx.db.delete(usdc._id)
    })
    expect(await count()).toEqual({
      tabContract: 1,
      otherContract: 0,
      truncated: 0,
    })
    await t.run(async (ctx) => {
      for (let i = 0; i < CONTRACT_COUNT_SCAN; i++)
        await ctx.db.insert('tabAccounts', bare(usdc))
    })
    expect(await count()).toEqual({
      tabContract: 1,
      otherContract: CONTRACT_COUNT_SCAN - 1,
      truncated: 1,
    })
  })

  it('counts no account of another network with the same epoch', async () => {
    const { t } = await bothOpen()
    const count = () =>
      t.query(internal.chain.tabReconcile.countAccountContracts, {})
    const before = await count()
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('tabAccounts').collect())
        await ctx.db.insert('tabAccounts', { ...bare(row), network: 'MAINNET' })
    })
    expect(await count()).toEqual(before)
  })

  it('a seeded event position never comes from a newer event of another contract', async () => {
    const { t } = await bothOpen()
    const last = (await accountIn(t, TAB))!.lastEventId!
    const newer = ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 5 })
    await feed(t, USDC_TAB, newer)
    expect(newer.id > last).toBe(true)
    await patchAccount(t, TAB, {
      lastEventId: undefined,
      balanceEventId: undefined,
      statusEventId: undefined,
    })
    await t.mutation(internal.chain.backfill.seedTabEventOrder, {
      apply: true,
    })
    expect((await accountIn(t, TAB))!.lastEventId).toBe(last)
  })

  it('a seeded event position is of the XLM account', async () => {
    const { t } = await bothOpen()
    for (const contract of [TAB, USDC_TAB])
      await patchAccount(t, contract, {
        lastEventId: undefined,
        balanceEventId: undefined,
        statusEventId: undefined,
      })
    const usdc = await accountIn(t, USDC_TAB)
    await t.mutation(internal.chain.backfill.seedTabEventOrder, {
      apply: true,
    })
    const last = await t.run(async (ctx) =>
      (await ctx.db.query('chainEvents').collect())
        .filter((e) => e.contractId === TAB)
        .map((e) => e.eventId)
        .sort()
        .at(-1)
    )
    expect((await accountIn(t, TAB))!.lastEventId).toBe(last)
    expect(await accountIn(t, USDC_TAB)).toEqual(usdc)
  })
})

// ---------------------------------------------------------------------------
// Practice money

describe('practice money', () => {
  const TX = '0a'.repeat(32)
  const at = { ledger: LEDGER + 5, txHash: TX }

  /** A sent grant of practice money: a first one with a device key. */
  const grant = (t: T, s: Seeded, over: Partial<Doc<'practiceGrants'>> = {}) =>
    t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: s.readerId,
        reader: READER,
        kind: 'session',
        amount: XLM.toString(),
        devicePublicKey: SECOND_KEY,
        expectedEvent: 'session_granted',
        day: '2026-12-02',
        status: 'sent',
        txHash: TX,
        createdAt: T0,
        updatedAt: T0,
        ...over,
      })
    )
  const events = () => [
    ev.keyRegistered(READER, 1, VALID_UNTIL, XLM, {
      publicKey: SECOND_KEY,
      ...at,
    }),
    grantEvent('session_granted', 1, XLM, XLM, at),
  ]
  const trace = (t: T, id: Id<'practiceGrants'>) =>
    t.run(async (ctx) => ({
      seen: (await ctx.db.get(id))!.indexedAt !== undefined,
      unexplained: (await ctx.db.query('practiceUnexplained').collect()).map(
        (u) => u.reason
      ),
      undeclared: (await ctx.db.query('tabOutsideEvents').collect()).filter(
        (o) => o.kind === 'key_undeclared'
      ).length,
    }))

  it('a grant of the XLM contract is explained by its record', async () => {
    const { t, s } = await bothOpen()
    const id = await grant(t, s)
    await feed(t, TAB, ...events())
    expect(await trace(t, id)).toEqual({
      seen: true,
      unexplained: [],
      undeclared: 0,
    })
  })

  it('a grant of another contract is explained by no record, also with the same transaction', async () => {
    quiet()
    const { t, s } = await bothOpen()
    const id = await grant(t, s)
    await feed(t, USDC_TAB, ...events())
    expect(await trace(t, id)).toEqual({
      seen: false,
      unexplained: ['no_record'],
      undeclared: 1,
    })
    expect((await accountIn(t, TAB))!.gift ?? ZERO.toString()).toBe('0')
  })

  it('a gift to a live key on another contract is explained by no record, also with the same transaction', async () => {
    quiet()
    const { t, s } = await bothOpen()
    const id = await grant(t, s, {
      kind: 'gift',
      devicePublicKey: undefined,
      expectedEvent: 'gift_granted',
    })
    const gift = () => grantEvent('gift_granted', null, XLM, XLM, at)
    await feed(t, USDC_TAB, gift())
    const alert = { unexplained: ['no_record'], undeclared: 0 }
    expect(await trace(t, id)).toEqual({ seen: false, ...alert })
    // The same event on the XLM contract is the one its record explains.
    await feed(t, TAB, gift())
    expect(await trace(t, id)).toEqual({ seen: true, ...alert })
  })

  it.each([
    ['XLM', TAB],
    ['USDC', USDC_TAB],
  ])(
    'the alert for an unexplained grant names the %s contract it is of',
    async (_name, contract) => {
      const log = quiet()
      const { t } = await bothOpen()
      const event = grantEvent('gift_granted', null, XLM, XLM, at)
      await feed(t, contract, event)
      expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
        {
          code: 'CHAIN_PRACTICE_GRANT_UNEXPLAINED',
          eventId: event.id,
          txHash: TX,
          contractId: contract,
          reason: 'no_record',
        },
      ])
    }
  )

  it('the alert for an unexplained session grant names its contract too', async () => {
    const log = quiet()
    const { t } = await bothOpen()
    const event = grantEvent('session_granted', 0, XLM, XLM, at)
    await feed(t, USDC_TAB, event)
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      {
        code: 'CHAIN_PRACTICE_GRANT_UNEXPLAINED',
        eventId: event.id,
        txHash: TX,
        contractId: USDC_TAB,
        reason: 'no_record',
      },
    ])
  })
})
