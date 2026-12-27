/// <reference types="vite/client" />
/**
 * What a writer reads, reconciled: the tips to them one by one
 * (`activity.mine`), their three figures (`earnings.mine`) and what the Tab
 * contract holds for them, through many odd tips. Two readers, three pairs,
 * amounts that divide badly by the 2.5% fee, a price that changes between
 * tips, payments that cover a tip only in part, and claims in between.
 *
 * The contract is a small model of `contracts/tab`: a pair's payment moves
 * its paid amount, the fee is the step of the cumulative 250 bps fee, and a
 * claim takes everything held for the writer.
 */
import { convexTest } from 'convex-test'
import type { FunctionReturnType } from 'convex/server'
import { expect, it } from 'vitest'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { activityItemOf, type ActivityEntry } from '../../lib/payments/views'
import { seedAddress } from './fixtures'
import {
  as,
  declareKey,
  ev,
  HIGHLIGHT,
  ingest,
  LEDGER,
  modules,
  PASSPHRASE,
  prepare,
  READER,
  seed,
  sign,
  submit,
  VALID_UNTIL,
  withTabEnv,
  WRITER,
  XLM,
} from './tab-kit'

withTabEnv()

const ZERO = BigInt(0)
const SECOND_READER = seedAddress(77)
/** The contract's fee on a pair's cumulative amount, rounded down. */
const feeOn = (paid: bigint) => (paid * BigInt(250)) / BigInt(10_000)
const sum = (values: readonly bigint[]) =>
  values.reduce((total, value) => total + value, ZERO)
/** Cents as whole steps of the 1/10,000-cent grid every figure is kept on. */
const steps = (cents: number) => {
  const value = cents * 10_000
  expect(Math.abs(value - Math.round(value))).toBeLessThan(1e-3)
  return BigInt(Math.round(value))
}

type Pair = {
  reader: string
  keyId: number
  /** Accepted, and paid on chain so far. */
  cumulative: bigint
  paid: bigint
}

async function world() {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const secondReaderId = await t.run((ctx) =>
    ctx.db.insert('users', {
      username: 'second-reader',
      email: 'second-reader@example.test',
      stellarAddress: SECOND_READER,
      stellarAddressVerifiedAt: Date.now(),
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  )
  const deep = BigInt(900) * XLM
  await ingest(t, ev.deposited(READER, deep, deep + BigInt(10) * XLM))
  await ingest(t, ev.deposited(SECOND_READER, deep, deep))
  await declareKey(t, undefined, SECOND_READER)
  for (const keyId of [1, 2])
    await ingest(t, ev.keyRegistered(READER, keyId, VALID_UNTIL, deep))
  await ingest(t, ev.keyRegistered(SECOND_READER, 0, VALID_UNTIL, deep))

  const userOf = { [READER]: s.readerId, [SECOND_READER]: secondReaderId }
  const pairs: Pair[] = [
    { reader: READER, keyId: 1, cumulative: ZERO, paid: ZERO },
    { reader: READER, keyId: 2, cumulative: ZERO, paid: ZERO },
    { reader: SECOND_READER, keyId: 0, cumulative: ZERO, paid: ZERO },
  ]
  /** Each tip as sent: its cents, and its place in its pair's amount. */
  const tips = new Map<
    string,
    { pair: Pair; cents: number; from: bigint; to: bigint }
  >()
  let ledger = LEDGER + 1
  /** Held by the contract for the writer, and what they took out. */
  let claimable = ZERO
  let claimed = ZERO

  const setPrice = (priceUsd: number) =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query('xlmPriceCache').first())!
      await ctx.db.patch(row._id, { priceUsd, fetchedAt: Date.now() })
    })
  async function tip(pair: Pair, cents: number, line: boolean) {
    const userId = userOf[pair.reader]!
    const prepared = await prepare(t, s, {
      cents,
      keyId: pair.keyId,
      userId,
      ...(line ? { highlight: HIGHLIGHT } : {}),
    })
    const { receipt, receiptId } = await submit(t, s, prepared, {
      userId,
      signature: sign(prepared, pair.reader),
    })
    const from = pair.cumulative
    pair.cumulative = BigInt(receipt.cumulativeAfter)
    tips.set(receiptId, { pair, cents, from, to: pair.cumulative })
  }
  /** One payment of the pair up to `paidAfter`, as the contract makes it. */
  async function pay(pair: Pair, paidAfter = pair.cumulative) {
    const gross = paidAfter - pair.paid
    const fee = feeOn(paidAfter) - feeOn(pair.paid)
    claimable += gross - fee
    pair.paid = paidAfter
    return ev.tabSettled(
      {
        reader: pair.reader,
        keyId: pair.keyId,
        cumulative: pair.cumulative,
        paidAfter,
        gross,
        fee,
      },
      { ledger: ledger++ }
    )
  }
  async function claim() {
    const amount = claimable
    claimable = ZERO
    claimed += amount
    await ingest(t, ev.claimed(WRITER, amount, { ledger: ledger++ }))
  }

  async function read() {
    const writer = as(t, s.authorId)
    type Page = FunctionReturnType<typeof api.activity.mine>
    const rows: ActivityEntry[] = []
    for (let cursor: string | null = null, done = false; !done; ) {
      const page: Page = await writer.query(api.activity.mine, {
        role: 'writer',
        paginationOpts: { numItems: 50, cursor },
      })
      rows.push(...page.page)
      cursor = page.continueCursor
      done = page.isDone
    }
    const figures = (await writer.query(api.earnings.mine, {}))!
    const now = Date.now()
    return { rows, figures, items: rows.map((row) => activityItemOf(row, now)) }
  }

  /** Everything the writer reads, against the contract and against itself. */
  async function reconcile() {
    const { rows, figures, items } = await read()

    // Base units: each row is its gross less its step of the cumulative
    // fee, so the rows add up to the pairs, to the last unit.
    const gross = sum(rows.map((row) => BigInt(row.baseUnits.gross)))
    const net = sum(rows.map((row) => BigInt(row.baseUnits.net)))
    expect(gross).toBe(sum(pairs.map((pair) => pair.cumulative)))
    expect(gross - net).toBe(sum(pairs.map((pair) => feeOn(pair.cumulative))))
    // What can be withdrawn is what the contract holds, to the last unit.
    expect(BigInt(figures.baseUnits.available)).toBe(claimable)
    expect(BigInt(figures.baseUnits.collected)).toBe(claimed)

    // Dollars: each row is the tip less its fee, and the figures are the
    // sums of the rows, on the grid, with nothing lost to rounding.
    for (const row of rows)
      expect(steps(row.amountCents)).toBe(
        steps(row.netCents) + steps(row.feeCents)
      )
    const shares = sum(rows.map((row) => steps(row.netCents)))
    expect(
      steps(figures.pendingCents) +
        steps(figures.onHoldCents) +
        steps(figures.availableCents) +
        steps(figures.collectedCents)
    ).toBe(shares)
    const paidShares = sum(rows.map((row) => steps(row.paidNetCents)))
    expect(steps(figures.availableCents) + steps(figures.collectedCents)).toBe(
      paidShares
    )
    // Each tip once, and of each what its pair has paid: 97.5% of the
    // covered part of its own cents, never rounded up.
    expect(rows.map((row) => row.id).sort()).toEqual([...tips.keys()].sort())
    for (const row of rows) {
      const { pair, cents, from, to } = tips.get(row.id)!
      const paidTo = pair.paid < to ? pair.paid : to
      const covered = paidTo > from ? paidTo - from : ZERO
      expect(row.amountCents).toBe(cents)
      expect(steps(row.netCents)).toBe(BigInt(cents * 9_750))
      expect(steps(row.paidNetCents)).toBe(
        (BigInt(cents * 9_750) * covered) / (to - from)
      )
    }
    return { rows, figures, items }
  }
  return { t, s, pairs, setPrice, tip, pay, claim, read, reconcile }
}

