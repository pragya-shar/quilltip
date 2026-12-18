/// <reference types="vite/client" />
/**
 * Practice money in the tab ledger: the gift from `SessionGranted` and
 * `GiftGranted` (absolute, applied in event order), a granted key's cap
 * raised by `GrantKeyRaised`, two pots (a granted key spends the gift only,
 * any other key own money only, each reserved apart), and a withdrawal that
 * leaves the gift.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  SETTLE_GRACE_LEDGERS,
  rejectPair,
} from '../../convex/lib/chain/tabLedger'
import {
  EPOCH,
  LEDGER,
  PASSPHRASE,
  READER,
  SESSION_PUBLIC,
  as,
  type Seeded,
  VALID_UNTIL,
  WRITER,
  XLM,
  account,
  errorCode,
  ev,
  i128,
  ingest,
  modules,
  prepare,
  receiptStatuses,
  seed,
  setLedger,
  submit,
  tabEvent,
  tip,
  u32,
  withTabEnv,
} from './tab-kit'

withTabEnv()

const FUNDER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM
/** A granted key's cap is the whole gift. */
const CAP = GIFT

const sessionGranted = (
  keyId: number,
  amount: bigint,
  giftAfter: bigint,
  spendLimit = CAP
) =>
  tabEvent(
    'session_granted',
    [FUNDER, READER],
    [
      ['key_id', u32(keyId)],
      ['amount', i128(amount)],
      ['spend_limit', i128(spendLimit)],
      ['gift_after', i128(giftAfter)],
    ]
  )
const grantKeyRaised = (keyId: number, spendLimit: bigint) =>
  tabEvent(
    'grant_key_raised',
    [READER],
    [
      ['key_id', u32(keyId)],
      ['spend_limit', i128(spendLimit)],
    ]
  )
const giftGranted = (amount: bigint, giftAfter: bigint) =>
  tabEvent(
    'gift_granted',
    [FUNDER, READER],
    [
      ['amount', i128(amount)],
      ['gift_after', i128(giftAfter)],
    ]
  )

/** A newcomer: the events `grant_session` publishes, in order. */
async function granted(t: ReturnType<typeof convexTest>) {
  const s = await seed(t, { open: false })
  await ingest(
    t,
    ev.deposited(READER, GIFT, GIFT),
    ev.keyRegistered(READER, 0, VALID_UNTIL, CAP),
    sessionGranted(0, GIFT, GIFT)
  )
  return s
}

async function keyRow(t: ReturnType<typeof convexTest>, keyId: number) {
  return t.run(
    async (ctx) =>
      (await ctx.db.query('tabSessionKeys').collect()).find(
        (k) => k.keyId === keyId
      )!
  )
}

describe('the gift in the ledger', () => {
  it('records the gift and marks the granted key', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const a = await account(t)
    expect(a.confirmedBalance).toBe(GIFT.toString())
    expect(a.gift).toBe(GIFT.toString())
    expect((await keyRow(t, 0)).granted).toBe(true)
  })

  it('adds practice money again with GiftGranted', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT * BigInt(2)),
      giftGranted(GIFT, GIFT * BigInt(2))
    )
    expect((await account(t)).gift).toBe((GIFT * BigInt(2)).toString())
  })

  it('spends the gift only on a granted tip: an own-key tip leaves it', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    await ingest(
      t,
      ev.deposited(READER, BigInt(10) * XLM, GIFT + BigInt(10) * XLM)
    )
    const own = BigInt(4) * XLM
    await ingest(
      t,
      ev.tabSettled({ keyId: 1, cumulative: own, paidAfter: own, gross: own })
    )
    expect((await account(t)).gift).toBe(GIFT.toString())
    await ingest(
      t,
      ev.tabSettled({ keyId: 0, cumulative: XLM, paidAfter: XLM, gross: XLM })
    )
    expect((await account(t)).gift).toBe((GIFT - XLM).toString())
  })

  it('a replayed settlement leaves the gift', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const settled = ev.tabSettled({
      keyId: 0,
      cumulative: XLM,
      paidAfter: XLM,
      gross: XLM,
    })
    await ingest(t, settled)
    await ingest(t, settled)
    expect((await account(t)).gift).toBe((GIFT - XLM).toString())
  })

  it('ignores a gift event older than the gift it would overwrite', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    // Made first (older id), indexed last.
    const stale = giftGranted(GIFT, GIFT * BigInt(2))
    const deposit = ev.deposited(READER, GIFT, GIFT * BigInt(2))
    const raise = grantKeyRaised(0, GIFT * BigInt(2))
    const newer = giftGranted(GIFT, GIFT * BigInt(2))
    await ingest(t, deposit, raise, newer)
    const paid = BigInt(6) * XLM
    await ingest(
      t,
      ev.tabSettled({
        keyId: 0,
        cumulative: paid,
        paidAfter: paid,
        gross: paid,
      })
    )
    expect((await account(t)).gift).toBe((GIFT * BigInt(2) - paid).toString())
    await ingest(t, stale)
    expect((await account(t)).gift).toBe((GIFT * BigInt(2) - paid).toString())
  })

  it('an older SessionGranted for a new key still marks its key and leaves a newer gift', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    // A new key for the gift (amount 0), indexed after a newer gift.
    const register = ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT)
    const keyed = sessionGranted(1, BigInt(0), GIFT)
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT * BigInt(2)),
      grantKeyRaised(0, GIFT * BigInt(2)),
      giftGranted(GIFT, GIFT * BigInt(2))
    )
    await ingest(t, register, keyed)
    expect((await account(t)).gift).toBe((GIFT * BigInt(2)).toString())
    expect((await keyRow(t, 1)).granted).toBe(true)
  })

  it('a reconciliation sets the gift from the contract, and an older gift event does not undo it', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    // A granted settlement whose event was lost: the contract's gift is 4.
    const lost = GIFT - XLM
    const stale = giftGranted(GIFT, GIFT)
    const ledger = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: ledger })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger,
        balance: GIFT.toString(),
        gift: lost.toString(),
        paid: [],
      },
      apply: true,
    })
    expect(r.status).toBe('applied')
    expect((await account(t)).gift).toBe(lost.toString())
    await ingest(t, stale)
    expect((await account(t)).gift).toBe(lost.toString())
  })

  it('a second SessionGranted (a new key for the gift, amount 0) marks its key and counts the gift once', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    await ingest(
      t,
      ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT),
      sessionGranted(1, BigInt(0), GIFT)
    )
    const a = await account(t)
    expect(a.gift).toBe(GIFT.toString())
    expect(a.confirmedBalance).toBe(GIFT.toString())
    expect((await keyRow(t, 0)).granted).toBe(true)
    expect((await keyRow(t, 1)).granted).toBe(true)
    // A new key with a new gift: gift_after is absolute, never added twice.
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT * BigInt(2)),
      ev.keyRegistered(READER, 2, VALID_UNTIL, GIFT * BigInt(2)),
      sessionGranted(2, GIFT, GIFT * BigInt(2), GIFT * BigInt(2))
    )
    expect((await account(t)).gift).toBe((GIFT * BigInt(2)).toString())
  })

  it('leaves the gift in the balance after a withdrawal, and the account open', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const own = BigInt(3) * XLM
    await ingest(t, ev.deposited(READER, own, GIFT + own))
    await ingest(
      t,
      ev.withdrawStarted(GIFT + own, 9_000_000),
      ev.withdrawn(own)
    )
    const a = await account(t)
    expect(a.confirmedBalance).toBe(GIFT.toString())
    expect(a.status).toBe('OPEN')
  })

  it('closes an account with no gift on withdrawal, as before', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await ingest(
      t,
      ev.withdrawStarted(BigInt(10) * XLM, 9_000_000),
      ev.withdrawn(BigInt(10) * XLM)
    )
    const a = await account(t)
    expect(a.confirmedBalance).toBe('0')
    expect(a.status).toBe('CLOSED')
  })
})

