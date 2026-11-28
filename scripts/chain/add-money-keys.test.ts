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
