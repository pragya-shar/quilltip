/// <reference types="vite/client" />
/**
 * A person's own money in and out of their balance (`moneyMoves`): one row
 * for each event the index applied, and none for practice money, although
 * the contract publishes `Deposited` for a gift too. The two events of one
 * grant can be handled in either order and on different pages.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { QueryCtx } from '../../convex/_generated/server'
import { redispatchPending } from '../../convex/lib/chain/indexerStore'
import {
  compareOwnMoney,
  COMPARED_KEYS,
  COMPARED_MOVES,
} from '../../convex/lib/chain/moneyMoves'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { applyPairSettlement } from '../../convex/lib/chain/tabLedger'
import {
  EPOCH,
  LEDGER,
  OTHER_WRITER,
  READER,
  T0,
  TAB,
  TOKEN,
  VALID_UNTIL,
  XLM,
  account,
  ev,
  i128,
  ingest,
  modules,
  seed,
  tabEvent,
  tip,
  u32,
  voucherRow,
  withTabEnv,
  type EventOptions,
  type T,
} from './tab-kit'

withTabEnv()

const FUNDER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM
const OWN = BigInt(3) * XLM
const GRANT_TX = 'c1'.repeat(32)
const OWN_TX = 'd2'.repeat(32)
const OUT_TX = 'e3'.repeat(32)
const NEXT_EPOCH = 'testnet-tab-2'

const sessionGranted = (
  amount: bigint,
  giftAfter: bigint,
  o: EventOptions = {},
  reader = READER
) =>
  tabEvent(
    'session_granted',
    [FUNDER, reader],
    [
      ['key_id', u32(0)],
      ['amount', i128(amount)],
      ['spend_limit', i128(GIFT)],
      ['gift_after', i128(giftAfter)],
    ],
    o
  )
const giftGranted = (amount: bigint, giftAfter: bigint, o: EventOptions = {}) =>
  tabEvent(
    'gift_granted',
    [FUNDER, READER],
    [
      ['amount', i128(amount)],
      ['gift_after', i128(giftAfter)],
    ],
    o
  )

const moves = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('moneyMoves').collect()).map(
      ({ kind, amount, txHash }) => ({ kind, amount, txHash })
    )
  )
const added = (amount: bigint, txHash: string) => ({
  kind: 'added',
  amount: amount.toString(),
  txHash,
})
const withdrawn = (amount: bigint, txHash: string) => ({
  kind: 'withdrawn',
  amount: amount.toString(),
  txHash,
})

/** Our own record of a grant, its hash stored before the send. */
const recordGrant = (
  t: T,
  userId: Awaited<ReturnType<typeof seed>>['readerId'],
  kind: 'session' | 'gift',
  amount = GIFT
) =>
  t.run((ctx) =>
    ctx.db.insert('practiceGrants', {
      userId,
      reader: READER,
      kind,
      amount: amount.toString(),
      cents: 500,
      expectedEvent: kind === 'session' ? 'session_granted' : 'gift_granted',
      day: '2026-12-02',
      status: 'pending',
      txHash: GRANT_TX,
      createdAt: T0,
      updatedAt: T0,
    })
  )

/** The events of a first grant and of a later gift, in chain order. */
const grantEvents = {
  session: () => [
    ev.deposited(READER, GIFT, GIFT, { txHash: GRANT_TX }),
    ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT, { txHash: GRANT_TX }),
    sessionGranted(GIFT, GIFT, { txHash: GRANT_TX }),
  ],
  gift: () => [
    ev.deposited(READER, GIFT, GIFT, { txHash: GRANT_TX }),
    tabEvent(
      'grant_key_raised',
      [READER],
      [
        ['key_id', u32(0)],
        ['spend_limit', i128(GIFT)],
      ],
      { txHash: GRANT_TX }
    ),
    giftGranted(GIFT, GIFT, { txHash: GRANT_TX }),
  ],
}

