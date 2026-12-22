/**
 * The server's part of adding money and quick tips: a balance's newest
 * keys are listed whatever their number, a key this account already
 * registered is never declared again, and stopping a key in Quilltip works
 * while the indexer is behind.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import {
  LEDGER,
  OTHER_WRITER,
  READER,
  SESSION_PUBLIC,
  VALID_UNTIL,
  XLM,
  as,
  errorCode,
  ev,
  ingest,
  modules,
  seed,
  withTabEnv,
} from './tab-kit'

withTabEnv()

const OTHER_PUBLIC = 'ab'.repeat(32)

describe('the keys of a balance', () => {
  it('lists the newest 200 in key id order, beyond 200 registrations', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Key 0 comes with the seed; 1 to 205 are renewals.
    for (let batch = 0; batch < 41; batch++) {
      const events = []
      for (let i = 1; i <= 5; i++) {
        const keyId = batch * 5 + i
        events.push(
          ev.keyRegistered(READER, keyId, undefined, undefined, {
            ledger: LEDGER + keyId,
          })
        )
      }
      await ingest(t, ...events)
    }
    const reader = as(t, s.readerId)
    const listed = (await reader.query(api.tabs.getMyTab, {}))!.keys.map(
      (k) => k.keyId
    )
    const devices = (
      (await reader.query(api.balance.session, {})) as {
        devices: { keyId: number }[]
      }
    ).devices.map((d) => d.keyId)
    for (const ids of [listed, devices]) {
      expect(ids).toHaveLength(200)
      expect(ids[0]).toBe(6)
      expect(ids.at(-1)).toBe(205)
      expect(ids).toEqual([...ids].sort((a, b) => a - b))
    }
  })
})

describe('declaring a device key', () => {
  const key = (publicKey: string) => ({
    publicKey,
    validUntil: VALID_UNTIL,
    spendLimit: (BigInt(50) * XLM).toString(),
    extractable: false,
  })

  it('refuses a key this account already registered, with money or without', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    // The seed registers SESSION_PUBLIC as key 0.
    expect(
      await errorCode(
        reader.mutation(api.tabs.prepareRegisterKey, key(SESSION_PUBLIC))
      )
    ).toBe('TAB_KEY_ALREADY_REGISTERED')
    expect(
      await errorCode(
        reader.mutation(api.tabs.prepareOpen, {
          amount: (BigInt(10) * XLM).toString(),
          ...key(SESSION_PUBLIC),
        })
      )
    ).toBe('TAB_KEY_ALREADY_REGISTERED')
    // Another key is declared, and declaring it again before it is
    // registered is allowed (a declined wallet step, then a retry).
    await reader.mutation(api.tabs.prepareRegisterKey, key(OTHER_PUBLIC))
    await reader.mutation(api.tabs.prepareRegisterKey, key(OTHER_PUBLIC))
  })
})

describe('stopping a key in Quilltip', () => {
  it('works while the indexer is behind, which every other request waits for', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      const cursor = await ctx.db.query('chainCursor').first()
      await ctx.db.patch(cursor!._id, { status: 'RESET_DETECTED' })
    })
    const reader = as(t, s.readerId)
    expect(
      await errorCode(
        reader.mutation(api.tabs.prepareRegisterKey, {
          publicKey: OTHER_PUBLIC,
          validUntil: VALID_UNTIL,
          spendLimit: (BigInt(50) * XLM).toString(),
          extractable: false,
        })
      )
    ).toBe('TAB_CHAIN_STATE_UNKNOWN')
    await reader.mutation(api.tabs.prepareRevokeKey, { keyId: 0 })
    const tab = await t.run((ctx) => ctx.db.query('tabSessionKeys').first())
    expect(tab).toMatchObject({ keyId: 0, revoked: true, revokedInApp: true })
  })
})

describe('stopping a key names the wallet its balance belongs to', () => {
  // Key ids start again for each balance: both have a key 0.
  const OTHER = OTHER_WRITER
  const keysOf = (t: ReturnType<typeof convexTest>) =>
    t.run((ctx) => ctx.db.query('tabSessionKeys').collect())
  const twoBalances = async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await as(t, s.otherAuthorId).mutation(api.tabs.prepareDeposit, {
      amount: (BigInt(10) * XLM).toString(),
    })
    await ingest(
      t,
      ev.deposited(OTHER, BigInt(10) * XLM, BigInt(10) * XLM),
      ev.keyRegistered(OTHER, 0, undefined, undefined, {
        publicKey: OTHER_PUBLIC,
      })
    )
    const before = await keysOf(t)
    expect(before.map((k) => [k.keyId, k.revoked])).toEqual([
      [0, false],
      [0, false],
    ])
    return { t, s, before }
  }

  it('refuses another account’s key with the same id, and writes nothing', async () => {
    const { t, s, before } = await twoBalances()
    expect(
      await errorCode(
        as(t, s.otherAuthorId).mutation(api.tabs.prepareRevokeKey, {
          keyId: 0,
          readerAddress: READER,
        })
      )
    ).toBe('TAB_READER_CHANGED')
    expect(await keysOf(t)).toEqual(before)
  })

  it('refuses once the same account has another linked wallet, and writes nothing', async () => {
    const { t, s, before } = await twoBalances()
    // The other account's wallet is now this reader's, with its balance.
    await t.run(async (ctx) => {
      await ctx.db.patch(s.otherAuthorId, { stellarAddress: undefined })
      await ctx.db.patch(s.readerId, { stellarAddress: OTHER })
      for (const account of await ctx.db.query('tabAccounts').collect())
        if (account.readerAddress === OTHER)
          await ctx.db.patch(account._id, { userId: s.readerId })
    })
    const reader = as(t, s.readerId)
    expect(
      await errorCode(
        reader.mutation(api.tabs.prepareRevokeKey, {
          keyId: 0,
          readerAddress: READER,
        })
      )
    ).toBe('TAB_READER_CHANGED')
    expect(await keysOf(t)).toEqual(before)
    // The wallet linked now stops its own key 0, and only that one.
    await reader.mutation(api.tabs.prepareRevokeKey, {
      keyId: 0,
      readerAddress: OTHER,
    })
    const after = await keysOf(t)
    expect(after.find((k) => k.publicKey === SESSION_PUBLIC)).toEqual(
      before.find((k) => k.publicKey === SESSION_PUBLIC)
    )
    expect(after.find((k) => k.publicKey === OTHER_PUBLIC)).toMatchObject({
      revoked: true,
      revokedInApp: true,
    })
  })

  it('stops the key as before for a page that names no wallet', async () => {
    const { t, s } = await twoBalances()
    await as(t, s.readerId).mutation(api.tabs.prepareRevokeKey, { keyId: 0 })
    const after = await keysOf(t)
    expect(
      after.map((k) => [k.publicKey, k.revoked, k.revokedInApp ?? false])
    ).toEqual([
      [SESSION_PUBLIC, true, true],
      [OTHER_PUBLIC, false, false],
    ])
  })
})

describe('a live key past the newest 200', () => {
  it('is listed, while turned-off keys fill the newest 200', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    for (let batch = 0; batch < 41; batch++) {
      const events = []
      for (let i = 1; i <= 5; i++) {
        const keyId = batch * 5 + i
        events.push(
          ev.keyRegistered(READER, keyId, undefined, undefined, {
            ledger: LEDGER + keyId,
          })
        )
      }
      await ingest(t, ...events)
    }
    // Every renewal but the last was retired; key 0 stays live.
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('tabSessionKeys').collect()
      for (const row of rows)
        if (row.keyId >= 1 && row.keyId <= 204)
          await ctx.db.patch(row._id, { revoked: true })
    })
    const reader = as(t, s.readerId)
    const listed = (await reader.query(api.tabs.getMyTab, {}))!.keys.map(
      (k) => k.keyId
    )
    const devices = (
      (await reader.query(api.balance.session, {})) as {
        devices: { keyId: number }[]
      }
    ).devices.map((d) => d.keyId)
    for (const ids of [listed, devices]) {
      expect(ids).toContain(0)
      expect(ids).toContain(205)
      expect(ids).toEqual([...ids].sort((a, b) => a - b))
    }
  })
})

describe('a valid key behind 200 ended ones', () => {
  it('is listed, and a stop reaches it, though the newer keys ended without being turned off', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Key 0 (the seed's) is still valid; keys 1 to 201 ended before the
    // indexer's latest ledger and were never turned off.
    for (let batch = 0; batch < 41; batch++) {
      const events = []
      for (let i = 1; i <= 5; i++) {
        const keyId = batch * 5 + i
        if (keyId > 201) break
        events.push(
          ev.keyRegistered(READER, keyId, LEDGER - 10, undefined, {
            ledger: LEDGER - 1_000 + keyId,
          })
        )
      }
      if (events.length) await ingest(t, ...events)
    }
    const reader = as(t, s.readerId)
    const keys = (await reader.query(api.tabs.getMyTab, {}))!.keys
    const devices = (
      (await reader.query(api.balance.session, {})) as {
        devices: { keyId: number }[]
      }
    ).devices.map((d) => d.keyId)
    expect(keys.map((k) => k.keyId)).toContain(0)
    expect(keys.find((k) => k.keyId === 0)?.revoked).toBe(false)
    expect(devices).toContain(0)
    // The newest 200 are listed for their history; key 1 is ended and older.
    expect(keys.map((k) => k.keyId)).not.toContain(1)
    // Turn off reaches it; turned off and older than the newest 200, it
    // then leaves the list.
    await reader.mutation(api.tabs.prepareRevokeKey, { keyId: 0 })
    const row = await t.run(async (ctx) =>
      (await ctx.db.query('tabSessionKeys').collect()).find(
        (k) => k.keyId === 0
      )
    )
    expect(row).toMatchObject({ revoked: true, revokedInApp: true })
  })
})

describe('a request priced in dollars', () => {
  const key = {
    publicKey: OTHER_PUBLIC,
    validUntil: VALID_UNTIL,
    spendLimit: (BigInt(50) * XLM).toString(),
    extractable: false,
  }
  const age = async (t: ReturnType<typeof convexTest>, ms: number) =>
    t.run(async (ctx) => {
      const price = await ctx.db.query('xlmPriceCache').first()
      await ctx.db.patch(price!._id, { fetchedAt: Date.now() - ms })
    })

  it('is prepared only while the price is younger than a tip’s, by the server’s clock', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    const amount = (BigInt(10) * XLM).toString()
    await age(t, 29 * 60_000)
    await reader.mutation(api.tabs.prepareDeposit, { amount })
    await age(t, 31 * 60_000)
    for (const call of [
      reader.mutation(api.tabs.prepareDeposit, { amount }),
      reader.mutation(api.tabs.prepareOpen, { amount, ...key }),
      reader.mutation(api.tabs.prepareRegisterKey, key),
    ])
      expect(await errorCode(call)).toBe('TAB_PRICE_UNAVAILABLE')
    // Stopping a key is not priced: it works with any price.
    await reader.mutation(api.tabs.prepareRevokeKey, { keyId: 0 })
  })

  it('accepts a price stamped a little ahead of the server’s clock', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    await age(t, -2_000)
    await reader.mutation(api.tabs.prepareDeposit, {
      amount: (BigInt(10) * XLM).toString(),
    })
  })

  it('refuses a price that is zero, negative or not a number, or read in the future', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    const amount = (BigInt(10) * XLM).toString()
    for (const patch of [
      { priceUsd: 0 },
      { priceUsd: -1 },
      { priceUsd: Number.NaN },
      { fetchedAt: Date.now() + 24 * 3600_000 },
      { fetchedAt: Number.NaN },
    ]) {
      await t.run(async (ctx) => {
        const price = await ctx.db.query('xlmPriceCache').first()
        await ctx.db.patch(price!._id, {
          priceUsd: 0.12,
          fetchedAt: Date.now(),
          ...patch,
        })
      })
      expect(
        await errorCode(reader.mutation(api.tabs.prepareDeposit, { amount }))
      ).toBe('TAB_PRICE_UNAVAILABLE')
    }
  })
})
