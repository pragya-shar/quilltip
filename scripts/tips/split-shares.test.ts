/// <reference types="vite/client" />
// The shares of a direct tip are those of the moment it was paid. Core pays
// each writer in the tip's own transaction, and Quilltip credits the tip
// later: after the next sync, after the check by hash, or days later from the
// review. A change of the shares or of the author in between changes nothing
// about a tip already paid. Each case reads both writers' lists and totals: a
// wrong division leaves every count and the sum as they are.
import { describe, expect, it } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import { applyV2TipEarnings } from '../../convex/lib/v2Earnings'
import { AUTHOR, seedAddress, successResponse } from '../chain/fixtures'
import {
  ARTICLE_KEY,
  COAUTHOR,
  GUEST2,
  VERIFIED,
  as,
  eventFor,
  keyOf,
  newWorld,
  prepare,
  sendAndVerify,
  seed,
  tableCounts,
  withWalletTipEnv,
  type Seeded,
  type T,
} from './wallet-tip-kit'
import {
  GROSS,
  L,
  NOTHING,
  books,
  both,
  changed,
  checkByHash,
  hashOf,
  indexerAt,
  moved,
  oneShare,
  rawEvent,
  read,
  readIn,
  registered,
  rowOf,
  shared,
  signedIn,
  sync,
  tipped,
  type At,
  type Shares,
} from './shares-kit'

withWalletTipEnv()

const NEXT_AUTHOR = seedAddress(33)
const TWO = { writers: 2 }

/** Of the signed-in tip (net 975,001, 40 cents), by the co-author's part. */
const PAID = {
  30: { author: oneShare('682501', 27.3), coauthor: oneShare('292500', 11.7) },
  40: { author: oneShare('585001', 23.4), coauthor: oneShare('390000', 15.6) },
  50: { author: oneShare('487501', 19.5), coauthor: oneShare('487500', 19.5) },
}
const ALL_TO_AUTHOR = { author: oneShare('975001', 39), coauthor: NOTHING }
const NOBODY = { author: NOTHING, coauthor: NOTHING }

/** Of a wallet's tip (net 39,000,000, 100 cents). */
const WALLET = {
  30: {
    author: oneShare('27300000', 68.25),
    coauthor: oneShare('11700000', 29.25),
  },
  40: {
    author: oneShare('23400000', 58.5),
    coauthor: oneShare('15600000', 39),
  },
}

/** An article registered with `shares`, 70/30 unless the case says so. */
async function world(shares: Shares = shared(3_000)) {
  const t = newWorld()
  const s = await seed(t)
  return { t, s, key: await registered(t, s, shares) }
}

/** The sync credits the tip, and the next one adds nothing. */
async function creditedOnce(t: T) {
  expect(await sync(t)).toMatchObject({ credited: 1 })
  expect(await sync(t)).toMatchObject({ credited: 0 })
}

