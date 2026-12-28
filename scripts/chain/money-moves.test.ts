/// <reference types="vite/client" />
/**
 * Money in and out besides tips, as Balance lists it (`earnings.mine`,
 * `moves`): practice money given, earnings withdrawn, and a person's own
 * money added to and taken out of their balance, each once, exact, with its
 * day and its transaction, and only from an event the indexer applied. A
 * send with no event, another person's money and another chain epoch are not
 * in it, and the withdrawals add up to the collected figure. Where money
 * came into a balance without a record, it says that some is not listed.
 */
import { Buffer } from 'buffer'
import { convexTest } from 'convex-test'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { describe, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import {
  COMPARED_ON_PAGE,
  MONEY_MOVES_LIMIT,
} from '../../convex/lib/moneyViews'
import schema from '../../convex/schema'
import {
  account,
  as,
  ev,
  i128,
  ingest,
  LEDGER,
  modules,
  READER,
  seed,
  T0,
  tabEvent,
  tip,
  u32,
  VALID_UNTIL,
  withTabEnv,
  WRITER,
  XLM,
  type T,
} from './tab-kit'

withTabEnv()

const FUNDER = Keypair.random().publicKey()
const ZERO = BigInt(0)
const tx = (n: number) => n.toString(16).padStart(64, '0')

/** Practice money: its row, and the events of its transaction if it landed. */
async function practice(
  t: T,
  s: Awaited<ReturnType<typeof seed>>,
  n: number,
  o: {
    landed?: boolean
    status?: 'pending' | 'sent'
    first?: boolean
    amount?: bigint
  } = {}
) {
  const amount = o.amount ?? BigInt(33) * XLM + BigInt(n)
  await t.run((ctx) =>
    ctx.db.insert('practiceGrants', {
      userId: s.readerId,
      reader: READER,
      kind: o.first ? 'session' : 'gift',
      amount: amount.toString(),
      cents: 400 + n,
      expectedEvent: o.first ? 'session_granted' : 'gift_granted',
      day: '2026-12-02',
      status: o.status ?? 'sent',
      txHash: tx(n),
      createdAt: Date.now() + n,
      updatedAt: Date.now() + n,
    })
  )
  if (o.landed === false) return amount
  const at = { ledger: LEDGER + n, txHash: tx(n) }
  await ingest(
    t,
    ev.deposited(READER, amount, amount, at),
    ...(o.first ? [ev.keyRegistered(READER, 0, VALID_UNTIL, amount, at)] : []),
    tabEvent(
      o.first ? 'session_granted' : 'gift_granted',
      [FUNDER, READER],
      [
        ...(o.first ? [['key_id', u32(0)] as [string, never]] : []),
        ['amount', i128(amount)],
        ...(o.first ? [['spend_limit', i128(amount)] as [string, never]] : []),
        ['gift_after', i128(amount)],
      ],
      at
    )
  )
  return amount
}

const movesOf = async (t: T, userId: Parameters<typeof as>[1]) =>
  (await as(t, userId).query(api.earnings.mine, {}))!.moves

describe('money in and out besides tips', () => {
  it('lists practice money once it landed, with its dollars, exact amount, day and transaction', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    expect(await movesOf(t, s.readerId)).toEqual({
      newest: [],
      more: false,
      unlisted: false,
      earningsTo: null,
    })
    const first = await practice(t, s, 1, { first: true })
    const again = await practice(t, s, 2)
    const { newest, more } = await movesOf(t, s.readerId)
    expect(more).toBe(false)
    expect(newest).toEqual([
      expect.objectContaining({
        kind: 'practice',
        baseUnits: again.toString(),
        token: 'XLM',
        cents: 402,
        txHash: tx(2),
      }),
      expect.objectContaining({
        kind: 'practice',
        baseUnits: first.toString(),
        cents: 401,
        txHash: tx(1),
      }),
    ])
    const closed = await t.run((ctx) => ctx.db.query('chainEvents').collect())
    for (const move of newest)
      expect(move.at).toBe(
        closed.find((event) => event.txHash === move.txHash)!.ledgerCloseTime *
          1_000
      )
    // The writer was given nothing.
    expect((await movesOf(t, s.authorId)).newest).toEqual([])
  })

  it('leaves out a send the ledger does not show, and shows one whose answer was lost', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await practice(t, s, 1, { landed: false })
    expect((await movesOf(t, s.readerId)).newest).toEqual([])
    await practice(t, s, 2, { status: 'pending' })
    expect((await movesOf(t, s.readerId)).newest.map((m) => m.txHash)).toEqual([
      tx(2),
    ])
  })

  it('lists each earnings withdrawal once, also when its event comes again, and they add up to the collected figure', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const amounts = [BigInt(252_992_664), BigInt(1), BigInt(17_000_003)]
    const events = amounts.map((amount, n) =>
      ev.claimed(WRITER, amount, { ledger: LEDGER + n, txHash: tx(n + 1) })
    )
    await ingest(t, ...events)
    await ingest(t, events[1]!)
    const { newest } = await movesOf(t, s.authorId)
    expect(newest.map((m) => [m.kind, m.baseUnits, m.token, m.cents])).toEqual(
      [...amounts]
        .reverse()
        .map((amount) => ['earnings', `${amount}`, 'XLM', null])
    )
    const mine = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(
      newest.reduce((sum, move) => sum + BigInt(move.baseUnits), ZERO)
    ).toBe(BigInt(mine!.baseUnits.collected))
    // Another person reads none of them: only the money they added.
    expect((await movesOf(t, s.readerId)).newest.map((m) => m.kind)).toEqual([
      'added',
    ])
    expect(await t.query(api.earnings.mine, {})).toBeNull()
  })

  it('has no day for a withdrawal whose event is not kept, and invents none', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await ingest(t, ev.claimed(WRITER, XLM, { txHash: tx(1) }))
    await t.run(async (ctx) => {
      for (const event of await ctx.db.query('chainEvents').collect())
        await ctx.db.delete(event._id)
    })
    expect((await movesOf(t, s.authorId)).newest).toEqual([
      expect.objectContaining({ at: null, txHash: tx(1) }),
    ])
  })

  it('takes the day from the withdrawal’s own event, not from one with the same id in another chain epoch', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await ingest(t, ev.claimed(WRITER, XLM, { txHash: tx(1) }))
    const own = await t.run(async (ctx) => {
      const [event] = await ctx.db.query('chainEvents').collect()
      const { _id, _creationTime, ...rest } = event!
      await ctx.db.delete(_id)
      await ctx.db.insert('chainEvents', {
        ...rest,
        chainEpoch: 'testnet-before',
        ledgerCloseTime: rest.ledgerCloseTime - 86_400,
      })
      await ctx.db.insert('chainEvents', rest)
      return rest.ledgerCloseTime
    })
    expect((await movesOf(t, s.authorId)).newest.map((m) => m.at)).toEqual([
      own * 1_000,
    ])
  })

  it('leaves out what an earlier chain epoch holds', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await practice(t, s, 1, { first: true })
    await ingest(t, ev.claimed(WRITER, XLM, { txHash: tx(9) }))
    vi.stubEnv('CHAIN_EPOCH', 'testnet-after')
    expect((await movesOf(t, s.readerId)).newest).toEqual([])
    expect((await movesOf(t, s.authorId)).newest).toEqual([])
  })

  it('lists the newest only, and says that older ones are left out', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const claim = (n: number) =>
      ev.claimed(WRITER, BigInt(n), { ledger: LEDGER + n, txHash: tx(n) })
    for (let n = 1; n <= MONEY_MOVES_LIMIT; n++) await ingest(t, claim(n))
    expect((await movesOf(t, s.authorId)).more).toBe(false)
    await ingest(t, claim(MONEY_MOVES_LIMIT + 1))
    const { newest, more } = await movesOf(t, s.authorId)
    expect(more).toBe(true)
    expect(newest).toHaveLength(MONEY_MOVES_LIMIT)
    expect(newest[0]!.baseUnits).toBe(`${MONEY_MOVES_LIMIT + 1}`)
    expect(newest.at(-1)!.baseUnits).toBe('2')
  })

  it('says so too when sends that never landed fill what is read', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await practice(t, s, 1, { first: true })
    for (let n = 2; n <= MONEY_MOVES_LIMIT + 1; n++)
      await practice(t, s, n, { landed: false })
    const last = MONEY_MOVES_LIMIT + 2
    await practice(t, s, last)
    const { newest, more } = await movesOf(t, s.readerId)
    expect(newest.map((move) => move.txHash)).toEqual([tx(last)])
    expect(more).toBe(true)
  })

  /** Money the reader adds themselves, or takes out, in ledger `LEDGER + n`,
   * which closed 5 seconds after the one before it. `after` is the balance
   * a deposit leaves. */
  const own = (
    kind: 'added' | 'withdrawn',
    n: number,
    amount: bigint,
    after = amount
  ) => {
    const at = { ledger: LEDGER + n, txHash: tx(n) }
    return {
      ...(kind === 'added'
        ? ev.deposited(READER, amount, after, at)
        : ev.withdrawn(amount, at)),
      ledgerClosedAt: new Date(T0 + n * 5_000).toISOString(),
    }
  }

  it('lists their own money in and out once each, exact, beside practice money', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    const gift = await practice(t, s, 1, { first: true })
    const amount = BigInt(1_000_000_007)
    const events = [own('added', 2, amount), own('withdrawn', 3, amount)]
    await ingest(t, ...events)
    // The same events again, as after a restart of the index.
    await ingest(t, ...events)
    const { newest, more } = await movesOf(t, s.readerId)
    expect(more).toBe(false)
    // The gift's own deposit is the practice row, never one more.
    expect(newest.map((m) => [m.kind, m.baseUnits, m.token, m.cents])).toEqual([
      ['withdrawn', `${amount}`, 'XLM', null],
      ['added', `${amount}`, 'XLM', null],
      ['practice', `${gift}`, 'XLM', 401],
    ])
    expect(newest.map((m) => m.txHash)).toEqual([tx(3), tx(2), tx(1)])
    const closed = await t.run((ctx) => ctx.db.query('chainEvents').collect())
    for (const move of newest)
      expect(move.at).toBe(
        closed.find((event) => event.txHash === move.txHash)!.ledgerCloseTime *
          1_000
      )
    // No row names an account or a wallet, and nobody else reads one.
    for (const move of newest)
      expect(Object.keys(move).sort()).toEqual(
        ['at', 'baseUnits', 'cents', 'id', 'kind', 'token', 'txHash'].sort()
      )
    expect((await movesOf(t, s.authorId)).newest).toEqual([])
  })

  it('shows a balance they opened with an earlier wallet, and none of an earlier chain epoch', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await ingest(t, own('added', 1, XLM))
    await t.run((ctx) =>
      ctx.db.patch(s.readerId, { stellarAddress: undefined })
    )
    expect((await movesOf(t, s.readerId)).newest.map((m) => m.kind)).toEqual([
      'added',
    ])
    vi.stubEnv('CHAIN_EPOCH', 'testnet-after')
    expect((await movesOf(t, s.readerId)).newest).toEqual([])
  })

  it('lists the newest of their own moves only, and says that older ones are left out', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    let balance = ZERO
    const add = (n: number, amount: bigint) =>
      ingest(t, own('added', n, amount, (balance += amount)))
    for (let n = 1; n <= MONEY_MOVES_LIMIT; n++) await add(n, BigInt(n))
    expect((await movesOf(t, s.readerId)).more).toBe(false)
    await add(MONEY_MOVES_LIMIT + 1, XLM)
    const { newest, more } = await movesOf(t, s.readerId)
    expect(more).toBe(true)
    expect(newest).toHaveLength(MONEY_MOVES_LIMIT)
    expect(newest[0]!.baseUnits).toBe(`${XLM}`)
    expect(newest.at(-1)!.baseUnits).toBe('2')
    // All of them explain the balance, also those the list did not read.
    await add(MONEY_MOVES_LIMIT + 2, XLM)
    expect((await movesOf(t, s.readerId)).unlisted).toBe(false)
  })

  /** `by` more in the person's balance number `n` than its rows explain. */
  const raise = (t: T, by: bigint, n = 0) =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query('tabAccounts').collect())[n]!
      await ctx.db.patch(row._id, {
        confirmedBalance: `${BigInt(row.confirmedBalance) + by}`,
      })
    })

  it('says that some is not listed only for a balance with money no record explains', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    const said = async () => (await movesOf(t, s.readerId)).unlisted
    await practice(t, s, 1, { first: true })
    expect(await said()).toBe(false)
    await ingest(t, own('added', 2, XLM), own('withdrawn', 3, XLM))
    expect(await said()).toBe(false)
    // One unit more than the rows explain, then one less.
    await raise(t, BigInt(1))
    expect(await said()).toBe(true)
    expect((await movesOf(t, s.authorId)).unlisted).toBe(false)
    await raise(t, BigInt(-2))
    expect(await said()).toBe(false)
  })

  it('says nothing of the kind where only practice money came in, however much of it is spent', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    const gift = await practice(t, s, 1, {
      first: true,
      amount: BigInt(2) * XLM,
    })
    // Untouched, half spent and all spent, by tips of $1 at 1 XLM.
    for (const tips of [0, 1, 2]) {
      const spent = BigInt(tips) * XLM
      if (tips > 0) {
        await tip(t, s, { cents: 100 })
        // Accepted and not paid out yet: the balance still holds it.
        expect((await movesOf(t, s.readerId)).unlisted).toBe(false)
        await ingest(
          t,
          ev.tabSettled(
            { cumulative: spent, paidAfter: spent, gross: XLM },
            { ledger: LEDGER + 1 + tips, txHash: tx(1 + tips) }
          )
        )
      }
      const left = (gift - spent).toString()
      expect(await account(t)).toMatchObject({
        confirmedBalance: left,
        gift: left,
      })
      const { newest, more, unlisted } = await movesOf(t, s.readerId)
      expect(newest.map((m) => [m.kind, m.baseUnits])).toEqual([
        ['practice', `${gift}`],
      ])
      expect({ more, unlisted }).toEqual({ more: false, unlisted: false })
    }
    // One unit that neither the gift nor a row explains is said, here too.
    await raise(t, BigInt(1))
    expect((await movesOf(t, s.readerId)).unlisted).toBe(true)
  })

  it('says neither while the balance cannot be compared', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await ingest(t, own('added', 1, XLM))
    await raise(t, XLM)
    await t.run(async (ctx) =>
      ctx.db.patch((await ctx.db.query('tabAccounts').first())!._id, {
        settledUnindexed: '1',
      })
    )
    const { newest, unlisted } = await movesOf(t, s.readerId)
    expect(unlisted).toBeNull()
    expect(newest).toHaveLength(1)
  })

  it('compares a balance with 100 moves, and not one with 101', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await ingest(t, own('added', 1, XLM))
    expect(COMPARED_ON_PAGE).toBe(100)
    // `count` rows of one unit more, all in the balance.
    const add = (count: number) =>
      t.run(async (ctx) => {
        const {
          _id: _,
          _creationTime,
          ...row
        } = (await ctx.db.query('moneyMoves').first())!
        for (let i = 0; i < count; i++)
          await ctx.db.insert('moneyMoves', {
            ...row,
            eventId: `${row.eventId}-${i}`,
            amount: '1',
          })
      })
    await add(99)
    await raise(t, BigInt(99))
    expect((await movesOf(t, s.readerId)).unlisted).toBe(false)
    await raise(t, BigInt(1))
    const compared = await movesOf(t, s.readerId)
    expect(compared).toMatchObject({ more: true, unlisted: true })
    expect(compared.newest).toHaveLength(MONEY_MOVES_LIMIT)
    // One more: the page says that older ones are left out, and no more.
    await add(1)
    const beyond = await movesOf(t, s.readerId)
    expect(beyond).toMatchObject({ more: true, unlisted: null })
    expect(beyond.newest).toHaveLength(MONEY_MOVES_LIMIT)
  })

  it('compares each balance of a person with its own rows', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await ingest(t, own('added', 1, XLM))
    // A second balance, opened with another wallet, and what it was filled with.
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...first } = (await ctx.db
        .query('tabAccounts')
        .first())!
      const {
        _id: _,
        _creationTime: __,
        ...row
      } = (await ctx.db.query('moneyMoves').first())!
      const tabAccountId = await ctx.db.insert('tabAccounts', {
        ...first,
        readerAddress: Keypair.random().publicKey(),
        confirmedBalance: '9',
      })
      await ctx.db.insert('moneyMoves', {
        ...row,
        tabAccountId,
        eventId: 'other',
        amount: '9',
      })
    })
    const said = async () => (await movesOf(t, s.readerId)).unlisted
    expect((await movesOf(t, s.readerId)).newest).toHaveLength(2)
    expect(await said()).toBe(false)
    await raise(t, BigInt(1), 1)
    expect(await said()).toBe(true)
  })
})

