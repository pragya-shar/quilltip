/// <reference types="vite/client" />
/**
 * One scripted chain indexed by the run alone, and with the first grant's
 * own events stored early (`ownTransactionEvents`, then
 * `indexer.ingestOwnTransaction`) at several points and from several
 * answers, honest or not. Every table must end the same. The run is the
 * real `pollEvents` against a fake RPC whose latest ledger grows as the
 * script closes ledgers.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { rolesOf, trimEvent } from '../../convex/chain/indexer'
import { readChainEnv } from '../../convex/lib/chain/env'
import { ownTransactionEvents } from '../../convex/lib/chain/ownEvents'
import { fakeRpcFetch } from './fixtures'
import { SNAPSHOT_CORE, rpcEventId } from './coreEvents'
import {
  LEDGER,
  PASSPHRASE,
  READER,
  SESSION_PUBLIC,
  VALID_UNTIL,
  XLM,
  ev,
  i128,
  modules,
  seed,
  tabEvent,
  tip,
  u32,
  useVectorClientRefs as pinClientRefs,
  withTabEnv,
  type Seeded,
} from './tab-kit'

/** Leaves out what a tip writes for the reader's number. */
const number = vi.hoisted(() => ({ off: false }))
vi.mock('../../convex/lib/chain/tipRevision', async (original) => {
  const real =
    await original<typeof import('../../convex/lib/chain/tipRevision')>()
  return {
    ...real,
    keepPress: async (...of: Parameters<typeof real.keepPress>) => {
      if (!number.off) await real.keepPress(...of)
    },
    changeRevision: async (...of: Parameters<typeof real.changeRevision>) =>
      number.off
        ? { step: { from: '', to: '' }, at: 0, otherAt: null }
        : real.changeRevision(...of),
  }
})

withTabEnv()
beforeEach(() => {
  number.off = false
  vi.stubEnv('CORE_CONTRACT_ID', SNAPSHOT_CORE)
  vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER))
})

type T = ReturnType<typeof convexTest>
const FUNDER = Keypair.random().publicKey()
const OTHER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM
const TX = 'c1'.repeat(32)
const L1 = LEDGER + 1
const L2 = LEDGER + 2
const L3 = LEDGER + 3
const L5 = LEDGER + 5

const at = (
  e: RawRpcEvent,
  ledger: number,
  tx: number,
  index: number,
  txHash: string
): RawRpcEvent => ({
  ...e,
  ledger,
  id: rpcEventId(ledger, tx, 0, index),
  txHash,
})

const sessionGranted = () =>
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

/** A token contract, not one of ours: the grant's transfer comes first. */
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const transfer = (): RawRpcEvent => ({
  ...ev.deposited(READER, GIFT, GIFT),
  contractId: TOKEN,
})

/** The grant's three events of ours, as the chain has them. */
const grantEvents = (): RawRpcEvent[] => [
  at(ev.deposited(READER, GIFT, GIFT), L2, 2, 1, TX),
  at(ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT), L2, 2, 2, TX),
  at(sessionGranted(), L2, 2, 3, TX),
]

const contractEvent = (e: RawRpcEvent) =>
  new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(e.contractId)),
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({
        topics: e.topic.map((t) => xdr.ScVal.fromXdr(t, 'base64')),
        data: xdr.ScVal.fromXdr(e.value, 'base64'),
      })
    ),
  })

/** The grant as its own confirmed answer has it: one operation's events. */
const confirmed = () => ({
  hash: TX,
  ledger: L2,
  applicationOrder: 2,
  operationEvents: [[transfer(), ...grantEvents()].map(contractEvent)],
})

type Chain = { latest: number; events: RawRpcEvent[] }

