/// <reference types="vite/client" />
/**
 * What a page keeps open while the event job writes its row each minute
 * (`convex/lib/chain/ledgerMark.ts`): the balance answer of every kind of
 * account reads the slower mark, so it is not asked again each minute; the
 * mark follows at once where a page could be misled; and near a key's end or
 * an unlock the answer reads the job's own row, as a press always does.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { saveCursor, stopCursor } from '../../convex/lib/chain/indexerStore'
import {
  MARK_DRIFT_LEDGERS,
  MARK_MS,
  NEAR_LEDGERS,
} from '../../convex/lib/chain/ledgerMark'
import {
  ACCEPT_MARGIN_LEDGERS,
  TAB_PRICE_MAX_AGE_MS,
} from '../../convex/lib/chain/tabLedger'
import { RAISE_MARGIN_LEDGERS } from '../../convex/practiceStore'
import { tablesRead } from './fixtures/tablesRead'
import {
  EPOCH,
  LEDGER,
  PASSPHRASE,
  READER,
  T0,
  VALID_UNTIL,
  XLM,
  as,
  ev,
  ingest,
  modules,
  seed,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

const MINUTE = 60_000
/** The ledger the network is at, five seconds each. */
const ledgerAt = (at: number) => LEDGER + Math.floor((at - T0) / 5_000)

/** One run of the event job: the row as `ingestPage` saves it. */
const runJob = (t: T, latestLedger = ledgerAt(Date.now()), epoch = EPOCH) =>
  t.run((ctx) =>
    saveCursor(ctx as never, {
      network: 'TESTNET',
      chainEpoch: epoch,
      coveredLedger: latestLedger,
      coveredLedgerCloseTime: Math.floor(Date.now() / 1000),
      latestLedger,
      oldestLedger: 1,
      now: Date.now(),
    })
  )
/** The job each minute, `minutes` times. */
async function minutes(t: T, n: number) {
  for (let i = 0; i < n; i++) {
    vi.advanceTimersByTime(MINUTE)
    await runJob(t)
  }
}
const jobRow = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('chainCursor').unique())!)
const markRow = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('ledgerMarks').unique())!)

const session = async (t: T, s: Seeded) =>
  (await as(t, s.readerId).query(api.balance.session, {}))!

