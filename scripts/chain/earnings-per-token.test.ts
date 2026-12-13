/// <reference types="vite/client" />
/**
 * A writer's earnings by token. The cents of settled and of collected
 * balance tips are kept as a total and, for a row of more than one token, a
 * part per token: a claim in one token moves the cents of that token only.
 * A row of one token is stored and read as it was before the split.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import { roundCents } from '../../convex/lib/authorEarnings'
import {
  collectedCentsOf,
  creditCollected,
} from '../../convex/lib/chain/balanceFigures'
import { recountCollected } from '../../convex/lib/chain/balanceRecount'
import { ingestEvents } from '../../convex/lib/chain/indexerStore'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { tokenCodeOf } from '../../convex/lib/chain/tokens'
import {
  addLifetimeTotals,
  changedLifetimeFields,
  creditTokenCents,
  emptyLifetimeTotals,
  readLifetimeTotals,
  tabSettledOf,
  tokenCents,
  type CentsByToken,
  type LifetimeTotals,
} from '../../convex/lib/lifetimeEarnings'
import {
  EPOCH,
  LEDGER,
  READER,
  SESSION_PUBLIC,
  T0,
  TAB,
  TOKEN,
  WRITER,
  XLM,
  as,
  earnings,
  ev,
  modules,
  seed,
  tip,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

const USDC_TAB = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const LIST = `usdc:${USDC_TAB},xlm:${TAB}`
const ZERO = BigInt(0)
/** One step of the cents grid. */
const STEP = 0.0001

type Name = 'xlm' | 'usdc'
const CONTRACT = { xlm: TAB, usdc: USDC_TAB }
const SAC = { xlm: XLM_SAC, usdc: USDC_SAC }
const OTHER = { xlm: 'usdc', usdc: 'xlm' } as const

beforeEach(() => {
  vi.stubEnv('TOKEN_CONTRACT_ID', XLM_SAC)
  vi.stubEnv('BALANCE_CONTRACTS', LIST)
})

// ---------------------------------------------------------------------------
// One writer with tips from two balance contracts

const netOf = (gross: bigint) => gross - (gross * BigInt(250)) / BigInt(10_000)

async function world() {
  const t = convexTest(schema, modules)
  const s = await seed(t, { open: false })
  let ledger = LEDGER + 1

  const feed = (name: Name, ...events: RawRpcEvent[]) =>
    t.run((ctx) =>
      ingestEvents(ctx as never, {
        events: events.map((e) => ({ ...e, contractId: CONTRACT[name] })),
        roles: { tab: CONTRACT[name] },
        network: 'TESTNET',
        chainEpoch: EPOCH,
        now: Date.now(),
        inChainOrder: true,
      })
    )

  /** The app with this contract as its own, as a tip is sent today. */
  async function within(name: Name, act: () => Promise<unknown>) {
    const point = async (to: Name) => {
      vi.stubEnv('TAB_CONTRACT_ID', CONTRACT[to])
      vi.stubEnv('TOKEN_CONTRACT_ID', SAC[to])
      await t.run(async (ctx) => {
        const config = (await ctx.db.query('chainConfig').first())!
        await ctx.db.patch(config._id, {
          tabContractId: CONTRACT[to],
          tokenContractId: SAC[to],
        })
      })
    }
    await point(name)
    await act()
    await point('xlm')
  }

  const voucher = (name: Name) =>
    t.run(
      async (ctx) =>
        (await ctx.db.query('tabVouchers').collect()).find(
          (v) => v.tabContractId === CONTRACT[name]
        )!
    )

  // One account in each contract, with the same key id and public key.
  for (const name of ['xlm', 'usdc'] as const) {
    const ten = BigInt(10) * XLM
    await feed(name, ev.deposited(READER, ten, ten))
    await t.run(async (ctx) => {
      const account = (await ctx.db.query('tabAccounts').collect()).find(
        (a) => a.tabContractId === CONTRACT[name]
      )!
      await ctx.db.patch(account._id, {
        pendingKeys: [
          { publicKey: SESSION_PUBLIC, extractable: false, declaredAt: T0 },
        ],
      })
    })
    await feed(name, ev.keyRegistered(READER, 0))
  }

  return {
    t,
    s,
    /** A tip of `cents`, accepted and not paid yet. */
    tip: (name: Name, cents: number) =>
      within(name, () => tip(t, s, { cents })),
    /** Pays the pair up to `paid`, by default all of it. */
    async settle(name: Name, paid?: bigint) {
      const row = await voucher(name)
      const to = paid ?? BigInt(row.cumulative)
      const gross = to - BigInt(row.paidOnChain)
      const result = await feed(
        name,
        ev.tabSettled(
          {
            cumulative: BigInt(row.cumulative),
            paidAfter: to,
            gross,
            fee: gross - (netOf(to) - netOf(to - gross)),
          },
          { ledger: ledger++ }
        )
      )
      expect(result.byResult).toEqual({ done: 1 })
    },
    async claim(name: Name, amount: bigint) {
      const result = await feed(
        name,
        ev.claimed(WRITER, amount, { ledger: ledger++ })
      )
      expect(result.byResult).toEqual({ done: 1 })
    },
    net: async (name: Name) => netOf(BigInt((await voucher(name)).paidOnChain)),
    row: () => earningsOf(t, s),
  }
}

