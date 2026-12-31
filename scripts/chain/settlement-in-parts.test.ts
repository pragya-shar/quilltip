/// <reference types="vite/client" />
/**
 * A chunk of events that one Convex transaction cannot store: the indexer
 * stores it in parts. Convex's limits are on in every case but one, which
 * makes the rows to compare with.
 */
import { nativeToScVal } from '@stellar/stellar-sdk'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { halveChunk, isTransactionLimit } from '../../convex/lib/chain/chunks'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  SNAPSHOT_CORE,
  coreEventJson,
  coreRpcEvent,
  rpcEventId,
} from './coreEvents'
import { fakeRpcFetch, seedAddress } from './fixtures'
import { limited, manyTips, unlimited } from './many-tips-kit'
import {
  LEDGER,
  READER,
  T0,
  XLM,
  account,
  ev,
  i128,
  ingest,
  modules,
  receiptStatuses,
  seed,
  tabEvent,
  withTabEnv,
  type T,
} from './tab-kit'
import { LIST, USDC_TAB, XLM_SAC } from './two-contract-kit'

/** What reaches the store, in order, and what a case makes fail there. */
const store = vi.hoisted(() => ({
  log: [] as string[],
  /** Called before the events of a chunk are stored. */
  inside: undefined as ((events: number) => void) | undefined,
  /** Called before the mutation can name its own reason. */
  outside: undefined as (() => void) | undefined,
}))

vi.mock('../../convex/lib/chain/indexerStore', async (original) => {
  const actual =
    await original<typeof import('../../convex/lib/chain/indexerStore')>()
  return {
    ...actual,
    ingestEvents: async (...args: Parameters<typeof actual.ingestEvents>) => {
      const count = args[1].events.length
      try {
        store.inside?.(count)
        const result = await actual.ingestEvents(...args)
        store.log.push(`${count} stored`)
        return result
      } catch (error) {
        store.log.push(`${count} refused`)
        throw error
      }
    },
    saveCursor: async (...args: Parameters<typeof actual.saveCursor>) => {
      store.log.push('position')
      return actual.saveCursor(...args)
    },
    saveContractCursor: async (
      ...args: Parameters<typeof actual.saveContractCursor>
    ) => {
      store.log.push('position of its own')
      return actual.saveContractCursor(...args)
    },
  }
})
vi.mock('../../convex/lib/chain/tokens', async (original) => {
  const actual =
    await original<typeof import('../../convex/lib/chain/tokens')>()
  return {
    ...actual,
    namedExtraContract: (id: string | undefined) => {
      store.outside?.()
      return actual.namedExtraContract(id)
    },
  }
})

const LATEST = LEDGER + 40

withTabEnv()
beforeEach(() => {
  vi.stubEnv('CORE_CONTRACT_ID', SNAPSHOT_CORE)
  vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER + 1))
  store.inside = undefined
  store.outside = undefined
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

/** The event after `ledger - 1` that is the `n`th of its transaction. */
const at = (ledger: number, tx: number, n = 0) => ({
  ledger,
  id: rpcEventId(ledger, tx, 0, n),
  txHash: `${ledger}-${tx}`,
})