/** More accounts that name the co-author's wallet. */
const addLinks = (t: T, n: number, more: object = {}) =>
  t.run(async ({ db }) => {
    for (let i = 0; i < n; i++)
      await db.insert('users', {
        username: `link-${i}-of-${n}`,
        stellarAddress: COAUTHOR,
        ...more,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
  })

const publicCount = (t: T, s: Seeded) =>
  t.query(internal.tips.getArticleTipStats, { articleId: s.splitId })

describe('a signed-in reader’s tip on a shared article', () => {
  it.each([
    ['article', false],
    ['passage', true],
  ])(
    'a later change from 70/30 to 60/40 leaves the shares of a paid %s tip',
    async (_kind, passage) => {
      const { t, s, key } = await world()
      const tip = await signedIn(t, s, key, { passage })
      await read(t, tipped(tip, TWO, { ledger: L + 2 }))
      await read(t, changed(key, shared(4_000), { ledger: L + 3 }))
      // Two writers before and after: no count can tell the change.
      const seen = await t.run(async ({ db }) => ({
        event: (await db
          .query('chainEvents')
          .withIndex('by_type_ledger', (q) => q.eq('type', 'tipped'))
          .unique())!.data,
        article: await db
          .query('chainArticles')
          .withIndex('by_article_key', (q) => q.eq('articleKey', key))
          .unique(),
      }))
      expect(seen.event).toMatchObject({ split_count: 2 })
      expect(seen.article!.splits).toEqual(shared(4_000))

      await creditedOnce(t)
      expect(await both(t, s)).toEqual(PAID[30])
      expect(await rowOf(t, tip.id)).toMatchObject({
        onChainGrossBaseUnits: '1000001',
        feeBaseUnits: '25000',
        netBaseUnits: '975001',
      })
      expect(await books(t, s.readerId)).toEqual(NOTHING)
    }
  )

  it('a tip after the change is divided by the new shares', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await read(t, changed(key, shared(4_000), { ledger: L + 2 }))
    await read(t, tipped(tip, TWO, { ledger: L + 3 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[40])
  })

  it('of three divisions the last one before the tip counts', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await read(
      t,
      changed(key, shared(4_000), { ledger: L + 2 }),
      changed(key, shared(5_000), { ledger: L + 3 }),
      tipped(tip, TWO, { ledger: L + 4 }),
      changed(key, shared(3_000), { ledger: L + 5 })
    )
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[50])
  })

  it('the author’s whole tip stays theirs when they share the article later', async () => {
    const { t, s, key } = await world([])
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, { writers: 0 }, { ledger: L + 2 }))
    await read(t, changed(key, shared(4_000), { ledger: L + 3 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(ALL_TO_AUTHOR)
  })

  it('a co-author keeps their share of a tip from before they were taken out', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, TWO, { ledger: L + 2 }))
    await read(t, changed(key, [], { ledger: L + 3 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[30])
  })

  it.each<[string, At, At, 30 | 40]>([
    [
      'the tip in the first of two transactions',
      { ledger: L + 2, tx: 1 },
      { ledger: L + 2, tx: 2 },
      30,
    ],
    [
      'the tip in the second of two transactions',
      { ledger: L + 2, tx: 2 },
      { ledger: L + 2, tx: 1 },
      40,
    ],
    [
      'the tip first in one transaction',
      { ledger: L + 2, tx: 1, index: 0 },
      { ledger: L + 2, tx: 1, index: 1 },
      30,
    ],
    [
      'the tip last in one transaction',
      { ledger: L + 2, tx: 1, index: 1 },
      { ledger: L + 2, tx: 1, index: 0 },
      40,
    ],
  ])(
    'a tip and a change in one ledger, %s',
    async (_order, tipAt, changeAt, part) => {
      const { t, s, key } = await world()
      const tip = await signedIn(t, s, key)
      const events = [
        tipped(tip, TWO, tipAt),
        changed(key, shared(4_000), changeAt),
      ].sort((a, b) => (a.id < b.id ? -1 : 1))
      await read(t, ...events)
      // The shares that stand at the credit are neither of the two.
      await read(t, changed(key, shared(5_000), { ledger: L + 3 }))
      await creditedOnce(t)
      expect(await both(t, s)).toEqual(PAID[part])
    }
  )

  it('two changes in one ledger count by their place, whichever was stored first', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await read(t, changed(key, shared(5_000), { ledger: L + 2, tx: 2 }))
    await read(t, changed(key, shared(4_000), { ledger: L + 2, tx: 1 }))
    await read(t, tipped(tip, TWO, { ledger: L + 3 }))
    await read(t, changed(key, shared(3_000), { ledger: L + 4 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[50])
  })

  // An earlier release kept no count in the row. The tip's event has it.
  it.each([
    ['two writers', 3_000, 2, PAID[30]],
    ['the author alone', 0, 0, ALL_TO_AUTHOR],
  ])(
    'a paid row with no count of its own, %s',
    async (_name, part, writers, paid) => {
      const { t, s, key } = await world(part ? shared(part) : [])
      const tip = await signedIn(t, s, key)
      await read(t, tipped(tip, { writers }, { ledger: L + 2 }))
      await t.run((ctx) =>
        ctx.db.patch(tip.id, { onChainSplitCount: undefined })
      )
      await read(t, changed(key, shared(4_000), { ledger: L + 3 }))
      await creditedOnce(t)
      expect(await both(t, s)).toEqual(paid)
    }
  )

  it('a change in an earlier epoch of the network does not count', async () => {
    const { t, s, key } = await world()
    // Keys and ledger numbers come again after a reset of the test network.
    await readIn(t, 'testnet-before', [
      changed(key, shared(5_000), { ledger: L + 2 }),
    ])
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, TWO, { ledger: L + 3 }))
    await read(t, changed(key, shared(4_000), { ledger: L + 4 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[30])
  })
})

describe('the article moves to another author', () => {
  async function withNextAuthor() {
    const w = await world()
    const nextId = await w.t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'next',
        stellarAddress: NEXT_AUTHOR,
        ...VERIFIED,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    return { ...w, nextId }
  }

  it('after a tip: author and co-author keep their shares of it', async () => {
    const { t, s, key, nextId } = await withNextAuthor()
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, TWO, { ledger: L + 2 }))
    await read(t, moved(key, AUTHOR, NEXT_AUTHOR, { ledger: L + 3 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[30])
    expect(await books(t, nextId)).toEqual(NOTHING)
  })

  it('before a tip: the first share is the new author’s, as Core paid it', async () => {
    const { t, s, key, nextId } = await withNextAuthor()
    const tip = await signedIn(t, s, key)
    await read(t, moved(key, AUTHOR, NEXT_AUTHOR, { ledger: L + 2 }))
    await read(
      t,
      tipped(tip, { writers: 2, author: NEXT_AUTHOR }, { ledger: L + 3 })
    )
    await read(t, changed(key, shared(4_000, NEXT_AUTHOR), { ledger: L + 4 }))
    await creditedOnce(t)
    expect(await books(t, nextId)).toEqual(PAID[30].author)
    expect(await both(t, s)).toEqual({
      author: NOTHING,
      coauthor: PAID[30].coauthor,
    })
  })
})

describe('a wallet’s tip on a shared article, whichever way it is found', () => {
  type Step = 'hash' | 'tip' | 'change'
  const BEFORE = L + 2
  const TIP = L + 3
  const AFTER = L + 4

  it.each<[string, Step[], number, 30 | 40]>([
    [
      'found by its hash before a later change',
      ['hash', 'tip', 'change'],
      AFTER,
      30,
    ],
    [
      'found by its hash after a later change',
      ['change', 'hash', 'tip'],
      AFTER,
      30,
    ],
    [
      'found by its hash before an earlier change is read',
      ['hash', 'change', 'tip'],
      BEFORE,
      40,
    ],
    [
      'found by the indexer before a later change',
      ['tip', 'change'],
      AFTER,
      30,
    ],
    [
      'found by the indexer after an earlier change',
      ['change', 'tip'],
      BEFORE,
      40,
    ],
  ])('%s', async (_name, steps, changeAt, part) => {
    const { t, s, key } = await world()
    const p = await prepare(t, s.splitId)
    const at = { ledger: TIP }
    const hash = hashOf(at)
    const paid = eventFor(p, { splitCount: 2 })
    for (const step of steps) {
      if (step === 'change')
        await read(t, changed(key, shared(4_000), { ledger: changeAt }))
      if (step === 'tip') await read(t, rawEvent(paid, at))
      if (step === 'hash')
        await sendAndVerify(
          t,
          p,
          () => successResponse(hash, [[paid]], at.ledger),
          hash
        )
    }
    await sync(t)
    expect(await sync(t)).toMatchObject({ credited: 0 })
    expect(await both(t, s)).toEqual(WALLET[part])
  })

  it('the author’s whole tip is credited at once, with no event stored', async () => {
    const t = newWorld()
    const s = await seed(t)
    const p = await prepare(t, s.articleId)
    const hash = hashOf({ ledger: TIP })
    await sendAndVerify(
      t,
      p,
      () => successResponse(hash, [[eventFor(p)]]),
      hash
    )
    expect((await tableCounts(t)).chainEvents).toBe(0)
    expect(await both(t, s)).toEqual({
      author: oneShare('39000000', 97.5),
      coauthor: NOTHING,
    })
    expect(await sync(t)).toMatchObject({ credited: 0 })
  })
})

describe('a tip credited later from the review', () => {
  it('gets the shares of its payment, not of the decision', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    // Its ledger is before the one known at the prepare: held for review.
    await t.run((ctx) =>
      ctx.db.patch(tip.submissionId, { createdLedger: L + 50 })
    )
    await read(t, tipped(tip, TWO, { ledger: L + 2 }))
    expect(await sync(t)).toMatchObject({ credited: 0 })
    expect(await rowOf(t, tip.id)).toMatchObject({
      status: 'MISMATCH',
      mismatchReason: 'field:ledger',
      needsReview: true,
    })
    expect(await both(t, s)).toEqual(NOBODY)

    await read(t, changed(key, shared(4_000), { ledger: L + 60 }))
    await t.mutation(internal.chain.review.resolveFlaggedTip, {
      table: 'tips',
      rowId: tip.id,
      resolution: 'credit_decoded',
      note: 'Payment verified on chain.',
    })
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[30])
  })
})