const earningsOf = async (t: T, s: Seeded) => (await earnings(t, s.authorId))!

/**
 * The cents of each token, read from the row; checks that the totals are
 * their sums.
 */
function split(row: Doc<'authorEarnings'>) {
  const collected = collectedCentsOf(row)
  const of = (token: string) => ({
    earned: tabSettledOf(row, token).cents,
    collected: tokenCents(collected, token),
  })
  const parts = { xlm: of(XLM_SAC), usdc: of(USDC_SAC) }
  expect(roundCents(parts.xlm.earned + parts.usdc.earned)).toBe(
    row.tabEarnedCents ?? 0
  )
  expect(roundCents(parts.xlm.collected + parts.usdc.collected)).toBe(
    row.tabCollectedCents ?? 0
  )
  return parts
}

/** The row without what the clock and the database add. */
function moneyOf(row: Doc<'authorEarnings'>) {
  const { _id, _creationTime, userId, createdAt, updatedAt, ...rest } = row
  const { lastTipAt, lifetimeTotalsAt, ...money } = rest
  void [_id, _creationTime, userId, createdAt, updatedAt, lastTipAt]
  expect(lifetimeTotalsAt).toBeDefined()
  return money
}

describe('a claim', () => {
  it.each(['usdc', 'xlm'] as const)(
    'moves the cents of its own token only, %s first',
    async (first) => {
      const w = await world()
      const second = OTHER[first]
      // 10 cents in XLM and 30 cents in USDC: 9.75 and 29.25 for the writer.
      await w.tip('xlm', 10)
      await w.tip('usdc', 30)
      await w.settle('xlm')
      await w.settle('usdc')
      const earned = { xlm: 9.75, usdc: 29.25 }
      expect(split(await w.row())).toEqual({
        xlm: { earned: 9.75, collected: 0 },
        usdc: { earned: 29.25, collected: 0 },
      })

      await w.claim(first, await w.net(first))
      const once = await w.row()
      expect(once.tabEarnedCents).toBe(39)
      expect(once.tabCollectedCents).toBe(earned[first])
      expect(once.collectedBaseUnits).toEqual({
        [SAC[first]]: (await w.net(first)).toString(),
      })
      expect(split(once)).toMatchObject({
        [first]: { collected: earned[first] },
        [second]: { earned: earned[second], collected: 0 },
      })

      await w.claim(second, await w.net(second))
      const twice = await w.row()
      expect(twice.tabCollectedCents).toBe(39)
      expect(split(twice)).toEqual({
        xlm: { earned: 9.75, collected: 9.75 },
        usdc: { earned: 29.25, collected: 29.25 },
      })
    }
  )

  it('of a part moves that part of its own cents, and later tips of either token add to their own', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.tip('usdc', 30)
    await w.settle('usdc')
    await w.settle('xlm')
    const net = await w.net('usdc')
    await w.claim('usdc', net / BigInt(3))
    const third = roundCents((29.25 * Number(net / BigInt(3))) / Number(net))
    expect(split(await w.row())).toEqual({
      xlm: { earned: 9.75, collected: 0 },
      usdc: { earned: 29.25, collected: third },
    })
    await w.tip('xlm', 20)
    await w.settle('xlm')
    await w.tip('usdc', 10)
    await w.settle('usdc')
    await w.claim('xlm', await w.net('xlm'))
    expect(split(await w.row())).toEqual({
      xlm: { earned: 29.25, collected: 29.25 },
      usdc: { earned: 39, collected: third },
    })
    await w.claim('usdc', (await w.net('usdc')) - net / BigInt(3))
    expect(split(await w.row()).usdc).toEqual({ earned: 39, collected: 39 })
  })

  it.each(['usdc', 'xlm'] as const)(
    'seen before its settlement waits for a payment of its own token: %s',
    async (name) => {
      const w = await world()
      const other = OTHER[name]
      await w.tip(name, 10)
      await w.tip(other, 30)
      await w.claim(name, netOf(XLM / BigInt(10)))
      await w.settle(other)
      const waiting = await w.row()
      expect(split(waiting)).toMatchObject({
        [name]: { earned: 0, collected: 0 },
        [other]: { earned: 29.25, collected: 0 },
      })
      expect(waiting.tabAheadBaseUnits).toEqual({
        [SAC[name]]: netOf(XLM / BigInt(10)).toString(),
      })
      // The other token is collected first, so its part is the one with no
      // key when the waiting claim is matched.
      await w.claim(other, await w.net(other))
      await w.settle(name)
      const matched = await w.row()
      expect(split(matched)).toMatchObject({
        [name]: { earned: 9.75, collected: 9.75 },
        [other]: { earned: 29.25, collected: 29.25 },
      })
      expect(matched.tabAheadBaseUnits).toEqual({
        [SAC[name]]: '0',
        [SAC[other]]: '0',
      })
    }
  )

  it('keeps the sums a writer sees: every token in cents, the exact amount in XLM', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.tip('usdc', 30)
    await w.settle('xlm')
    await w.settle('usdc')
    await w.claim('usdc', await w.net('usdc'))
    const mine = await as(w.t, w.s.authorId).query(api.earnings.mine, {})
    expect(mine).toMatchObject({
      availableCents: 9.75,
      collectedCents: 29.25,
      totalCents: 39,
      baseUnits: {
        token: 'XLM',
        available: (await w.net('xlm')).toString(),
        collected: '0',
      },
      figures: { settledCents: 39, tabCollectedCents: 29.25 },
    })
  })
})