/** The account's one key is a gift's, with `leftCents` of $5 unspent. */
async function giveGift(t: T, s: Seeded, leftCents: number) {
  vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
  vi.stubEnv(
    'PRACTICE_TREASURY_PUBLIC_KEY',
    'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7'
  )
  const now = Date.now()
  await t.run(async (ctx) => {
    const account = (await ctx.db.query('tabAccounts').unique())!
    const gift = String((BigInt(leftCents) * XLM) / BigInt(100))
    await ctx.db.patch(account._id, { gift, confirmedBalance: gift })
    const key = (await ctx.db.query('tabSessionKeys').unique())!
    await ctx.db.patch(key._id, { granted: true, spendLimit: gift })
    await ctx.db.insert('practiceCents', {
      userId: s.readerId,
      grantedCents: 500,
      spentCents: 500 - leftCents,
      updatedAt: now,
    })
    await ctx.db.insert('practiceGrants', {
      userId: s.readerId,
      reader: READER,
      kind: 'session',
      amount: String(BigInt(5) * XLM),
      cents: 500,
      keyId: 0,
      day: '2026-11-01',
      status: 'sent',
      indexedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    // The balance is a passkey account's, so a new key may be offered.
    await ctx.db.insert('passkeyCredentials', {
      userId: s.readerId,
      credentialId: 'cred-reader',
      publicKey: 'pk',
      publicKeyRaw: '04'.padEnd(130, '0'),
      userHandle: 'handle',
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: READER,
        salt: '00'.repeat(32),
        deployer: 'G',
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        updatedAt: now,
      },
      createdAt: now,
      lastUsedAt: now,
    })
    await ctx.db.insert('authAccounts', {
      userId: s.readerId,
      provider: 'passkey',
      providerAccountId: 'cred-reader',
    })
    const cap = String(BigInt(1_000) * XLM)
    await ctx.db.insert('signerReadiness', {
      service: 'practice',
      ready: true,
      readyUntil: now + 24 * 60 * MINUTE,
      failed: [],
      warnings: [],
      fingerprint: 'f',
      checkedAt: now,
      grantLimits: { dailyCap: cap, readerCap: cap, keyCap: cap },
    })
  })
}

const ACCOUNTS = {
  'no balance yet': async (t: T) => seed(t, { open: false }),
  'an untouched gift': async (t: T) => {
    const s = await seed(t)
    await giveGift(t, s, 500)
    return s
  },
  'a gift spent in part': async (t: T) => {
    const s = await seed(t)
    await giveGift(t, s, 400)
    return s
  },
  'own money': async (t: T) => seed(t),
}

async function world(kind: keyof typeof ACCOUNTS) {
  const t = convexTest(schema, modules)
  const s = await ACCOUNTS[kind](t)
  vi.setSystemTime(T0)
  await runJob(t)
  return { t, s }
}

describe('an open page and the event job', () => {
  it.each(Object.keys(ACCOUNTS) as (keyof typeof ACCOUNTS)[])(
    'nine runs of the job do not touch the balance answer with %s',
    async (kind) => {
      const { t, s } = await world(kind)
      const before = await session(t, s)
      const job = await jobRow(t)
      expect(before.ledger).toEqual({
        sequence: LEDGER,
        closedAt: job.updatedAt,
      })
      const tables = await tablesRead(() => session(t, s))
      expect(tables).toContain('ledgerMarks')
      expect(tables).not.toContain('chainCursor')
      const mark = await markRow(t)
      await minutes(t, 9)
      expect(await jobRow(t)).not.toEqual(job)
      expect(await markRow(t)).toEqual(mark)
      expect(await session(t, s)).toEqual(before)
      // The tenth writes the mark, once.
      await minutes(t, 1)
      const next = await markRow(t)
      expect(next.latestLedger).toBe(ledgerAt(T0 + 10 * MINUTE))
      expect(next.readAt - mark.readAt).toBeGreaterThan(MARK_MS)
      expect((await session(t, s)).ledger).toEqual({
        sequence: next.latestLedger,
        closedAt: next.readAt,
      })
    }
  )

  it('nor the list of keys and pairs (`getMyTab`), which lists a key that ended until the next mark', async () => {
    const { t, s } = await world('own money')
    const mine = async () =>
      (await as(t, s.readerId).query(api.tabs.getMyTab, {}))!
    const before = await mine()
    expect(before.keys).toHaveLength(1)
    const tables = await tablesRead(mine)
    expect(tables).toContain('ledgerMarks')
    expect(tables).not.toContain('chainCursor')
    await minutes(t, 9)
    expect(await mine()).toEqual(before)
    // An old key is listed beside the newest 200 only while it is live.
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...key } = (await ctx.db
        .query('tabSessionKeys')
        .unique())!
      await ctx.db.patch(_id, { validUntilLedger: ledgerAt(Date.now()) - 1 })
      for (let keyId = 1; keyId <= 200; keyId++)
        await ctx.db.insert('tabSessionKeys', {
          ...key,
          keyId,
          revoked: true,
        })
    })
    const ids = async () => (await mine()).keys.map((key) => key.keyId)
    expect(await ids()).toHaveLength(201)
    await minutes(t, 1)
    expect(await ids()).toHaveLength(200)
    expect(await ids()).not.toContain(0)
  })

  it('only the gift spent in part is offered more, for its live key', async () => {
    const offers: Record<string, unknown> = {}
    for (const kind of Object.keys(ACCOUNTS) as (keyof typeof ACCOUNTS)[]) {
      const { t, s } = await world(kind)
      offers[kind] = (await session(t, s)).practice.refillKeyId
    }
    expect(offers).toEqual({
      'no balance yet': undefined,
      'an untouched gift': undefined,
      'a gift spent in part': 0,
      'own money': undefined,
    })
  })

  it('reads the job’s own row until the first mark is there', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    expect(await tablesRead(() => session(t, s))).toContain('chainCursor')
    expect((await session(t, s)).ledger?.sequence).toBe(LEDGER)
  })
})