describe('the article and the people behind the shares', () => {
  it('the article of this epoch is found behind twenty older ones', async () => {
    const { t, s, key } = await world()
    await t.run(async ({ db }) => {
      const row = (await db
        .query('chainArticles')
        .withIndex('by_article_key', (q) => q.eq('articleKey', key))
        .unique())!
      const { _id, _creationTime, ...article } = row
      await db.delete(_id)
      for (let n = 0; n < 20; n++)
        await db.insert('chainArticles', {
          ...article,
          chainEpoch: `retired-${n}`,
          splits: [],
        })
      await db.insert('chainArticles', article)
    })
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, TWO, { ledger: L + 2 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[30])
  })

  it('fifty accounts with an unproved link do not hide the one that proved it', async () => {
    const t = newWorld()
    await addLinks(t, 50)
    const s = await seed(t)
    const key = await registered(t, s, shared(3_000))
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, TWO, { ledger: L + 2 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[30])
  })

  it('two accounts that proved one wallet get nothing, however far apart they stand', async () => {
    const { t, s, key } = await world()
    await addLinks(t, 49)
    await addLinks(t, 1, VERIFIED)
    const second = (await t.run((ctx) =>
      ctx.db
        .query('users')
        .filter((q) => q.eq(q.field('username'), 'link-0-of-1'))
        .unique()
    ))!._id
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, TWO, { ledger: L + 2 }))
    await creditedOnce(t)
    // The author's own share does not wait for theirs.
    expect(await both(t, s)).toEqual({
      author: PAID[30].author,
      coauthor: NOTHING,
    })
    expect(await books(t, second)).toEqual(NOTHING)
  })
})