// ---------------------------------------------------------------------------

describe('a row of one token', () => {
  /** One contract, no list, and one settled tip of 100 cents. */
  async function oneContract(before: Partial<Doc<'authorEarnings'>> = {}) {
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    let ledger = LEDGER + 1
    const feed = (event: RawRpcEvent) =>
      t.mutation(internal.chain.indexer.ingestBackfill, {
        inChainOrder: true,
        events: [event],
      })
    const patch = async (fields: Partial<Doc<'authorEarnings'>>) => {
      const row = await earningsOf(t, s)
      await t.run((ctx) => ctx.db.patch(row._id, fields))
    }
    await tip(t, s, { cents: 100 })
    await patch(before)
    const gross = XLM
    await feed(
      ev.tabSettled(
        { cumulative: gross, paidAfter: gross, gross, fee: BigInt(250_000) },
        { ledger: ledger++ }
      )
    )
    return {
      s,
      patch,
      claim: (amount: bigint) =>
        feed(ev.claimed(WRITER, amount, { ledger: ledger++ })),
      money: async () => moneyOf(await earningsOf(t, s)),
    }
  }

  /** The whole row after `claimed` of the tip's 9,750,000 units is claimed. */
  const stored = (
    s: Seeded,
    claimed: bigint,
    cents: { earned: number; collected: number }
  ) => ({
    availableBalanceCents: 97.5,
    availableBalanceUsd: 0.975,
    collectedBaseUnits: { [XLM_SAC]: claimed.toString() },
    earnedBaseUnits: { [XLM_SAC]: '9750000' },
    monthlyEarnings: { '2026-12': 0.975 },
    pendingBalanceCents: 0,
    pendingBalanceUsd: 0,
    pendingBaseUnits: { [XLM_SAC]: '0' },
    tabAheadBaseUnits: { [XLM_SAC]: '0' },
    tabCollectedAppliedBaseUnits: { [XLM_SAC]: claimed.toString() },
    tabCollectedCents: cents.collected,
    tabEarnedCents: cents.earned,
    tabMatchedBaseUnits: { [XLM_SAC]: claimed.toString() },
    tabPendingCents: 0,
    tabPendingCount: 0,
    tabSettledBaseUnits: { [XLM_SAC]: '9750000' },
    tabTipCount: 1,
    tipCount: 1,
    topArticles: [
      {
        articleId: s.articleId,
        earnings: 0.975,
        tipCount: 1,
        title: 'on-writing-well',
      },
    ],
    totalEarnedCents: 97.5,
    totalEarnedUsd: 0.975,
    v1EarnedCents: 0,
    v1ShareStroops: '0',
    v1TipCount: 0,
    v1UnpricedTipCount: 0,
    walletEarnedBaseUnits: {},
    withdrawnCents: 0,
    withdrawnUsd: 0,
  })

  it('is stored and read as before the split', async () => {
    const w = await oneContract()
    await w.claim(BigInt(3_250_000))
    expect(await w.money()).toStrictEqual(
      stored(w.s, BigInt(3_250_000), { earned: 97.5, collected: 32.5 })
    )
  })

  // Rows whose cents no units account for. Every literal here is what the
  // ledger stored before the split, claim by claim.
  const QUARTER = BigInt(2_437_500)
  const WHOLE = BigInt(9_750_000)
  const earnedOnly = { tabEarnedCents: 390, tabSettledBaseUnits: undefined }
  const collected = (cents: number) => ({
    tabCollectedCents: cents,
    tabMatchedBaseUnits: undefined,
  })
  it.each([
    {
      shape: 'earned cents and no settled units',
      before: earnedOnly,
      after: {},
      earned: 487.5,
      quarter: 121.875,
    },
    {
      shape: 'some collected cents and no matched units',
      before: {},
      after: collected(40),
      earned: 97.5,
      quarter: 54.375,
    },
    {
      shape: 'all cents collected and no matched units',
      before: {},
      after: collected(97.5),
      earned: 97.5,
      quarter: 97.5,
    },
    {
      shape: 'both kinds of cents and no units',
      before: { ...earnedOnly, ...collected(40) },
      after: {},
      earned: 487.5,
      quarter: 151.875,
    },
  ])(
    'with $shape is stored as before the split, after a whole claim and after a part',
    async ({ before, after, earned, quarter }) => {
      const whole = await oneContract(before)
      await whole.patch(after)
      await whole.claim(WHOLE)
      expect(await whole.money()).toStrictEqual(
        stored(whole.s, WHOLE, { earned, collected: earned })
      )

      const part = await oneContract(before)
      await part.patch(after)
      await part.claim(QUARTER)
      expect(await part.money()).toStrictEqual(
        stored(part.s, QUARTER, { earned, collected: quarter })
      )
      await part.claim(WHOLE - QUARTER)
      expect(await part.money()).toStrictEqual(
        stored(part.s, WHOLE, { earned, collected: earned })
      )
    }
  )

  it('from before the split reads whole, and the first USDC tip takes none of it', async () => {
    const w = await world()
    await w.tip('xlm', 40)
    await w.settle('xlm')
    await w.claim('xlm', (await w.net('xlm')) / BigInt(2))
    const old = await w.row()
    expect(old).not.toHaveProperty('tabEarnedCentsByToken')
    expect(old).not.toHaveProperty('tabCollectedCentsByToken')
    expect(split(old)).toEqual({
      xlm: { earned: 39, collected: 19.5 },
      usdc: { earned: 0, collected: 0 },
    })
    await w.tip('usdc', 10)
    await w.settle('usdc')
    await w.claim('usdc', await w.net('usdc'))
    const both = await w.row()
    expect(split(both)).toEqual({
      xlm: { earned: 39, collected: 19.5 },
      usdc: { earned: 9.75, collected: 9.75 },
    })
    expect(both.tabEarnedCentsByToken).toEqual({ [USDC_SAC]: 9.75 })
    expect(both.tabCollectedCentsByToken).toEqual({ [USDC_SAC]: 9.75 })
  })
})