describe('the mark follows at once', () => {
  it('when the job stops, and when it runs again', async () => {
    const { t, s } = await world('a gift spent in part')
    expect((await session(t, s)).practice.refillFor).toBeTruthy()
    await minutes(t, 2)
    await t.run((ctx) =>
      stopCursor(ctx as never, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        status: 'BEHIND_RETENTION',
        reason: 'test',
        latestLedger: ledgerAt(Date.now()),
        oldestLedger: LEDGER,
        now: Date.now(),
      })
    )
    expect(await markRow(t)).toMatchObject({ stopped: true })
    const stopped = await session(t, s)
    // No live key can be named; a new one still can, as before.
    expect(stopped.practice.refillFor).toBeUndefined()
    expect(stopped.practice.refillNew?.refillFor).toBeTruthy()
    expect(stopped.ledger?.sequence).toBe(ledgerAt(Date.now()))
    // An operator starts it again from a ledger it still can read.
    vi.advanceTimersByTime(MINUTE)
    await t.mutation(internal.chain.indexer.replayFrom, {
      fromLedger: LEDGER - 10,
    })
    expect(await markRow(t)).toMatchObject({ stopped: false })
    expect((await session(t, s)).practice.refillFor).toBeTruthy()
  })

  it('when the network’s ledger is not the one a page counts on to', async () => {
    const { t, s } = await world('own money')
    vi.advanceTimersByTime(MINUTE)
    // Within the drift the mark stays.
    await runJob(t, ledgerAt(Date.now()) - MARK_DRIFT_LEDGERS + 1)
    expect(await markRow(t)).toMatchObject({ latestLedger: LEDGER })
    vi.advanceTimersByTime(MINUTE)
    const behind = ledgerAt(Date.now()) - MARK_DRIFT_LEDGERS - 2
    await runJob(t, behind)
    expect(await markRow(t)).toMatchObject({
      latestLedger: behind,
    })
    expect((await session(t, s)).ledger?.sequence).toBe(behind)
    // Far ahead too, as after a time without runs.
    vi.advanceTimersByTime(MINUTE)
    await runJob(t, behind + 5_000)
    expect((await session(t, s)).ledger?.sequence).toBe(behind + 5_000)
  })

  it('when another epoch begins, on the same ledgers too; the old one tells nothing', async () => {
    const { t, s } = await world('own money')
    vi.stubEnv('CHAIN_EPOCH', 'testnet-next')
    expect((await session(t, s)).ledger).toBeNull()
    vi.advanceTimersByTime(MINUTE)
    const now = ledgerAt(Date.now())
    await runJob(t, now, 'testnet-next')
    expect(await markRow(t)).toMatchObject({
      chainEpoch: 'testnet-next',
      latestLedger: now,
    })
    expect((await session(t, s)).ledger?.sequence).toBe(now)
  })

  it('one row for the network, whatever happened to the job’s row', async () => {
    const { t, s } = await world('own money')
    vi.stubEnv('CHAIN_EPOCH', 'testnet-next')
    // A start in a new epoch has read no ledger yet: none is told.
    await t.mutation(internal.chain.indexer.replayFrom, { fromLedger: 10 })
    expect(await markRow(t)).toMatchObject({ latestLedger: 0 })
    expect((await session(t, s)).ledger).toBeNull()
    vi.advanceTimersByTime(MINUTE)
    await runJob(t, 500, 'testnet-next')
    expect((await session(t, s)).ledger?.sequence).toBe(500)
  })
})