/** One call of the index's mutation for each page. */
const pagesOf: Record<string, (events: RawRpcEvent[]) => RawRpcEvent[][]> = {
  'on one page': (events) => [events],
  'the deposit a page earlier': ([deposit, ...rest]) => [[deposit!], rest],
  'the deposit a page later': ([deposit, ...rest]) => [rest, [deposit!]],
}

describe('money the person added', () => {
  it('has one row with the event, its account and its token', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const jobs = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.system.query('_scheduled_functions').collect()).length
      )
    const before = await jobs()
    const deposit = ev.deposited(READER, OWN, OWN, { txHash: OWN_TX })
    await ingest(t, deposit)
    const [row, ...more] = await t.run((ctx) =>
      ctx.db.query('moneyMoves').collect()
    )
    expect(more).toEqual([])
    expect(row).toMatchObject({
      tabAccountId: (await account(t))._id,
      chainEpoch: EPOCH,
      eventId: deposit.id,
      kind: 'added',
      amount: OWN.toString(),
      token: TOKEN,
      ledger: LEDGER,
      ledgerCloseTime: T0 / 1000,
      txHash: OWN_TX,
    })
    expect(JSON.stringify(row)).not.toContain(READER)
    expect(await jobs()).toBe(before)
  })

  it('has one row however often its event is read or handled', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const deposit = ev.deposited(READER, OWN, OWN, { txHash: OWN_TX })
    await ingest(t, deposit)
    await ingest(t, deposit)
    await t.run(async (ctx) => {
      const stored = await ctx.db.query('chainEvents').first()
      await ctx.db.patch(stored!._id, { handled: 'pending' })
      return redispatchPending(ctx as never, {
        roles: { tab: TAB },
        chainEpoch: EPOCH,
        limit: 10,
        now: Date.now(),
      })
    })
    expect(await moves(t)).toEqual([added(OWN, OWN_TX)])
  })

  it('has a row for each epoch in which an event id returns', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const deposit = ev.deposited(READER, OWN, OWN, { txHash: OWN_TX })
    await ingest(t, deposit)
    vi.stubEnv('CHAIN_EPOCH', NEXT_EPOCH)
    await ingest(t, { ...deposit, txHash: OUT_TX })
    const rows = await t.run((ctx) => ctx.db.query('moneyMoves').collect())
    expect(rows.map((row) => [row.eventId, row.chainEpoch])).toEqual([
      [deposit.id, EPOCH],
      [deposit.id, NEXT_EPOCH],
    ])
    expect(new Set(rows.map((row) => row.tabAccountId)).size).toBe(2)
  })

  it('has none for an address that belongs to nobody here', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const stranger = Keypair.random().publicKey()
    await ingest(t, ev.deposited(stranger, OWN, OWN, { txHash: OWN_TX }))
    expect(await moves(t)).toEqual([])
  })

  it('has none while the token has no setting, and the balance still counts it', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    vi.stubEnv('TOKEN_CONTRACT_ID', '')
    await ingest(t, ev.deposited(READER, OWN, OWN, { txHash: OWN_TX }))
    expect(await moves(t)).toEqual([])
    expect((await account(t)).confirmedBalance).toBe(OWN.toString())
    vi.stubEnv('TOKEN_CONTRACT_ID', TOKEN)
    const answer = await t.mutation(internal.chain.backfill.moneyMoves, {
      kind: 'added',
      apply: true,
    })
    expect(answer).toMatchObject({ rows: 1, noToken: 0 })
    expect(await moves(t)).toEqual([added(OWN, OWN_TX)])
  })
})