describe('cents that no token of the row accounts for', () => {
  it.each(['usdc', 'xlm'] as const)(
    'go to the first token credited, and the second gets its own part: %s first',
    async (first) => {
      const w = await world()
      const second = OTHER[first]
      await w.tip(first, 10)
      await w.tip(second, 30)
      const { _id } = await w.row()
      await w.t.run((ctx) =>
        ctx.db.patch(_id, {
          tabEarnedCents: 390,
          tabSettledBaseUnits: undefined,
          tabCollectedCents: 200,
          tabMatchedBaseUnits: undefined,
        })
      )

      await w.settle(first)
      const settled = await w.row()
      expect(settled.tabEarnedCents).toBe(399.75)
      expect(settled).not.toHaveProperty('tabEarnedCentsByToken')
      expect(tabSettledOf(settled, SAC[first]).cents).toBe(399.75)
      expect(tabSettledOf(settled, SAC[second]).cents).toBe(0)

      await w.claim(first, await w.net(first))
      const claimed = await w.row()
      expect(split(claimed)).toEqual({
        [first]: { earned: 399.75, collected: 399.75 },
        [second]: { earned: 0, collected: 0 },
      })
      expect(claimed).not.toHaveProperty('tabCollectedCentsByToken')

      await w.settle(second)
      const both = await w.row()
      expect(split(both)).toEqual({
        [first]: { earned: 399.75, collected: 399.75 },
        [second]: { earned: 29.25, collected: 0 },
      })
      expect(both.tabEarnedCentsByToken).toEqual({ [SAC[second]]: 29.25 })

      await w.claim(second, await w.net(second))
      const done = await w.row()
      expect(split(done)).toEqual({
        [first]: { earned: 399.75, collected: 399.75 },
        [second]: { earned: 29.25, collected: 29.25 },
      })
      expect(done).toMatchObject({
        tabEarnedCents: 429,
        tabCollectedCents: 429,
        tabCollectedCentsByToken: { [SAC[second]]: 29.25 },
      })
    }
  )
})