/** The network as `pollEvents` reads it, with these events. */
function network(events: RawRpcEvent[]) {
  const closed = (ledger: number) => T0 + (ledger - LEDGER) * 5_000
  const all = events
    .map((e) => ({
      ...e,
      ledgerClosedAt: new Date(closed(e.ledger)).toISOString(),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  vi.setSystemTime(closed(LATEST))
  store.log = []
  vi.stubGlobal(
    'fetch',
    fakeRpcFetch((method, params) => {
      if (method === 'getHealth')
        return {
          status: 'healthy',
          latestLedger: LATEST,
          oldestLedger: LEDGER - 100_000,
        }
      if (method === 'simulateTransaction')
        return {
          latestLedger: LATEST,
          results: [
            { xdr: nativeToScVal(250, { type: 'u32' }).toXdr('base64') },
          ],
        }
      if (method !== 'getEvents') throw new Error(`unexpected RPC ${method}`)
      const { filters, pagination } = params as {
        filters: { contractIds: string[] }[]
        pagination: { cursor?: string; limit: number }
      }
      const { cursor, limit } = pagination
      const page = all
        .filter((e) => filters[0]!.contractIds.includes(e.contractId))
        .filter((e) => !cursor || e.id > cursor)
        .slice(0, limit)
      return {
        events: page,
        cursor:
          page.length === limit
            ? page[page.length - 1]!.id
            : rpcEventId(LATEST, 0xfffff, 0xfff, 4294967295),
        latestLedger: LATEST,
        latestLedgerCloseTime: String(closed(LATEST) / 1000),
        oldestLedger: LEDGER - 100_000,
      }
    })
  )
}

const poll = (t: T, args: { pageLimit?: number } = {}) =>
  t.action(internal.chain.indexer.pollEvents, args)
const position = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('chainCursor').first())!)
const lease = (t: T) =>
  t.run(async (ctx) => {
    const row = await ctx.db.query('chainLeases').first()
    return !!row && row.expiresAt > Date.now()
  })
/** Every row but the leases, which hold a random name of the run. */
const rows = (t: T) =>
  t.run(async (ctx) => {
    const out: Record<string, unknown[]> = {}
    for (const table of [
      'chainEvents',
      'chainCursor',
      'tabAccounts',
      'tabKeys',
      'tabVouchers',
      'tabReceipts',
      'tips',
      'authorEarnings',
      'articles',
      'chainArticles',
      'users',
    ])
      out[table] = await ctx.db.query(table as 'users').collect()
    return out
  })
const settledOnly = async (t: T) => [...new Set(await receiptStatuses(t))]

/** One settlement that pays every tip of each reader, one event each. */
const settle = (readers: string[], total: bigint, where: typeof at) =>
  readers.map((reader, i) =>
    ev.tabSettled(
      { reader, cumulative: total, paidAfter: total, gross: total },
      where(LEDGER + 5, 1, i)
    )
  )

describe(
  'a chunk that is too large for one transaction',
  { timeout: 120_000 },
  () => {
    it('32 pairs of 7 tips in one settlement are stored in two parts', async () => {
      const t = limited()
      const { readers, total } = await manyTips(t, 32, 7)
      network(settle(readers, total, at))
      expect(await poll(t)).toMatchObject({ status: 'ok', stored: 32 })
      expect(store.log).toEqual([
        '32 refused',
        '16 stored',
        '16 stored',
        'position',
      ])
      expect(await receiptStatuses(t)).toHaveLength(32 * 7)
      expect(await settledOnly(t)).toEqual(['SETTLED'])
      expect(await position(t)).toMatchObject({
        lastLedger: LATEST,
        status: 'OK',
      })
      expect(await lease(t)).toBe(false)
      expect(vi.mocked(console.log).mock.calls).toEqual([
        [
          JSON.stringify({
            code: 'CHAIN_INDEXER_CHUNK_SPLIT',
            firstEventId: at(LEDGER + 5, 1).id,
            parts: [16, 16],
          }),
        ],
      ])
    })

    it('120 settlements of one tip are cut between two of them', async () => {
      const t = limited()
      const { readers, total } = await manyTips(t, 120, 1)
      network(
        readers.map((reader, i) =>
          ev.tabSettled(
            { reader, cumulative: total, paidAfter: total, gross: total },
            at(LEDGER + 5, i + 1)
          )
        )
      )
      expect(await poll(t)).toMatchObject({ status: 'ok', stored: 120 })
      expect(store.log).toEqual([
        '120 refused',
        '60 stored',
        '60 stored',
        'position',
      ])
      expect(await settledOnly(t)).toEqual(['SETTLED'])
    })

    it('29 settlements of one pair with 160 tips, each of one tip', async () => {
      const t = limited()
      const { total } = await manyTips(t, 1, 160)
      const each = total / BigInt(160)
      network(
        Array.from({ length: 29 }, (_, i) =>
          ev.tabSettled(
            {
              cumulative: each * BigInt(i + 1),
              paidAfter: each * BigInt(i + 1),
              gross: each,
            },
            at(LEDGER + 5 + i, 1)
          )
        )
      )
      expect(await poll(t)).toMatchObject({ status: 'ok', stored: 29 })
      expect(store.log[0]).toBe('29 refused')
      expect(store.log.at(-1)).toBe('position')
      const statuses = await receiptStatuses(t)
      expect(statuses.filter((x) => x === 'SETTLED')).toHaveLength(29)
      expect(statuses.slice(0, 29)).not.toContain('ACCEPTED')
    })

    it('leaves the same rows as one transaction without limits would', async () => {
      const stored = async (t: T) => {
        vi.setSystemTime(T0)
        const { readers, total } = await manyTips(t, 32, 7)
        network(settle(readers, total, at))
        await poll(t)
        return rows(t)
      }
      const whole = await stored(unlimited())
      expect(store.log).toEqual(['32 stored', 'position'])
      const inParts = await stored(limited())
      // Two worlds: ids, hashes and times are no part of the comparison.
      const plain = (value: unknown) =>
        JSON.parse(
          JSON.stringify(value, (key, v) =>
            /^_|Id$|Ref$|Hash$|Hashes$|Root$|At$|ignature|^acceptance/.test(key)
              ? undefined
              : v
          )
        )
      expect(plain(inParts)).toEqual(plain(whole))
    })
  }
)

describe('what a part changes', { timeout: 120_000 }, () => {
  /** Two readers with one tip each, paid by one settlement. */
  async function two() {
    const t = limited()
    const { readers, total } = await manyTips(t, 2, 1)
    network(settle(readers, total, at))
    return t
  }
  /** Puts the position back, so a run reads the same events again. */
  const rewind = (t: T, before: Awaited<ReturnType<typeof position>>) =>
    t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = before
      await ctx.db.replace(_id, row)
    })
  const limitText =
    'Too many reads in a single function execution (limit: 4096). Consider using smaller limits.'

  it('a second run over the same events changes nothing', async () => {
    const t = limited()
    const { readers, total } = await manyTips(t, 32, 7)
    const before = await position(t)
    network(settle(readers, total, at))
    await poll(t)
    const after = await rows(t)
    await rewind(t, before)
    store.log = []
    expect(await poll(t)).toMatchObject({ stored: 0, duplicates: 32 })
    expect(store.log).toEqual(['32 stored', 'position'])
    expect(await rows(t)).toEqual(after)
  })

  it.each([
    ['an error of the code', () => new Error('Boom')],
    [
      'a refusal with a code of its own',
      () => new ConvexError({ code: 'BOOM', message: 'Boom' }),
    ],
    [
      'a lease that another run took',
      () => new ConvexError({ code: 'LEASE_LOST', message: 'Boom' }),
    ],
  ])('%s is not tried in parts, and the run says it', async (_, fault) => {
    const t = await two()
    const before = await position(t)
    store.inside = () => {
      throw fault()
    }
    await expect(poll(t)).rejects.toThrow('Boom')
    expect(store.log).toEqual(['2 refused'])
    const after = await position(t)
    expect(after.lastError).toContain('Boom')
    expect(after.lastLedger).toBe(before.lastLedger)
    expect(await settledOnly(t)).toEqual(['ACCEPTED'])
    expect(await lease(t)).toBe(false)
  })

  it('a part that fails leaves the position, and the next run takes the rest', async () => {
    const t = limited()
    const { readers, total } = await manyTips(t, 32, 7)
    const before = await position(t)
    network(settle(readers, total, at))
    let parts = 0
    store.inside = () => {
      if (++parts === 3) throw new Error('Boom')
    }
    await expect(poll(t)).rejects.toThrow('Boom')
    expect(store.log).toEqual(['32 refused', '16 stored', '16 refused'])
    expect(await position(t)).toMatchObject({
      lastLedger: before.lastLedger,
      lastError: expect.stringContaining('Boom'),
    })
    expect(await settledOnly(t)).toEqual(['SETTLED', 'ACCEPTED'])
    store.inside = undefined
    store.log = []
    expect(await poll(t)).toMatchObject({ stored: 16, duplicates: 16 })
    expect(store.log.at(-1)).toBe('position')
    expect(await settledOnly(t)).toEqual(['SETTLED'])
    expect((await position(t)).lastLedger).toBe(LATEST)
  })

  it('a mutation that ran too long is tried in parts', async () => {
    const t = await two()
    let calls = 0
    store.outside = () => {
      if (++calls === 1)
        throw new Error('Function execution timed out (maximum duration: 1s)')
    }
    expect(await poll(t)).toMatchObject({ status: 'ok', stored: 2 })
    expect(store.log).toEqual(['1 stored', '1 stored', 'position'])
    expect(await settledOnly(t)).toEqual(['SETTLED'])
  })

  it('a part that is still too large is cut again', async () => {
    const t = limited()
    const { readers, total } = await manyTips(t, 5, 1)
    const before = await position(t)
    network(settle(readers, total, at))
    store.inside = (events) => {
      if (events > 1) throw new Error(limitText)
    }
    const run = [
      ...['5 refused', '2 refused', '1 stored', '1 stored'],
      ...['3 refused', '1 stored', '2 refused', '1 stored', '1 stored'],
      'position',
    ]
    expect(await poll(t)).toMatchObject({ stored: 5, duplicates: 0 })
    expect(store.log).toEqual(run)
    expect(await settledOnly(t)).toEqual(['SETTLED'])
    // The same again: every part counts what it finds stored.
    await rewind(t, before)
    store.log = []
    expect(await poll(t)).toMatchObject({ stored: 0, duplicates: 5 })
    expect(store.log).toEqual(run)
  })

  it('a voucher that the contract skipped is a part like one it paid', async () => {
    const t = limited()
    const { total } = await manyTips(t, 1, 1)
    network([
      ev.tabSettled(
        { cumulative: total, paidAfter: total, gross: total },
        at(LEDGER + 5, 1, 0)
      ),
      ev.voucherSkipped(total, 1, at(LEDGER + 5, 1, 1)),
    ])
    store.inside = (events) => {
      if (events > 1) throw new Error(limitText)
    }
    expect(await poll(t)).toMatchObject({ status: 'ok', stored: 2 })
    expect(store.log).toEqual(['2 refused', '1 stored', '1 stored', 'position'])
  })

  it('a gift is never stored without its deposit', async () => {
    const t = limited()
    await seed(t)
    const before = await position(t)
    const n = (i: number) => at(LEDGER + 5, 1, i)
    network([
      ev.deposited(READER, XLM, BigInt(11) * XLM, n(0)),
      tabEvent(
        'gift_granted',
        [seedAddress(77), READER],
        [
          ['amount', i128(XLM)],
          ['gift_after', i128(XLM)],
        ],
        n(1)
      ),
    ])
    store.inside = () => {
      throw new Error(limitText)
    }
    await expect(poll(t)).rejects.toThrow(
      `2 event(s) from ${n(0).id} of transaction ${n(0).txHash} do not fit in one mutation: ${limitText}`
    )
    expect(store.log).toEqual(['2 refused'])
    expect(await position(t)).toMatchObject({
      lastLedger: before.lastLedger,
      lastError: expect.stringContaining('do not fit in one mutation'),
    })
    expect((await account(t)).confirmedBalance).toBe(
      (BigInt(10) * XLM).toString()
    )
    store.inside = undefined
    expect(await poll(t)).toMatchObject({ status: 'ok', stored: 2 })
  })

  it('a deposit beside a settled voucher is no place to cut either', async () => {
    const t = limited()
    const { total } = await manyTips(t, 1, 1)
    network([
      ev.tabSettled(
        { cumulative: total, paidAfter: total, gross: total },
        at(LEDGER + 5, 1, 0)
      ),
      ev.deposited(READER, XLM, BigInt(11) * XLM, at(LEDGER + 5, 1, 1)),
    ])
    store.inside = () => {
      throw new Error(limitText)
    }
    await expect(poll(t)).rejects.toThrow('2 event(s) from')
    expect(store.log).toEqual(['2 refused'])
  })

  it('one event that is too large alone stops the run and names itself', async () => {
    const t = limited()
    const { readers, total } = await manyTips(t, 1, 240)
    const before = await position(t)
    network(settle(readers, total, at))
    await expect(poll(t)).rejects.toThrow(
      `1 event(s) from ${at(LEDGER + 5, 1).id}`
    )
    expect((await position(t)).lastLedger).toBe(before.lastLedger)
    expect(await settledOnly(t)).toEqual(['ACCEPTED'])
  })

  it('a contract with a position of its own keeps it for the last part too', async () => {
    vi.stubEnv('TOKEN_CONTRACT_ID', XLM_SAC)
    vi.stubEnv('BALANCE_CONTRACTS', LIST)
    const t = limited()
    await seed(t)
    network(
      [1, 2].map((i) => ({
        ...ev.deposited(READER, XLM, BigInt(i) * XLM, at(LEDGER + 5, i)),
        contractId: USDC_TAB,
      }))
    )
    store.inside = (events) => {
      if (events > 1) throw new Error(limitText)
    }
    expect(await poll(t)).toMatchObject({ status: 'ok' })
    expect(store.log).toEqual([
      '0 stored',
      'position',
      '2 refused',
      '1 stored',
      '1 stored',
      'position of its own',
    ])
    const { accounts, own } = await t.run(async (ctx) => ({
      accounts: await ctx.db.query('tabAccounts').collect(),
      own: (await ctx.db.query('tabContractCursors').collect())[0]!,
    }))
    expect(
      accounts.find((a) => a.tabContractId === USDC_TAB)?.confirmedBalance
    ).toBe((BigInt(2) * XLM).toString())
    expect(own).toMatchObject({ tabContractId: USDC_TAB, lastLedger: LATEST })
  })
})

