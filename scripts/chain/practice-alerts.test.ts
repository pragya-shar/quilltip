/**
 * Practice grant events on chain are matched with the server's grant
 * records (`convex/lib/chain/practiceMatch.ts`): a match marks the record as
 * seen; an event with no record, or with another reader, kind or amount, is
 * an alert that stops practice money until an operator acknowledges it; and
 * a sent grant whose event is never seen is an alert after `INDEX_WAIT_MS`.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import { INDEX_WAIT_MS } from '../../convex/practiceStore'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  READER,
  XLM,
  i128,
  ingest,
  modules,
  seed,
  tabEvent,
  u32,
  withTabEnv,
} from './tab-kit'

withTabEnv()

type T = ReturnType<typeof convexTest>
const FUNDER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM
const HASH = 'c1'.repeat(32)

const granted = (
  amount: bigint,
  o: { reader?: string; txHash?: string } = {}
): RawRpcEvent[] =>
  [
    tabEvent(
      'session_granted',
      [FUNDER, o.reader ?? READER],
      [
        ['key_id', u32(0)],
        ['amount', i128(amount)],
        ['spend_limit', i128(amount)],
        ['gift_after', i128(amount)],
      ]
    ),
  ].map((e) => ({ ...e, txHash: o.txHash ?? HASH }))

const giftGranted = (amount: bigint, txHash = HASH): RawRpcEvent[] =>
  [
    tabEvent(
      'gift_granted',
      [FUNDER, READER],
      [
        ['amount', i128(amount)],
        ['gift_after', i128(amount)],
      ]
    ),
  ].map((e) => ({ ...e, txHash }))

async function record(
  t: T,
  o: {
    status?: 'pending' | 'sent' | 'failed'
    amount?: bigint
    reader?: string
    kind?: 'session' | 'gift' | 'key'
    keyId?: number
    expectedEvent?: 'session_granted' | 'gift_granted'
  } = {}
) {
  return t.run(async (ctx) => {
    const userId = (await ctx.db.query('users').first())!._id
    return ctx.db.insert('practiceGrants', {
      userId,
      reader: o.reader ?? READER,
      kind: o.kind ?? 'session',
      ...(o.keyId !== undefined ? { keyId: o.keyId } : {}),
      ...(o.expectedEvent ? { expectedEvent: o.expectedEvent } : {}),
      amount: (o.amount ?? GIFT).toString(),
      day: new Date(Date.now()).toISOString().slice(0, 10),
      status: o.status ?? 'sent',
      txHash: HASH,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  })
}

const unexplained = (t: T) =>
  t.run((ctx) => ctx.db.query('practiceUnexplained').collect())
const alerts = (t: T) =>
  t.query(internal.practiceStore.alertState, { now: Date.now() })

function errorLines() {
  const lines: string[] = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
    lines.push(a.map(String).join(' '))
  })
  return lines
}

describe('practice grant events and their records', () => {
  it('an event with its record marks the record as seen: no alert', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const id = await record(t)
    await ingest(t, ...granted(GIFT))
    const row = await t.run((ctx) => ctx.db.get(id))
    expect(row?.indexedAt).toEqual(expect.any(Number))
    expect(await unexplained(t)).toEqual([])
    expect(await alerts(t)).toMatchObject({ unexplained: 0, unindexed: 0 })
  })

  it('a SessionGranted through the indexer gives its record the key id', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const id = await record(t, { status: 'pending' })
    expect((await t.run((ctx) => ctx.db.get(id)))?.keyId).toBeUndefined()
    await ingest(t, ...granted(GIFT))
    const row = await t.run((ctx) => ctx.db.get(id))
    expect(row?.keyId).toBe(0)
    expect(row?.indexedAt).toEqual(expect.any(Number))
  })

  it('an event seen before its record is finished still matches by hash', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const id = await record(t, { status: 'pending' })
    await ingest(t, ...granted(GIFT))
    expect((await t.run((ctx) => ctx.db.get(id)))?.indexedAt).toEqual(
      expect.any(Number)
    )
  })

  it.each([
    ['no record', {}, 'no_record'],
    ['another amount', { amount: GIFT + BigInt(1) }, 'amount'],
    ['another reader', { reader: Keypair.random().publicKey() }, 'reader'],
  ] as const)(
    'an event with %s is an alert, logged once with public values only',
    async (_name, rec, reason) => {
      const t = convexTest(schema, modules)
      await seed(t)
      if (reason !== 'no_record') await record(t, rec)
      const lines = errorLines()
      await ingest(t, ...granted(GIFT))
      const rows = await unexplained(t)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        txHash: HASH,
        funder: FUNDER,
        reader: READER,
        amount: GIFT.toString(),
        reason,
      })
      const alert = lines.filter((l) =>
        l.includes('CHAIN_PRACTICE_GRANT_UNEXPLAINED')
      )
      expect(alert).toHaveLength(1)
      expect(alert[0]).toContain(HASH)
      expect(await alerts(t)).toMatchObject({ unexplained: 1 })
    }
  )

  it('an alert is checked for a reader with no tab account too', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await ingest(t, ...granted(GIFT, { reader: Keypair.random().publicKey() }))
    expect(await unexplained(t)).toHaveLength(1)
  })

  it.each([
    [
      'a key grant with no money (a renewal or a new phone)',
      {
        kind: 'key' as const,
        amount: BigInt(0),
        expectedEvent: 'session_granted' as const,
      },
      'session',
    ],
    [
      'a daily gift that comes with a new key',
      { kind: 'gift' as const, expectedEvent: 'session_granted' as const },
      'session',
    ],
    [
      'a daily gift that raises a live key',
      {
        kind: 'gift' as const,
        keyId: 0,
        expectedEvent: 'gift_granted' as const,
      },
      'gift',
    ],
    [
      'a raise recorded before records named their event',
      { kind: 'gift' as const, keyId: 0 },
      'gift',
    ],
  ])(
    '%s matches the event it publishes: no alert',
    async (_name, rec, event) => {
      const t = convexTest(schema, modules)
      await seed(t)
      const id = await record(t, rec)
      const amount = 'amount' in rec ? rec.amount : GIFT
      await ingest(
        t,
        ...(event === 'gift' ? giftGranted(amount) : granted(amount))
      )
      expect((await t.run((ctx) => ctx.db.get(id)))?.indexedAt).toEqual(
        expect.any(Number)
      )
      expect(await unexplained(t)).toEqual([])
    }
  )

  it('a raise record answered by a new-key event is an alert (kind)', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await record(t, { kind: 'gift', keyId: 0, expectedEvent: 'gift_granted' })
    errorLines()
    await ingest(t, ...granted(GIFT))
    expect((await unexplained(t))[0]).toMatchObject({ reason: 'kind' })
  })

  it('a grant that lands after its record failed counts again and is an alert', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const id = await record(t, { status: 'failed' })
    await t.run((ctx) =>
      ctx.db.insert('practiceTotals', { scope: 'all', givenStroops: '0' })
    )
    errorLines()
    await ingest(t, ...granted(GIFT))
    const row = await t.run((ctx) => ctx.db.get(id))
    expect(row).toMatchObject({ status: 'sent' })
    expect((await unexplained(t))[0]).toMatchObject({ reason: 'failed_landed' })
    const totals = await t.run((ctx) =>
      ctx.db.query('practiceTotals').collect()
    )
    expect(totals[0]?.givenStroops).toBe(GIFT.toString())
  })

  it('a sent record whose event is never seen is an alert after the wait', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await record(t)
    expect(await alerts(t)).toMatchObject({ unindexed: 0 })
    vi.advanceTimersByTime(INDEX_WAIT_MS + 1000)
    expect(await alerts(t)).toMatchObject({
      unindexed: 1,
      unindexedHashes: [HASH],
    })
  })

  it('an operator closes both alerts with a note, and only with one', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await ingest(t, ...granted(GIFT, { txHash: 'd2'.repeat(32) }))
    await record(t)
    vi.advanceTimersByTime(INDEX_WAIT_MS + 1000)
    const [row] = await unexplained(t)
    await expect(
      t.mutation(internal.practiceStore.acknowledgeAlerts, {
        eventIds: [row!.eventId],
        note: ' ',
      })
    ).rejects.toThrow()
    expect(
      await t.mutation(internal.practiceStore.acknowledgeAlerts, {
        eventIds: [row!.eventId],
        txHashes: [HASH],
        note: 'checked by hand',
      })
    ).toEqual({ events: 1, grants: 1 })
    expect(await alerts(t)).toMatchObject({ unexplained: 0, unindexed: 0 })
    // Closed for good, not only for another wait.
    vi.advanceTimersByTime(2 * INDEX_WAIT_MS)
    expect(await alerts(t)).toMatchObject({ unexplained: 0, unindexed: 0 })
  })
})