// ---------------------------------------------------------------------------
// Recounts and rebuilds

describe('a recount', () => {
  async function mixed() {
    const w = await world()
    await w.tip('usdc', 30)
    await w.tip('xlm', 10)
    await w.settle('usdc')
    await w.settle('xlm')
    return w
  }
  const recounts = {
    'of a writer with few receipts': (w: Awaited<ReturnType<typeof world>>) =>
      w.t.mutation(internal.balanceBackfill.start, {}),
    'of a writer with many receipts': (w: Awaited<ReturnType<typeof world>>) =>
      w.t.mutation(internal.balanceBackfill.writerPages, {
        userId: w.s.authorId,
        receipts: null,
        after: { cursor: null, done: true },
      }),
  }

  it.each(Object.entries(recounts))(
    '%s gives the parts of the live path after full claims',
    async (_name, recount) => {
      const w = await mixed()
      await w.claim('xlm', await w.net('xlm'))
      const live = split(await w.row())
      expect(live).toEqual({
        xlm: { earned: 9.75, collected: 9.75 },
        usdc: { earned: 29.25, collected: 0 },
      })
      await recount(w)
      await w.t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(split(await w.row())).toEqual(live)
      await w.claim('usdc', await w.net('usdc'))
      await recount(w)
      await w.t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(split(await w.row())).toEqual({
        xlm: { earned: 9.75, collected: 9.75 },
        usdc: { earned: 29.25, collected: 29.25 },
      })
    }
  )

  it.each(Object.entries(recounts))(
    '%s fills in every token of a row with no collected figures yet',
    async (_name, recount) => {
      const w = await mixed()
      await w.claim('usdc', await w.net('usdc'))
      await w.claim('xlm', await w.net('xlm'))
      const live = split(await w.row())
      await w.t.run(async (ctx) => {
        const row = (await ctx.db
          .query('authorEarnings')
          .withIndex('by_user', (q) => q.eq('userId', w.s.authorId))
          .first())!
        await ctx.db.patch(row._id, {
          tabCollectedCents: undefined,
          tabCollectedCentsByToken: undefined,
          tabMatchedBaseUnits: undefined,
          tabAheadBaseUnits: undefined,
          tabCollectedAppliedBaseUnits: undefined,
        })
      })
      await recount(w)
      await w.t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(split(await w.row())).toEqual(live)
      expect(live.usdc.collected).toBe(29.25)
      expect(live.xlm.collected).toBe(9.75)
    }
  )

  // Every claim rounds its cents once, by half a grid step at most, and the
  // recount rounds each token once: with every tip settled before the first
  // claim, `claims` claims are at most `claims + 1` half steps apart.
  it('is within half a grid step per rounding of the live path after partial claims', async () => {
    const w = await mixed()
    const claims = 5
    for (let i = 0; i < claims; i += 1) {
      await w.claim('usdc', BigInt(123_457 + i * 7_919))
      await w.claim('xlm', BigInt(31_337 + i * 1_009))
    }
    const live = split(await w.row())
    await recounts['of a writer with few receipts'](w)
    await w.t.finishAllScheduledFunctions(vi.runAllTimers)
    const again = split(await w.row())
    for (const name of ['xlm', 'usdc'] as const) {
      expect(again[name].earned).toBe(live[name].earned)
      expect(live[name].collected).toBeGreaterThan(0)
      expect(
        Math.abs(again[name].collected - live[name].collected)
      ).toBeLessThanOrEqual(((claims + 1) * STEP) / 2 + 1e-9)
    }
  })

  it('repairs parts and units that nothing accounts for', async () => {
    const w = await mixed()
    await w.claim('usdc', await w.net('usdc'))
    const live = split(await w.row())
    await w.t.run(async (ctx) => {
      const row = (await ctx.db
        .query('authorEarnings')
        .withIndex('by_user', (q) => q.eq('userId', w.s.authorId))
        .first())!
      await ctx.db.patch(row._id, {
        tabCollectedCents: 77,
        tabCollectedCentsByToken: { [USDC_SAC]: 5, [TOKEN]: 12 },
        tabMatchedBaseUnits: { [XLM_SAC]: '400', [TOKEN]: '9' },
      })
      await recountCollected(ctx, w.s.authorId, XLM_SAC, Date.now())
    })
    const row = await w.row()
    expect(split(row)).toEqual(live)
    expect(row.tabCollectedCents).toBe(29.25)
    expect(row).not.toHaveProperty('tabCollectedCentsByToken')
    expect(row.tabMatchedBaseUnits).toEqual({
      [USDC_SAC]: (await w.net('usdc')).toString(),
      [XLM_SAC]: '0',
      [TOKEN]: '0',
    })
  })

  it.each(['usdc', 'xlm'] as const)(
    'a corrected collected total changes the cents of its own token only: %s',
    async (name) => {
      const w = await mixed()
      await w.claim('usdc', await w.net('usdc'))
      await w.claim('xlm', await w.net('xlm'))
      await w.t.run(async (ctx) => {
        const claim = (await ctx.db.query('tabClaims').collect()).find(
          (c) => c.token === SAC[name]
        )!
        await ctx.db.patch(claim._id, {
          amount: (BigInt(claim.amount) / BigInt(2)).toString(),
        })
      })
      const before = split(await w.row())
      const result = await w.t.mutation(
        internal.chain.tabClaims.recomputeCollected,
        { apply: true }
      )
      expect(result.differences.map((d) => d.token)).toEqual([SAC[name]])
      const after = split(await w.row())
      expect(after[OTHER[name]]).toEqual(before[OTHER[name]])
      expect(after[name].collected).toBe(roundCents(before[name].earned / 2))
    }
  )
})

