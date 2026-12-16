/// <reference types="vite/client" />
/**
 * The live index (`pollEvents`) against an RPC that pages by event count, as
 * Stellar RPC does: a full page that ends inside a grant transaction is
 * ingested only up to its last whole transaction, so a grant's `Deposited`
 * is never applied without its gift event.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { potsOf } from '../../convex/lib/chain/tabLedger'
import { fakeRpcFetch } from './fixtures'
import { SNAPSHOT_CORE, rpcEventId } from './coreEvents'
import {
  LEDGER,
  READER,
  VALID_UNTIL,
  XLM,
  errorCode,
  ev,
  i128,
  ingest,
  modules,
  seed,
  tabEvent,
  tip,
  u32,
  withTabEnv,
} from './tab-kit'

withTabEnv()
beforeEach(() => {
  vi.stubEnv('CORE_CONTRACT_ID', SNAPSHOT_CORE)
  vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER))
})

type T = ReturnType<typeof convexTest>
const FUNDER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM

function fakeChain(events: RawRpcEvent[], o: { inclusive?: boolean } = {}) {
  const latest = LEDGER + 50
  const fetch = fakeRpcFetch((method, params) => {
    if (method === 'getHealth') {
      return {
        status: 'healthy',
        latestLedger: latest,
        latestLedgerCloseTime: '1795000000',
        oldestLedger: LEDGER - 1000,
        oldestLedgerCloseTime: '1790000000',
        ledgerRetentionWindow: 120960,
      }
    }
    if (method === 'simulateTransaction') {
      return {
        latestLedger: latest,
        results: [{ xdr: nativeToScVal(250, { type: 'u32' }).toXdr('base64') }],
      }
    }
    if (method === 'getEvents') {
      const p = params as { pagination?: { cursor?: string; limit?: number } }
      const limit = p.pagination?.limit ?? 100
      const after = p.pagination?.cursor
      const sorted = [...events].sort((a, b) => (a.id < b.id ? -1 : 1))
      const page = sorted
        .filter((e) =>
          after ? (o.inclusive ? e.id >= after : e.id > after) : true
        )
        .slice(0, limit)
      const cursor =
        page.length === limit
          ? page[page.length - 1]!.id
          : rpcEventId(latest, 0xfffff, 0xfff, 4294967295)
      return {
        events: page,
        cursor,
        latestLedger: latest,
        latestLedgerCloseTime: '1795000000',
        oldestLedger: LEDGER - 1000,
        oldestLedgerCloseTime: '1790000000',
      }
    }
    throw new Error(`unexpected RPC ${method}`)
  })
  vi.stubGlobal('fetch', fetch)
}

const at = (
  e: RawRpcEvent,
  ledger: number,
  index: number,
  txHash: string
): RawRpcEvent => ({
  ...e,
  ledger,
  id: rpcEventId(ledger, 1, 0, index),
  txHash,
})

async function pots(t: T) {
  return t.run(async (ctx) => {
    const a = (await ctx.db.query('tabAccounts').first())!
    const p = await potsOf(ctx, a)
    return { gift: a.gift ?? '0', potGift: p.gift, potOwn: p.own }
  })
}

describe('a full page that ends inside a grant transaction', () => {
  it('ingests the page up to its last whole transaction, and the grant whole on the next page', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    // The first grant and $3 of own money, indexed before.
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT),
      ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT),
      tabEvent(
        'session_granted',
        [FUNDER, READER],
        [
          ['key_id', u32(0)],
          ['amount', i128(GIFT)],
          ['spend_limit', i128(GIFT)],
          ['gift_after', i128(GIFT)],
        ]
      )
    )
    await ingest(t, ev.keyRegistered(READER, 2))
    await ingest(t, ev.deposited(READER, BigInt(3) * XLM, BigInt(8) * XLM))
    // One unrelated event, then a daily raise of key 0 in one transaction.
    const other = at(
      ev.keyRegistered(READER, 3),
      LEDGER + 1,
      0,
      'ab'.repeat(32)
    )
    const hash = 'cd'.repeat(32)
    const raise = [
      at(ev.deposited(READER, GIFT, BigInt(13) * XLM), LEDGER + 2, 0, hash),
      at(
        tabEvent(
          'grant_key_raised',
          [READER],
          [
            ['key_id', u32(0)],
            ['spend_limit', i128(GIFT * BigInt(2))],
          ]
        ),
        LEDGER + 2,
        1,
        hash
      ),
      at(
        tabEvent(
          'gift_granted',
          [FUNDER, READER],
          [
            ['amount', i128(GIFT)],
            ['gift_after', i128(GIFT * BigInt(2))],
          ]
        ),
        LEDGER + 2,
        2,
        hash
      ),
    ]
    fakeChain([other, ...raise])
    // A page of three ends inside the raise: only the event before it.
    const r1 = await t.action(internal.chain.indexer.pollEvents, {
      pageLimit: 3,
      maxPages: 1,
    })
    expect(r1).toMatchObject({ stored: 1 })
    const stored = await t.run((ctx) => ctx.db.query('chainEvents').collect())
    expect(stored.filter((e) => e.txHash === hash)).toHaveLength(0)
    // Own money is still $3: one $2 own-key tip, not two.
    await tip(t, s, { cents: 200, keyId: 2 })
    expect(await errorCode(tip(t, s, { cents: 200, keyId: 2 }))).toBe(
      'TAB_OVER_BALANCE'
    )
    // The next page holds the raise whole.
    const r2 = await t.action(internal.chain.indexer.pollEvents, {
      pageLimit: 3,
      maxPages: 1,
    })
    expect(r2).toMatchObject({ stored: 3 })
    // The sort by id keeps a transaction's events in the RPC's order.
    const raiseRows = (
      await t.run((ctx) => ctx.db.query('chainEvents').collect())
    ).filter((e) => e.txHash === hash)
    expect(
      [...raiseRows]
        .sort((a, b) => (a.eventId < b.eventId ? -1 : 1))
        .map((e) => e.type)
    ).toEqual(['deposited', 'grant_key_raised', 'gift_granted'])
    const after = await pots(t)
    expect(after.gift).toBe((GIFT * BigInt(2)).toString())
    expect(after.potOwn).toBe(XLM)
    expect(after.potGift).toBe(GIFT * BigInt(2))
  })

  it('a full page ending in events with no transaction hash holds nothing back', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const events = [
      at(ev.keyRegistered(READER, 1), LEDGER + 1, 0, 'ab'.repeat(32)),
      at(ev.keyRegistered(READER, 2), LEDGER + 2, 0, ''),
      at(ev.keyRegistered(READER, 3), LEDGER + 3, 0, ''),
    ]
    fakeChain(events)
    const r = await t.action(internal.chain.indexer.pollEvents, {
      pageLimit: 3,
      maxPages: 1,
    })
    expect(r).toMatchObject({ stored: 3 })
    const cursor = await t.run((ctx) => ctx.db.query('chainCursor').first())
    expect(cursor!.cursor).toBe(events[2]!.id)
  })

  it('an RPC that resumes at the cursor rather than after it neither stalls nor applies an event twice', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    // Transactions of 1, 3, 2 and 3 events. A page of four that starts at
    // the cursor event holds the cursor event and one whole transaction of
    // three, so a reader that keeps the cursor event cuts back to it.
    const sizes = [1, 3, 2, 3]
    const events = sizes
      .flatMap((size, tx) =>
        Array.from({ length: size }, (_, i) => ({ tx, i }))
      )
      .map(({ tx, i }, n) =>
        at(
          ev.keyRegistered(READER, n + 1),
          LEDGER + 1 + tx,
          i,
          String(tx).repeat(64)
        )
      )
    fakeChain(events, { inclusive: true })
    for (let run = 0; run < 6; run++) {
      await t.action(internal.chain.indexer.pollEvents, {
        pageLimit: 4,
        maxPages: 1,
      })
    }
    const stored = await t.run((ctx) => ctx.db.query('chainEvents').collect())
    // Every event of the page set, once each.
    const ids = new Set(events.map((e) => e.id))
    expect(
      stored
        .map((e) => e.eventId)
        .filter((id) => ids.has(id))
        .sort()
    ).toEqual([...ids].sort())
    const keys = await t.run((ctx) => ctx.db.query('tabSessionKeys').collect())
    expect(keys.filter((k) => k.keyId >= 1)).toHaveLength(events.length)
    const cursor = await t.run((ctx) => ctx.db.query('chainCursor').first())
    expect((cursor!.cursor ?? '') >= events[events.length - 1]!.id).toBe(true)
  })
})
