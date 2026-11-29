/// <reference types="vite/client" />
/**
 * `windowCounts:read`, the operator's one read during a testnet window: the
 * passkey stages, today's sponsored requests and spending (an expired
 * `prepared` row apart, and not committed), practice grants, readiness, and
 * waiting jobs by name. It returns no address, key or row id.
 */
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'
import { StrKey } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')
const NOW = Date.UTC(2026, 10, 30, 12)
const BUDGET = '500000'
const READER = StrKey.encodeContract(Buffer.alloc(32, 7))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

type T = ReturnType<typeof convexTest>

async function passkeyRow(t: T, stage: string, n: number) {
  await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      email: `reader${n}@example.test`,
      username: `reader${n}`,
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: `cred-${n}`,
      publicKey: 'pk',
      publicKeyRaw: '04',
      userHandle: `handle-${n}`,
      rpId: 'localhost',
      counter: 0,
      backupEligible: false,
      backedUp: false,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: READER,
        salt: '00',
        deployer: 'GDEPLOYER',
        network: 'testnet',
        stage,
        attempts: 0,
        updatedAt: 1,
      },
      createdAt: 1,
      lastUsedAt: 1,
    } as never)
  })
}

async function deploy(t: T, fee: string | null) {
  const { requestId } = await t.mutation(internal.sponsorStore.reserveDeploy, {
    reader: READER,
    commitStroops: '400100',
    dailyBudgetStroops: '20000000000',
    now: NOW,
  })
  if (fee !== null)
    await t.mutation(internal.sponsorStore.finish, {
      requestId,
      txHash: 'ab'.repeat(32),
      feeStroops: fee,
      now: NOW,
    })
  return requestId
}

describe('windowCounts:read', () => {
  it('is empty on a backend with no window rows', async () => {
    const t = convexTest(schema, modules)
    const r = await t.query(internal.windowCounts.read, {})
    expect(r.day).toBe('2026-11-30')
    expect(Object.values(r.passkeyStages).map((c) => c.count)).toEqual([
      0, 0, 0, 0, 0,
    ])
    expect(r.sponsor.spentStroops).toBe('0')
    expect(r.sponsor.committedStroops).toBe('0')
    expect(r.sponsor.readiness).toBeNull()
    expect(r.practice.givenStroops).toBe('0')
    expect(r.scheduled.open).toEqual({})
  })

  it('counts stages, open and finished requests, and spending as the budget does', async () => {
    const t = convexTest(schema, modules)
    await passkeyRow(t, 'deployed', 1)
    await passkeyRow(t, 'deploying', 2)
    await deploy(t, '198000')
    await deploy(t, null)
    // A prepared request past its expiry: shown apart, not committed.
    const stale = await deploy(t, null)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('sponsoredCalls').collect()).find(
        (c) => c.requestId === stale
      )!
      await ctx.db.patch(row._id, { status: 'prepared', expiresAt: NOW - 1 })
    })
    const r = await t.query(internal.windowCounts.read, {})
    expect(r.passkeyStages.deployed).toEqual({ count: 1, capped: false })
    expect(r.passkeyStages.deploying).toEqual({ count: 1, capped: false })
    expect(r.sponsor.calls.sent.count).toBe(1)
    expect(r.sponsor.calls.submitting.count).toBe(1)
    expect(r.sponsor.calls.prepared.count).toBe(0)
    expect(r.sponsor.preparedExpired).toBe(1)
    expect(r.sponsor.spentStroops).toBe('198000')
    expect(r.sponsor.committedStroops).toBe('400100')

    // The same arithmetic the budget uses: one more deploy does not fit
    // under 500,000 (198,000 + 400,100 + 400,100), and reserveDeploy says so
    // without writing a row.
    const before = await t.run((ctx) =>
      ctx.db.query('sponsoredCalls').collect()
    )
    await expect(
      t.mutation(internal.sponsorStore.reserveDeploy, {
        reader: READER,
        commitStroops: '400100',
        dailyBudgetStroops: BUDGET,
        now: NOW,
      })
    ).rejects.toThrow()
    expect(
      await t.run((ctx) => ctx.db.query('sponsoredCalls').collect())
    ).toEqual(before)
  })

  it('names waiting jobs by function only, and returns no address or id', async () => {
    const t = convexTest(schema, modules)
    await passkeyRow(t, 'pending', 3)
    await deploy(t, null)
    await t.run(async (ctx) => {
      await ctx.scheduler.runAfter(
        60_000,
        internal.passkeys.pruneChallenges,
        {}
      )
      await ctx.db.insert('signerReadiness', {
        service: 'sponsor',
        ready: true,
        readyUntil: NOW + 1,
        failed: [],
        warnings: ['no_confirmed_call_yet'],
        fingerprint: 'f'.repeat(64),
        checkedAt: NOW,
      })
    })
    const r = await t.query(internal.windowCounts.read, {})
    expect(Object.keys(r.scheduled.open)).toHaveLength(1)
    expect(Object.keys(r.scheduled.open)[0]).toMatch(
      /^pending passkeys(\.js)?:pruneChallenges$/
    )
    expect(Object.values(r.scheduled.open)).toEqual([1])
    expect(r.scheduled.complete).toBe(true)
    expect(r.sponsor.readiness).toEqual({
      ready: true,
      readyUntil: NOW + 1,
      checkedAt: NOW,
      failed: [],
      warnings: ['no_confirmed_call_yet'],
    })
    const text = JSON.stringify(r)
    expect(text).not.toContain(READER)
    expect(text).not.toContain('f'.repeat(64))
    expect(text).not.toMatch(/"_id"|requestId|userId|@example\.test/)
  })
})