describe('practice money', () => {
  const cases = (['session', 'gift'] as const).flatMap((kind) =>
    Object.keys(pagesOf).flatMap((pages) =>
      [true, false].map((recorded) => ({ kind, pages, recorded }))
    )
  )

  it.each(cases)(
    'is never listed as added: $kind, $pages, grant on record: $recorded',
    async ({ kind, pages, recorded }) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const t = convexTest(schema, modules)
      const s = await seed(t, { open: false })
      if (recorded) await recordGrant(t, s.readerId, kind)
      for (const page of pagesOf[pages]!(grantEvents[kind]())) {
        await ingest(t, ...page)
        // With our own record it is not listed for one moment either.
        if (recorded) expect(await moves(t)).toEqual([])
      }
      expect(await moves(t)).toEqual([])
      expect((await account(t)).confirmedBalance).toBe(GIFT.toString())
    }
  )

  it.each(Object.keys(pagesOf))(
    "leaves the person's own deposit of the same amount: %s",
    async (pages) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const t = convexTest(schema, modules)
      await seed(t, { open: false })
      await ingest(t, ev.deposited(READER, GIFT, GIFT, { txHash: OWN_TX }))
      for (const page of pagesOf[pages]!(grantEvents.gift())) {
        await ingest(t, ...page)
      }
      expect(await moves(t)).toEqual([added(GIFT, OWN_TX)])
    }
  )

  it('takes away one row at most, the one nearest before it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const own = ev.deposited(READER, GIFT, GIFT, { txHash: GRANT_TX })
    await ingest(t, own)
    await ingest(t, ...grantEvents.gift())
    const rows = await t.run((ctx) => ctx.db.query('moneyMoves').collect())
    expect(rows.map((row) => row.eventId)).toEqual([own.id])
  })

  it.each([
    ['the deposit first', false, false],
    ['the grant first', true, false],
    ['the grant first and on record', true, true],
  ])(
    "leaves another person's deposit in the same transaction: %s",
    async (_, grantFirst, recorded) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const t = convexTest(schema, modules)
      const s = await seed(t, { open: false })
      if (recorded) await recordGrant(t, s.readerId, 'gift')
      const other = ev.deposited(OTHER_WRITER, GIFT, GIFT, { txHash: GRANT_TX })
      const grant = giftGranted(GIFT, GIFT, { txHash: GRANT_TX })
      for (const event of grantFirst ? [grant, other] : [other, grant]) {
        await ingest(t, event)
      }
      expect(await moves(t)).toEqual([added(GIFT, GRANT_TX)])
    }
  )

  it("leaves the person's own deposit that follows the grant in it", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const [gift, ...grant] = grantEvents.gift()
    const own = ev.deposited(READER, GIFT, GIFT + GIFT, { txHash: GRANT_TX })
    await ingest(t, gift!, ...grant, own)
    const rows = await t.run((ctx) => ctx.db.query('moneyMoves').collect())
    expect(rows.map((row) => row.eventId)).toEqual([own.id])
  })

  it('of one epoch hides no deposit of the next', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const own = ev.deposited(READER, GIFT, GIFT, { txHash: GRANT_TX })
    await ingest(t, giftGranted(GIFT, GIFT, { txHash: GRANT_TX }))
    vi.stubEnv('CHAIN_EPOCH', NEXT_EPOCH)
    await ingest(t, own)
    expect(await moves(t)).toEqual([added(GIFT, GRANT_TX)])
  })

  it.each([
    ['the deposit first', false],
    ['the grant first', true],
  ])(
    'keeps the row of a deposit with another amount, and says so once: %s',
    async (_, grantFirst) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const t = convexTest(schema, modules)
      const s = await seed(t, { open: false })
      await recordGrant(t, s.readerId, 'gift')
      const deposit = ev.deposited(READER, OWN, OWN, { txHash: GRANT_TX })
      const grant = giftGranted(GIFT, GIFT, { txHash: GRANT_TX })
      for (const event of grantFirst ? [grant, deposit] : [deposit, grant]) {
        await ingest(t, event)
      }
      expect(await moves(t)).toEqual([added(OWN, GRANT_TX)])
      const said = error.mock.calls.filter(([line]) =>
        String(line).includes('CHAIN_MONEY_MOVE_GRANT_AMOUNT')
      )
      expect(said).toHaveLength(1)
      expect(String(said[0])).not.toContain(READER)
    }
  )

  it('a new key for an unspent gift moves no money and takes no row', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    await ingest(t, ev.deposited(READER, OWN, OWN, { txHash: GRANT_TX }))
    await ingest(
      t,
      ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT, { txHash: GRANT_TX }),
      sessionGranted(BigInt(0), GIFT, { txHash: GRANT_TX })
    )
    expect(await moves(t)).toEqual([added(OWN, GRANT_TX)])
  })
})