describe('acceptance with a granted key', () => {
  it('accepts tips under a granted key up to the whole gift', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    // At $1 per XLM, the $5 gift covers $5 of tips. With no own money the
    // balance refuses first; the cap is the same amount.
    for (let i = 0; i < 5; i++) await tip(t, s, { cents: 100 })
    expect(await errorCode(tip(t, s, { cents: 1 }))).toBe('TAB_OVER_BALANCE')
  })

  it('holds each key to its own pot: a granted key to the gift, an own key to own money', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    const own = BigInt(10) * XLM
    await ingest(t, ev.deposited(READER, own, GIFT + own))
    // A cap above the gift, so the pot is what refuses.
    await ingest(t, grantKeyRaised(0, GIFT * BigInt(2)))
    // Granted tips up to the whole gift, and not a cent more.
    await tip(t, s, { cents: 200, keyId: 0 })
    await tip(t, s, { cents: 300, keyId: 0 })
    expect(await errorCode(tip(t, s, { cents: 1, keyId: 0 }))).toBe(
      'TAB_OVER_GIFT'
    )
    // Own-key tips up to all own money, none of it from the gift.
    for (let i = 0; i < 10; i++) await tip(t, s, { cents: 100, keyId: 1 })
    expect(await errorCode(tip(t, s, { cents: 1, keyId: 1 }))).toBe(
      'TAB_OVER_BALANCE'
    )
  })

  it('an own-key tip never takes the gift a waiting granted tip needs', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    const own = BigInt(2) * XLM
    await ingest(t, ev.deposited(READER, own, GIFT + own))
    // A $5 granted tip waits to settle. The balance holds $7: an own-key
    // tip of $3 would fit it, but only $2 is own money.
    await tip(t, s, { cents: 500, keyId: 0 })
    expect(await errorCode(tip(t, s, { cents: 300, keyId: 1 }))).toBe(
      'TAB_OVER_BALANCE'
    )
    await tip(t, s, { cents: 200, keyId: 1 })
  })

  it('counts a settled granted tip not yet indexed against the gift, not own money', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    const own = BigInt(3) * XLM
    await ingest(t, ev.deposited(READER, own, GIFT + own))
    await ingest(t, grantKeyRaised(0, GIFT * BigInt(2)))
    await tip(t, s, { cents: 400, keyId: 0 })
    // The settler paid it; its event is not indexed yet.
    await t.run(async (ctx) => {
      const v = (await ctx.db.query('tabVouchers').collect()).find(
        (row) => row.keyId === 0
      )!
      await ctx.db.patch(v._id, { paidOnChain: v.cumulative, indexedPaid: [] })
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, {
        outstanding: '0',
        settledUnindexed: v.cumulative,
      })
    })
    expect(await errorCode(tip(t, s, { cents: 200, keyId: 0 }))).toBe(
      'TAB_OVER_GIFT'
    )
    await tip(t, s, { cents: 100, keyId: 0 })
    await tip(t, s, { cents: 300, keyId: 1 })
  })

  it('a second gift raises the same key, so tipping goes on with no approval', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    for (let i = 0; i < 5; i++) await tip(t, s, { cents: 100 })
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe('TAB_OVER_BALANCE')
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT * BigInt(2)),
      grantKeyRaised(0, GIFT * BigInt(2)),
      giftGranted(GIFT, GIFT * BigInt(2))
    )
    expect((await keyRow(t, 0)).spendLimit).toBe((GIFT * BigInt(2)).toString())
    await tip(t, s, { cents: 100 })
  })

  it('applies a raised cap once and never lowers it', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    await ingest(t, grantKeyRaised(0, GIFT * BigInt(3)))
    await ingest(t, grantKeyRaised(0, GIFT * BigInt(2)))
    expect((await keyRow(t, 0)).spendLimit).toBe((GIFT * BigInt(3)).toString())
  })

  it('a granted tip accepted before a withdrawal keeps its claim on the gift', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    const own = BigInt(10) * XLM
    await ingest(t, ev.deposited(READER, own, GIFT + own))
    // A granted tip of $4.50 is accepted, not settled yet.
    await tip(t, s, { cents: 450, keyId: 0 })
    // The withdrawal pays the reader's own money; the gift stays.
    await ingest(
      t,
      ev.withdrawStarted(GIFT + own, 9_000_000),
      ev.withdrawn(own)
    )
    const a = await account(t)
    expect(a.confirmedBalance).toBe(GIFT.toString())
    expect(a.gift).toBe(GIFT.toString())
    // The accepted tip still holds its part of the gift: the granted key may
    // take only what is left ($0.50), never the $4.50 again.
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'TAB_OVER_BALANCE'
    )
    await tip(t, s, { cents: 50, keyId: 0 })
    const paid = (BigInt(450) * XLM) / BigInt(100)
    await ingest(
      t,
      ev.tabSettled({
        keyId: 0,
        cumulative: paid,
        paidAfter: paid,
        gross: paid,
      })
    )
    expect((await account(t)).gift).toBe((GIFT - paid).toString())
  })

  it('shows the two pots and the granted key in the balance session', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    const own = BigInt(3) * XLM
    await ingest(t, ev.deposited(READER, own, GIFT + own))
    await tip(t, s, { cents: 100, keyId: 0 })
    await tip(t, s, { cents: 200, keyId: 1 })
    const view = await as(t, s.readerId).query(api.balance.session, {})
    expect(view!.tokens[0]).toMatchObject({
      gift: GIFT.toString(),
      pots: {
        gift: { available: (GIFT - XLM).toString(), availableCents: 400 },
        own: { available: XLM.toString(), availableCents: 100 },
      },
    })
    expect(
      view!.devices.map((d: { keyId: number; granted: boolean }) => [
        d.keyId,
        d.granted,
      ])
    ).toEqual([
      [0, true],
      [1, false],
    ])
  })

  it('a granted tip and an own tip each meet the dollar limits and their own pot', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    const own = BigInt(30) * XLM
    await ingest(t, ev.deposited(READER, own, GIFT + own))
    // A cap above the gift, so the pot is what binds the granted key.
    await ingest(t, grantKeyRaised(0, GIFT * BigInt(2)))
    // The per-tip limit ($5) for both keys.
    for (const keyId of [0, 1]) {
      expect(await errorCode(tip(t, s, { cents: 501, keyId }))).toBe(
        'TAB_ABOVE_TIP_MAX'
      )
    }
    // The gift pot binds the granted key within the limits.
    await tip(t, s, { cents: 500, keyId: 0 })
    expect(await errorCode(tip(t, s, { cents: 1, keyId: 0 }))).toBe(
      'TAB_OVER_GIFT'
    )
    // The day's limit ($20) counts both keys' tips: $5 practice and $15 own.
    for (let i = 0; i < 3; i++) await tip(t, s, { cents: 500, keyId: 1 })
    expect(await errorCode(tip(t, s, { cents: 1, keyId: 1 }))).toBe(
      'TAB_DAILY_LIMIT'
    )
    // Own money left ($15) was never the limit.
    const a = await account(t)
    expect(BigInt(a.confirmedBalance) - BigInt(a.outstanding)).toBe(
      GIFT + own - BigInt(20) * XLM
    )
  })

  it('keeps a prepared tip valid until submit', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    const p = await prepare(t, s, { cents: 100 })
    await submit(t, s, p)
    expect((await keyRow(t, 0)).acceptedTotal).not.toBe('0')
  })
})