describe('a rebuild of the lifetime totals', () => {
  async function rebuild(w: Awaited<ReturnType<typeof world>>) {
    vi.stubEnv('EARNINGS_TOTALS_REBUILD_ENABLED', 'true')
    await w.t.action(internal.earningsTotalsBackfill.run, {})
  }

  it('gives the parts of the live path, whatever token came first', async () => {
    const w = await world()
    // Sent in one order, paid in the other: the live row and its history
    // meet the tokens in different orders.
    await w.tip('xlm', 10)
    await w.tip('usdc', 30)
    await w.settle('usdc')
    await w.settle('xlm')
    const live = await w.row()
    expect(live.tabEarnedCentsByToken).toEqual({ [XLM_SAC]: 9.75 })
    const dry = await w.t.action(internal.earningsTotalsBackfill.dryRun, {})
    expect(
      dry.rows.find((r) => r.userId === w.s.authorId)!.changedFields
    ).toEqual([])

    await w.t.action(internal.earningsTotalsBackfill.reset, {
      mode: 'restart',
    })
    await rebuild(w)
    const rebuilt = await w.row()
    expect(rebuilt.tabEarnedCentsByToken).toEqual({ [USDC_SAC]: 29.25 })
    expect(split(rebuilt)).toEqual(split(live))
  })

  it('in progress takes a live credit to a row of two tokens as a finished one does', async () => {
    const run = async (when: 'during' | 'after') => {
      const w = await world()
      await w.tip('xlm', 10)
      await w.tip('usdc', 30)
      await w.settle('usdc')
      await w.settle('xlm')
      await w.tip('xlm', 20)
      await w.tip('usdc', 40)
      await w.t.action(internal.earningsTotalsBackfill.reset, {
        mode: 'restart',
      })
      const { _id: id } = await w.row()
      const step = () =>
        w.t.mutation(internal.earningsTotalsBackfill.rebuildStep, { id })
      const pay = async () => {
        await w.settle('xlm')
        await w.settle('usdc')
      }
      // The first step reads every tip, so the credits are to tips it has read.
      expect(await step()).toBe('more')
      if (when === 'during') await pay()
      let steps = 0
      while ((await step()) === 'more') expect(steps++).toBeLessThan(10)
      if (when === 'after') await pay()
      const row = await w.row()
      expect(row.lifetimeRebuild).toBeUndefined()
      return split(row)
    }
    const during = await run('during')
    expect(during).toEqual({
      xlm: { earned: 29.25, collected: 0 },
      usdc: { earned: 68.25, collected: 0 },
    })
    expect(await run('after')).toEqual(during)
  })

  it('clears a split its history does not have, and a removal clears it too', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.settle('xlm')
    const stale = () =>
      w.t.run(async (ctx) => {
        const row = (await ctx.db
          .query('authorEarnings')
          .withIndex('by_user', (q) => q.eq('userId', w.s.authorId))
          .first())!
        await ctx.db.patch(row._id, {
          tabEarnedCentsByToken: { [USDC_SAC]: 4 },
        })
      })
    await stale()
    const dry = await w.t.action(internal.earningsTotalsBackfill.dryRun, {})
    expect(
      dry.rows.find((r) => r.userId === w.s.authorId)!.changedFields
    ).toEqual(['tabEarnedCentsByToken'])
    await w.t.action(internal.earningsTotalsBackfill.reset, {
      mode: 'restart',
    })
    await rebuild(w)
    expect(await w.row()).not.toHaveProperty('tabEarnedCentsByToken')
    expect(split(await w.row()).xlm.earned).toBe(9.75)
    await stale()
    await w.t.action(internal.earningsTotalsBackfill.reset, { mode: 'remove' })
    expect(await w.row()).not.toHaveProperty('tabEarnedCentsByToken')
  })
})