/** A fixed sequence of numbers in [0, 1), so a failure repeats. */
function sequence(seed: number) {
  let at = seed
  return () => {
    at = (at * 1_103_515_245 + 12_345) % 2_147_483_648
    return at / 2_147_483_648
  }
}

const PRICES = [1, 0.1156, 0.3337, 0.0731, 0.4219]
// Together under the reader's daily limit.
const AMOUNTS = [1, 3, 7, 10, 11, 33, 41, 67, 99, 100, 101, 133]

it.each([1, 2, 3])(
  'every tip to the writer adds up to their figures and to the contract (sequence %i)',
  async (seedNumber) => {
    const next = sequence(seedNumber)
    const pick = <V>(from: readonly V[]) =>
      from[Math.floor(next() * from.length)]!
    const w = await world()
    let tips = 0
    for (let step = 0; step < 60; step++) {
      const pair = pick(w.pairs)
      const act = next()
      if (act < 0.55) {
        await w.setPrice(pick(PRICES))
        await w.tip(pair, pick(AMOUNTS), next() < 0.5)
        tips += 1
      } else if (act < 0.85 && pair.cumulative > pair.paid) {
        const open = pair.cumulative - pair.paid
        // Three in four pay all that is owed; the others end inside a tip.
        const part =
          next() < 0.75
            ? open
            : (open * BigInt(1 + Math.floor(next() * 998))) / BigInt(1_000)
        if (part > ZERO) await ingest(w.t, await w.pay(pair, pair.paid + part))
      } else if (act >= 0.85) await w.claim()
      await w.reconcile()
    }
    expect(tips).toBeGreaterThan(25)
    for (const pair of w.pairs)
      if (pair.cumulative > pair.paid) await ingest(w.t, await w.pay(pair))
    const paid = await w.reconcile()
    expect(paid.figures).toMatchObject({ pendingCents: 0, onHoldCents: 0 })
    expect(paid.items.every((item) => item.status === 'on-chain')).toBe(true)
    await w.claim()
    const { figures } = await w.reconcile()
    expect(figures.baseUnits.available).toBe('0')
    expect(figures.availableCents).toBe(0)
    expect(figures.collectedCents).toBe(figures.totalCents)
  }
)