describe('practice money in cents (a 20% margin in tokens)', () => {
  /** A newcomer granted $5 at $1 per XLM: 6 XLM with the margin, cap 6 XLM. */
  async function grantedInCents(t: ReturnType<typeof convexTest>) {
    const s = await seed(t, { open: false })
    const tokens = BigInt(6) * XLM
    await ingest(
      t,
      ev.deposited(READER, tokens, tokens),
      ev.keyRegistered(READER, 0, VALID_UNTIL, tokens),
      sessionGranted(0, tokens, tokens, tokens)
    )
    await t.run(async (ctx) => {
      await ctx.db.insert('practiceCents', {
        userId: s.readerId,
        grantedCents: 500,
        spentCents: 0,
        updatedAt: Date.now(),
      })
    })
    return s
  }

  async function price(t: ReturnType<typeof convexTest>, usd: number) {
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('xlmPriceCache').collect()) {
        await ctx.db.patch(row._id, { priceUsd: usd, fetchedAt: Date.now() })
      }
    })
  }

  const receipts = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query('tabReceipts').collect()).length)

  const giftPot = async (
    t: ReturnType<typeof convexTest>,
    s: Awaited<ReturnType<typeof seed>>
  ) =>
    (await as(t, s.readerId).query(api.balance.session, {}))!.tokens[0]!.pots
      .gift

  it('the fifth $1 tip goes through after a 15% fall, and the cents then stop it', async () => {
    const t = convexTest(schema, modules)
    const s = await grantedInCents(t)
    await price(t, 0.85)
    for (let i = 0; i < 5; i++) await tip(t, s, { cents: 100 })
    expect(await errorCode(tip(t, s, { cents: 1 }))).toBe('TAB_OVER_GIFT')
    expect(await giftPot(t, s)).toMatchObject({
      availableCents: 0,
      converted: false,
    })
  })

  it('after a fall past the margin, a tip that does not fit is refused and nothing is accepted against missing tokens', async () => {
    const t = convexTest(schema, modules)
    const s = await grantedInCents(t)
    await price(t, 0.75)
    // $1 is 1.333 XLM: four fit in 6 XLM, the fifth does not.
    for (let i = 0; i < 4; i++) await tip(t, s, { cents: 100 })
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe(
      'TAB_GIFT_TOPPING_UP'
    )
    expect(await receipts(t)).toBe(4)
    // The figure still says what the reader has: $1, exact.
    expect(await giftPot(t, s)).toMatchObject({
      availableCents: 100,
      converted: false,
    })
  })

  it("with the reader's own money there too, a granted tip past the gift's tokens is topping up, never paid from the own money", async () => {
    const t = convexTest(schema, modules)
    const s = await grantedInCents(t)
    const tokens = BigInt(6) * XLM
    const own = BigInt(30) * XLM
    await ingest(t, ev.deposited(READER, own, tokens + own))
    // A cap above the gift, so the gift's tokens are what binds.
    await ingest(t, grantKeyRaised(0, tokens * BigInt(2)))
    await price(t, 0.75)
    for (let i = 0; i < 4; i++) await tip(t, s, { cents: 100 })
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe(
      'TAB_GIFT_TOPPING_UP'
    )
    expect(await receipts(t)).toBe(4)
  })

  it("a granted tip within the cents and the gift's tokens but past the key's cap is topping up", async () => {
    const t = convexTest(schema, modules)
    const s = await grantedInCents(t)
    await t.run(async (ctx) => {
      const k = (await ctx.db.query('tabSessionKeys').collect()).find(
        (r) => r.keyId === 0
      )!
      await ctx.db.patch(k._id, { spendLimit: (XLM / BigInt(2)).toString() })
    })
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe(
      'TAB_GIFT_TOPPING_UP'
    )
    expect(await receipts(t)).toBe(0)
  })

  it("a granted tip within the cents and the gift's tokens but past the tab's balance is topping up", async () => {
    const t = convexTest(schema, modules)
    const s = await grantedInCents(t)
    // Most of the balance already owed: less than $1 of it can be spent.
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, {
        outstanding: (BigInt(a.confirmedBalance) - XLM / BigInt(2)).toString(),
      })
    })
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe(
      'TAB_GIFT_TOPPING_UP'
    )
  })

  it('after a rise the figure is the cents left, never more, and never converted', async () => {
    const t = convexTest(schema, modules)
    const s = await grantedInCents(t)
    await price(t, 1.5)
    await tip(t, s, { cents: 150 })
    const pot = await giftPot(t, s)
    expect(pot).toMatchObject({ availableCents: 350, converted: false })
    // The tokens left are worth more than the cents left; the figure does
    // not follow them.
    expect(BigInt(pot.available) * BigInt(15)).toBeGreaterThan(
      (BigInt(350) * XLM * BigInt(10)) / BigInt(100)
    )
    const own = (await as(t, s.readerId).query(api.balance.session, {}))!
      .tokens[0]!.pots.own
    expect(own.converted).toBe(true)
  })
})