// ---------------------------------------------------------------------------
// The rule, on its own

/** A seeded sequence of numbers in [0, 1) (mulberry32). */
function sequence(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let x = Math.imul(a ^ (a >>> 15), 1 | a)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296
  }
}

/**
 * Cents as a credit can carry them. A part payment of a tip leaves any
 * multiple of 0.0001, so tenths and fifths of a cent occur, and so does a
 * payment too small for one step: units with no cents.
 */
function amount(next: () => number): { cents: number; units: string } {
  const kind = Math.floor(next() * 5)
  const cents =
    kind === 0
      ? 0
      : kind === 1
        ? 0.1
        : kind === 2
          ? 0.2
          : kind === 3
            ? roundCents(STEP * (1 + Math.floor(next() * 9)))
            : roundCents(next() * 50_000)
  return { cents, units: String(1 + Math.floor(next() * 1e9)) }
}

const credit = (token: string, a: ReturnType<typeof amount>) => ({
  tabTipCount: 1,
  tabEarnedCents: a.cents,
  tabSettledBaseUnits: { [token]: a.units },
})

const earnedOf = (t: LifetimeTotals): CentsByToken => ({
  total: t.tabEarnedCents,
  byToken: t.tabEarnedCentsByToken,
  units: t.tabSettledBaseUnits,
})