describe('the shares cannot be told yet, or never', () => {
  const at = { ledger: L + 3 }
  const applied = (t: T, id: Awaited<ReturnType<typeof signedIn>>['id']) =>
    t.run((ctx) => applyV2TipEarnings(ctx, 'tips', id, Date.now()))
  const unknown = {
    status: 'CONFIRMED',
    earningsAppliedAt: expect.any(Number),
    earningsSkipReason: 'split_unknown',
  }

  it('a tip found by its hash waits for its event, and is credited once', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await checkByHash(t, tip, TWO, at)
    await indexerAt(t, L + 1)
    const before = await rowOf(t, tip.id)
    expect(before).toMatchObject({ status: 'CONFIRMED' })
    expect(await applied(t, tip.id)).toBe('waiting')
    expect(await sync(t)).toEqual({ credited: 0, more: false })
    expect(await rowOf(t, tip.id)).toEqual(before)
    expect(await both(t, s)).toEqual(NOBODY)

    // It changed before the tip, where the indexer had not read yet.
    await read(t, changed(key, shared(4_000), { ledger: L + 2 }))
    await read(t, tipped(tip, TWO, at))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[40])
    expect(await applied(t, tip.id)).toBe('already_applied')
  })

  it.each(['BEHIND_RETENTION', 'RESET_DETECTED'] as const)(
    'an indexer that lost ledgers (%s) proves nothing: the tip waits',
    async (status) => {
      const { t, s, key } = await world()
      const tip = await signedIn(t, s, key)
      await checkByHash(t, tip, TWO, at)
      await indexerAt(t, at.ledger + 5, status)
      expect(await applied(t, tip.id)).toBe('waiting')
      expect(await sync(t)).toEqual({ credited: 0, more: false })
      expect(await both(t, s)).toEqual(NOBODY)
      // An operator reads the lost ledgers in.
      await read(t, tipped(tip, TWO, at))
      await creditedOnce(t)
      expect(await both(t, s)).toEqual(PAID[30])
    }
  )

  it('an event of somebody else with the same reference is not the tip’s own', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await checkByHash(t, tip, TWO, at)
    await indexerAt(t, L + 1)
    // Anybody can send Core a tip that names this reference.
    const foreign = { writers: 2, tipper: GUEST2 }
    await read(t, tipped(tip, foreign, { ledger: L + 1, tx: 9 }))
    expect(await applied(t, tip.id)).toBe('waiting')
    await read(t, changed(key, shared(4_000), { ledger: L + 2 }))
    await read(t, tipped(tip, TWO, at))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[40])
  })

  it('a tip of an earlier epoch without its event waits for nothing', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await checkByHash(t, tip, TWO, at)
    await t.run((ctx) => ctx.db.patch(tip.id, { chainEpoch: 'testnet-before' }))
    // The indexer reads that epoch no more, wherever it stands.
    await indexerAt(t, L + 1)
    expect(await sync(t)).toEqual({ credited: 0, more: false })
    expect(await rowOf(t, tip.id)).toMatchObject(unknown)
    expect(await both(t, s)).toEqual(NOBODY)
    // The operator's count is of the present epoch.
    expect(
      await t.query(internal.tipEarnings.sharedTipsCount, {})
    ).toMatchObject({ splitUnknown: 0 })
  })

  it('once the indexer has read past the tip without its event, nobody is credited', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await checkByHash(t, tip, TWO, at)
    const counted = await publicCount(t, s)
    expect(counted).toMatchObject({ totalTips: 1 })
    // The tip's own ledger is the last one read: some of it can be missing.
    await indexerAt(t, at.ledger)
    expect(await applied(t, tip.id)).toBe('waiting')
    await indexerAt(t, at.ledger + 1)
    expect(await sync(t)).toEqual({ credited: 0, more: false })
    const row = await rowOf(t, tip.id)
    expect(row).toMatchObject(unknown)
    // Paid and counted as before: only the credit is missing.
    expect(row!.needsReview).not.toBe(true)
    expect(await publicCount(t, s)).toEqual(counted)
    expect(await both(t, s)).toEqual(NOBODY)
    // The operator sees it here, and not among the credited tips with no row.
    expect(await t.query(internal.tipEarnings.sharedTipsCount, {})).toEqual({
      paid: 0,
      withCoAuthors: 0,
      credited: 0,
      splitUnknown: 1,
    })
    expect(
      await t.query(internal.tipEarnings.unlistedTipsCount, {})
    ).toMatchObject({ tipsWithoutRow: 0 })
  })

  it('a list of shares with another length than the tip names is not used', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    // Core paid three writers. The change to three was never stored.
    await read(t, tipped(tip, { writers: 3 }, at))
    await indexerAt(t, at.ledger + 5)
    expect(await sync(t)).toMatchObject({ credited: 0 })
    expect(await rowOf(t, tip.id)).toMatchObject(unknown)
    expect(await both(t, s)).toEqual(NOBODY)
  })

  /** Changes of other articles, one transaction each, in one ledger. */
  const others = (n: number, ledger: number) =>
    Array.from({ length: n }, (_, i) =>
      changed(keyOf(0x5000 + i), shared(5_000), { ledger, tx: i + 1 })
    )

  it.each<[string, number, number, (typeof PAID)[30] | null]>([
    ['199 before the tip', 199, L + 2, PAID[30]],
    ['201 before the tip', 201, L + 2, null],
    ['201 after the tip', 201, L + 5, PAID[30]],
  ])(
    'the shares behind changes of other articles, %s',
    async (_place, n, ledger, paid) => {
      const { t, s, key } = await world()
      const tip = await signedIn(t, s, key)
      const events = [
        ...others(n, ledger),
        tipped(tip, TWO, at),
        changed(key, shared(4_000), { ledger: L + 4 }),
      ].sort((a, b) => (a.id < b.id ? -1 : 1))
      await read(t, ...events)
      await indexerAt(t, L + 10)
      expect(await sync(t)).toMatchObject({ credited: paid ? 1 : 0 })
      // Found, or credited to nobody. Never the shares that stand now.
      expect(await both(t, s)).toEqual(paid ?? NOBODY)
      if (!paid) expect(await rowOf(t, tip.id)).toMatchObject(unknown)
    }
  )

  it('the newest change before the tip is found in front of 201 older ones', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await read(t, ...others(201, L + 2))
    await read(t, changed(key, shared(4_000), { ledger: L + 3 }))
    await read(t, tipped(tip, TWO, { ledger: L + 4 }))
    await read(t, changed(key, shared(5_000), { ledger: L + 5 }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(PAID[40])
  })

  it('a row with no count of its own: the author alone needs no shares, so none have to be found', async () => {
    const { t, s, key } = await world([])
    const tip = await signedIn(t, s, key)
    await read(t, ...others(201, L + 2))
    await read(t, tipped(tip, { writers: 0 }, at))
    await read(t, changed(key, shared(4_000), { ledger: L + 4 }))
    await t.run((ctx) => ctx.db.patch(tip.id, { onChainSplitCount: undefined }))
    await creditedOnce(t)
    expect(await both(t, s)).toEqual(ALL_TO_AUTHOR)
  })

  it('sixty tips that wait hold up no other, and do not keep the sync running', async () => {
    const { t, s, key } = await world()
    const waiting: Array<{
      tip: Awaited<ReturnType<typeof signedIn>>
      place: At
    }> = []
    for (let i = 0; i < 60; i++) {
      const place = { ledger: L + 3, tx: i + 1 }
      const tip = await signedIn(t, s, key)
      await checkByHash(t, tip, TWO, place)
      waiting.push({ tip, place })
    }
    const alone = await signedIn(t, s, ARTICLE_KEY, { articleId: s.articleId })
    await checkByHash(t, alone, { writers: 0 }, { ledger: L + 3, tx: 61 })
    await indexerAt(t, L + 1)

    expect(await sync(t)).toMatchObject({ credited: 1 })
    expect(await both(t, s)).toEqual(ALL_TO_AUTHOR)
    expect(await sync(t)).toEqual({ credited: 0, more: false })

    await read(t, ...waiting.map(({ tip, place }) => tipped(tip, TWO, place)))
    for (let i = 0; i < 3; i++) await sync(t)
    expect(await sync(t)).toEqual({ credited: 0, more: false })
    const { author, coauthor } = await both(t, s)
    expect([author.tips, author.earned, author.wallet]).toEqual([
      61,
      '41925061',
      '41925061',
    ])
    expect([coauthor.tips, coauthor.earned, coauthor.wallet]).toEqual([
      60,
      '17550000',
      '17550000',
    ])
  })
})