describe('an event at the edge of a full transaction', () => {
  // A handler that the limit stops half way is no handler that failed: its
  // event must never stay as `error` beside a part of what it writes.
  it.each([
    [
      'of Core',
      () =>
        coreRpcEvent(coreEventJson('tipped'), {
          ledger: LEDGER + 5,
          closeTime: Math.floor(T0 / 1000),
        }),
    ],
    [
      'of the Tab',
      () => ev.deposited(READER, XLM, BigInt(11) * XLM, at(LEDGER + 5, 1)),
    ],
  ])('%s is stored whole or not at all', async (_, event) => {
    const limits = { databaseQueries: 4096 }
    const t = convexTest({ schema, modules, transactionLimits: limits })
    await seed(t)
    const before = await rows(t)
    const one = event()
    let refused = 0
    for (;;) {
      // One look-up more each time, until the event fits.
      limits.databaseQueries = refused + 1
      const said = await ingest(t, one).then(
        (r) => r.byResult,
        (error: Error) => error.message
      )
      limits.databaseQueries = 4096
      if (typeof said !== 'string') {
        expect(said).not.toHaveProperty('error')
        break
      }
      expect(said).toContain('in a single function execution (limit')
      expect(await rows(t)).toEqual(before)
      refused++
    }
    expect(refused).toBeGreaterThan(3)
  })
})