function fakeChain(chain: Chain) {
  const fetch = fakeRpcFetch((method, params) => {
    const latest = chain.latest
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
      const p = params as {
        startLedger?: number
        pagination?: { cursor?: string; limit?: number }
      }
      const limit = p.pagination?.limit ?? 100
      const after = p.pagination?.cursor
      const sorted = [...chain.events]
        .filter((e) => e.ledger <= latest)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
      const page = sorted
        .filter((e) =>
          after ? e.id > after : e.ledger >= (p.startLedger ?? 0)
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

/** A newcomer whose deploy is not recorded yet, with its grant row. */
async function opening(t: T): Promise<Seeded> {
  const s = await seed(t, { open: false })
  await t.run(async (ctx) => {
    await ctx.db.patch(s.readerId, {
      stellarAddress: null,
      stellarAddressVerifiedAt: undefined,
      stellarAddressVerifiedNetwork: undefined,
    } as never)
    await ctx.db.insert('passkeyCredentials', {
      userId: s.readerId,
      credentialId: 'cred',
      publicKey: 'pk',
      publicKeyRaw: '04',
      userHandle: 'h',
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: 'a',
      account: {
        contractId: READER,
        salt: '1'.repeat(64),
        deployer: FUNDER,
        network: PASSPHRASE,
        stage: 'deploying',
        attempts: 1,
        updatedAt: Date.now(),
      },
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    } as never)
    await ctx.db.insert('practiceGrants', {
      userId: s.readerId,
      reader: READER,
      kind: 'session',
      amount: GIFT.toString(),
      devicePublicKey: SESSION_PUBLIC,
      expectedEvent: 'session_granted',
      day: new Date().toISOString().slice(0, 10),
      status: 'sent',
      txHash: TX,
      ledger: L2,
      keyId: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as never)
  })
  return s
}

const recorded = (t: T, s: Seeded) =>
  t.run((ctx) =>
    ctx.db.patch(s.readerId, {
      stellarAddress: READER,
      stellarAddressVerifiedAt: Date.now(),
      stellarAddressVerifiedNetwork: PASSPHRASE,
    })
  )

const run = (t: T, o: { pageLimit?: number; maxPages?: number } = {}) =>
  t.action(internal.chain.indexer.pollEvents, o)

/**
 * The fast path as `practice.indexOwnGrant` runs it: the events the
 * answer holds for the grant, checked against its own confirmed result,
 * then the real store. `answer` is what the RPC answered.
 */
async function fast(t: T, answer: RawRpcEvent[]) {
  const events = ownTransactionEvents(
    answer,
    confirmed(),
    Object.values(rolesOf(readChainEnv())) as string[],
    200
  )
  if (!events) return 'refused'
  return store(t, events)
}

/** The store alone, with no check before it; `refused` when it throws. */
const store = (t: T, events: RawRpcEvent[]) =>
  t
    .mutation(internal.chain.indexer.ingestOwnTransaction, {
      txHash: TX,
      events: events.map(trimEvent),
    })
    .catch(() => 'refused' as const)

/** The RPC's honest answer for `startLedger: L2`. */
const honest = (chain: Chain) =>
  [...chain.events]
    .filter((e) => e.ledger >= L2 && e.ledger <= chain.latest)
    .sort((a, b) => (a.id < b.id ? -1 : 1))

type Hooks = {
  /** After L2 closes, before any run reads it. */
  afterL2?: (t: T, chain: Chain) => Promise<void>
  /** Instead of the plain run that reads L2. */
  readL2?: (t: T, chain: Chain) => Promise<void>
  /** After the run that read L2. */
  afterReadL2?: (t: T, chain: Chain) => Promise<void>
}

/** The scripted world. Returns every table, normalised. */
async function world(h: Hooks = {}) {
  const t = convexTest(schema, modules)
  const s = await opening(t)
  const chain: Chain = { latest: L1, events: [] }
  fakeChain(chain)
  // L1: another reader's open, no user of ours: stored, orphan.
  chain.events.push(
    at(ev.deposited(OTHER, XLM, XLM), L1, 1, 0, 'a1'.repeat(32)),
    at(ev.keyRegistered(OTHER, 0), L1, 1, 1, 'a1'.repeat(32))
  )
  await run(t)
  // L2: a foreign tx before the grant, the grant, the reader's own deposit
  // after it, in one ledger.
  chain.latest = L2
  chain.events.push(
    at(ev.deposited(OTHER, XLM, BigInt(2) * XLM), L2, 1, 0, 'b1'.repeat(32)),
    ...grantEvents(),
    at(ev.deposited(READER, XLM, GIFT + XLM), L2, 3, 0, 'c3'.repeat(32))
  )
  await h.afterL2?.(t, chain)
  if (h.readL2) await h.readL2(t, chain)
  else await run(t)
  await h.afterReadL2?.(t, chain)
  // L3: an own key.
  chain.latest = L3
  chain.events.push(at(ev.keyRegistered(READER, 1), L3, 1, 0, 'd1'.repeat(32)))
  await run(t)
  // The deploy recorded; a tip on the granted key; its settlement at L5.
  await recorded(t, s)
  pinClientRefs()
  const accepted = await tip(t, s, {
    cents: 10,
    keyId: 0,
    requestId: 'req-fixed',
  })
  const voucher = await t.run(async (ctx) =>
    (await ctx.db.query('tabVouchers').collect()).find((v) => v.keyId === 0)
  )
  const cumulative = BigInt(voucher?.cumulative ?? '0')
  const fee = (cumulative * BigInt(25)) / BigInt(1000)
  chain.latest = L5
  chain.events.push(
    at(
      ev.tabSettled({
        keyId: 0,
        cumulative,
        paidAfter: cumulative,
        gross: cumulative,
        fee,
      }),
      L5,
      1,
      0,
      'e1'.repeat(32)
    )
  )
  await run(t)
  await run(t)
  return { tables: await dump(t), accepted }
}

const ID = /^0{5,}\d+([A-Za-z_]+)$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function norm(value: unknown): unknown {
  if (typeof value === 'string') {
    if (ID.test(value)) return `<id:${ID.exec(value)![1]}>`
    if (UUID.test(value)) return '<uuid>'
    return value
  }
  if (Array.isArray(value)) return value.map(norm)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => k !== '_id' && k !== '_creationTime')
        .map(([k, v]) => [k, norm(v)])
    )
  }
  return value
}

async function dump(t: T) {
  const names = Object.keys(
    (schema as unknown as { tables: Record<string, unknown> }).tables
  )
  return t.run(async (ctx) => {
    const out: Record<string, string[]> = {}
    for (const name of names) {
      const rows = await ctx.db.query(name as never).collect()
      if (rows.length === 0) continue
      out[name] = rows.map((r) => JSON.stringify(norm(r))).sort()
    }
    return out
  })
}

let baseline: Awaited<ReturnType<typeof world>> | null = null
async function base() {
  baseline ??= await world()
  return baseline
}

describe("a first grant's own events stored early: the run alone against the fast path", () => {
  it('baseline is a sane world: grant applied, tip accepted and settled', async () => {
    const b = await base()
    expect(b.accepted.status).toBe('ACCEPTED')
    const acct = b.tables.tabAccounts!.map((r) => JSON.parse(r))
    const mine = acct.find((a) => a.readerAddress === READER)
    expect(mine.gift).toBeDefined()
    expect(mine.orderFence).toBeUndefined()
  })

  it("the reader's number adds rows to two tables of its own, and every other row is the same", async () => {
    const { tables } = await base()
    number.off = true
    const without = (await world()).tables
    const own = ['tipPresses', 'tipRevisions']
    expect(Object.keys(tables).filter((name) => !without[name])).toEqual(
      expect.arrayContaining(own)
    )
    const rest = Object.entries(tables).filter(([name]) => !own.includes(name))
    expect(Object.fromEntries(rest)).toEqual(without)
  })

  const cases: [string, Hooks][] = [
    [
      'fast before the run reads L2',
      {
        afterL2: async (t, c) =>
          expect(await fast(t, honest(c))).toMatchObject({ stored: 3 }),
      },
    ],
    [
      'fast after the run read L2',
      {
        afterReadL2: async (t, c) =>
          expect(await fast(t, honest(c))).toMatchObject({
            stored: 0,
            duplicates: 3,
          }),
      },
    ],
    [
      'fast twice before the run',
      {
        afterL2: async (t, c) => {
          expect(await fast(t, honest(c))).toMatchObject({ stored: 3 })
          expect(await fast(t, honest(c))).toMatchObject({ duplicates: 3 })
        },
      },
    ],
    [
      'run page ends inside the grant tx, fast, then the run goes on',
      {
        readL2: async (t, c) => {
          // Page of 2 from the cursor: the foreign tx event and the
          // grant's first event; the grant is held back.
          await run(t, { pageLimit: 2, maxPages: 1 })
          const r = (await fast(t, honest(c))) as {
            stored: number
            duplicates: number
          }
          expect(r.stored + r.duplicates).toBe(3)
          await run(t)
        },
      },
    ],
    [
      'run reads up to the grant, fast, then the run goes on',
      {
        readL2: async (t, c) => {
          await run(t, { pageLimit: 1, maxPages: 1 })
          expect(await fast(t, honest(c))).toMatchObject({ stored: 3 })
          await run(t, { pageLimit: 1, maxPages: 3 })
          await run(t)
        },
      },
    ],
    [
      'fast, then a replay from L1, then runs',
      {
        afterL2: async (t, c) =>
          expect(await fast(t, honest(c))).toMatchObject({ stored: 3 }),
        afterReadL2: async (t) => {
          await t.mutation(internal.chain.indexer.replayFrom, {
            fromLedger: L1,
          })
          await run(t)
        },
      },
    ],
    [
      'fast with a reordered answer',
      {
        afterL2: async (t, c) =>
          expect(await fast(t, honest(c).reverse())).toMatchObject({
            stored: 3,
          }),
      },
    ],
    [
      'fast with an answer holding its events twice, and events of its hash it does not have',
      {
        afterL2: async (t, c) => {
          const h = honest(c)
          const g = grantEvents()
          const answer = [
            ...h.reverse(),
            g[1]!,
            g[2]!,
            // Same hash, another ledger; same hash, a contract not ours.
            { ...g[0]!, ledger: L3, id: rpcEventId(L3, 9, 0, 0) },
            {
              ...g[0]!,
              contractId:
                'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
              id: rpcEventId(L2, 9, 0, 0),
            },
          ]
          expect(await fast(t, answer)).toBe('refused')
        },
      },
    ],
    [
      'fast with an answer without the key event',
      {
        afterL2: async (t) => {
          const g = grantEvents()
          expect(await fast(t, [g[0]!, g[2]!])).toBe('refused')
        },
      },
    ],
    [
      'the store alone given an answer without the key event',
      {
        afterL2: async (t) => {
          const g = grantEvents()
          expect(await store(t, [g[0]!, g[2]!])).toBe('refused')
        },
      },
    ],
    [
      'fast with the grant at ids of another place',
      {
        afterL2: async (t) => {
          const g = grantEvents()
          expect(
            await fast(
              t,
              g.map((e, i) => ({ ...e, id: rpcEventId(L2, 7, 0, i) }))
            )
          ).toBe('refused')
        },
      },
    ],
  ]

  it.each(cases)('%s: every table equals the baseline', async (_n, hooks) => {
    const b = await base()
    const w = await world(hooks)
    expect(w.accepted.status).toBe('ACCEPTED')
    for (const name of new Set([
      ...Object.keys(b.tables),
      ...Object.keys(w.tables),
    ])) {
      expect({ name, rows: w.tables[name] }).toEqual({
        name,
        rows: b.tables[name],
      })
    }
  })
})
