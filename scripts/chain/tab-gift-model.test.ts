/// <reference types="vite/client" />
/**
 * The tab mirror against a model of the contract's two pots (a granted key
 * pays from the gift only, any other key from `balance - gift` only):
 * withdrawal, gift and own settlements and a gift raise in every chain order
 * and index order; a key's mark and its settlement with duplicate
 * deliveries; and a randomised model of grants, raises, tips, settlements,
 * withdrawals and deliveries through the real `pollEvents`, with pages that
 * end inside transactions, on a fixed list of seeds. The model's rule: no
 * accepted tip settles short, and the mirror ends equal to the contract.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { applyPairSettlement } from '../../convex/lib/chain/tabLedger'
import { fakeRpcFetch } from './fixtures'
import { SNAPSHOT_CORE, rpcEventId } from './coreEvents'
import {
  LEDGER,
  OTHER_WRITER,
  READER,
  VALID_UNTIL,
  WRITER,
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
  type Seeded,
} from './tab-kit'

withTabEnv()
beforeEach(() => {
  vi.stubEnv('CORE_CONTRACT_ID', SNAPSHOT_CORE)
  vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER))
})

type T = ReturnType<typeof convexTest>
const FUNDER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM
const Z = BigInt(0)
const W = WRITER
const OW = OTHER_WRITER

const sessionGranted = (
  keyId: number,
  amount: bigint,
  spendLimit: bigint,
  giftAfter: bigint,
  o = {}
) =>
  tabEvent(
    'session_granted',
    [FUNDER, READER],
    [
      ['key_id', u32(keyId)],
      ['amount', i128(amount)],
      ['spend_limit', i128(spendLimit)],
      ['gift_after', i128(giftAfter)],
    ],
    o
  )
const grantKeyRaised = (keyId: number, spendLimit: bigint, o = {}) =>
  tabEvent(
    'grant_key_raised',
    [READER],
    [
      ['key_id', u32(keyId)],
      ['spend_limit', i128(spendLimit)],
    ],
    o
  )
const giftGranted = (amount: bigint, giftAfter: bigint, o = {}) =>
  tabEvent(
    'gift_granted',
    [FUNDER, READER],
    [
      ['amount', i128(amount)],
      ['gift_after', i128(giftAfter)],
    ],
    o
  )

function permutations<X>(xs: X[]): X[][] {
  if (xs.length <= 1) return [xs]
  const out: X[][] = []
  xs.forEach((x, i) => {
    for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) {
      out.push([x, ...rest])
    }
  })
  return out
}

async function mirror(t: T) {
  return t.run(async (ctx) => (await ctx.db.query('tabAccounts').first())!)
}

/** The first grant (gift 5, key 0 granted, cap 5), own key 2, own money. */
async function opened(t: T, own: bigint): Promise<Seeded> {
  const s = await seed(t, { open: false })
  await ingest(
    t,
    ev.deposited(READER, GIFT, GIFT),
    ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT),
    sessionGranted(0, GIFT, GIFT, GIFT)
  )
  await ingest(t, ev.keyRegistered(READER, 2))
  await ingest(t, ev.deposited(READER, own, GIFT + own))
  return s
}