describe('money the person took out', () => {
  it('is what the contract paid: the gift stays and is not in it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    await ingest(t, ...grantEvents.session())
    await ingest(t, ev.deposited(READER, OWN, GIFT + OWN, { txHash: OWN_TX }))
    const out = ev.withdrawn(OWN, { txHash: OUT_TX })
    await ingest(t, out)
    await ingest(t, out)
    expect(await moves(t)).toEqual([added(OWN, OWN_TX), withdrawn(OWN, OUT_TX)])
    expect((await account(t)).confirmedBalance).toBe(GIFT.toString())
  })

  it('has no row when nothing was paid', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    await ingest(t, ...grantEvents.session())
    await ingest(t, ev.withdrawn(BigInt(0), { txHash: OUT_TX }))
    expect(await moves(t)).toEqual([])
  })
})

describe('a second balance contract', () => {
  const USDC_TAB = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
  const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
  const USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
  const UNLISTED = StrKey.encodeContract(Buffer.alloc(32, 9))
  const of = (contractId: string, event: RawRpcEvent) => ({
    ...event,
    contractId,
  })

  it.each([
    ['on record', true],
    ['not on record', false],
  ])('gives a row its own token, beside a grant %s', async (_, recorded) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('TOKEN_CONTRACT_ID', XLM_SAC)
    vi.stubEnv('BALANCE_CONTRACTS', `usdc:${USDC_TAB},xlm:${TAB}`)
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    if (recorded) await recordGrant(t, s.readerId, 'gift')
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT, { txHash: GRANT_TX }),
      of(USDC_TAB, ev.deposited(READER, GIFT, GIFT, { txHash: GRANT_TX })),
      of(UNLISTED, ev.deposited(READER, GIFT, GIFT, { txHash: GRANT_TX })),
      giftGranted(GIFT, GIFT, { txHash: GRANT_TX })
    )
    // The grant is of the first contract, so only that deposit was a gift. An
    // unlisted contract's deposit has no row.
    const rows = await t.run((ctx) => ctx.db.query('moneyMoves').collect())
    expect(rows.map((row) => row.token)).toEqual([USDC_SAC])
  })
})

