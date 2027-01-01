/// <reference types="vite/client" />
/**
 * A writer's earnings by token. The cents of settled and of collected
 * balance tips are kept as a total and a part for each token other than that
 * of the deployment's own balance contract (XLM here): a claim in one token
 * moves the cents of that token only. With one balance contract, everything
 * is stored and read as it was before the split.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import { roundCents } from '../../convex/lib/authorEarnings'
import { collectedCentsOf } from '../../convex/lib/chain/balanceFigures'
import {
  RECOUNT_PAGE,
  recountCollected,
  recountWriter,
} from '../../convex/lib/chain/balanceRecount'
import { ingestEvents } from '../../convex/lib/chain/indexerStore'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  defaultToken,
  deploymentTokens,
  holdsSeveralTokens,
  listedBalanceContract,
  primaryToken,
  tokenCodeOf,
} from '../../convex/lib/chain/tokens'
import {
  addLifetimeTotals,
  changedLifetimeFields,
  creditTokenCents,
  emptyLifetimeTotals,
  readLifetimeTotals,
  settledCentsOf,
  tokenCents,
  type CentsByToken,
} from '../../convex/lib/lifetimeEarnings'
import { applyV2TipEarnings } from '../../convex/lib/v2Earnings'
import { earningsViewOf } from '../../lib/payments/views'
import { withdrawalMoney } from '../../lib/pocket/withdrawal'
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
  useVectorClientRefs,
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
// One writer with tips from the balance contracts of a deployment

const netOf = (gross: bigint) => gross - (gross * BigInt(250)) / BigInt(10_000)

const NAMES = ['xlm', 'usdc'] as const

async function world(names: readonly Name[] = NAMES) {
  if (names.length === 1) vi.stubEnv('BALANCE_CONTRACTS', '')
  const t = convexTest(schema, modules)
  const s = await seed(t, { open: false, requests: true })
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
  for (const name of names) {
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
    tip: (name: Name, cents: number, requestId?: string) =>
      within(name, () => tip(t, s, { cents, requestId })),
    feed,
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
      const event = ev.claimed(WRITER, amount, { ledger: ledger++ })
      const result = await feed(name, event)
      expect(result.byResult).toEqual({ done: 1 })
      return event
    },
    net: async (name: Name) => netOf(BigInt((await voucher(name)).paidOnChain)),
    row: () => earningsOf(t, s),
    async patch(fields: Partial<Doc<'authorEarnings'>>) {
      const { _id } = await earningsOf(t, s)
      await t.run((ctx) => ctx.db.patch(_id, fields))
    },
    mine: async () => (await as(t, s.authorId).query(api.earnings.mine, {}))!,
    async recount() {
      await t.mutation(internal.balanceBackfill.start, {})
      await t.finishAllScheduledFunctions(vi.runAllTimers)
    },
    /** The lifetime totals again from history. */
    async rebuild() {
      vi.stubEnv('EARNINGS_TOTALS_REBUILD_ENABLED', 'true')
      await t.action(internal.earningsTotalsBackfill.reset, {
        mode: 'restart',
      })
      await t.action(internal.earningsTotalsBackfill.run, {})
    },
  }
}
type World = Awaited<ReturnType<typeof world>>

const earningsOf = async (t: T, s: Seeded) => (await earnings(t, s.authorId))!

/**
 * The cents of each token, read from the row; checks that the totals are
 * their sums.
 */
function split(row: Doc<'authorEarnings'>) {
  const settled = settledCentsOf(row)
  const collected = collectedCentsOf(row)
  const of = (token: string) => ({
    earned: tokenCents(settled, token, XLM_SAC),
    collected: tokenCents(collected, token, XLM_SAC),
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

/** Every leaf of `value` by its path, with the ids of rows and events left out. */
function flat(value: unknown): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (at: string, v: unknown) => {
    if (v && typeof v === 'object' && Object.keys(v).length > 0)
      for (const [key, each] of Object.entries(v))
        walk(at ? `${at}.${key}` : key, each)
    else
      out.set(
        at,
        (JSON.stringify(v) ?? 'undefined')
          .replace(/\d{12,}([a-zA-Z]+)/g, '<$1>')
          .replace(/\d{19}-\d{10}/g, '<event>')
      )
  }
  walk('', value)
  return out
}

/** What a step added, changed and removed, in the order of the paths. */
function changes(before: Map<string, string>, now: Map<string, string>) {
  return [...new Set([...before.keys(), ...now.keys()])]
    .sort()
    .filter((path) => before.get(path) !== now.get(path))
    .map((path) =>
      now.has(path) ? `${path} = ${now.get(path)}` : `${path} removed`
    )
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

  it('is listed in its own token, and each token’s list adds up to what was collected in it', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.tip('usdc', 30)
    await w.settle('usdc')
    await w.settle('xlm')
    const net = await w.net('usdc')
    await w.claim('usdc', net / BigInt(3))
    await w.claim('xlm', await w.net('xlm'))
    await w.claim('usdc', net - net / BigInt(3))
    const { newest, more } = (await w.mine()).moves
    expect(more).toBe(false)
    expect(newest.map((move) => move.token).sort()).toEqual([
      'USDC',
      'USDC',
      'XLM',
    ])
    const { collectedBaseUnits } = await w.row()
    for (const [code, sac] of [
      ['XLM', XLM_SAC],
      ['USDC', USDC_SAC],
    ])
      expect(
        newest
          .filter((move) => move.token === code)
          .reduce((sum, move) => sum + BigInt(move.baseUnits), BigInt(0))
      ).toBe(BigInt(collectedBaseUnits![sac!]!))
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

  it('shows a writer the sums, the exact amount in XLM and the cents of each token', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.tip('usdc', 30)
    await w.settle('xlm')
    await w.settle('usdc')
    const xlm = {
      token: 'XLM',
      settledCents: 9.75,
      collectedCents: 0,
      availableCents: 9.75,
    }
    // Both ready and neither claimed: the sum is of both, the exact amount is
    // the XLM alone.
    expect(await w.mine()).toMatchObject({
      availableCents: 39,
      collectedCents: 0,
      totalCents: 39,
      baseUnits: {
        token: 'XLM',
        available: (await w.net('xlm')).toString(),
        collected: '0',
      },
      byToken: [
        xlm,
        {
          token: 'USDC',
          settledCents: 29.25,
          collectedCents: 0,
          availableCents: 29.25,
        },
      ],
    })
    await w.claim('usdc', await w.net('usdc'))
    expect(await w.mine()).toMatchObject({
      availableCents: 9.75,
      collectedCents: 29.25,
      totalCents: 39,
      baseUnits: {
        token: 'XLM',
        available: (await w.net('xlm')).toString(),
        collected: '0',
      },
      figures: { settledCents: 39, tabCollectedCents: 29.25 },
      byToken: [
        xlm,
        {
          token: 'USDC',
          settledCents: 29.25,
          collectedCents: 29.25,
          availableCents: 0,
        },
      ],
    })
  })

  it('reach the screen with no dollars beside the XLM while they count both', async () => {
    const w = await world()
    const read = async () => {
      const view = earningsViewOf({
        signedIn: true,
        earnings: await w.mine(),
        now: Date.now(),
      })
      const xlm = (await w.net('xlm')).toString()
      // What can be withdrawn is read as ever, whatever the dollars count.
      expect(view.exact).toMatchObject({ token: 'XLM', available: xlm })
      return withdrawalMoney(view, xlm)
    }
    await w.tip('xlm', 10)
    await w.settle('xlm')
    expect((await read())?.cents).toBe(9.75)
    await w.tip('usdc', 30)
    await w.settle('usdc')
    expect((await w.mine()).availableCents).toBe(39)
    expect(await read()).toBeNull()
    // The USDC is withdrawn: the dollars are of the XLM alone again.
    await w.claim('usdc', await w.net('usdc'))
    expect((await read())?.cents).toBe(9.75)
  })

  it('and a payment drop a split that holds no cents', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.settle('xlm')
    await w.tip('xlm', 20)
    const empty = { [USDC_SAC]: 0 }
    await w.patch({
      tabEarnedCentsByToken: empty,
      tabCollectedCentsByToken: empty,
    })
    await w.settle('xlm')
    expect(await w.row()).not.toHaveProperty('tabEarnedCentsByToken')
    await w.claim('xlm', await w.net('xlm'))
    const row = await w.row()
    expect(row).not.toHaveProperty('tabCollectedCentsByToken')
    expect(split(row).xlm).toEqual({ earned: 29.25, collected: 29.25 })
  })

  it('names no token to a writer with tips in the own token alone', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.settle('xlm')
    await w.claim('xlm', BigInt(400_000))
    const row = await w.row()
    expect(row).not.toHaveProperty('tabEarnedCentsByToken')
    expect(row).not.toHaveProperty('tabCollectedCentsByToken')
    expect(await w.mine()).not.toHaveProperty('byToken')
  })
})