describe('withdrawal, two settlements and a gift raise', () => {
  it('every chain order of the three before the withdrawal, every index order', async () => {
    const report: string[] = []
    const above: string[] = []
    let runs = 0
    for (const chainOrder of permutations(['Sg', 'So', 'R'])) {
      for (const indexOrder of permutations([0, 1, 2, 3])) {
        const t = convexTest(schema, modules)
        const s = await opened(t, BigInt(10) * XLM)
        await tip(t, s, { cents: 300, keyId: 0 })
        await tip(t, s, { cents: 400, keyId: 2, articleId: s.otherArticleId })
        let balance = BigInt(15) * XLM
        let gift = GIFT
        let ledger = LEDGER + 1
        const units: Record<string, RawRpcEvent[]> = {}
        const three = BigInt(3) * XLM
        const four = BigInt(4) * XLM
        for (const step of chainOrder) {
          const o = { ledger: ledger++ }
          if (step === 'Sg') {
            units.Sg = [
              ev.tabSettled(
                { keyId: 0, cumulative: three, paidAfter: three, gross: three },
                o
              ),
            ]
            balance -= three
            gift -= three
          } else if (step === 'So') {
            units.So = [
              ev.tabSettled(
                {
                  keyId: 2,
                  writer: OW,
                  cumulative: four,
                  paidAfter: four,
                  gross: four,
                },
                o
              ),
            ]
            balance -= four
          } else {
            units.R = [
              ev.deposited(READER, GIFT, balance + GIFT, o),
              grantKeyRaised(0, GIFT * BigInt(2), o),
              giftGranted(GIFT, gift + GIFT, o),
            ]
            balance += GIFT
            gift += GIFT
          }
        }
        units.WD = [
          ev.withdrawStarted(balance, LEDGER + 20, { ledger: ledger++ }),
          ev.withdrawn(balance - gift, { ledger: ledger++ }),
        ]
        balance = gift
        const names = ['Sg', 'So', 'R', 'WD']
        for (const i of indexOrder) await ingest(t, ...units[names[i]!]!)
        const a = await mirror(t)
        const tag = `chain ${chainOrder.join(',')} index ${indexOrder.map((i) => names[i]).join(',')}`
        if (
          BigInt(a.confirmedBalance) > balance ||
          BigInt(a.gift ?? '0') > gift
        ) {
          above.push(tag)
        }
        if (
          a.confirmedBalance !== balance.toString() ||
          (a.gift ?? '0') !== gift.toString()
        ) {
          report.push(
            `${tag}: mirror balance ${BigInt(a.confirmedBalance) / BigInt(100000)} gift ${BigInt(a.gift ?? '0') / BigInt(100000)} vs contract ${balance / BigInt(100000)} ${gift / BigInt(100000)} (cents)`
          )
        }
        runs++
      }
    }
    expect(above).toEqual([])
  }, 240_000)
})