describe('what one writer’s row works out from the share', () => {
  const direct = async (t: T, s: Seeded) => {
    const rows = []
    for (const userId of [s.authorId, s.coauthorId]) {
      const { page } = await as(t, userId).query(api.activity.mineDirect, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
      expect(page).toHaveLength(1)
      rows.push(page[0]!)
    }
    return rows
  }
  const total = (units: string[]) =>
    units.reduce((sum, one) => sum + BigInt(one), BigInt(0))

  // The net shares are the ledger's. The gross beside each is an estimate:
  // Core takes one fee from the whole tip and names no gross for one writer.
  it.each([
    [GROSS, 3_000],
    [GROSS, 1],
    [BigInt(1_000_003), 3_333],
    [BigInt(9_999_999), 5_000],
  ])(
    'of %s units with %s of 10,000 for the co-author: the nets add up, each gross is short of its part by less than one unit',
    async (gross, part) => {
      const { t, s, key } = await world(shared(part))
      const tip = await signedIn(t, s, key, { gross })
      await read(t, tipped(tip, TWO, { ledger: L + 2 }))
      await creditedOnce(t)
      const rows = await direct(t, s)
      const net = gross - (gross * BigInt(250)) / BigInt(10_000)
      expect(total(rows.map((row) => row.baseUnits.net))).toBe(net)
      for (const { baseUnits } of rows) {
        // The part itself is gross * share / net, seldom a whole number.
        const short =
          gross * BigInt(baseUnits.net) - BigInt(baseUnits.gross) * net
        expect(short >= BigInt(0) && short < net).toBe(true)
      }
      const missing = gross - total(rows.map((row) => row.baseUnits.gross))
      expect(missing >= BigInt(0) && missing < BigInt(rows.length)).toBe(true)
    }
  )

  it('so the two estimates of one tip can be one unit short of it', async () => {
    const { t, s, key } = await world()
    const tip = await signedIn(t, s, key)
    await read(t, tipped(tip, TWO, { ledger: L + 2 }))
    await creditedOnce(t)
    const rows = await direct(t, s)
    expect(rows.map((row) => row.baseUnits)).toMatchObject([
      { gross: '700001', net: '682501' },
      { gross: '299999', net: '292500' },
    ])
    expect(total(rows.map((row) => row.baseUnits.gross))).toBe(
      GROSS - BigInt(1)
    )
    expect((await rowOf(t, tip.id))!.onChainGrossBaseUnits).toBe(
      GROSS.toString()
    )
  })
})