// ---------------------------------------------------------------------------

describe('a row of one token', () => {
  /** One contract, no list, and one settled tip of 100 cents. */
  async function oneContract(before: Partial<Doc<'authorEarnings'>> = {}) {
    const w = await world(['xlm'])
    await w.tip('xlm', 100)
    await w.patch(before)
    await w.settle('xlm')
    return {
      s: w.s,
      patch: w.patch,
      claim: (amount: bigint) => w.claim('xlm', amount),
      money: async () => moneyOf(await w.row()),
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

  it('is stored as before the split after a claim of a part', async () => {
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

  // One scripted history, with everything the ledger stores and shows of it
  // after every step. The files hold what the code from before the split
  // gives: run this test against that code to check them, and change a line
  // only with an intended change. A recount now removes the matched unit of
  // a token with no collects. Writer views also omit the reader's request id
  // and transaction hash throughout the history.
  const histories: {
    name: string
    old: Partial<Doc<'authorEarnings'>>
    but?: string
  }[] = [
    { name: 'clean', old: {} },
    {
      name: 'cents-without-units',
      old: { tabEarnedCents: 390, tabCollectedCents: 200 },
    },
    {
      name: 'cents-with-zero-units',
      old: {
        tabEarnedCents: 390,
        tabCollectedCents: 200,
        tabSettledBaseUnits: { [XLM_SAC]: '0' },
        tabMatchedBaseUnits: { [XLM_SAC]: '0' },
      },
    },
    {
      name: 'matched-unit-of-another-token',
      but: ', but for that unit, which a recount removes',
      old: { tabMatchedBaseUnits: { [USDC_SAC]: '1' } },
    },
    {
      name: 'cents-of-another-token',
      old: {
        tabEarnedCents: 29.25,
        tabCollectedCents: 10,
        tabSettledBaseUnits: { [USDC_SAC]: '2925000' },
        tabMatchedBaseUnits: { [USDC_SAC]: '1000000' },
        tabCollectedAppliedBaseUnits: { [USDC_SAC]: '1000000' },
        collectedBaseUnits: { [USDC_SAC]: '1000000' },
      },
    },
  ]
  it.each(histories.map((h) => [h.name + (h.but ?? ''), h] as const))(
    'has its row, views and log lines as before the split through tips, claims, recounts and a rebuild: %s',
    async (_title, { name, old }) => {
      const logged: unknown[] = []
      for (const level of ['log', 'info', 'warn', 'error'] as const)
        vi.spyOn(console, level).mockImplementation((...line: unknown[]) => {
          logged.push([level, ...line])
        })
      useVectorClientRefs()
      const w = await world(['xlm'])
      const page = { numItems: 20, cursor: null }
      const activity = (role: 'reader' | 'writer') =>
        as(w.t, role === 'reader' ? w.s.readerId : w.s.authorId).query(
          api.activity.mine,
          { role, paginationOpts: page }
        )
      const told: string[] = []
      let before = new Map<string, string>()
      const step = async (what: string) => {
        const row = (await w.row()) ?? null
        // Four inserts before the earnings row (SDK session, prepare owner,
        // the reader's number and the tip's press) each advance convex-test's
        // frozen clock one tick.
        if (row) row._creationTime -= 4 / 1024
        const now = flat({
          row,
          mine: await w.mine(),
          summary: await as(w.t, w.s.authorId).query(
            api.tips.getMyEarningsSummary,
            {}
          ),
          reader: await activity('reader'),
          writer: await activity('writer'),
          logged: logged.splice(0),
        })
        told.push(`# ${what}`, ...changes(before, now))
        before = now
        vi.setSystemTime(Date.now() + 5_000)
      }
      await w.tip('xlm', 20, 'history-1')
      await w.patch(old)
      await step('a tip')
      await w.settle('xlm', BigInt(1_000_000))
      await step('half of it paid')
      const claim = await w.claim('xlm', BigInt(250_000))
      await step('a claim of a part')
      await w.feed('xlm', claim)
      await step('the same claim again')
      await w.settle('xlm')
      await w.tip('xlm', 30, 'history-2')
      await w.settle('xlm')
      await step('all paid, with a second tip')
      await w.claim('xlm', (await w.net('xlm')) - BigInt(250_000 - 25))
      await step('a claim of more than is left')
      await w.recount()
      await step('a recount')
      await w.rebuild()
      await step('a rebuild')
      await w.recount()
      await step('a recount after the rebuild')
      await expect(told.join('\n') + '\n').toMatchFileSnapshot(
        `./fixtures/one-contract-earnings/${name}.txt`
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
  const old = {
    tabEarnedCents: 390,
    tabSettledBaseUnits: undefined,
    tabCollectedCents: 200,
    tabMatchedBaseUnits: undefined,
  }
  /** All the row holds of XLM. */
  const xlmOf = (row: Doc<'authorEarnings'>) => ({
    earned: roundCents(
      (row.tabEarnedCents ?? 0) - (row.tabEarnedCentsByToken?.[USDC_SAC] ?? 0)
    ),
    collected: roundCents(
      (row.tabCollectedCents ?? 0) -
        (row.tabCollectedCentsByToken?.[USDC_SAC] ?? 0)
    ),
    units: [
      row.tabSettledBaseUnits,
      row.tabMatchedBaseUnits,
      row.tabAheadBaseUnits,
      row.tabCollectedAppliedBaseUnits,
    ].map((units) => units?.[XLM_SAC] ?? null),
  })
  const act = {
    settle: (w: World, name: Name) => w.settle(name),
    claim: (w: World, name: Name) =>
      w.claim(name, name === 'xlm' ? BigInt(975_000) : BigInt(2_925_000)),
  }
  // What the XLM events alone make of the old row. The cents come from the
  // rule from before the split: a claim of every unit takes every cent left.
  const orders = [
    {
      order: 'settled, then claimed',
      steps: ['settle', 'claim'],
      want: [
        { earned: 399.75, collected: 200, units: ['975000', null, null, null] },
        {
          earned: 399.75,
          collected: 399.75,
          units: ['975000', '975000', '0', '975000'],
        },
      ],
    },
    {
      order: 'claimed ahead of its settlement',
      steps: ['claim', 'settle'],
      want: [
        { earned: 390, collected: 200, units: [null, '0', '975000', '975000'] },
        {
          earned: 399.75,
          collected: 209.75,
          units: ['975000', '975000', '0', '975000'],
        },
      ],
    },
  ] as const

  it.each(orders)(
    'are counted as before the split with one contract: $order',
    async ({ steps, want }) => {
      const w = await world(['xlm'])
      await w.tip('xlm', 10)
      await w.patch(old)
      const got = []
      for (const step of steps) {
        await act[step](w, 'xlm')
        got.push(xlmOf(await w.row()))
      }
      expect(got).toEqual(want)
    }
  )

  it.each(orders)(
    'stay with the own token, and USDC that settles first has only its own: $order',
    async ({ steps, want }) => {
      const w = await world()
      await w.tip('usdc', 30)
      await w.tip('xlm', 10)
      await w.patch(old)
      await w.settle('usdc')
      const first = await w.row()
      expect(xlmOf(first)).toMatchObject({ earned: 390, collected: 200 })
      expect(split(first).usdc).toEqual({ earned: 29.25, collected: 0 })

      const got = []
      for (const step of steps) {
        await act[step](w, 'xlm')
        const row = await w.row()
        got.push(xlmOf(row))
        expect(split(row).usdc).toEqual({ earned: 29.25, collected: 0 })
      }
      expect(got).toEqual(want)

      await w.claim('usdc', await w.net('usdc'))
      const done = await w.row()
      expect(xlmOf(done)).toEqual(want[1])
      expect(split(done).usdc).toEqual({ earned: 29.25, collected: 29.25 })
      expect(done).toMatchObject({
        tabEarnedCentsByToken: { [USDC_SAC]: 29.25 },
        tabCollectedCentsByToken: { [USDC_SAC]: 29.25 },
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
  /** More tips on their way than one page of a recount reads. */
  async function manyTips(w: World, writer = w.s.authorId) {
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...one } = (await ctx.db
        .query('tabReceipts')
        .first())!
      void [_id, _creationTime]
      for (let i = 0; i <= RECOUNT_PAGE; i += 1)
        await ctx.db.insert('tabReceipts', {
          ...one,
          authorId: writer,
          seq: 1_000 + i,
          clientRef: i.toString(16).padStart(32, '0'),
          cumulativeAfter: (BigInt(1_000 + i) * XLM).toString(),
          status: 'ACCEPTED',
          moneyAppliedStatus: undefined,
          moneyAppliedCents: undefined,
          moneyReservedCents: undefined,
        })
    })
    expect(await w.t.run((ctx) => recountWriter(ctx, writer, Date.now()))).toBe(
      'paged'
    )
  }
  const recounts = {
    'of a writer with few receipts': async (w: World) => {
      await w.recount()
      expect((await w.row()).tabPendingCount).toBe(0)
    },
    'of a writer with more receipts than a page': async (w: World) => {
      if (!(await w.row()).tabPendingCount) await manyTips(w)
      await w.recount()
      expect((await w.row()).tabPendingCount).toBe(RECOUNT_PAGE + 1)
    },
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
      expect(split(await w.row())).toEqual(live)
      await w.claim('usdc', await w.net('usdc'))
      await recount(w)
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
      const row = await w.row()
      expect(split(row)).toEqual(live)
      expect(row.tabCollectedCentsByToken).toEqual({ [USDC_SAC]: 29.25 })
      expect(live.usdc.collected).toBe(29.25)
      expect(live.xlm.collected).toBe(9.75)
    }
  )

  // Every claim rounds its cents once, by half a grid step at most, and the
  // recount rounds each token once: with every tip settled before the first
  // claim, `claims` claims are at most `claims + 1` half steps apart.
  it('is within half a grid step per rounding of the live path after partial claims of tips settled before them', async () => {
    const w = await mixed()
    const claims = 5
    for (let i = 0; i < claims; i += 1) {
      await w.claim('usdc', BigInt(123_457 + i * 7_919))
      await w.claim('xlm', BigInt(31_337 + i * 1_009))
    }
    const live = split(await w.row())
    await w.recount()
    const again = split(await w.row())
    for (const name of ['xlm', 'usdc'] as const) {
      expect(again[name].earned).toBe(live[name].earned)
      expect(live[name].collected).toBeGreaterThan(0)
      expect(
        Math.abs(again[name].collected - live[name].collected)
      ).toBeLessThanOrEqual(((claims + 1) * STEP) / 2 + 1e-9)
    }
  })

  it.each([
    ['matched', { tabMatchedBaseUnits: { [XLM_SAC]: '400', [TOKEN]: '9' } }],
    ['ahead', { tabAheadBaseUnits: { [TOKEN]: '500000' } }],
    ['applied', { tabCollectedAppliedBaseUnits: { [TOKEN]: '500000' } }],
  ])(
    'repairs parts and units that nothing accounts for: a token only %s units name',
    async (_kind, units) => {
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
          ...units,
        })
        await recountCollected(ctx, w.s.authorId, Date.now())
      })
      const row = await w.row()
      expect(split(row)).toEqual(live)
      expect(row.tabCollectedCents).toBe(29.25)
      expect(row.tabCollectedCentsByToken).toEqual({ [USDC_SAC]: 29.25 })
      expect(row.tabMatchedBaseUnits).toEqual({
        [USDC_SAC]: (await w.net('usdc')).toString(),
        [XLM_SAC]: '0',
      })
      expect(row.tabAheadBaseUnits).toEqual({
        [USDC_SAC]: '0',
        [XLM_SAC]: '0',
      })
      expect(row.tabCollectedAppliedBaseUnits).toEqual(row.tabMatchedBaseUnits)
    }
  )

  it('takes the token of the own contract where no token setting names it', async () => {
    const w = await world(['xlm'])
    await w.tip('xlm', 10)
    await w.settle('xlm')
    await w.claim('xlm', await w.net('xlm'))
    const right = await w.row()
    await w.patch({ tabCollectedCents: 4 })
    vi.stubEnv('TOKEN_CONTRACT_ID', undefined)
    await w.recount()
    const row = await w.row()
    expect(row.tabCollectedCents).toBe(9.75)
    expect(row.tabMatchedBaseUnits).toEqual(right.tabMatchedBaseUnits)
    expect(row.tabAheadBaseUnits).toEqual(right.tabAheadBaseUnits)
    expect(row.tabCollectedAppliedBaseUnits).toEqual(
      right.tabCollectedAppliedBaseUnits
    )
    expect(Object.keys(row.tabMatchedBaseUnits!)).toEqual([XLM_SAC])
  })

  it('says that it did nothing with no contract of its own, and changes nothing', async () => {
    const w = await world(['xlm'])
    await w.tip('xlm', 10)
    await w.settle('xlm')
    await w.claim('xlm', await w.net('xlm'))
    await w.patch({ tabCollectedCents: 4, tabPendingCents: 7 })
    // A marker that a recount would set right.
    await w.t.run(async (ctx) => {
      const receipt = (await ctx.db.query('tabReceipts').first())!
      await ctx.db.patch(receipt._id, { moneyReservedCents: 3 })
    })
    const all = () =>
      w.t.run(async (ctx) => ({
        rows: await ctx.db.query('authorEarnings').collect(),
        receipts: await ctx.db.query('tabReceipts').collect(),
        accounts: await ctx.db.query('tabAccounts').collect(),
        jobs: (await ctx.db.system.query('_scheduled_functions').collect())
          .length,
      }))
    const before = await all()
    vi.stubEnv('TAB_CONTRACT_ID', '')
    const start = () => w.t.mutation(internal.balanceBackfill.start, {})
    expect(await start()).toBe('NO_PRIMARY_TOKEN')
    const direct = await w.t.run(async (ctx) => [
      await recountWriter(ctx, w.s.authorId, Date.now()),
      await recountCollected(ctx, w.s.authorId, Date.now()),
    ])
    expect(direct).toEqual(['NO_PRIMARY_TOKEN', 'NO_PRIMARY_TOKEN'])
    expect(await all()).toStrictEqual(before)
    vi.stubEnv('TAB_CONTRACT_ID', TAB)
    expect(await start()).toBeNull()
  })

  describe('in progress when the own contract is unset', () => {
    const STOPPED = JSON.stringify({ code: 'EARNINGS_RECOUNT_STOPPED' })
    const all = (w: World) =>
      w.t.run(async (ctx) => ({
        rows: await ctx.db.query('authorEarnings').collect(),
        receipts: await ctx.db.query('tabReceipts').collect(),
        accounts: await ctx.db.query('tabAccounts').collect(),
      }))
    const pending = (w: World) =>
      w.t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect()).filter(
          (job) => job.state.kind === 'pending'
        )
      )
    const infos = () => {
      const lines: unknown[] = []
      vi.spyOn(console, 'info').mockImplementation((line) => {
        lines.push(line)
      })
      return lines
    }
    /** The cursor whose next row of `table` is `id`. */
    const cursorTo = (w: World, table: 'users' | 'tabAccounts', id: string) =>
      w.t.run(async (ctx) => {
        let cursor: string | null = null
        for (;;) {
          const page = await ctx.db
            .query(table)
            .paginate({ cursor, numItems: 1 })
          if (page.page[0]?._id === id) return cursor
          if (page.isDone) throw new Error(`no ${table} row ${id}`)
          cursor = page.continueCursor
        }
      })
    /** A tip on its way whose figures and markers a recount sets right. */
    async function wrong() {
      const w = await world(['xlm'])
      await w.tip('xlm', 10)
      const accountId = await w.t.run(async (ctx) => {
        const receipt = (await ctx.db.query('tabReceipts').first())!
        await ctx.db.patch(receipt._id, {
          moneyAppliedStatus: undefined,
          moneyAppliedCents: undefined,
          moneyReservedCents: undefined,
        })
        await ctx.db.patch(receipt.tabAccountId, { reservedCents: 3 })
        return receipt.tabAccountId
      })
      await w.patch({ tabPendingCents: 0, tabPendingCount: 0 })
      return { w, accountId }
    }

    const after = { cursor: null, done: false }
    const steps = {
      readers: async (w: World, id: Doc<'tabAccounts'>['_id']) => {
        const cursor = await cursorTo(w, 'tabAccounts', id)
        return () => w.t.mutation(internal.balanceBackfill.readers, { cursor })
      },
      readerPages: async (w: World, accountId: Doc<'tabAccounts'>['_id']) => {
        const args = { accountId, receipts: null, after }
        return () => w.t.mutation(internal.balanceBackfill.readerPages, args)
      },
      writers: async (w: World) => {
        const cursor = await cursorTo(w, 'users', w.s.authorId)
        return () => w.t.mutation(internal.balanceBackfill.writers, { cursor })
      },
      writerPages: async (w: World) => {
        const args = { userId: w.s.authorId, receipts: null, after }
        return () => w.t.mutation(internal.balanceBackfill.writerPages, args)
      },
    }
    it.each(Object.entries(steps))(
      'its step %s writes nothing, schedules nothing and says so',
      async (_name, prepare) => {
        const { w, accountId } = await wrong()
        const step = await prepare(w, accountId)
        const before = await all(w)
        const lines = infos()
        vi.stubEnv('TAB_CONTRACT_ID', '')
        const answer = await step()
        expect(await all(w)).toStrictEqual(before)
        expect(await pending(w)).toEqual([])
        expect(lines).toEqual([STOPPED])
        expect(answer).toBe('NO_PRIMARY_TOKEN')
        // With the setting back, the same step writes and goes on.
        vi.stubEnv('TAB_CONTRACT_ID', TAB)
        await step()
        expect(await all(w)).not.toEqual(before)
        expect(await pending(w)).toHaveLength(1)
        expect(lines).toEqual([STOPPED])
      }
    )

    it('stops before the first page of a writer with more receipts than a page, and a new run is right', async () => {
      const { w } = await wrong()
      await manyTips(w)
      const step = await steps.writers(w)
      expect(await step()).toMatchObject({
        writer: w.s.authorId,
        outcome: 'paged',
      })
      expect(await pending(w)).toHaveLength(1)
      const before = await all(w)
      const lines = infos()
      vi.stubEnv('TAB_CONTRACT_ID', '')
      await w.t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await all(w)).toStrictEqual(before)
      expect(lines).toEqual([STOPPED])
      vi.stubEnv('TAB_CONTRACT_ID', TAB)
      await w.recount()
      expect((await w.row()).tabPendingCount).toBe(RECOUNT_PAGE + 2)
      expect(await pending(w)).toEqual([])
    })
  })

  // A key at 0 and no key read the same. Only the own token keeps its key.
  describe('of units with no collect of their token', () => {
    const maps = (row: Doc<'authorEarnings'>) => [
      row.tabMatchedBaseUnits,
      row.tabAheadBaseUnits,
      row.tabCollectedAppliedBaseUnits,
    ]
    it.each(Object.entries({ one: ['xlm'], two: NAMES }) as [string, Name[]][])(
      'removes them, also above 0, with %s balance contract(s)',
      async (_count, names) => {
        for (const units of ['0', '5']) {
          const w = await world(names)
          await w.tip('xlm', 10)
          await w.settle('xlm')
          await w.claim('xlm', BigInt(400_000))
          const right = await w.row()
          for (const token of ['', USDC_SAC])
            for (const field of [
              'tabMatchedBaseUnits',
              'tabAheadBaseUnits',
              'tabCollectedAppliedBaseUnits',
            ] as const) {
              await w.patch({ [field]: { ...right[field], [token]: units } })
              await w.recount()
              const row = await w.row()
              expect(maps(row)).toEqual(maps(right))
              expect(row.tabCollectedCents).toBe(right.tabCollectedCents)
            }
        }
      }
    )

    it.each(Object.entries({ one: ['xlm'], two: NAMES }) as [string, Name[]][])(
      'cleans a row in the state that a correction to 0 collects leaves, with %s balance contract(s)',
      async (_count, names) => {
        const w = await world(names)
        await w.tip('xlm', 10)
        await w.settle('xlm')
        await w.claim('xlm', BigInt(400_000))
        const right = await w.row()
        const zero = (units?: Record<string, string>) => ({
          ...units,
          [USDC_SAC]: '0',
        })
        await w.patch({
          collectedBaseUnits: zero(right.collectedBaseUnits),
          tabMatchedBaseUnits: zero(right.tabMatchedBaseUnits),
          tabAheadBaseUnits: zero(right.tabAheadBaseUnits),
          tabCollectedAppliedBaseUnits: zero(
            right.tabCollectedAppliedBaseUnits
          ),
        })
        await w.recount()
        expect(maps(await w.row())).toEqual(maps(right))
      }
    )

    it('removes the key of a token that settled and was never collected', async () => {
      const w = await mixed()
      await w.claim('xlm', await w.net('xlm'))
      await w.recount()
      const units = (await w.net('xlm')).toString()
      expect(maps(await w.row())).toEqual([
        { [XLM_SAC]: units },
        { [XLM_SAC]: '0' },
        { [XLM_SAC]: units },
      ])
    })

    it('keeps the collects of a second token, also while only one contract is configured, and the own token at 0', async () => {
      const w = await mixed()
      await w.claim('usdc', BigInt(2_000_000))
      await w.recount()
      const want = [
        { [XLM_SAC]: '0', [USDC_SAC]: '2000000' },
        { [XLM_SAC]: '0', [USDC_SAC]: '0' },
        { [XLM_SAC]: '0', [USDC_SAC]: '2000000' },
      ]
      expect(maps(await w.row())).toEqual(want)
      expect(split(await w.row()).usdc).toEqual({
        earned: 29.25,
        collected: 20,
      })
      vi.stubEnv('BALANCE_CONTRACTS', '')
      await w.recount()
      expect(maps(await w.row())).toEqual(want)
      expect(split(await w.row()).usdc).toEqual({
        earned: 29.25,
        collected: 20,
      })
    })
  })

  // Cents that differ from before the split with one contract: each corrected
  // token then wrote the one total, so the last one, here the token with no
  // claim record, left it at 0.
  it('a correction with one contract keeps the cents of a token that is not configured apart', async () => {
    const w = await world(['xlm'])
    await w.tip('xlm', 10)
    await w.settle('xlm')
    await w.claim('xlm', BigInt(487_500))
    const both = { [XLM_SAC]: '487500', [USDC_SAC]: '1000000' }
    await w.patch({
      tabEarnedCents: 39,
      tabCollectedCents: 12,
      tabSettledBaseUnits: { [XLM_SAC]: '975000', [USDC_SAC]: '2925000' },
      collectedBaseUnits: both,
      tabMatchedBaseUnits: both,
      tabCollectedAppliedBaseUnits: both,
    })
    await w.t.run(async (ctx) => {
      const claim = (await ctx.db.query('tabClaims').first())!
      await ctx.db.patch(claim._id, { amount: '292500' })
    })
    const result = await w.t.mutation(
      internal.chain.tabClaims.recomputeCollected,
      { apply: true }
    )
    expect(result.differences.map((d) => d.token)).toEqual([XLM_SAC, USDC_SAC])
    const row = await w.row()
    // 39 cents at 292,500 of 975,000 units: 11.7 of them are collected.
    expect(row.tabCollectedCents).toBe(11.7)
    expect(row).not.toHaveProperty('tabCollectedCentsByToken')
    expect(row.collectedBaseUnits).toEqual({
      [XLM_SAC]: '292500',
      [USDC_SAC]: '0',
    })
    expect(
      await as(w.t, w.s.authorId).query(api.tips.getAuthorEarnings, {})
    ).toMatchObject({ tabCollectedCents: 11.7 })
    expect(await w.mine()).toMatchObject({
      collectedCents: 11.7,
      availableCents: 27.3,
      figures: { tabCollectedCents: 11.7 },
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

  it('leaves old collected cents of the own token to a correction of the other, and then repairs them', async () => {
    const w = await mixed()
    await w.claim('xlm', await w.net('xlm'))
    await w.claim('usdc', await w.net('usdc'))
    // Collected before the split: 39 cents, and no part named.
    await w.patch({ tabCollectedCentsByToken: undefined })
    await w.t.run(async (ctx) => {
      const claim = (await ctx.db.query('tabClaims').collect()).find(
        (c) => c.token === USDC_SAC
      )!
      await ctx.db.patch(claim._id, {
        amount: (BigInt(claim.amount) / BigInt(2)).toString(),
      })
    })
    expect(split(await w.row()).xlm.collected).toBe(39)
    await w.t.mutation(internal.chain.tabClaims.recomputeCollected, {
      apply: true,
    })
    const corrected = split(await w.row())
    expect(corrected.xlm.collected).toBe(39)
    expect(corrected.usdc.collected).toBe(14.625)
    await w.recount()
    expect(split(await w.row())).toEqual({
      xlm: { earned: 9.75, collected: 9.75 },
      usdc: { earned: 29.25, collected: 14.625 },
    })
  })

  it('drops the part of a token whose collected total is corrected to nothing', async () => {
    const w = await mixed()
    await w.claim('usdc', await w.net('usdc'))
    await w.t.run(async (ctx) => {
      for (const claim of await ctx.db.query('tabClaims').collect())
        await ctx.db.delete(claim._id)
    })
    await w.t.mutation(internal.chain.tabClaims.recomputeCollected, {
      apply: true,
    })
    const row = await w.row()
    expect(row.tabCollectedCents).toBe(0)
    expect(row).not.toHaveProperty('tabCollectedCentsByToken')
  })

  it('repairs parts above their total, which a claim does not', async () => {
    const w = await mixed()
    await w.claim('usdc', await w.net('usdc'))
    await w.patch({
      tabCollectedCents: 1,
      tabCollectedCentsByToken: { [USDC_SAC]: 29.25 },
    })
    await w.claim('xlm', BigInt(97_500))
    expect(await w.row()).toMatchObject({
      tabCollectedCents: 1.975,
      tabCollectedCentsByToken: { [USDC_SAC]: 29.25 },
    })
    await w.recount()
    expect(split(await w.row())).toEqual({
      xlm: { earned: 9.75, collected: 0.975 },
      usdc: { earned: 29.25, collected: 29.25 },
    })
  })

  it('keeps a claimed unit that is worth no cents', async () => {
    const w = await mixed()
    await w.claim('usdc', BigInt(1))
    const live = await w.row()
    await w.recount()
    for (const row of [live, await w.row()]) {
      expect(row.tabMatchedBaseUnits).toMatchObject({ [USDC_SAC]: '1' })
      expect(row).not.toHaveProperty('tabCollectedCentsByToken')
      expect(split(row).usdc).toEqual({ earned: 29.25, collected: 0 })
    }
  })

  describe('of a row with tips of two tokens and no split', () => {
    const CODE = 'EARNINGS_RECOUNT_NEEDS_REBUILD'
    async function unsplit() {
      const w = await mixed()
      await w.claim('xlm', await w.net('xlm'))
      await w.claim('usdc', await w.net('usdc'))
      const right = split(await w.row())
      await w.patch({
        tabEarnedCentsByToken: undefined,
        tabCollectedCentsByToken: undefined,
      })
      return { w, right }
    }
    function reports() {
      const lines: unknown[] = []
      vi.spyOn(console, 'info').mockImplementation((line: string) => {
        if (line.includes(CODE)) lines.push(JSON.parse(line))
      })
      return lines
    }

    it.each([
      ['few', false],
      ['more than a page of', true],
    ] as const)(
      'leaves it and reports it, and after a rebuild is right: %s receipts',
      async (_name, many) => {
        const { w, right } = await unsplit()
        if (many) {
          // Counted while the row still reads right, then unsplit again.
          await w.patch({ tabEarnedCentsByToken: { [USDC_SAC]: 29.25 } })
          await manyTips(w)
          await w.patch({ tabEarnedCentsByToken: undefined })
        }
        const before = await w.row()
        const lines = reports()
        await w.recount()
        expect(await w.row()).toStrictEqual(before)
        const named = { count: 1, users: [w.s.authorId] }
        expect(lines.splice(0)).toEqual([{ code: CODE, ...named }])
        const direct = await w.t.run((ctx) =>
          recountCollected(ctx, w.s.authorId, Date.now())
        )
        expect(direct).toBe('needs_rebuild')
        expect(await w.row()).toStrictEqual(before)

        // The rebuild splits the settled cents and doubles nothing.
        await w.rebuild()
        expect(await w.row()).toMatchObject({
          tabEarnedCents: 39,
          tabEarnedCentsByToken: { [USDC_SAC]: 29.25 },
          tabCollectedCents: 39,
        })
        await w.recount()
        expect(split(await w.row())).toEqual(right)
        expect(lines).toEqual([{ code: CODE, count: 0, users: [] }])
      }
    )

    it('still reports it after a writer with more receipts than a page', async () => {
      const { w } = await unsplit()
      await manyTips(w, w.s.otherAuthorId)
      const lines = reports()
      await w.recount()
      expect((await earnings(w.t, w.s.otherAuthorId))!.tabPendingCount).toBe(
        RECOUNT_PAGE + 1
      )
      expect(lines).toEqual([{ code: CODE, count: 1, users: [w.s.authorId] }])
    })

    it('reports it from the last page of a writer too, and leaves its collected cents', async () => {
      const { w } = await unsplit()
      const { tabCollectedCents } = await w.row()
      const lines = reports()
      await w.t.mutation(internal.balanceBackfill.writerPages, {
        userId: w.s.authorId,
        receipts: null,
        after: { cursor: null, done: true },
        rebuild: { count: 1, users: [w.s.otherAuthorId] },
      })
      expect(await w.row()).toMatchObject({ tabCollectedCents })
      expect(lines).toEqual([
        {
          code: CODE,
          count: 2,
          users: [w.s.otherAuthorId, w.s.authorId],
        },
      ])
    })

    it('names 50 of them at most, and counts every one', async () => {
      const { w } = await unsplit()
      const lines = reports()
      const named = Array(49).fill(w.s.otherAuthorId)
      for (const count of [49, 50])
        await w.t.mutation(internal.balanceBackfill.writerPages, {
          userId: w.s.authorId,
          receipts: null,
          after: { cursor: null, done: true },
          rebuild: {
            count,
            users: count === 49 ? named : [...named, w.s.readerId],
          },
        })
      expect(lines).toEqual([
        { code: CODE, count: 50, users: [...named, w.s.authorId] },
        { code: CODE, count: 51, users: [...named, w.s.readerId] },
      ])
    })

    it('recounts a row that names another token with no units', async () => {
      const w = await world()
      await w.tip('xlm', 10)
      await w.settle('xlm')
      await w.claim('xlm', await w.net('xlm'))
      const units = (await w.row()).tabSettledBaseUnits
      await w.patch({
        tabCollectedCents: 3,
        tabSettledBaseUnits: { ...units, [USDC_SAC]: '0' },
      })
      const lines = reports()
      await w.recount()
      expect((await w.row()).tabCollectedCents).toBe(9.75)
      expect(lines).toEqual([{ code: CODE, count: 0, users: [] }])
    })

    it('names it in the answer of its own step', async () => {
      const { w } = await unsplit()
      const answers = []
      let cursor: string | null = null
      const users = await w.t.run((ctx) => ctx.db.query('users').collect())
      for (const user of users) {
        const { page, continueCursor } = await w.t.run((ctx) =>
          ctx.db.query('users').paginate({ cursor, numItems: 1 })
        )
        expect(page[0]!._id).toBe(user._id)
        answers.push(
          await w.t.mutation(internal.balanceBackfill.writers, { cursor })
        )
        cursor = continueCursor
      }
      expect(
        answers.filter(
          (a) => typeof a !== 'string' && a.outcome === 'needs_rebuild'
        )
      ).toEqual([
        {
          writer: w.s.authorId,
          outcome: 'needs_rebuild',
          rebuild: { count: 1, users: [w.s.authorId] },
        },
      ])
    })

    it('also leaves a row whose only payment in another token is worth no cents', async () => {
      const w = await world()
      await w.tip('xlm', 10)
      await w.tip('usdc', 30)
      await w.settle('xlm')
      await w.settle('usdc', BigInt(1))
      await w.rebuild()
      const before = await w.row()
      const lines = reports()
      await w.recount()
      expect(await w.row()).toStrictEqual(before)
      expect(lines).toEqual([{ code: CODE, count: 1, users: [w.s.authorId] }])
      // Until a payment is worth some.
      await w.settle('usdc')
      await w.recount()
      expect(lines[1]).toEqual({ code: CODE, count: 0, users: [] })
      expect(split(await w.row()).usdc.earned).toBe(29.25)
    })

    it.each(['', 'usdc', `xlm:${TAB}`])(
      'with one contract configured, recounts the own token alone (list "%s")',
      async (list) => {
        const { w } = await unsplit()
        vi.stubEnv('BALANCE_CONTRACTS', list)
        const lines = reports()
        const before = await w.row()
        await w.recount()
        const after = await w.row()
        expect(after).toStrictEqual({
          ...before,
          tabOnHoldCents: 0,
          tabOnHoldCount: 0,
          tabNotPaidCents: 0,
          tabNotPaidCount: 0,
          updatedAt: after.updatedAt,
        })
        expect(lines).toEqual([])
      }
    )
  })
})

describe('the count of rows that name another token', () => {
  const answer = (w: World) =>
    w.t.query(internal.balanceBackfill.otherTokenRows, {})
  /** The two numbers; the ids have a test of their own. */
  async function count(w: World) {
    const got = await answer(w)
    if (got === 'NO_PRIMARY_TOKEN') return got
    expect(got.withUnitsRows).toHaveLength(Math.min(got.withUnits, 20))
    expect(got.withZeroOnlyRows).toHaveLength(Math.min(got.withZeroOnly, 20))
    return { withUnits: got.withUnits, withZeroOnly: got.withZeroOnly }
  }
  async function oneContract() {
    const w = await world(['xlm'])
    await w.tip('xlm', 10)
    await w.settle('xlm')
    await w.claim('xlm', BigInt(400_000))
    return w
  }

  it('is of none on a deployment that only ever held its own token, also with no token setting', async () => {
    const w = await oneContract()
    await w.tip('xlm', 20)
    const none = { withUnits: 0, withZeroOnly: 0 }
    expect(await count(w)).toStrictEqual(none)
    vi.stubEnv('TOKEN_CONTRACT_ID', '')
    expect(await count(w)).toStrictEqual(none)
    await w.recount()
    expect(await count(w)).toStrictEqual(none)
  })

  it.each([
    'tabSettledBaseUnits',
    'tabMatchedBaseUnits',
    'tabAheadBaseUnits',
    'tabCollectedAppliedBaseUnits',
    'collectedBaseUnits',
    'pendingBaseUnits',
  ] as const)('finds a key in %s, with units or at zero', async (field) => {
    const w = await oneContract()
    const own = (await w.row())[field]
    await w.patch({ [field]: { ...own, [USDC_SAC]: '1' } })
    expect(await count(w)).toEqual({ withUnits: 1, withZeroOnly: 0 })
    await w.patch({ [field]: { ...own, [USDC_SAC]: '0' } })
    expect(await count(w)).toEqual({ withUnits: 0, withZeroOnly: 1 })
  })

  it('counts each row once, by the units it has in any map', async () => {
    const w = await oneContract()
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db
        .query('authorEarnings')
        .first())!
      void _creationTime
      const zero = { [USDC_SAC]: '0', [TOKEN]: '0' }
      await ctx.db.patch(_id, {
        tabAheadBaseUnits: zero,
        tabMatchedBaseUnits: { ...zero, [TOKEN]: '2' },
        collectedBaseUnits: { [USDC_SAC]: '3' },
      })
      for (const userId of [w.s.readerId, w.s.otherAuthorId])
        await ctx.db.insert('authorEarnings', {
          ...row,
          userId,
          tabAheadBaseUnits: zero,
          pendingBaseUnits: zero,
        })
    })
    expect(await count(w)).toEqual({ withUnits: 1, withZeroOnly: 2 })
  })

  it('is no check once a list is set: a claim ahead of its settlement gives units and no cents', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    await w.settle('xlm')
    await w.claim('xlm', BigInt(400_000))
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(await count(w)).toEqual({ withUnits: 0, withZeroOnly: 0 })
    vi.stubEnv('BALANCE_CONTRACTS', LIST)
    await w.tip('usdc', 30)

    const units = (row: Doc<'authorEarnings'>, token: string) => ({
      settled: row.tabSettledBaseUnits?.[token],
      collected: row.collectedBaseUnits?.[token],
      matched: row.tabMatchedBaseUnits?.[token],
      ahead: row.tabAheadBaseUnits?.[token],
      applied: row.tabCollectedAppliedBaseUnits?.[token],
    })
    const xlm = { earned: 9.75, collected: 4 }
    const xlmUnits = {
      settled: '975000',
      collected: '400000',
      matched: '400000',
      ahead: '0',
      applied: '400000',
    }

    await w.claim('usdc', BigInt(1_000_000))
    const ahead = await w.row()
    expect(units(ahead, USDC_SAC)).toEqual({
      settled: undefined,
      collected: '1000000',
      matched: '0',
      ahead: '1000000',
      applied: '1000000',
    })
    expect(ahead).not.toHaveProperty('tabEarnedCentsByToken')
    expect(ahead).not.toHaveProperty('tabCollectedCentsByToken')
    expect(ahead).toMatchObject({ tabEarnedCents: 9.75, tabCollectedCents: 4 })
    expect(split(ahead)).toEqual({ xlm, usdc: { earned: 0, collected: 0 } })
    expect(units(ahead, XLM_SAC)).toEqual(xlmUnits)
    expect(await count(w)).toEqual({ withUnits: 1, withZeroOnly: 0 })

    // The settlement: 29.25 cents at 2,925,000 units, 1,000,000 collected.
    await w.settle('usdc')
    const paid = await w.row()
    expect(paid.tabEarnedCentsByToken).toEqual({ [USDC_SAC]: 29.25 })
    expect(paid.tabCollectedCentsByToken).toEqual({ [USDC_SAC]: 10 })
    expect(paid).toMatchObject({ tabEarnedCents: 39, tabCollectedCents: 14 })
    expect(units(paid, USDC_SAC)).toEqual({
      settled: '2925000',
      collected: '1000000',
      matched: '1000000',
      ahead: '0',
      applied: '1000000',
    })
    expect(split(paid).xlm).toEqual(xlm)
    expect(units(paid, XLM_SAC)).toEqual(xlmUnits)
  })

  it('gives the ids of 20 rows of each kind at most, and nothing else of a row', async () => {
    const w = await oneContract()
    const ids = await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db
        .query('authorEarnings')
        .first())!
      void [_id, _creationTime]
      const made = { units: [] as string[], zeros: [] as string[] }
      for (let i = 0; i < 21; i += 1)
        for (const [kind, units] of [
          ['units', '7'],
          ['zeros', '0'],
        ] as const)
          made[kind].push(
            await ctx.db.insert('authorEarnings', {
              ...row,
              pendingBaseUnits: { [USDC_SAC]: units },
            })
          )
      return made
    })
    expect(await answer(w)).toStrictEqual({
      withUnits: 21,
      withZeroOnly: 21,
      withUnitsRows: ids.units.slice(0, 20),
      withZeroOnlyRows: ids.zeros.slice(0, 20),
    })
  })

  it('finds nothing in a wallet tip of another token', async () => {
    const w = await oneContract()
    await w.t.run(async (ctx) => {
      const id = await ctx.db.insert('tips', {
        articleId: w.s.articleId,
        tipperId: w.s.readerId,
        authorId: w.s.authorId,
        articleTitle: 'On Writing Well',
        articleSlug: 'on-writing-well',
        amountUsd: 0.2,
        amountCents: 20,
        status: 'MISMATCH',
        mismatchReason: 'field:token',
        needsReview: false,
        reviewResolution: 'credit_decoded',
        contractVersion: 'v2',
        channel: 'direct',
        tokenContractId: XLM_SAC,
        onChainTokenContractId: USDC_SAC,
        grossBaseUnits: '2000000',
        netBaseUnits: '1950000',
        onChainSplitCount: 0,
        onChainAuthorAddress: WRITER,
        expectedAuthorAddress: WRITER,
        chainEpoch: EPOCH,
        verifiedAt: Date.now(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      expect(await applyV2TipEarnings(ctx, 'tips', id, Date.now())).toBe(
        'credited'
      )
    })
    const row = await w.row()
    expect(row.earnedBaseUnits).toMatchObject({ [USDC_SAC]: '1950000' })
    expect(row.walletEarnedBaseUnits).toEqual({ [USDC_SAC]: '1950000' })
    expect(await count(w)).toEqual({ withUnits: 0, withZeroOnly: 0 })
  })

  it('finds the empty key that an earlier recount with no token setting left, and one recount clears it', async () => {
    const w = await oneContract()
    const right = await w.row()
    // That recount took the empty key for the token: no cents collected, and
    // the key in three maps.
    const empty = (value: string) => ({
      tabCollectedCents: 0,
      tabMatchedBaseUnits: { ...right.tabMatchedBaseUnits, '': '0' },
      tabAheadBaseUnits: { ...right.tabAheadBaseUnits, '': value },
      tabCollectedAppliedBaseUnits: {
        ...right.tabCollectedAppliedBaseUnits,
        '': value,
      },
    })
    for (const [units, found] of [
      ['5', { withUnits: 1, withZeroOnly: 0 }],
      ['0', { withUnits: 0, withZeroOnly: 1 }],
    ] as const) {
      await w.patch(empty(units))
      expect(await count(w)).toEqual(found)
      await w.recount()
      expect(await count(w)).toEqual({ withUnits: 0, withZeroOnly: 0 })
      const row = await w.row()
      expect(row.tabCollectedCents).toBe(right.tabCollectedCents)
      expect(row.tabMatchedBaseUnits).toEqual(right.tabMatchedBaseUnits)
    }
  })

  it('compares with no token on a deployment with no contract of its own', async () => {
    const w = await oneContract()
    vi.stubEnv('TAB_CONTRACT_ID', '')
    expect(await count(w)).toBe('NO_PRIMARY_TOKEN')
  })
})

describe('a rebuild of the lifetime totals', () => {
  it('gives the parts of the live path, whatever token came first', async () => {
    const w = await world()
    // Sent in one order, paid in the other: the live row and its history
    // meet the tokens in different orders.
    await w.tip('xlm', 10)
    await w.tip('usdc', 30)
    await w.settle('usdc')
    await w.settle('xlm')
    const live = await w.row()
    expect(live.tabEarnedCentsByToken).toEqual({ [USDC_SAC]: 29.25 })
    const dry = await w.t.action(internal.earningsTotalsBackfill.dryRun, {})
    expect(
      dry.rows.find((r) => r.userId === w.s.authorId)!.changedFields
    ).toEqual([])

    await w.rebuild()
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

  it('reports and clears an earned split its history does not have, and a removal clears it too', async () => {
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
    await w.rebuild()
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

describe('cents by token', () => {
  it('splits rows of three tokens right after every credit, and every correction within a part', () => {
    const next = sequence(20_261_214)
    const tokens = ['A', 'B', 'C']
    for (let row = 0; row < 400; row += 1) {
      // Every other row starts with cents and no units: the own token's.
      const old = row % 2 ? roundCents(next() * 50_000) : 0
      let totals = { ...emptyLifetimeTotals(), tabEarnedCents: old }
      const want: Record<string, number> = { A: old, B: 0, C: 0 }
      for (let i = 0; i < 30; i += 1) {
        const token = tokens[Math.floor(next() * 3)]!
        const a = amount(next)
        // Now and then a correction: to a part of the cents, or to nothing.
        if (next() < 0.2)
          a.cents = roundCents(
            want[token]! * (next() < 0.5 ? 0 : next()) - want[token]!
          )
        totals = addLifetimeTotals(totals, credit(token, a), 'A')
        want[token] = roundCents(want[token]! + a.cents)
        const state = settledCentsOf(totals)
        const got = Object.fromEntries(
          tokens.map((each) => [each, tokenCents(state, each, 'A')])
        )
        expect(got, `row ${row}, credit ${i}`).toEqual(want)
        expect(
          roundCents(tokens.reduce((sum, each) => sum + got[each]!, 0))
        ).toBe(totals.tabEarnedCents)
        // Only the parts above zero of the other tokens are stored.
        const named = Object.fromEntries(
          ['B', 'C'].filter((t) => want[t]! > 0).map((t) => [t, want[t]])
        )
        expect(totals.tabEarnedCentsByToken).toEqual(
          Object.keys(named).length ? named : undefined
        )
      }
    }
  })

  it.each([
    ['the own token', 'A'],
    ['one token, with no contract of its own and no list', null],
  ])('keeps rows of %s field for field, with no split', (_name, primary) => {
    const next = sequence(7)
    for (let row = 0; row < 400; row += 1) {
      // Every other row starts with cents and no units, of either kind.
      const old = () => (row % 2 ? roundCents(next() * 50_000) : 0)
      let totals = { ...emptyLifetimeTotals(), tabEarnedCents: old() }
      const before = { tips: 0, cents: totals.tabEarnedCents, units: ZERO }
      let collected: CentsByToken = { total: old() }
      for (let i = 0; i < 30; i += 1) {
        const c = amount(next)
        // How a collect moved the total before the split.
        const total = roundCents(collected.total + c.cents)
        expect(tokenCents(collected, 'A', primary)).toBe(collected.total)
        collected = creditTokenCents(collected, 'A', primary, c.cents)
        expect(collected).toEqual({ total })

        const a = amount(next)
        totals = addLifetimeTotals(totals, credit('A', a), primary)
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
        expect(tokenCents(settledCentsOf(totals), 'A', primary)).toBe(
          before.cents
        )
      }
    }
  })

  it('leaves every cent no part names with the own token', () => {
    const old = { total: 390 }
    expect(tokenCents(old, 'A', 'A')).toBe(390)
    expect(tokenCents(old, 'B', 'A')).toBe(0)
    expect(creditTokenCents(old, 'B', 'A', 9.75)).toEqual({
      total: 399.75,
      byToken: { B: 9.75 },
    })
    expect(creditTokenCents(old, 'A', 'A', 9.75)).toEqual({ total: 399.75 })
  })

  it.each([
    [0.30001, 0.3],
    [0.00004, 0],
    [0, 0],
    [-0.00001, 0],
    [-2, 0],
  ])(
    'reads a part stored as %d as %d, and the next write drops a part at zero',
    (stored, read) => {
      const row = { total: 10, byToken: { B: stored } }
      expect(tokenCents(row, 'B', 'A')).toBe(read)
      expect(tokenCents(row, 'A', 'A')).toBe(10 - read)
      expect(creditTokenCents(row, 'A', 'A', 1)).toEqual({
        total: 11,
        ...(read > 0 ? { byToken: { B: read } } : {}),
      })
    }
  )

  it('never reads the own token below zero under parts above the total', () => {
    const row = { total: 1, byToken: { B: 2 } }
    expect(tokenCents(row, 'A', 'A')).toBe(0)
    expect(tokenCents(row, 'B', 'A')).toBe(2)
  })

  it('drops a part a correction takes to zero, and the last one with its split', () => {
    const two = { total: 10, byToken: { B: 3, C: 2 } }
    const one = creditTokenCents(two, 'B', 'A', -3)
    expect(one).toEqual({ total: 7, byToken: { C: 2 } })
    expect(creditTokenCents(one, 'C', 'A', -2)).toEqual({ total: 5 })
  })

  it('never names the own token, whatever the row names', () => {
    const row = { total: 10, byToken: { A: 4, B: 2 } }
    expect(tokenCents(row, 'A', 'A')).toBe(8)
    expect(creditTokenCents(row, 'A', 'A', 1)).toEqual({
      total: 11,
      byToken: { B: 2 },
    })
  })

  it('two rows differ in their earned split when any part does', () => {
    const row = (parts?: Record<string, number>) => ({
      ...emptyLifetimeTotals(),
      tabEarnedCents: 10,
      tabSettledBaseUnits: { A: '1', B: '1', C: '1' },
      ...(parts ? { tabEarnedCentsByToken: parts } : {}),
    })
    const differ = (a?: Record<string, number>, b?: Record<string, number>) =>
      changedLifetimeFields(row(a), row(b))
    const split = ['tabEarnedCentsByToken']
    expect(differ({ B: 3, C: 2 }, { C: 2, B: 3 })).toEqual([])
    expect(differ({ B: 0 }, undefined)).toEqual([])
    expect(differ({ B: 3, C: 2 }, { B: 4, C: 2 })).toEqual(split)
    // The own token keeps its 5 cents.
    expect(differ({ B: 3, C: 2 }, { B: 4, C: 1 })).toEqual(split)
    expect(differ(undefined, { B: 3 })).toEqual(split)
    // A part of a token with no units.
    expect(differ({ D: 2 }, undefined)).toEqual(split)
    expect(readLifetimeTotals(null)).toStrictEqual(emptyLifetimeTotals())
  })
})

describe('the own token of a deployment', () => {
  it.each([
    ['one contract', { BALANCE_CONTRACTS: '' }, XLM_SAC],
    ['two contracts', {}, XLM_SAC],
    [
      'the USDC contract as its own',
      { TAB_CONTRACT_ID: USDC_TAB, TOKEN_CONTRACT_ID: USDC_SAC },
      USDC_SAC,
    ],
    ['no token setting', { TOKEN_CONTRACT_ID: '' }, XLM_SAC],
    [
      'a token contract the registry does not know',
      { TOKEN_CONTRACT_ID: TOKEN, BALANCE_CONTRACTS: '' },
      TOKEN,
    ],
    [
      'no contract of its own and no list',
      { TAB_CONTRACT_ID: '', BALANCE_CONTRACTS: '' },
      null,
    ],
  ])('is the token a request with no token means: %s', (_name, set, want) => {
    for (const [key, value] of Object.entries(set)) vi.stubEnv(key, value)
    expect(primaryToken()).toBe(want)
    expect(defaultToken()?.sac ?? null).toBe(want)
  })

  it('is read without the list, and a malformed list lists nothing', () => {
    expect(holdsSeveralTokens()).toBe(true)
    vi.stubEnv('BALANCE_CONTRACTS', 'usdc')
    expect(primaryToken()).toBe(XLM_SAC)
    expect(holdsSeveralTokens()).toBe(false)
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(holdsSeveralTokens()).toBe(false)
  })
})

describe('a list with no contract of the own', () => {
  it('is refused as any malformed list, and lists nothing', () => {
    const code = () => {
      try {
        deploymentTokens()
      } catch (error) {
        return (error as { data?: { code?: string } }).data?.code
      }
      return null
    }
    expect(code()).toBeNull()
    expect(listedBalanceContract(USDC_TAB)).toEqual({
      tokenContractId: USDC_SAC,
    })
    const refused = () => {
      expect(code()).toBe('CHAIN_CONFIG_INVALID')
      expect(holdsSeveralTokens()).toBe(false)
      expect(listedBalanceContract(USDC_TAB)).toBeNull()
    }
    vi.stubEnv('TAB_CONTRACT_ID', '')
    for (const list of [LIST, `usdc:${USDC_TAB}`, `xlm:${TAB}`]) {
      vi.stubEnv('BALANCE_CONTRACTS', list)
      refused()
    }
    vi.stubEnv('TOKEN_CONTRACT_ID', '')
    refused()
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(code()).toBeNull()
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
    // Also where the USDC contract is the only one.
    vi.stubEnv('BALANCE_CONTRACTS', '')
    vi.stubEnv('TAB_CONTRACT_ID', USDC_TAB)
    vi.stubEnv('TOKEN_CONTRACT_ID', USDC_SAC)
    expect(await tokens()).toEqual([
      [30, 'USDC'],
      [10, 'XLM'],
    ])
  })

  it('is XLM for the own token contract, listed in the registry or not', async () => {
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
    for (const own of [TOKEN, XLM_SAC, USDC_SAC, null]) {
      expect(tokenCodeOf('TESTNET', XLM_SAC, own)).toBe('XLM')
      expect(tokenCodeOf('TESTNET', USDC_SAC, own)).toBe('USDC')
      expect(tokenCodeOf('TESTNET', undefined, own)).toBe('XLM')
    }
    expect(tokenCodeOf('TESTNET', TOKEN, TOKEN)).toBe('XLM')
  })

  it('is not known for a contract the row names and nobody lists', async () => {
    const w = await world()
    await w.tip('xlm', 10)
    vi.setSystemTime(Date.now() + 1_000)
    await w.tip('usdc', 30)
    // The USDC pair as if it had held a token this deployment never knew.
    await w.t.run(async (ctx) => {
      for (const pair of await ctx.db.query('tabVouchers').collect())
        if (pair.tokenContractId === USDC_SAC)
          await ctx.db.patch(pair._id, { tokenContractId: TOKEN })
    })
    const { page } = await as(w.t, w.s.authorId).query(api.activity.mine, {
      role: 'writer',
      paginationOpts: { numItems: 10, cursor: null },
    })
    expect(page.map((e) => [e.amountCents, e.baseUnits.token])).toEqual([
      [30, null],
      [10, 'XLM'],
    ])
    // Its amounts are still the row's own.
    expect(page[0]!.baseUnits.gross).toBe(
      await w.t.run(
        async (ctx) =>
          (await ctx.db.query('tabReceipts').collect()).find(
            (r) => r._id === page[0]!.id
          )!.amount
      )
    )
    // A mainnet row that names a token: this registry lists none there.
    expect(tokenCodeOf('MAINNET', USDC_SAC, XLM_SAC)).toBeNull()
    expect(tokenCodeOf('MAINNET', undefined, XLM_SAC)).toBe('XLM')
  })

  it('reads no setting, so a malformed one changes and stops no label', () => {
    for (const [key, value] of [
      ['TOKEN_CONTRACT_ID', 'not-a-contract'],
      ['TAB_CONTRACT_ID', 'not-a-contract'],
      ['BALANCE_CONTRACTS', 'usdc'],
      ['STELLAR_NETWORK', 'nowhere'],
    ] as const)
      vi.stubEnv(key, value)
    expect(() => primaryToken()).toThrow()
    expect(tokenCodeOf('TESTNET', XLM_SAC, null)).toBe('XLM')
    expect(tokenCodeOf('TESTNET', USDC_SAC, null)).toBe('USDC')
    expect(tokenCodeOf('TESTNET', undefined, null)).toBe('XLM')
    expect(tokenCodeOf('TESTNET', TOKEN, null)).toBeNull()
  })
})