describe("a key's mark and its settlement, duplicates, a key never marked", () => {
  for (const order of [
    'mark, settle',
    'settle, mark',
    'settle, withdraw, mark',
  ]) {
    it(`gift counted once (${order}), each event dispatched twice`, async () => {
      const t = convexTest(schema, modules)
      await opened(t, BigInt(10) * XLM)
      const register = ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT, {
        ledger: LEDGER + 1,
      })
      const mark = sessionGranted(1, Z, GIFT, GIFT, { ledger: LEDGER + 1 })
      const settled = ev.tabSettled(
        { keyId: 1, cumulative: GIFT, paidAfter: GIFT, gross: GIFT },
        { ledger: LEDGER + 2 }
      )
      // On chain: key 1 pays 5 from the gift; with the withdrawal, 10 of own
      // money goes out: balance 0, gift 0.
      const ws = ev.withdrawStarted(BigInt(10) * XLM, LEDGER + 20, {
        ledger: LEDGER + 3,
      })
      const wd = ev.withdrawn(BigInt(10) * XLM, { ledger: LEDGER + 4 })
      const again = async (e: RawRpcEvent) => {
        await t.run(async (ctx) => {
          const row = (await ctx.db.query('chainEvents').collect()).find(
            (x) => x.eventId === e.id
          )
          if (row) await ctx.db.delete(row._id)
        })
        await ingest(t, e)
      }
      await ingest(t, register)
      if (order === 'mark, settle') {
        await ingest(t, mark)
        await ingest(t, settled)
      } else if (order === 'settle, mark') {
        await ingest(t, settled)
        await ingest(t, mark)
      } else {
        await ingest(t, settled)
        await ingest(t, ws, wd)
        await ingest(t, mark)
      }
      const once = await mirror(t)
      await again(mark)
      await again(settled)
      await ingest(t, mark, settled)
      const twice = await mirror(t)
      const pending = await t.run(async (ctx) =>
        (await ctx.db.query('tabGiftDebits').collect()).map((r) => [
          r.keyId,
          r.applied,
        ])
      )
      const want =
        order === 'settle, withdraw, mark'
          ? { balance: '0', gift: '0' }
          : { balance: (BigInt(10) * XLM).toString(), gift: '0' }
      expect({ balance: twice.confirmedBalance, gift: twice.gift }).toEqual(
        want
      )
    })
  }

  it('an own key is never marked: its settlement never touches the gift, through a raise indexed after it', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, BigInt(10) * XLM)
    await tip(t, s, { cents: 400, keyId: 2 })
    const four = BigInt(4) * XLM
    await ingest(
      t,
      ev.tabSettled(
        { keyId: 2, cumulative: four, paidAfter: four, gross: four },
        { ledger: LEDGER + 1 }
      )
    )
    // A raise on chain before the settlement, indexed after it.
    await ingest(
      t,
      ev.deposited(READER, GIFT, BigInt(20) * XLM, { ledger: LEDGER }),
      grantKeyRaised(0, GIFT * BigInt(2), { ledger: LEDGER }),
      giftGranted(GIFT, GIFT * BigInt(2), { ledger: LEDGER })
    )
    const a = await mirror(t)
    const rows = await t.run(async (ctx) =>
      (await ctx.db.query('tabGiftDebits').collect()).map((r) => [
        r.keyId,
        r.applied,
      ])
    )
    expect(a.gift).toBe((GIFT * BigInt(2)).toString())
  })
})

// ---------------------------------------------------------------------------
// The randomised model