describe('the operator step for events from before the table', () => {
  const run = (t: T, args: Record<string, unknown>) =>
    t.mutation(internal.chain.backfill.moneyMoves, args as never)
  const forget = (t: T) =>
    t.run(async (ctx) => {
      for (const row of await ctx.db.query('moneyMoves').collect()) {
        await ctx.db.delete(row._id)
      }
    })

  /** A gift with no record, one of our own, two deposits, a withdrawal. */
  async function history(t: T) {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = await seed(t, { open: false })
    await ingest(t, ...grantEvents.session())
    await ingest(
      t,
      ev.deposited(READER, OWN, GIFT + OWN, { txHash: OWN_TX, ledger: LEDGER })
    )
    await ingest(t, ev.withdrawn(OWN, { txHash: OUT_TX, ledger: LEDGER + 1 }))
    return s
  }

  it('writes nothing without `apply`, and then what the index writes', async () => {
    const t = convexTest(schema, modules)
    await history(t)
    const live = await moves(t)
    expect(live).toEqual([added(OWN, OWN_TX), withdrawn(OWN, OUT_TX)])
    await forget(t)

    const dry = await run(t, { kind: 'added' })
    expect(dry).toEqual({
      applied: false,
      scanned: 2,
      rows: 1,
      already: 0,
      practice: 1,
      zero: 0,
      noToken: 0,
      noAccount: 0,
      notApplied: 0,
      otherEpoch: 0,
      fromLedger: LEDGER,
      isDone: true,
      continueCursor: null,
    })
    expect(await moves(t)).toEqual([])

    expect(await run(t, { kind: 'added', apply: true })).toEqual({
      ...dry,
      applied: true,
    })
    expect(await run(t, { kind: 'withdrawn', apply: true })).toMatchObject({
      rows: 1,
      fromLedger: LEDGER + 1,
    })
    expect(await moves(t)).toEqual(live)
  })

  it('adds nothing the second time, or beside the live index', async () => {
    const t = convexTest(schema, modules)
    await history(t)
    const live = await moves(t)
    for (let i = 0; i < 2; i++) {
      expect(await run(t, { kind: 'added', apply: true })).toMatchObject({
        rows: 0,
        already: 1,
        practice: 1,
      })
      expect(await run(t, { kind: 'withdrawn', apply: true })).toMatchObject({
        rows: 0,
        already: 1,
      })
    }
    expect(await moves(t)).toEqual(live)
  })

  it('goes through every page', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const deposits = Array.from({ length: 60 }, (_, i) =>
      ev.deposited(READER, XLM, XLM * BigInt(i + 1), {
        txHash: i.toString(16).padStart(64, '0'),
      })
    )
    await ingest(t, ...deposits)
    await forget(t)
    const first = await run(t, { kind: 'added', apply: true })
    expect(first).toMatchObject({ scanned: 50, rows: 50, isDone: false })
    const second = await run(t, {
      kind: 'added',
      apply: true,
      cursor: first.continueCursor,
    })
    expect(second).toMatchObject({ scanned: 10, rows: 10, isDone: true })
    expect(await moves(t)).toHaveLength(60)
  })

  it('leaves another epoch, an event not applied yet and an unknown reader', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const stranger = Keypair.random().publicKey()
    await ingest(t, ev.deposited(READER, OWN, OWN, { txHash: OWN_TX }))
    await ingest(t, ev.deposited(READER, OWN, OWN + OWN, { txHash: OUT_TX }))
    await ingest(t, ev.deposited(stranger, OWN, OWN, { txHash: GRANT_TX }))
    await forget(t)
    await t.run(async (ctx) => {
      const [first] = await ctx.db.query('chainEvents').collect()
      await ctx.db.patch(first!._id, { handled: 'error' })
      const orphan = await ctx.db
        .query('chainEvents')
        .withIndex('by_tx', (q) => q.eq('txHash', GRANT_TX))
        .first()
      await ctx.db.patch(orphan!._id, { handled: 'done' })
    })
    expect(await run(t, { kind: 'added', apply: true })).toMatchObject({
      scanned: 3,
      rows: 1,
      notApplied: 1,
      noAccount: 1,
      otherEpoch: 0,
    })
    expect(await moves(t)).toEqual([added(OWN, OUT_TX)])
    vi.stubEnv('CHAIN_EPOCH', NEXT_EPOCH)
    expect(await run(t, { kind: 'added', apply: true })).toMatchObject({
      scanned: 3,
      rows: 0,
      otherEpoch: 3,
      fromLedger: null,
    })
  })
})