describe('near a moment the ledger decides', () => {
  /** Whether the answer reads the job's own row at this ledger. */
  async function exactAt(t: T, s: Seeded, ledger: number) {
    vi.setSystemTime(T0 + (ledger - LEDGER) * 5_000)
    await runJob(t)
    return (await tablesRead(() => session(t, s))).includes('chainCursor')
  }

  it.each([
    ['its last day of new tips', VALID_UNTIL - ACCEPT_MARGIN_LEDGERS],
    ['its end', VALID_UNTIL],
  ])('a key: %s', async (_, end) => {
    const { t, s } = await world('own money')
    expect(await exactAt(t, s, end - NEAR_LEDGERS - 1)).toBe(false)
    expect(await exactAt(t, s, end - NEAR_LEDGERS)).toBe(true)
    // From here each run of the job reaches the page.
    await minutes(t, 1)
    expect((await session(t, s)).ledger?.closedAt).toBe(
      (await jobRow(t)).updatedAt
    )
    expect(await exactAt(t, s, end)).toBe(true)
    expect(await exactAt(t, s, end + NEAR_LEDGERS + 1)).toBe(false)
  })

  /** A page held open: asked again only when a row its answer read is
   * written. The price job has run once, half a minute ago, `after` minutes
   * after a mark. */
  async function openPage(after: number) {
    const { t, s } = await world('own money')
    let answer!: Awaited<ReturnType<typeof session>>
    let tables: string[] = []
    let asks = 0
    const ask = async () => {
      tables = await tablesRead(async () => {
        answer = await session(t, s)
      })
      asks++
    }
    /** The price job: its row, and the page is asked. */
    const price = async (fetchedAt: number) => {
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('xlmPriceCache').unique())!
        await ctx.db.patch(row._id, { fetchedAt })
      })
      expect(tables).toContain('xlmPriceCache')
      await ask()
    }
    /** The event job, `n` times. */
    const run = async (n: number) => {
      const from = asks
      for (let i = 0; i < n; i++) {
        const mark = await markRow(t)
        await minutes(t, 1)
        const marked = (await markRow(t)).readAt !== mark.readAt
        if (marked || tables.includes('chainCursor')) await ask()
      }
      return asks - from
    }
    await minutes(t, after)
    await ask()
    await price(Date.now() - 30_000)
    return { price, run, now: () => ({ answer, tables }) }
  }
  const PHASES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

  it.each(PHASES)(
    'no new price, %i min after a mark: the limits go within a minute of its end',
    async (after) => {
      const page = await openPage(after)
      const last = TAB_PRICE_MAX_AGE_MS / MINUTE - 1
      let asks = 0
      for (let age = 1; age <= last; age++) {
        asks += await page.run(1)
        expect(page.now().answer.limits, `${age} min`).not.toBeNull()
      }
      asks += await page.run(1)
      expect(page.now().answer.limits).toBeNull()
      expect(page.now().answer.prices).toHaveLength(1)
      expect(page.now().tables).not.toContain('chainCursor')
      // An hour without a price: each minute only towards the end of it.
      asks += await page.run(30)
      expect(asks).toBeGreaterThanOrEqual(6)
      expect(asks).toBeLessThanOrEqual(20)
      await page.price(Date.now())
      expect(page.now().answer.limits).not.toBeNull()
      expect(page.now().tables).not.toContain('chainCursor')
    }
  )

  it.each(PHASES)(
    'a price that comes back after 20 min, %i min after a mark: no question each minute any more',
    async (after) => {
      const page = await openPage(after)
      await page.run(20)
      await page.price(Date.now())
      expect(page.now().answer.limits).not.toBeNull()
      expect(page.now().tables).not.toContain('chainCursor')
      // Ten minutes hold one mark.
      expect(await page.run(10)).toBe(1)
    }
  )

  it('a key that was turned off has no end to wait for', async () => {
    const { t, s } = await world('own money')
    await ingest(t, ev.keyRevoked(READER, 0, VALID_UNTIL))
    expect(await exactAt(t, s, VALID_UNTIL)).toBe(false)
  })

  it('the unlock of a withdrawal, to the minute', async () => {
    const { t, s } = await world('own money')
    const unlock = LEDGER + 17_280
    await ingest(t, ev.withdrawStarted(BigInt(10) * XLM, unlock))
    expect(await exactAt(t, s, unlock - NEAR_LEDGERS - 1)).toBe(false)
    expect(await exactAt(t, s, unlock - 5)).toBe(true)
    expect((await session(t, s)).ledger!.sequence).toBeLessThan(unlock)
    await minutes(t, 1)
    // A ledger the job read, so the page may say that it is unlocked.
    expect((await session(t, s)).ledger!.sequence).toBeGreaterThanOrEqual(
      unlock
    )
  })

  it('the offer names no key that a press would find too old', async () => {
    const { t, s } = await world('a gift spent in part')
    // The last mark is written well before; then only the job's row moves.
    const last = VALID_UNTIL - RAISE_MARGIN_LEDGERS
    vi.setSystemTime(T0 + (last - 13 - LEDGER) * 5_000)
    await t.run(async (ctx) => {
      const price = (await ctx.db.query('xlmPriceCache').unique())!
      await ctx.db.patch(price._id, { fetchedAt: Date.now() })
    })
    await runJob(t)
    expect((await session(t, s)).practice.refillKeyId).toBe(0)
    const mark = await markRow(t)
    await minutes(t, 2)
    expect(await markRow(t)).toEqual(mark)
    // `refillTarget` in the press reads the same row, so it says the same.
    const { practice } = await session(t, s)
    expect(practice.refillKeyId).toBeUndefined()
    expect(practice.refillNew?.refillFor).toBeTruthy()
  })
})