describe('where earnings went, by each payment’s own record', () => {
  const PASSKEY = StrKey.encodeContract(Buffer.alloc(32, 7))
  type S = Awaited<ReturnType<typeof seed>>

  /** Payment number `n` of the writer’s earnings, to `recipient`. */
  const paid = (t: T, n: number, recipient: string) =>
    ingest(
      t,
      ev.claimed(recipient, BigInt(n), { ledger: LEDGER + n, txHash: tx(n) })
    )
  /** The writer has a passkey account from now on, not the wallet. */
  const joinPasskey = (t: T, s: S) =>
    t.run((ctx) => ctx.db.patch(s.authorId, { stellarAddress: PASSKEY }))
  /** Tips that were paid straight to the writer’s address, and no other. */
  const paidStraight = (t: T, s: S) =>
    t.run((ctx) =>
      ctx.db.insert('authorEarnings', {
        userId: s.authorId,
        totalEarnedUsd: 2,
        totalEarnedCents: 200,
        availableBalanceUsd: 0,
        availableBalanceCents: 0,
        pendingBalanceUsd: 0,
        pendingBalanceCents: 0,
        withdrawnUsd: 0,
        withdrawnCents: 0,
        tipCount: 1,
        v2EarnedCents: 200,
        createdAt: T0,
        updatedAt: T0,
      })
    )
  const went = async (t: T, s: S) => {
    const { newest, earningsTo } = await movesOf(t, s.authorId)
    return { rows: newest.map((move) => move.to), earningsTo }
  }

  it('says a wallet for a writer with a wallet, and a passkey account for a writer with one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    expect(await went(t, s)).toEqual({ rows: [], earningsTo: null })
    await paid(t, 1, WRITER)
    expect(await went(t, s)).toEqual({
      rows: ['wallet'],
      earningsTo: 'wallet',
    })
    const other = convexTest(schema, modules)
    const o = await seed(other)
    await joinPasskey(other, o)
    await paid(other, 1, PASSKEY)
    expect(await went(other, o)).toEqual({
      rows: ['passkey'],
      earningsTo: 'passkey',
    })
  })

  it('says each its own for a writer who had a wallet and has a passkey account now, and one kind for neither sum', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await paid(t, 1, WRITER)
    await paid(t, 2, WRITER)
    await joinPasskey(t, s)
    // Nothing was paid to the passkey account yet.
    expect(await went(t, s)).toEqual({
      rows: ['wallet', 'wallet'],
      earningsTo: 'wallet',
    })
    await paid(t, 3, PASSKEY)
    const moves = await movesOf(t, s.authorId)
    expect(moves.newest.map((move) => [move.baseUnits, move.to])).toEqual([
      ['3', 'passkey'],
      ['2', 'wallet'],
      ['1', 'wallet'],
    ])
    expect(moves.earningsTo).toBeNull()
    // The kind only, never an address.
    expect(JSON.stringify(moves)).not.toMatch(/[GC][A-Z2-7]{55}/)
  })

  it('knows of an older payment to a wallet that the list leaves out', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await paid(t, 1, WRITER)
    await joinPasskey(t, s)
    // The read is one longer than the list: here it does not reach the first.
    const last = MONEY_MOVES_LIMIT + 2
    for (let n = 2; n <= last; n++) await paid(t, n, PASSKEY)
    const listed = Array(MONEY_MOVES_LIMIT).fill('passkey')
    expect(await went(t, s)).toEqual({ rows: listed, earningsTo: null })
    // Without that first one, all of them went to the passkey account.
    await t.run(async (ctx) =>
      ctx.db.delete((await ctx.db.query('tabClaims').first())!._id)
    )
    expect(await went(t, s)).toEqual({ rows: listed, earningsTo: 'passkey' })
  })

  it('takes tips paid straight to the writer for a wallet’s only while the writer has no passkey account', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await paidStraight(t, s)
    expect(await went(t, s)).toEqual({ rows: [], earningsTo: 'wallet' })
    await paid(t, 1, WRITER)
    expect(await went(t, s)).toEqual({
      rows: ['wallet'],
      earningsTo: 'wallet',
    })
    // No record says which address they went to.
    await joinPasskey(t, s)
    expect((await went(t, s)).earningsTo).toBeNull()
  })

  it('names no kind for an address that is neither', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await paid(t, 1, WRITER)
    await paid(t, 2, WRITER)
    await t.run(async (ctx) =>
      ctx.db.patch((await ctx.db.query('tabClaims').first())!._id, {
        recipient: 'unknown',
      })
    )
    const { newest, earningsTo } = await movesOf(t, s.authorId)
    expect(newest.map((move) => 'to' in move)).toEqual([true, false])
    expect(earningsTo).toBeNull()
  })
})