describe('the count of balances their rows explain', () => {
  const NONE = { equal: 0, higher: 0, lower: 0, notComparable: 0 }
  const check = (t: T, cursor?: string | null) =>
    t.query(internal.chain.backfill.moneyMovesCheck, { cursor })
  const DONE = { isDone: true, continueCursor: null }
  const one = (kind: keyof typeof NONE) => ({
    accounts: 1,
    ...NONE,
    [kind]: 1,
    ...DONE,
  })
  const forget = (t: T, kind: 'added' | 'withdrawn') =>
    t.run(async (ctx) => {
      for (const row of await ctx.db.query('moneyMoves').collect()) {
        if (row.kind === kind) await ctx.db.delete(row._id)
      }
    })
  const TIP = XLM / BigInt(10)

  it('is equal through a deposit, a tip in each of its steps and a withdrawal', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    expect(await check(t)).toEqual(one('equal'))

    // Accepted, not sent: on neither side.
    await tip(t, s)
    expect((await account(t)).outstanding).toBe(TIP.toString())
    expect(await check(t)).toEqual(one('equal'))

    // Proven by the settler, its event not read yet.
    const voucherId = (await voucherRow(t))._id
    await t.run((ctx) =>
      applyPairSettlement(ctx as never, {
        voucherId,
        paidAfter: TIP,
        cumulative: TIP,
        sourceLedger: LEDGER,
        now: Date.now(),
      })
    )
    expect(await check(t)).toEqual(one('notComparable'))

    await ingest(
      t,
      ev.tabSettled({ cumulative: TIP, paidAfter: TIP, gross: TIP })
    )
    expect(await check(t)).toEqual(one('equal'))

    await ingest(t, ev.withdrawn(BigInt(10) * XLM - TIP, { txHash: OUT_TX }))
    expect((await account(t)).confirmedBalance).toBe('0')
    expect(await check(t)).toEqual(one('equal'))
  })

  it('is higher for a deposit without a row, and equal after the operator step', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await forget(t, 'added')
    expect(await check(t)).toEqual(one('higher'))
    await t.mutation(internal.chain.backfill.moneyMoves, {
      kind: 'added',
      apply: true,
    })
    expect(await check(t)).toEqual(one('equal'))
  })

  it('is higher for a deposit that a reconciliation found', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    // The index says itself that it may have missed an event.
    const { _id, confirmedBalance } = await account(t)
    await t.run((ctx) =>
      ctx.db.patch(_id, { orderFence: { since: T0, reason: 'out_of_order' } })
    )
    expect(await check(t)).toEqual(one('notComparable'))

    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    const found = (BigInt(confirmedBalance) + OWN).toString()
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcile, {
        tabAccountId: snap.tabAccountId,
        digest: snap.digest,
        pairs: snap.pairs,
        chain: {
          ledger: LEDGER,
          balance: found,
          gift: '0',
          granted: [],
          marksRead: [0],
          paid: [],
        },
        apply: true,
      })
    ).toMatchObject({ status: 'applied' })
    expect(await account(t)).toMatchObject({ confirmedBalance: found })
    expect((await account(t)).orderFence).toBeUndefined()
    expect(await check(t)).toEqual(one('higher'))
  })

  it('is lower for money that went out without a row', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    await seed(t)
    // A tip that was never accepted here.
    await ingest(
      t,
      ev.tabSettled({ cumulative: TIP, paidAfter: TIP, gross: TIP })
    )
    expect(await check(t)).toEqual(one('lower'))
  })

  it('is lower for a withdrawal without a row', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await ingest(t, ev.withdrawn(BigInt(10) * XLM, { txHash: OUT_TX }))
    await forget(t, 'withdrawn')
    expect(await check(t)).toEqual(one('lower'))
  })

  it('is equal while a gift is partly spent, with own money beside it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await recordGrant(t, s.readerId, 'session')
    await ingest(t, ...grantEvents.session())
    expect(await check(t)).toEqual(one('equal'))

    await tip(t, s)
    await ingest(
      t,
      ev.tabSettled({ cumulative: TIP, paidAfter: TIP, gross: TIP })
    )
    expect(await account(t)).toMatchObject({
      confirmedBalance: (GIFT - TIP).toString(),
      gift: (GIFT - TIP).toString(),
    })
    expect((await voucherRow(t)).paidOnChain).toBe(TIP.toString())
    expect(await check(t)).toEqual(one('equal'))

    await ingest(
      t,
      ev.deposited(READER, OWN, GIFT - TIP + OWN, { txHash: OWN_TX })
    )
    expect(await check(t)).toEqual(one('equal'))
    await forget(t, 'added')
    expect(await check(t)).toEqual(one('higher'))
  })

  it.each([
    ['a balance that waits for a reconciliation', 'reconcile'],
    ['a contract without a token setting', 'token'],
    ['more rows than one read takes', 'rows'],
    ['more keys than one read takes', 'keys'],
  ])('compares nothing for %s', async (_, why) => {
    const t = convexTest(schema, modules)
    await seed(t)
    const { _id } = await account(t)
    if (why === 'reconcile') {
      await t.run((ctx) =>
        ctx.db.patch(_id, {
          reconcileRequired: { eventId: 'e', ledger: LEDGER, since: T0 },
        })
      )
    } else if (why === 'token') {
      vi.stubEnv('TOKEN_CONTRACT_ID', '')
    } else if (why === 'keys') {
      await t.run(async (ctx) => {
        const {
          _id: _,
          _creationTime,
          ...key
        } = (await ctx.db.query('tabSessionKeys').first())!
        for (let i = 1; i <= COMPARED_KEYS; i++) {
          await ctx.db.insert('tabSessionKeys', { ...key, keyId: i })
        }
      })
    } else {
      await t.run(async (ctx) => {
        const {
          _id: _,
          _creationTime,
          ...row
        } = (await ctx.db.query('moneyMoves').first())!
        for (let i = 0; i < COMPARED_MOVES; i++) {
          await ctx.db.insert('moneyMoves', { ...row, eventId: `more-${i}` })
        }
      })
    }
    expect(await check(t)).toEqual(one('notComparable'))
  })

  it('goes through every page of its own epoch, and names no one', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const { _id: _, _creationTime, ...row } = await account(t)
    await t.run(async (ctx) => {
      // Eleven more, each with a balance and no row.
      for (let i = 0; i < 11; i++) {
        await ctx.db.insert('tabAccounts', { ...row, readerAddress: `G${i}` })
      }
      await ctx.db.insert('tabAccounts', { ...row, chainEpoch: NEXT_EPOCH })
    })
    const first = await check(t)
    expect(first).toMatchObject({
      accounts: 10,
      ...NONE,
      equal: 1,
      higher: 9,
      isDone: false,
    })
    const { continueCursor, ...counts } = first
    expect(JSON.stringify(counts)).not.toMatch(/[A-Z]{3}|[0-9]{4}/)
    expect(await check(t, continueCursor)).toEqual({
      accounts: 2,
      ...NONE,
      higher: 2,
      ...DONE,
    })
  })
})