describe('practice cents come back when a practice tip is not paid', () => {
  /** $5 granted at $1 per XLM, 6 XLM with the margin, counted in cents. */
  async function counted(t: ReturnType<typeof convexTest>) {
    const s = await seed(t, { open: false })
    const tokens = BigInt(6) * XLM
    await ingest(
      t,
      ev.deposited(READER, tokens, tokens),
      ev.keyRegistered(READER, 0, VALID_UNTIL, tokens),
      sessionGranted(0, tokens, tokens, tokens)
    )
    await t.run(async (ctx) => {
      await ctx.db.insert('practiceCents', {
        userId: s.readerId,
        grantedCents: 500,
        spentCents: 0,
        updatedAt: Date.now(),
      })
    })
    return s
  }

  async function books(
    t: ReturnType<typeof convexTest>,
    s: Awaited<ReturnType<typeof seed>>
  ) {
    const counter = await t.run(
      async (ctx) => (await ctx.db.query('practiceCents').first())!
    )
    const view = await as(t, s.readerId).query(api.balance.session, {})
    return {
      spent: counter.spentCents,
      figure: view?.tokens[0]?.pots.gift.availableCents ?? null,
      tokens: view?.tokens[0]?.pots.gift.available ?? null,
    }
  }

  it('unpaid (the key ended before settlement): the cents and the tokens come back, and a replay changes nothing', async () => {
    const t = convexTest(schema, modules)
    const s = await counted(t)
    await tip(t, s, { cents: 100 })
    await tip(t, s, { cents: 100 })
    expect(await books(t, s)).toEqual({
      spent: 200,
      figure: 300,
      tokens: (BigInt(4) * XLM).toString(),
    })
    const end = VALID_UNTIL + SETTLE_GRACE_LEDGERS + 10
    await setLedger(t, end)
    const skipped = ev.voucherSkipped(BigInt(2) * XLM, 2, { ledger: end })
    await ingest(t, skipped)
    expect(await receiptStatuses(t)).toEqual(['UNPAID', 'UNPAID'])
    const after = {
      spent: 0,
      figure: 500,
      tokens: (BigInt(6) * XLM).toString(),
    }
    expect(await books(t, s)).toEqual(after)
    await ingest(t, skipped)
    expect(await books(t, s)).toEqual(after)
  })

  it('unpaid after a part was paid: only the unpaid part comes back', async () => {
    const t = convexTest(schema, modules)
    const s = await counted(t)
    await tip(t, s, { cents: 100 })
    await tip(t, s, { cents: 100 })
    // The first $1 is paid; then the key ends.
    await ingest(
      t,
      ev.tabSettled({ keyId: 0, cumulative: XLM, paidAfter: XLM, gross: XLM })
    )
    const end = VALID_UNTIL + SETTLE_GRACE_LEDGERS + 10
    await setLedger(t, end)
    await ingest(t, ev.voucherSkipped(BigInt(2) * XLM, 2, { ledger: end }))
    expect(await receiptStatuses(t)).toEqual(['SETTLED', 'UNPAID'])
    expect(await books(t, s)).toEqual({
      spent: 100,
      figure: 400,
      tokens: (BigInt(5) * XLM).toString(),
    })
  })

  it('rejected (excluded from settlement): the cents and the tokens come back, once', async () => {
    const t = convexTest(schema, modules)
    const s = await counted(t)
    await tip(t, s, { cents: 150 })
    const reject = () =>
      t.run(async (ctx) => {
        const v = (await ctx.db.query('tabVouchers').first())!
        return rejectPair(ctx, v._id, 'test', Date.now())
      })
    expect(await reject()).toBe(true)
    expect(await receiptStatuses(t)).toEqual(['REJECTED'])
    const after = {
      spent: 0,
      figure: 500,
      tokens: (BigInt(6) * XLM).toString(),
    }
    expect(await books(t, s)).toEqual(after)
    expect(await reject()).toBe(false)
    expect(await books(t, s)).toEqual(after)
  })

  it('void (the ledger reset to a new epoch): the cents come back, once', async () => {
    const t = convexTest(schema, modules)
    const s = await counted(t)
    await tip(t, s, { cents: 100 })
    vi.stubEnv('CHAIN_EPOCH', 'testnet-next')
    const voided = () =>
      t.mutation(internal.tabs.voidResetEpoch, { chainEpoch: EPOCH })
    expect((await voided()).voided).toBe(1)
    expect(await receiptStatuses(t)).toEqual(['VOID_RESET'])
    const spent = async () =>
      (
        await t.run(
          async (ctx) => (await ctx.db.query('practiceCents').first())!
        )
      ).spentCents
    expect(await spent()).toBe(0)
    expect((await voided()).voided).toBe(0)
    expect(await spent()).toBe(0)
    // The old epoch's pot holds nothing reserved any more.
    const a = await account(t)
    expect(a.outstanding).toBe('0')
  })
})

