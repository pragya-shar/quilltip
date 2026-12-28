/// <reference types="vite/client" />
/**
 * After a recovery every device key below the cut is off. These cases ask the
 * real queries and the real practice reservation, not the helper functions:
 * a line lost in one of them would show an ended key as working, or raise it.
 */
import { convexTest } from 'convex-test'
import { createHash } from 'node:crypto'
import { Buffer } from 'buffer'
import { StrKey } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { GRANT_FEE_CAP } from '../../convex/practice'
import {
  EPOCH,
  LEDGER,
  READER,
  VALID_UNTIL,
  as,
  ev,
  ingest,
  modules,
  seed,
  withTabEnv,
} from '../chain/tab-kit'
import { bindFixtureSession } from '../chain/fixtures/passkeySession'

type T = ReturnType<typeof convexTest>
const PASSPHRASE = 'Test SDF Network ; September 2015'
const DAY = 86_400_000
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

/** The account's guard after a finished recovery: keys below `minKeyId` are off. */
async function cutAt(
  t: T,
  userId: Id<'users'>,
  account: string,
  minKeyId: number,
  at: number
) {
  await t.run(async (ctx) => {
    const parent =
      (await ctx.db
        .query('passkeyCredentials')
        .filter((q) => q.eq(q.field('userId'), userId))
        .first()) ??
      (await ctx.db.get(
        await ctx.db.insert('passkeyCredentials', credential(userId, account))
      ))!
    await ctx.db.insert('passkeyAccountGuards', {
      parentId: parent._id,
      userId,
      account,
      intakeState: 'open',
      landedRemovalsInRecovery: 0,
      minKeyId,
      cutAt: at,
      updatedAt: at,
    })
  })
}

function credential(userId: Id<'users'>, address: string, at = Date.now()) {
  return {
    userId,
    credentialId: `cred-${hash(address).slice(0, 16)}`,
    publicKey: 'pk',
    publicKeyRaw: '04'.padEnd(130, '0'),
    userHandle: 'handle',
    rpId: 'localhost',
    counter: 0,
    backupEligible: true,
    backedUp: true,
    aaguid: '00000000-0000-0000-0000-000000000000',
    account: {
      contractId: address,
      salt: '00'.repeat(32),
      deployer: 'G',
      network: PASSPHRASE,
      stage: 'deployed' as const,
      attempts: 1,
      updatedAt: at,
    },
    createdAt: at,
    lastUsedAt: at,
  }
}

describe('what the account is shown', () => {
  withTabEnv()

  /** A balance with the keys 0, 1 and 2. */
  async function threeKeys(ends: Record<number, number> = {}) {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    for (const id of [1, 2])
      await ingest(t, ev.keyRegistered(READER, id, ends[id] ?? VALID_UNTIL))
    if (ends[0] !== undefined)
      await t.run(async (ctx) => {
        for (const k of await ctx.db.query('tabSessionKeys').collect())
          if (k.keyId === 0)
            await ctx.db.patch(k._id, { validUntilLedger: ends[0] })
      })
    return { t, s, reader: as(t, s.readerId) }
  }
  type Row = { keyId: number; revoked: boolean }
  const off = (rows: Row[]) =>
    [...rows].sort((a, b) => a.keyId - b.keyId).map((k) => k.revoked)

  const views = {
    'the balance': async (reader: ReturnType<typeof as>) =>
      off(
        ((await reader.query(api.balance.session, {})) as { devices: Row[] })
          .devices
      ),
    'the list of a balance': async (reader: ReturnType<typeof as>) =>
      off((await reader.query(api.tabs.getMyTab, {}))!.keys as Row[]),
    'the pages of keys': async (reader: ReturnType<typeof as>) =>
      off(
        (
          await reader.query(api.tabs.readerKeyPage, {
            paginationOpts: { numItems: 10, cursor: null },
          })
        ).page as Row[]
      ),
  }
  for (const [name, read] of Object.entries(views)) {
    it(`${name}: the keys below the cut are off, the one above works`, async () => {
      const { t, s, reader } = await threeKeys()
      expect(await read(reader)).toEqual([false, false, false])
      await cutAt(t, s.readerId, READER, 2, Date.now())
      expect(await read(reader)).toEqual([true, true, false])
    })
  }

  it("another person's cut changes nothing here", async () => {
    const { t, s, reader } = await threeKeys()
    await cutAt(t, s.authorId, 'C-SOMEBODY-ELSE', 2, Date.now())
    for (const read of Object.values(views))
      expect(await read(reader)).toEqual([false, false, false])
  })

  it('the end of a key that is off does not make the balance follow each minute', async () => {
    const { t, s, reader } = await threeKeys({ 0: LEDGER + 50 })
    await t.run(async (ctx) => {
      const at = Date.now()
      for (const table of ['ledgerMarks', 'chainCursor'] as const)
        for (const row of await ctx.db.query(table).collect())
          await ctx.db.delete(row._id)
      await ctx.db.insert('ledgerMarks', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        latestLedger: LEDGER,
        readAt: at,
        stopped: false,
      })
      await ctx.db.insert('chainCursor', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        lastLedger: LEDGER + 7,
        lastLedgerCloseTime: Math.floor(at / 1000),
        latestLedger: LEDGER + 7,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: at,
      })
    })
    const sequence = async () =>
      (await reader.query(api.balance.session, {}))!.ledger?.sequence
    expect(await sequence()).toBe(LEDGER + 7)
    await cutAt(t, s.readerId, READER, 1, Date.now())
    expect(await sequence()).toBe(LEDGER)
  })
})