describe('the comparison with the rows a list has read', () => {
  const LIMIT = 21

  /** A balance with `count` rows, the one of its own deposit among them, and
   * `off` more or less than they explain. */
  async function holding(count: number, off: number) {
    const t = convexTest(schema, modules)
    await seed(t)
    const { _id, confirmedBalance } = await account(t)
    await t.run(async (ctx) => {
      const {
        _id: _,
        _creationTime,
        ...row
      } = (await ctx.db.query('moneyMoves').first())!
      for (let i = 1; i < count; i++)
        await ctx.db.insert('moneyMoves', {
          ...row,
          eventId: `more-${i}`,
          amount: '7',
        })
      await ctx.db.patch(_id, {
        confirmedBalance: `${BigInt(confirmedBalance) + BigInt((count - 1) * 7 + off)}`,
      })
    })
    return t
  }

  const answers = (t: T, only?: number) =>
    t.run(async (raw) => {
      const ctx = raw as unknown as QueryCtx
      const of = (await ctx.db.query('tabAccounts').first())!
      const rows = await ctx.db
        .query('moneyMoves')
        .withIndex('by_account', (q) => q.eq('tabAccountId', of._id))
        .order('desc')
        .take(only ?? LIMIT)
      return [
        await compareOwnMoney(ctx, of, { rows, limit: LIMIT }),
        await compareOwnMoney(ctx, of),
      ]
    })

  it.each([
    [20, 0, 'equal'],
    [20, 1, 'higher'],
    [20, -1, 'lower'],
    // A full read may be a part of them: 25 rows, 21 of them given.
    [25, 0, 'equal'],
    [25, 1, 'higher'],
    [25, -1, 'lower'],
  ])(
    'answers for %i rows and %i beside them as it does on its own: %s',
    async (count, off, answer) => {
      expect(await answers(await holding(count, off))).toEqual([answer, answer])
    }
  )

  it('takes fewer rows than the limit as all of them, and reads none again', async () => {
    const [given, read] = await answers(await holding(20, 0), 19)
    expect([given, read]).toEqual(['higher', 'equal'])
  })
})