describe('the first grant before its confirmation is recorded', () => {
  it('counts against zero cents: a tip is refused and the figure reads $0, until the grant is confirmed', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    const tokens = BigInt(6) * XLM
    await ingest(
      t,
      ev.deposited(READER, tokens, tokens),
      ev.keyRegistered(READER, 0, VALID_UNTIL, tokens),
      sessionGranted(0, tokens, tokens, tokens)
    )
    // The row as the reservation writes it: no cents yet.
    const row = await t.run((ctx) =>
      ctx.db.insert('practiceCents', {
        userId: s.readerId,
        grantedCents: 0,
        spentCents: 0,
        updatedAt: Date.now(),
      })
    )
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe('TAB_OVER_GIFT')
    const view = await as(t, s.readerId).query(api.balance.session, {})
    expect(view!.tokens[0]!.pots.gift).toMatchObject({
      availableCents: 0,
      converted: false,
    })
    // Confirmed: the cents arrive and the tip goes through.
    await t.run((ctx) => ctx.db.patch(row, { grantedCents: 500 }))
    await tip(t, s, { cents: 100 })
  })
})

describe('the first minute: a tip right after the grant', () => {
  /** The first grant's row as the reservation writes it, and its events. */
  async function reservedAndLanded(t: ReturnType<typeof convexTest>) {
    const s = await seed(t, { open: false })
    const tokens = BigInt(6) * XLM
    const grantId = await t.run(async (ctx) => {
      await ctx.db.insert('practiceCents', {
        userId: s.readerId,
        grantedCents: 0,
        spentCents: 0,
        updatedAt: Date.now(),
      })
      return ctx.db.insert('practiceGrants', {
        userId: s.readerId,
        reader: READER,
        kind: 'session',
        amount: tokens.toString(),
        cents: 500,
        day: '2026-11-28',
        status: 'pending',
        txHash: 'ab'.repeat(32),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    })
    await ingest(
      t,
      ev.deposited(READER, tokens, tokens),
      ev.keyRegistered(READER, 0, VALID_UNTIL, tokens),
      sessionGranted(0, tokens, tokens, tokens)
    )
    return { s, grantId }
  }

  const finish = (
    t: ReturnType<typeof convexTest>,
    grantId: Awaited<ReturnType<typeof reservedAndLanded>>['grantId']
  ) =>
    t.mutation(internal.practiceStore.finish, {
      grantId,
      txHash: 'ab'.repeat(32),
      keyId: 0,
      now: Date.now(),
    })

  const figure = async (
    t: ReturnType<typeof convexTest>,
    s: Awaited<ReturnType<typeof seed>>
  ) =>
    (await as(t, s.readerId).query(api.balance.session, {}))!.tokens[0]!.pots
      .gift.availableCents

  it('confirmed, then the tip in the next call is accepted', async () => {
    const t = convexTest(schema, modules)
    const { s, grantId } = await reservedAndLanded(t)
    await finish(t, grantId)
    await tip(t, s, { cents: 100 })
    expect(await figure(t, s)).toBe(400)
  })

  it('finished late: the figure is $0 until then, then the tip is accepted once', async () => {
    const t = convexTest(schema, modules)
    const { s, grantId } = await reservedAndLanded(t)
    // Before the confirmation is recorded the figure never reads above $0.
    expect(await figure(t, s)).toBe(0)
    await finish(t, grantId)
    expect(await figure(t, s)).toBe(500)
    await tip(t, s, { cents: 100 })
    // The reconciler finishing it again changes nothing.
    await finish(t, grantId)
    expect(await figure(t, s)).toBe(400)
    expect(await receiptStatuses(t)).toEqual(['ACCEPTED'])
  })
})

describe('practice money started, in the balance session', () => {
  const started = async (t: ReturnType<typeof convexTest>, s: Seeded) =>
    (await as(t, s.readerId).query(api.balance.session, {}))!.practice.started
  const grantRow = (
    t: ReturnType<typeof convexTest>,
    s: Seeded,
    kind: 'session' | 'gift',
    status: 'pending' | 'sent' | 'failed'
  ) =>
    t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: s.readerId,
        reader: READER,
        kind,
        amount: GIFT.toString(),
        cents: 500,
        day: '2026-11-28',
        status,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )

  it('is false for a reader who only added their own money', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    expect(await started(t, s)).toBe(false)
  })

  it('is true from the first sent grant, before the index holds the account', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await grantRow(t, s, 'session', 'pending')
    await grantRow(t, s, 'session', 'failed')
    await grantRow(t, s, 'gift', 'sent')
    expect(await started(t, s)).toBe(false)
    await grantRow(t, s, 'session', 'sent')
    const view = await as(t, s.readerId).query(api.balance.session, {})
    expect(view!.status).toBe('none')
    expect(view!.practice.started).toBe(true)
  })

  const practiceOf = async (t: ReturnType<typeof convexTest>, s: Seeded) =>
    (await as(t, s.readerId).query(api.balance.session, {}))!.practice

  it('grantsOn follows the practice settings: on only when they hold', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const on = {
      STELLAR_NETWORK: 'TESTNET',
      PRACTICE_GRANTS_ENABLED: 'true',
      TAB_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32, 7)),
      PRACTICE_TREASURY_PUBLIC_KEY: Keypair.random().publicKey(),
    }
    try {
      for (const [k, v] of Object.entries(on)) vi.stubEnv(k, v)
      expect((await practiceOf(t, s)).grantsOn).toBe(true)
      vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
      expect((await practiceOf(t, s)).grantsOn).toBe(false)
      vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
      vi.stubEnv('PRACTICE_GIFT_CENTS', '5e2')
      expect((await practiceOf(t, s)).grantsOn).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('grantWaiting is true while a money grant is pending or sent and not seen, and false once seen or acknowledged', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    expect((await practiceOf(t, s)).grantWaiting).toBe(false)
    // A key grant and a failed grant never make the reader wait.
    await grantRow(t, s, 'gift', 'failed')
    await t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: s.readerId,
        reader: READER,
        kind: 'key',
        amount: '0',
        day: '2026-11-28',
        status: 'sent',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    expect((await practiceOf(t, s)).grantWaiting).toBe(false)
    const pending = await grantRow(t, s, 'gift', 'pending')
    expect((await practiceOf(t, s)).grantWaiting).toBe(true)
    await t.run((ctx) =>
      ctx.db.patch(pending, { status: 'sent', txHash: 'h1' })
    )
    expect((await practiceOf(t, s)).grantWaiting).toBe(true)
    await t.run((ctx) => ctx.db.patch(pending, { indexedAt: Date.now() }))
    expect((await practiceOf(t, s)).grantWaiting).toBe(false)
    const unseen = await grantRow(t, s, 'gift', 'sent')
    expect((await practiceOf(t, s)).grantWaiting).toBe(true)
    await t.run((ctx) =>
      ctx.db.patch(unseen, { alertAcknowledgedAt: Date.now() })
    )
    expect((await practiceOf(t, s)).grantWaiting).toBe(false)
  })

  it('a first grant closed as unknown is not a start until the Tab proves it', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    const id = await grantRow(t, s, 'session', 'failed')
    await t.run((ctx) => ctx.db.patch(id, { closedUnknownAt: Date.now() }))
    expect(await started(t, s)).toBe(false)
    await t.run((ctx) => ctx.db.patch(id, { startProvenAt: Date.now() }))
    expect(await started(t, s)).toBe(true)
  })

  it('is true from an indexed granted key with no grant row, and stays true after the gift is spent', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    expect(await started(t, s)).toBe(true)
    await ingest(
      t,
      ev.tabSettled({
        keyId: 0,
        cumulative: GIFT,
        paidAfter: GIFT,
        gross: GIFT,
      })
    )
    expect((await account(t)).gift).toBe('0')
    expect(await started(t, s)).toBe(true)
  })
})