describe('halveChunk', () => {
  const events = (text: string) =>
    text.split(' ').map((x) => ({ txHash: x.slice(1), kind: x[0]! }))
  const text = (part: { txHash: string; kind: string }[]) =>
    part.map((e) => e.kind + e.txHash).join(' ')
  /** Only two events of kind `s` may be parted inside a transaction. */
  const cut = (all: string) => {
    const parts = halveChunk(
      events(all),
      (a, b) => a.kind === 's' && b.kind === 's'
    )
    return parts && parts.map(text)
  }

  it('cuts between two transactions, near the middle', () => {
    expect(cut('s1 s2 s3 s4')).toEqual(['s1 s2', 's3 s4'])
    expect(cut('s1 s2 s2 s2 s2 s3')).toEqual(['s1', 's2 s2 s2 s2 s3'])
    expect(cut('d1 g1 d2 g2')).toEqual(['d1 g1', 'd2 g2'])
    expect(cut('d1 g1 d2')).toEqual(['d1 g1', 'd2'])
  })

  it('cuts inside a transaction only where it is all one', () => {
    expect(cut('s1 s1 s1 s1')).toEqual(['s1 s1', 's1 s1'])
    expect(cut('s1 s1 s1 s2')).toEqual(['s1 s1 s1', 's2'])
    expect(cut('d1 g1 s1 s1')).toEqual(['d1 g1 s1', 's1'])
  })

  it('has no place in one event, or between a deposit and its gift', () => {
    expect(cut('s1')).toBeNull()
    expect(cut('d1 g1')).toBeNull()
    expect(cut('d1 g1 s1')).toBeNull()
  })

  it('takes an event with no hash as a transaction of its own', () => {
    expect(cut('d g')).toEqual(['d', 'g'])
  })
})

describe('isTransactionLimit', () => {
  it.each([
    'Too many reads in a single function execution (limit: 4096)',
    'Too many bytes read in a single function execution (limit: 16777216 bytes)',
    'Too many documents read in a single function execution (limit: 32000)',
    'Too many writes in a single function execution (limit: 16000)',
    'Too many bytes written in a single function execution (limit: 16777216 bytes)',
    'Too many functions scheduled by this mutation (limit: 1000)',
    'Function execution timed out (maximum duration: 1s)',
  ])('%s', (message) => {
    expect(isTransactionLimit(new Error(message))).toBe(true)
  })

  it.each([
    'The indexer lease is held by another run.',
    'getEvents timed out after 10000 ms',
    'Documents read from or written to the "tabReceipts" table changed',
    'Server Error',
  ])('not: %s', (message) => {
    expect(isTransactionLimit(new Error(message))).toBe(false)
  })
})