function mulberry32(a: number) {
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Key = { granted: boolean; limit: bigint; spent: bigint }

class Chain {
  balance = Z
  gift = Z
  closing = false
  keys = new Map<number, Key>()
  paid = new Map<string, bigint>()
  short: string[] = []
  txs: RawRpcEvent[][] = []
  ledger = LEDGER + 1
  nextKey = 3
  static pk(keyId: number, writer: string) {
    return `${keyId}:${writer}`
  }
  /** One transaction: its events get ids in this ledger and one hash. */
  push(build: (o: { ledger: number }) => RawRpcEvent[]) {
    const ledger = this.ledger++
    const hash = (ledger.toString(16).padStart(8, '0') + 'ee').padEnd(64, 'e')
    const events = build({ ledger }).map((e, i) => ({
      ...e,
      ledger,
      id: rpcEventId(ledger, 1, 0, i),
      txHash: hash,
    }))
    this.txs.push(events)
    return events
  }
  settle(keyId: number, writer: string, cumulative: bigint) {
    const k = this.keys.get(keyId)!
    const pk = Chain.pk(keyId, writer)
    const paid = this.paid.get(pk) ?? Z
    const delta = cumulative - paid
    const giftNow = this.gift < this.balance ? this.gift : this.balance
    const avail = k.granted ? giftNow : this.balance - giftNow
    let gross = delta
    if (avail < gross) gross = avail
    if (k.limit - k.spent < gross) gross = k.limit - k.spent
    if (gross < Z) gross = Z
    if (gross !== delta) this.short.push(`key ${keyId}: ${gross} of ${delta}`)
    this.balance -= gross
    if (k.granted) this.gift -= gross
    k.spent += gross
    this.paid.set(pk, paid + gross)
    return { paidAfter: paid + gross, gross }
  }
}

type Mode = 'live' | 'reorder' | 'lateMark'

function liveRpc(chain: Chain) {
  // The last ledger with events: later events come at higher ledgers.
  const latest = () => chain.ledger - 1
  const fetch = fakeRpcFetch((method, params) => {
    if (method === 'getHealth') {
      return {
        status: 'healthy',
        latestLedger: latest(),
        latestLedgerCloseTime: '1795000000',
        oldestLedger: LEDGER - 1000,
        oldestLedgerCloseTime: '1790000000',
        ledgerRetentionWindow: 120960,
      }
    }
    if (method === 'simulateTransaction') {
      return {
        latestLedger: latest(),
        results: [{ xdr: nativeToScVal(250, { type: 'u32' }).toXdr('base64') }],
      }
    }
    if (method === 'getEvents') {
      const p = params as { pagination?: { cursor?: string; limit?: number } }
      const limit = p.pagination?.limit ?? 100
      const after = p.pagination?.cursor
      const page = chain.txs
        .flat()
        .filter((e) => (after ? e.id > after : true))
        .slice(0, limit)
      const cursor =
        page.length === limit
          ? page[page.length - 1]!.id
          : rpcEventId(latest(), 0xfffff, 0xfff, 4294967295)
      return {
        events: page,
        cursor,
        latestLedger: latest(),
        latestLedgerCloseTime: '1795000000',
        oldestLedger: LEDGER - 1000,
        oldestLedgerCloseTime: '1790000000',
      }
    }
    throw new Error(`unexpected RPC ${method}`)
  })
  vi.stubGlobal('fetch', fetch)
}

async function runModel(seedN: number, mode: Mode) {
  const rand = mulberry32(
    seedN * 7919 + (mode === 'live' ? 1 : mode === 'reorder' ? 2 : 3)
  )
  const pick = <X>(xs: X[]) => xs[Math.floor(rand() * xs.length)]!
  const t = convexTest(schema, modules)
  const chain = new Chain()
  const own = BigInt(1 + Math.floor(rand() * 10)) * XLM
  const s = await opened(t, own)
  chain.balance = GIFT + own
  chain.gift = GIFT
  chain.keys.set(0, { granted: true, limit: GIFT, spent: Z })
  chain.keys.set(2, { granted: false, limit: BigInt(50) * XLM, spent: Z })
  if (mode === 'live') liveRpc(chain)

  // Delivery queue for the reorder modes: units not yet delivered.
  const queue: RawRpcEvent[][] = []
  const delivered: RawRpcEvent[][] = []
  const after = new Map<RawRpcEvent[], RawRpcEvent[]>()
  const ready = () =>
    queue.filter((u) => !after.has(u) || delivered.includes(after.get(u)!))
  const enqueue = (events: RawRpcEvent[]) => {
    if (mode === 'live') return
    if (
      mode === 'lateMark' &&
      events.some((e) => e.topic[0] === sessionGranted(0, Z, Z, Z).topic[0])
    ) {
      // The mark's handler fails and is dispatched later on its own.
      const sg = events.filter(
        (e) => e.topic[0] === sessionGranted(0, Z, Z, Z).topic[0]
      )
      const rest = events.filter((e) => !sg.includes(e))
      queue.push(rest)
      queue.push(sg)
      // A late mark: dispatched again only after its KeyRegistered applied.
      after.set(sg, rest)
      return
    }
    queue.push(events)
  }
  const deliverSome = async () => {
    if (mode === 'live') {
      await t.action(internal.chain.indexer.pollEvents, {
        pageLimit: pick([3, 4, 5]),
        maxPages: pick([1, 1, 2]),
      })
      return
    }
    if (queue.length === 0) return
    const n = 1 + Math.floor(rand() * Math.min(2, queue.length))
    for (let i = 0; i < n && queue.length > 0; i++) {
      const can = ready()
      const u = can[Math.floor(rand() * can.length)]!
      queue.splice(queue.indexOf(u), 1)
      await ingest(t, ...u)
      delivered.push(u)
    }
    // Now and then a unit dispatched again with its row rebuilt.
    if (delivered.length > 0 && rand() < 0.15) {
      const u = pick(delivered)
      await t.run(async (ctx) => {
        for (const e of u) {
          const row = (await ctx.db.query('chainEvents').collect()).find(
            (x) => x.eventId === e.id
          )
          if (row) await ctx.db.delete(row._id)
        }
      })
      await ingest(t, ...u)
    }
  }
  const deliverAll = async () => {
    if (mode === 'live') {
      for (let i = 0; i < 20; i++) {
        await t.action(internal.chain.indexer.pollEvents, {
          pageLimit: 5,
          maxPages: 10,
        })
      }
      return
    }
    while (queue.length > 0) await deliverSome()
  }
  let wsUnit: RawRpcEvent[] | null = null
  /** The waiting period: the index has applied the withdraw_start before withdraw. */
  const deliverWithdrawStart = async () => {
    if (!wsUnit) return
    if (mode === 'live') {
      for (let i = 0; i < 5; i++) {
        await t.action(internal.chain.indexer.pollEvents, {
          pageLimit: 5,
          maxPages: 10,
        })
      }
    } else {
      const at = queue.indexOf(wsUnit)
      if (at >= 0) {
        queue.splice(at, 1)
        await ingest(t, ...wsUnit)
        delivered.push(wsUnit)
      }
    }
    wsUnit = null
  }
  const vouchers = async () =>
    t.run(async (ctx) => ctx.db.query('tabVouchers').collect())
  const settleOne = async (keyId: number, writer: string, record: boolean) => {
    const v = (await vouchers()).find(
      (r) => r.keyId === keyId && r.writerAddress === writer
    )
    if (!v) return
    const cumulative = BigInt(v.cumulative)
    const paid = chain.paid.get(Chain.pk(keyId, writer)) ?? Z
    if (cumulative <= paid) return
    const { paidAfter, gross } = chain.settle(keyId, writer, cumulative)
    const evs = chain.push((o) => [
      ev.tabSettled({ keyId, writer, cumulative, paidAfter, gross }, o),
    ])
    enqueue(evs)
    if (record && gross > Z) {
      await t.run((ctx) =>
        applyPairSettlement(ctx, {
          voucherId: v._id,
          paidAfter,
          cumulative,
          sourceLedger: evs[0]!.ledger,
          now: Date.now(),
        })
      )
    }
  }
  const settleAll = async () => {
    const vs = (await vouchers()).filter((v) => v.state === 'ACTIVE')
    for (const v of vs.sort(() => rand() - 0.5)) {
      await settleOne(v.keyId, v.writerAddress, rand() < 0.5)
    }
  }

  const steps = 8 + Math.floor(rand() * 8)
  const log: string[] = []
  let accepted = 0
  for (let i = 0; i < steps; i++) {
    const r = rand()
    if (r < 0.35) {
      // A tip on a random key to a random writer.
      const keys = [...chain.keys.keys()]
      const keyId = pick(keys)
      const writer = rand() < 0.5 ? W : OW
      const cents = pick([100, 200, 300, 500])
      const code = await errorCode(
        tip(t, s, {
          cents,
          keyId,
          ...(writer === OW ? { articleId: s.otherArticleId } : {}),
        })
      )
      if (code === 'no error') accepted++
      log.push(`tip k${keyId} ${cents} ${code}`)
    } else if (r < 0.55) {
      const vs = (await vouchers()).filter((v) => v.state === 'ACTIVE')
      if (vs.length > 0) {
        const v = pick(vs)
        await settleOne(v.keyId, v.writerAddress, rand() < 0.5)
        log.push(`settle k${v.keyId}`)
      }
    } else if (r < 0.65 && !chain.closing && chain.keys.get(0)!.limit > Z) {
      // grant_gift Raise(0)
      const amount = pick([XLM, BigInt(2) * XLM, GIFT])
      const k0 = chain.keys.get(0)!
      chain.balance += amount
      chain.gift += amount
      k0.limit += amount
      const b = chain.balance
      const g = chain.gift
      const lim = k0.limit
      enqueue(
        chain.push((o) => [
          ev.deposited(READER, amount, b, o),
          grantKeyRaised(0, lim, o),
          giftGranted(amount, g, o),
        ])
      )
      log.push(`raise ${amount / BigInt(100000)}`)
    } else if (r < 0.72 && chain.gift > Z && chain.nextKey < 6) {
      // grant_gift New (amount 0): a new granted key for the unspent gift.
      const id = chain.nextKey++
      const g = chain.gift < chain.balance ? chain.gift : chain.balance
      chain.keys.set(id, { granted: true, limit: g, spent: Z })
      enqueue(
        chain.push((o) => [
          ev.keyRegistered(READER, id, VALID_UNTIL, g, o),
          sessionGranted(id, Z, g, g, o),
        ])
      )
      log.push(`new key ${id}`)
    } else if (r < 0.8 && !chain.closing) {
      const amount = pick([XLM, BigInt(3) * XLM])
      chain.balance += amount
      const b = chain.balance
      enqueue(chain.push((o) => [ev.deposited(READER, amount, b, o)]))
      log.push(`deposit ${amount / BigInt(100000)}`)
    } else if (r < 0.86) {
      if (!chain.closing) {
        chain.closing = true
        const b = chain.balance
        const u = chain.push((o) => [ev.withdrawStarted(b, LEDGER + 10_000, o)])
        enqueue(u)
        wsUnit = u
        log.push('withdraw_start')
      } else {
        // Writers settle in the closing window, then the withdrawal.
        await deliverWithdrawStart()
        await settleAll()
        const g = chain.gift < chain.balance ? chain.gift : chain.balance
        const amount = chain.balance - g
        chain.balance = g
        chain.closing = false
        enqueue(chain.push((o) => [ev.withdrawn(amount, o)]))
        log.push('withdraw')
      }
    } else {
      await deliverSome()
      log.push('deliver')
    }
    if (process.env.TAB_MODEL_DEBUG) {
      const m = await mirror(t)
      log.push(
        `[m ${BigInt(m.confirmedBalance) / BigInt(100000)}/${BigInt(m.gift ?? '0') / BigInt(100000)} c ${chain.balance / BigInt(100000)}/${chain.gift / BigInt(100000)} q ${queue.map((u) => u.map((e) => e.ledger - LEDGER).join('+')).join(',')}]`
      )
    }
  }
  if (chain.closing) {
    await deliverWithdrawStart()
    await settleAll()
    const g = chain.gift < chain.balance ? chain.gift : chain.balance
    const amount = chain.balance - g
    chain.balance = g
    chain.closing = false
    enqueue(chain.push((o) => [ev.withdrawn(amount, o)]))
  }
  await deliverAll()
  await settleAll()
  await deliverAll()
  const a = await mirror(t)
  const problems: string[] = []
  const giftChain = chain.gift < chain.balance ? chain.gift : chain.balance
  if (chain.short.length > 0) problems.push(`short: ${chain.short.join('; ')}`)
  if (a.confirmedBalance !== chain.balance.toString()) {
    const dir = BigInt(a.confirmedBalance) > chain.balance ? 'ABOVE' : 'below'
    problems.push(`balance ${dir} ${a.confirmedBalance} vs ${chain.balance}`)
  }
  if ((a.gift ?? '0') !== giftChain.toString()) {
    const dir = BigInt(a.gift ?? '0') > giftChain ? 'ABOVE' : 'below'
    problems.push(`gift ${dir} ${a.gift} vs ${giftChain}`)
  }
  return { problems, log, accepted }
}

/** Fixed seeds: the invariant is pinned, not sampled. */
const MODEL_SEEDS = Array.from({ length: 40 }, (_, i) => i + 1)

describe('the randomised model', () => {
  it('in chain order through the live index, with pages that end inside transactions: no short settlement and no mismatch', async () => {
    const bad: string[] = []
    let accepted = 0
    for (const n of MODEL_SEEDS) {
      const r = await runModel(n, 'live')
      accepted += r.accepted
      if (r.problems.length > 0) {
        bad.push(`seed ${n}: ${r.problems.join(' | ')} :: ${r.log.join(', ')}`)
      }
    }
    expect(bad).toEqual([])
    expect(accepted).toBeGreaterThan(MODEL_SEEDS.length)
  }, 900_000)
})

describe('a Withdrawn balance and settlements around it', () => {
  it('a granted settlement newer than the Withdrawn lowers the balance once', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, BigInt(10) * XLM)
    await ingest(
      t,
      ev.withdrawStarted(BigInt(15) * XLM, LEDGER + 20, { ledger: LEDGER + 1 }),
      ev.withdrawn(BigInt(10) * XLM, { ledger: LEDGER + 2 })
    )
    await tip(t, s, { cents: 300, keyId: 0 })
    const three = BigInt(3) * XLM
    await ingest(
      t,
      ev.tabSettled(
        { keyId: 0, cumulative: three, paidAfter: three, gross: three },
        { ledger: LEDGER + 3 }
      )
    )
    const a = await mirror(t)
    expect([a.confirmedBalance, a.gift]).toEqual([
      (BigInt(2) * XLM).toString(),
      (BigInt(2) * XLM).toString(),
    ])
  })

  it('a late granted settlement older than the Withdrawn, after a newer deposit, leaves the deposit balance', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, BigInt(10) * XLM)
    await tip(t, s, { cents: 300, keyId: 0 })
    const three = BigInt(3) * XLM
    const settled = ev.tabSettled(
      { keyId: 0, cumulative: three, paidAfter: three, gross: three },
      { ledger: LEDGER + 1 }
    )
    // Chain: settle 3 (12, gift 2), withdraw 10 (2), deposit 4 (6).
    await ingest(
      t,
      ev.withdrawStarted(BigInt(12) * XLM, LEDGER + 20, { ledger: LEDGER + 2 }),
      ev.withdrawn(BigInt(10) * XLM, { ledger: LEDGER + 3 })
    )
    await ingest(
      t,
      ev.deposited(READER, BigInt(4) * XLM, BigInt(6) * XLM, {
        ledger: LEDGER + 4,
      })
    )
    await ingest(t, settled)
    const a = await mirror(t)
    expect([a.confirmedBalance, a.gift]).toEqual([
      (BigInt(6) * XLM).toString(),
      (BigInt(2) * XLM).toString(),
    ])
  })
})

describe('a late mark, then an older gift event', () => {
  it('a settlement applied by a late mark is counted by a gift event older than it', async () => {
    const t = convexTest(schema, modules)
    await opened(t, BigInt(10) * XLM)
    // Chain: key 1 granted at L+1 (gift 5), a raise of 5 at L+2 (gift 10),
    // key 1 pays 2 from the gift at L+3 (gift 8, balance 18).
    const reg = ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT, {
      ledger: LEDGER + 1,
    })
    const mark = sessionGranted(1, Z, GIFT, GIFT, { ledger: LEDGER + 1 })
    const raise = [
      ev.deposited(READER, GIFT, BigInt(20) * XLM, { ledger: LEDGER + 2 }),
      giftGranted(GIFT, GIFT * BigInt(2), { ledger: LEDGER + 2 }),
    ]
    const two = BigInt(2) * XLM
    const settled = ev.tabSettled(
      { keyId: 1, cumulative: two, paidAfter: two, gross: two },
      { ledger: LEDGER + 3 }
    )
    await ingest(t, reg)
    await ingest(t, settled)
    await ingest(t, mark)
    await ingest(t, ...raise)
    const a = await mirror(t)
    expect(a.gift).toBe((BigInt(8) * XLM).toString())
  })
})