describe("a practice grant's device key is declared by its grant row", () => {
  /** The grant row `practice.ts` keeps for the treasury's `grant_session`. */
  async function grantRow(
    t: ReturnType<typeof convexTest>,
    o: { txHash?: string; devicePublicKey?: string; reader?: string } = {}
  ) {
    await t.run(async (ctx) => {
      const userId = (await ctx.db.query('users').first())!._id
      await ctx.db.insert('practiceGrants', {
        userId,
        reader: o.reader ?? READER,
        kind: 'session',
        amount: GIFT.toString(),
        devicePublicKey: o.devicePublicKey ?? SESSION_PUBLIC,
        day: new Date(Date.now()).toISOString().slice(0, 10),
        status: 'sent',
        // `tabEvent`'s transaction hash.
        txHash: o.txHash ?? 'ab'.repeat(32),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    })
  }
  const outside = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      (await ctx.db.query('tabOutsideEvents').collect()).map((r) => r.kind)
    )
  async function grantEvents(t: ReturnType<typeof convexTest>) {
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT),
      ev.keyRegistered(READER, 0, VALID_UNTIL, CAP),
      sessionGranted(0, GIFT, GIFT)
    )
  }

  it('the key of a grant sent here, in the same transaction: no outside record, no log line, the key granted', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    await grantRow(t)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await grantEvents(t)
    expect(await outside(t)).toEqual([])
    expect(
      log.mock.calls.filter((c) => String(c[0]).includes('key_undeclared'))
    ).toEqual([])
    const key = await keyRow(t, 0)
    expect(key).toMatchObject({ granted: true, extractable: false })
    expect(key.publicKey).toBe(SESSION_PUBLIC)
  })

  it("the same key in upper case on the grant row is still the grant's key", async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    await grantRow(t, { devicePublicKey: SESSION_PUBLIC.toUpperCase() })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await grantEvents(t)
    expect(await outside(t)).toEqual([])
  })

  it.each([
    ['another transaction', { txHash: 'cd'.repeat(32) }],
    ['another device key', { devicePublicKey: '11'.repeat(32) }],
    ['another reader', { reader: FUNDER }],
  ])(
    'a grant row for %s does not declare the key: key_undeclared is recorded',
    async (_name, o) => {
      const t = convexTest(schema, modules)
      await seed(t, { open: false })
      await grantRow(t, o)
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await grantEvents(t)
      expect(await outside(t)).toEqual(['key_undeclared'])
      // The record changes no figure: the key is still there and granted.
      expect(await keyRow(t, 0)).toMatchObject({ granted: true })
    }
  )
})