describe('cents by token', () => {
  it('splits rows of three tokens right after every credit', () => {
    const next = sequence(20_261_214)
    const tokens = ['A', 'B', 'C']
    for (let row = 0; row < 400; row += 1) {
      // Every other row starts with cents and no units: the first token's.
      const old = row % 2 ? roundCents(next() * 50_000) : 0
      let totals = { ...emptyLifetimeTotals(), tabEarnedCents: old }
      const want: Record<string, number> = { A: 0, B: 0, C: 0 }
      for (let i = 0; i < 30; i += 1) {
        const token = tokens[Math.floor(next() * 3)]!
        const a = amount(next)
        totals = addLifetimeTotals(totals, credit(token, a))
        if (i === 0) want[token] = old
        want[token] = roundCents(want[token]! + a.cents)
        const state = earnedOf(totals)
        const got = Object.fromEntries(
          tokens.map((each) => [each, tokenCents(state, each)])
        )
        expect(got, `row ${row}, credit ${i}`).toEqual(want)
        expect(
          roundCents(tokens.reduce((sum, each) => sum + got[each]!, 0))
        ).toBe(totals.tabEarnedCents)
      }
    }
  })

  it('keeps rows of one token field for field, with no split', () => {
    const next = sequence(7)
    for (let row = 0; row < 400; row += 1) {
      // Every other row starts with cents and no units, of either kind.
      const old = () => (row % 2 ? roundCents(next() * 50_000) : 0)
      let totals = { ...emptyLifetimeTotals(), tabEarnedCents: old() }
      const before = { tips: 0, cents: totals.tabEarnedCents, units: ZERO }
      let collected = collectedCentsOf({ tabCollectedCents: old() })
      for (let i = 0; i < 30; i += 1) {
        const c = amount(next)
        // How a collect moved the total before the split.
        const total = roundCents(collected.total + c.cents)
        expect(tokenCents(collected, 'A')).toBe(collected.total)
        const moved = creditCollected(collected, 'A', c.cents)
        expect(moved).toStrictEqual({ tabCollectedCents: total })
        collected = collectedCentsOf({
          ...moved,
          tabMatchedBaseUnits: {
            A: (BigInt(collected.units?.A ?? '0') + BigInt(c.units)).toString(),
          },
        })

        const a = amount(next)
        totals = addLifetimeTotals(totals, credit('A', a))
        // How the totals added a credit before the split.
        before.tips += 1
        before.cents = roundCents(before.cents + a.cents)
        before.units += BigInt(a.units)
        expect(totals).toStrictEqual({
          ...emptyLifetimeTotals(),
          tabTipCount: before.tips,
          tabEarnedCents: before.cents,
          tabSettledBaseUnits: { A: before.units.toString() },
        })
        expect(tokenCents(earnedOf(totals), 'A')).toBe(before.cents)
      }
    }
  })

  it('a new token reads nothing while another holds cents with no key', () => {
    const old = { total: 390, units: { A: '39000000' } }
    expect(tokenCents(old, 'A')).toBe(390)
    expect(tokenCents(old, 'B')).toBe(0)
  })

  it('a token with units and no cents yet keeps the next token apart', () => {
    const dust = { total: 0, units: { A: '1' } }
    const credited = creditTokenCents(dust, 'B', 9.75)
    expect(credited).toEqual({ total: 9.75, byToken: { B: 9.75 } })
    const state = { ...credited, units: { A: '1', B: '975000' } }
    expect(tokenCents(state, 'A')).toBe(0)
    expect(tokenCents(state, 'B')).toBe(9.75)
  })

  it('cents with no units read whole for every token until one is credited', () => {
    const old = { total: 390 }
    expect(tokenCents(old, 'A')).toBe(390)
    expect(tokenCents(old, 'B')).toBe(390)
    const credited = creditTokenCents(old, 'B', 9.75)
    expect(credited).toStrictEqual({ total: 399.75, byToken: undefined })
    const state = { ...credited, units: { B: '975000' } }
    expect(tokenCents(state, 'B')).toBe(399.75)
    expect(tokenCents(state, 'A')).toBe(0)
  })

  it('a row with units of two tokens and no split reads whole for both', () => {
    const row = { total: 19.5, units: { A: '975000', B: '975000' } }
    expect(tokenCents(row, 'A')).toBe(19.5)
    expect(tokenCents(row, 'B')).toBe(19.5)
  })

  it('never reads below zero', () => {
    const row = { total: 1, byToken: { B: 2 }, units: { A: '1', B: '1' } }
    expect(tokenCents(row, 'A')).toBe(0)
  })

  it('two rows differ in their split only when the cents of a token do', () => {
    const add = (...order: [string, number][]) =>
      order.reduce(
        (totals, [token, cents]) =>
          addLifetimeTotals(totals, credit(token, { cents, units: '5' })),
        emptyLifetimeTotals()
      )
    const ab = add(['A', 1], ['B', 2])
    expect(changedLifetimeFields(ab, add(['B', 2], ['A', 1]))).toEqual([])
    expect(changedLifetimeFields(ab, add(['A', 2], ['B', 1]))).toEqual([
      'tabEarnedCentsByToken',
    ])
    expect(readLifetimeTotals(null)).toStrictEqual(emptyLifetimeTotals())
  })
})

// ---------------------------------------------------------------------------

describe('the token of an activity row', () => {
  it('is the token of the tip, with any list setting', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    vi.setSystemTime(Date.now() + 1_000)
    await w.tip('usdc', 30)
    const tokens = async () =>
      (
        await as(w.t, w.s.authorId).query(api.activity.mine, {
          role: 'writer',
          paginationOpts: { numItems: 10, cursor: null },
        })
      ).page.map((e) => [e.amountCents, e.baseUnits.token])
    for (const list of [LIST, '', 'usdc']) {
      vi.stubEnv('BALANCE_CONTRACTS', list)
      expect(await tokens(), list).toEqual([
        [30, 'USDC'],
        [10, 'XLM'],
      ])
    }
  })

  it('is XLM for a token contract the registry does not know', async () => {
    vi.stubEnv('TOKEN_CONTRACT_ID', TOKEN)
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10 })
    const { page } = await as(t, s.readerId).query(api.activity.mine, {
      role: 'reader',
      paginationOpts: { numItems: 10, cursor: null },
    })
    expect(page.map((e) => e.baseUnits.token)).toEqual(['XLM'])
    expect(tokenCodeOf('TESTNET', TOKEN)).toBe('XLM')
    expect(tokenCodeOf('TESTNET', undefined)).toBe('XLM')
    expect(tokenCodeOf('TESTNET', USDC_SAC)).toBe('USDC')
    expect(tokenCodeOf('MAINNET', USDC_SAC)).toBe('XLM')
  })
})