describe('what practice money does', () => {
  const NOW = Date.UTC(2026, 10, 28, 12)
  const AMOUNT = BigInt(392_772_977)
  const FEE = GRANT_FEE_CAP + BigInt(100)
  const TAB = StrKey.encodeContract(Buffer.alloc(32, 7))
  let n = 0
  const device = () => (++n).toString(16).padStart(64, 'a')

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A passkey reader whose first gift was sent, with these granted keys. */
  async function reader(keys: number[]) {
    const t = convexTest(schema, modules)
    const account = StrKey.encodeContract(
      Buffer.from(hash(String(Math.random())), 'hex')
    )
    const userId = await t.run(async (ctx) => {
      const at = NOW - 2 * DAY
      const userId = await ctx.db.insert('users', {
        username: `u${hash(account).slice(0, 8)}`,
        email: `${hash(account).slice(0, 8)}@example.test`,
        stellarAddress: account,
        stellarAddressVerifiedAt: at,
        stellarAddressVerifiedNetwork: PASSPHRASE,
        createdAt: at,
        updatedAt: at,
      })
      await ctx.db.insert(
        'passkeyCredentials',
        credential(userId, account, NOW)
      )
      await ctx.db.insert('authAccounts', {
        userId,
        provider: 'passkey',
        providerAccountId: `cred-${hash(account).slice(0, 16)}`,
      })
      await ctx.db.insert('chainCursor', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        lastLedger: LEDGER,
        lastLedgerCloseTime: Math.floor(NOW / 1000),
        latestLedger: LEDGER,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: NOW,
      })
      const tab = await ctx.db.insert('tabAccounts', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        userId,
        readerAddress: account,
        tabContractId: TAB,
        settledSinceBalance: [],
        confirmedBalance: AMOUNT.toString(),
        gift: AMOUNT.toString(),
        outstanding: '0',
        acceptedToday: '0',
        acceptedDay: '2026-11-27',
        status: 'OPEN',
        pendingKeys: [],
        createdAt: at,
        updatedAt: at,
      })
      for (const keyId of keys)
        await ctx.db.insert('tabSessionKeys', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tabAccountId: tab,
          keyId,
          publicKey: hash(`key ${keyId}`),
          validUntilLedger: LEDGER + 7 * 17_280,
          spendLimit: AMOUNT.toString(),
          spentOnChain: '0',
          acceptedTotal: '0',
          revoked: false,
          extractable: false,
          granted: true,
          createdAt: at,
          updatedAt: at,
        })
      return userId
    })
    // The first gift, two days ago, sent and seen by the index.
    const first = await ask(t, userId, 'session', device(), NOW - 2 * DAY)
    await land(t, first.grantId, keys[0]!, NOW - 2 * DAY)
    return { t, userId, account }
  }

  /** Marks a reservation as sent with this key and seen by the index. */
  async function land(
    t: T,
    grantId: Id<'practiceGrants'>,
    keyId: number,
    at: number
  ) {
    const txHash = hash(`${grantId}`)
    await t.mutation(internal.practiceStore.markSigned, {
      grantId,
      txHash,
      maxTime: Math.floor(at / 1000) + 120,
      validUntil: LEDGER + 7 * 17_280,
      now: at,
    })
    await t.mutation(internal.practiceStore.finish, {
      grantId,
      txHash,
      keyId,
      now: at,
    })
    await t.run((ctx) => ctx.db.patch(grantId, { indexedAt: at }))
  }

  /** One request, from a session the account's passkey just made. */
  async function ask(
    t: T,
    userId: Id<'users'>,
    kind: 'session' | 'gift' | 'key',
    devicePublicKey: string | undefined,
    now = NOW
  ) {
    const sessionId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: NOW + DAY,
      })
      const made = (await ctx.db.get(id))!._creationTime
      const row = (await ctx.db
        .query('passkeyCredentials')
        .filter((q) => q.eq(q.field('userId'), userId))
        .first())!
      await ctx.db.patch(row._id, { lastUsedAt: made })
      await bindFixtureSession(ctx, id)
      const price = await ctx.db.query('xlmPriceCache').first()
      if (!price)
        await ctx.db.insert('xlmPriceCache', {
          priceUsd: 0.1273,
          source: 'test',
          fetchedAt: NOW,
        } as never)
      return id
    })
    const r = await t.mutation(internal.practiceStore.reserve, {
      userId,
      sessionId,
      kind,
      cents: kind === 'key' ? 0 : 500,
      marginPct: 0,
      minGrantStroops: '10000000',
      ...(devicePublicKey ? { devicePublicKey } : {}),
      passphrase: PASSPHRASE,
      tabContractId: TAB,
      chainEpoch: EPOCH,
      dailyBudgetStroops: (AMOUNT * BigInt(100)).toString(),
      totalBudgetStroops: (AMOUNT * BigInt(1000)).toString(),
      readerDailyStroops: (AMOUNT * BigInt(10)).toString(),
      readerTotalStroops: (AMOUNT * BigInt(100)).toString(),
      dailyFeeBudgetStroops: (FEE * BigInt(1000)).toString(),
      keyDays: 7,
      now,
    })
    if ('refused' in r) throw refusal(r.refused as string)
    if (!('grantId' in r)) throw refusal(JSON.stringify(r))
    return r as {
      grantId: Id<'practiceGrants'>
      newKey: boolean
      raiseKeyId: number | null
    }
  }
  const refusal = (code: string) =>
    Object.assign(new Error(code), { data: { code } })
  const answer = async (
    p: Promise<{ newKey: boolean; raiseKeyId: unknown }>
  ) => {
    try {
      const r = await p
      return r.newKey ? 'a new key' : `raises key ${r.raiseKeyId}`
    } catch (e) {
      return (e as { data?: { code?: string } }).data?.code ?? String(e)
    }
  }

  it('raises the newest key above the cut, never one below it', async () => {
    const open = await reader([0, 1])
    expect(await answer(ask(open.t, open.userId, 'gift', undefined))).toBe(
      'raises key 1'
    )
    const above = await reader([0, 1])
    await cutAt(above.t, above.userId, above.account, 1, NOW - DAY)
    expect(await answer(ask(above.t, above.userId, 'gift', undefined))).toBe(
      'raises key 1'
    )
    const below = await reader([0, 1])
    await cutAt(below.t, below.userId, below.account, 2, NOW - DAY)
    expect(await answer(ask(below.t, below.userId, 'gift', undefined))).toBe(
      'PRACTICE_KEY_NEEDED'
    )
    expect(await answer(ask(below.t, below.userId, 'gift', device()))).toBe(
      'a new key'
    )
  })

  it("two new phones a day: keys the cut turned off do not use the day's two", async () => {
    const third = async (cut: number | null) => {
      const r = await reader([0])
      for (const keyId of [1, 2]) {
        const g = await ask(r.t, r.userId, 'key', device())
        await land(r.t, g.grantId, keyId, NOW)
      }
      if (cut !== null) await cutAt(r.t, r.userId, r.account, cut, NOW - DAY)
      return answer(ask(r.t, r.userId, 'key', device()))
    }
    expect(await third(null)).toBe('PRACTICE_TODAY_USED')
    // Both of today's keys stay: the day is used.
    expect(await third(1)).toBe('PRACTICE_TODAY_USED')
    // One of them is off, and then both.
    expect(await third(2)).toBe('a new key')
    expect(await third(3)).toBe('a new key')
  })

  it('a session from before the cut gets no key and no gift', async () => {
    const r = await reader([0])
    await cutAt(r.t, r.userId, r.account, 1, NOW + 365 * DAY)
    expect(await answer(ask(r.t, r.userId, 'key', device()))).toBe(
      'SIGN_IN_AGAIN'
    )
    expect(await answer(ask(r.t, r.userId, 'gift', device()))).toBe(
      'SIGN_IN_AGAIN'
    )
  })
})