describe('a first grant indexed before its account is recorded as deployed', () => {
  const TX = 'c1'.repeat(32)
  /** A newcomer whose deploy is not recorded: no verified address yet. */
  async function opening(
    t: ReturnType<typeof convexTest>,
    over: {
      grant?: Record<string, unknown>
      stage?: 'deploying' | 'failed' | 'conflict'
    } = {}
  ) {
    const s = await seed(t, { open: false })
    await t.run(async (ctx) => {
      await ctx.db.patch(s.readerId, {
        stellarAddress: null,
        stellarAddressVerifiedAt: undefined,
        stellarAddressVerifiedNetwork: undefined,
      })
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
          stage: over.stage ?? 'deploying',
          attempts: 1,
          updatedAt: Date.now(),
        },
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
      })
      await ctx.db.insert('practiceGrants', {
        userId: s.readerId,
        reader: READER,
        kind: 'session',
        amount: GIFT.toString(),
        devicePublicKey: SESSION_PUBLIC,
        expectedEvent: 'session_granted',
        day: new Date().toISOString().slice(0, 10),
        status: 'pending',
        txHash: TX,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...over.grant,
      } as never)
    })
    return s
  }
  const land = (t: ReturnType<typeof convexTest>) =>
    ingest(
      t,
      ev.deposited(READER, GIFT, GIFT, { txHash: TX }),
      ev.keyRegistered(READER, 0, VALID_UNTIL, CAP, { txHash: TX }),
      { ...sessionGranted(0, GIFT, GIFT), txHash: TX }
    )
  const accounts = (t: ReturnType<typeof convexTest>) =>
    t.run((ctx) => ctx.db.query('tabAccounts').collect())
  const recorded = (t: ReturnType<typeof convexTest>, s: Seeded) =>
    t.run((ctx) =>
      ctx.db.patch(s.readerId, {
        stellarAddress: READER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )

  it('gives the gift to the user of our own grant, and takes no tip until the deploy is recorded', async () => {
    const t = convexTest(schema, modules)
    const s = await opening(t)
    await land(t)
    const rows = await accounts(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      userId: s.readerId,
      readerAddress: READER,
      confirmedBalance: GIFT.toString(),
      gift: GIFT.toString(),
    })
    expect((await keyRow(t, 0)).granted).toBe(true)
    // It gives the reader no verified address, so nothing can be tipped.
    const user = await t.run((ctx) => ctx.db.get(s.readerId))
    expect(user!.stellarAddress).toBeNull()
    expect(await errorCode(prepare(t, s))).toBe('TAB_READER_UNVERIFIED')
    await recorded(t, s)
    expect((await prepare(t, s)).keyId).toBe(0)
  })

  it.each([
    ['no grant of ours in the transaction', { txHash: 'c2'.repeat(32) }],
    ['a grant to another reader', { reader: WRITER }],
    ['a later grant of the same reader', { kind: 'gift' }],
  ])('%s makes no account', async (_name, grant) => {
    const t = convexTest(schema, modules)
    await opening(t, { grant })
    await land(t)
    expect(await accounts(t)).toEqual([])
  })

  it('an address that is no longer the passkey account makes no account', async () => {
    const t = convexTest(schema, modules)
    await opening(t, { stage: 'conflict' })
    await land(t)
    expect(await accounts(t)).toEqual([])
  })

  it('an address another user already has makes no account', async () => {
    const t = convexTest(schema, modules)
    await opening(t)
    await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'other',
        email: 'other@example.test',
        stellarAddress: READER,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    await land(t)
    expect(await accounts(t)).toEqual([])
  })

  /** The grant's three events, once: the same ids for every caller. */
  const ownEvents = () => [
    ev.deposited(READER, GIFT, GIFT, { txHash: TX }),
    ev.keyRegistered(READER, 0, VALID_UNTIL, CAP, { txHash: TX }),
    { ...sessionGranted(0, GIFT, GIFT), txHash: TX },
  ]
  const own = (t: ReturnType<typeof convexTest>, events: RawRpcEvent[]) =>
    t.mutation(internal.chain.indexer.ingestOwnTransaction, {
      txHash: TX,
      events,
    })
  const grantRow = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query('practiceGrants').first())!)

  it('stored from its own transaction, in event order: seen at once, and the run that reads its ledger adds nothing', async () => {
    const t = convexTest(schema, modules)
    await opening(t)
    const events = ownEvents()
    const result = await own(t, [...events].reverse())
    expect(result).toMatchObject({ stored: 3, duplicates: 0 })
    expect(result!.byResult).toEqual({ done: 3 })
    expect((await grantRow(t)).indexedAt).toBeTypeOf('number')
    expect((await keyRow(t, 0)).granted).toBe(true)
    const again = await ingest(t, ...events)
    expect(again).toMatchObject({ stored: 0, duplicates: 3 })
    const rows = await accounts(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      confirmedBalance: GIFT.toString(),
      gift: GIFT.toString(),
    })
  })

  it("moves no cursor, and the run that reads its ledger still stores the ledger's other transactions, once", async () => {
    const t = convexTest(schema, modules)
    await opening(t)
    const cursor = () =>
      t.run(async (ctx) => (await ctx.db.query('chainCursor').first())!)
    const before = await cursor()
    const events = ownEvents()
    // A later transaction of the same ledger: a deposit of the reader's own.
    const later = ev.deposited(READER, XLM, GIFT + XLM, {
      txHash: 'c3'.repeat(32),
    })
    await own(t, events)
    expect(await cursor()).toEqual(before)
    const run = await ingest(t, ...events, later)
    expect(run).toMatchObject({ stored: 1, duplicates: 3 })
    expect((await accounts(t))[0]).toMatchObject({
      confirmedBalance: (GIFT + XLM).toString(),
      gift: GIFT.toString(),
    })
  })

  it('after the run has read its ledger, adds nothing', async () => {
    const t = convexTest(schema, modules)
    await opening(t)
    const events = ownEvents()
    await ingest(t, ...events)
    const result = await own(t, events)
    expect(result).toMatchObject({ stored: 0, duplicates: 3 })
    expect((await accounts(t))[0]).toMatchObject({ gift: GIFT.toString() })
  })

  it.each([
    ['before the indexer has a position', null],
    ['while the indexer is stopped by a reset', 'RESET_DETECTED'],
    ['while the indexer is behind retention', 'BEHIND_RETENTION'],
  ] as const)('stores nothing %s', async (_name, status) => {
    const t = convexTest(schema, modules)
    await opening(t)
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      if (status) await ctx.db.patch(cursor._id, { status })
      else await ctx.db.delete(cursor._id)
    })
    expect(await own(t, ownEvents())).toBeNull()
    expect(await t.run((ctx) => ctx.db.query('chainEvents').collect())).toEqual(
      []
    )
    expect((await grantRow(t)).indexedAt).toBeUndefined()
  })

  it('an answer without the key event: refused whole, nothing stays, and the run then applies the grant as alone', async () => {
    const events = ownEvents()
    const alone = convexTest(schema, modules)
    await opening(alone)
    await ingest(alone, ...events)
    const t = convexTest(schema, modules)
    await opening(t)
    const [deposited, , granted] = events
    // The grant's handler finds no key yet: `session_granted` is an orphan.
    expect(await errorCode(own(t, [deposited!, granted!]))).toBe(
      'OWN_EVENTS_NOT_APPLIED'
    )
    expect(await t.run((ctx) => ctx.db.query('chainEvents').collect())).toEqual(
      []
    )
    expect(await accounts(t)).toEqual([])
    expect((await grantRow(t)).indexedAt).toBeUndefined()
    const run = await ingest(t, ...events)
    expect(run).toMatchObject({ stored: 3, duplicates: 0 })
    expect(run!.byResult).toEqual({ done: 3 })
    const same = (rows: Record<string, unknown>[]) =>
      rows.map(({ _id, _creationTime, updatedAt, createdAt, ...r }) => r)
    expect(same(await accounts(t))).toEqual(same(await accounts(alone)))
    expect((await accounts(t))[0]!.orderFence).toBeUndefined()
    expect((await grantRow(t)).indexedAt).toBeTypeOf('number')
  })

  it('refuses an event of another transaction, and stores none', async () => {
    const t = convexTest(schema, modules)
    await opening(t)
    const events = ownEvents()
    events[1] = { ...events[1]!, txHash: 'c2'.repeat(32) }
    expect(await errorCode(own(t, events))).toBe('INVALID_ARGUMENT')
    expect(await t.run((ctx) => ctx.db.query('chainEvents').collect())).toEqual(
      []
    )
  })
})
