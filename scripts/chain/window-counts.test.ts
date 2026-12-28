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
import { dayCommitted } from '../../convex/sponsorStore'
import { BACKUP_ALERT_MAX_READS } from '../../convex/lib/passkey/backupAlerts'
import {
  CALL_STATUSES,
  GRANT_STATUSES,
  LIMIT,
  MAX_READS,
  SCHEDULED_READ,
  SCHEDULED_READ_MAX,
  STAGES,
  scheduledToRead,
} from '../../convex/windowCounts'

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

/** A Convex function may read at most this many documents. */
const FUNCTION_READ_LIMIT = 16_384

describe('the worst case of one read', () => {
  it('stays well under the document-read limit', () => {
    // 14 index ranges of LIMIT + 1 rows, the most jobs a caller may ask for,
    // four single rows, and the bounded backup alert summary; the committed
    // total reuses rows already read.
    const ranges = STAGES.length + CALL_STATUSES.length + GRANT_STATUSES.length
    expect(ranges).toBe(14)
    expect(MAX_READS).toBe(
      ranges * (LIMIT + 1) + SCHEDULED_READ_MAX + 4 + BACKUP_ALERT_MAX_READS
    )
    expect(MAX_READS).toBeLessThanOrEqual(FUNCTION_READ_LIMIT / 2)
  })

  it('keeps the scheduled-jobs read short', () => {
    // 2,000 system rows timed out on a busy backend: 100 by default, 200 at most.
    expect(SCHEDULED_READ).toBe(100)
    expect(SCHEDULED_READ_MAX).toBe(200)
    expect(MAX_READS).toBe(14 * (LIMIT + 1) + 200 + 4 + BACKUP_ALERT_MAX_READS)
  })

  it('clamps the asked number to whole numbers from 0 to the ceiling', () => {
    expect(scheduledToRead(undefined)).toBe(100)
    expect(scheduledToRead(Number.NaN)).toBe(100)
    expect(scheduledToRead(0)).toBe(0)
    expect(scheduledToRead(-5)).toBe(0)
    expect(scheduledToRead(-Infinity)).toBe(0)
    expect(scheduledToRead(7.9)).toBe(7)
    expect(scheduledToRead(200)).toBe(200)
    expect(scheduledToRead(201)).toBe(200)
    expect(scheduledToRead(2000)).toBe(200)
    expect(scheduledToRead(Infinity)).toBe(200)
  })
})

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
    expect(r.backup).toEqual({
      switch: { state: 'off' },
      needsAttention: false,
      ackedAt: null,
      alerts: {
        retry_over_3: 0,
        recovery_over_24h: 0,
        rent_under_14d_switch_off: 0,
        capped: false,
      },
      feeRefusals: {
        backup_add: 0,
        backup_remove: 0,
        backup_expire: 0,
        backup_rent: 0,
        capped: false,
      },
    })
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
    // The budget check's own total, from its own reads.
    const own = await t.run((ctx) => dayCommitted(ctx, '2026-11-30'))
    expect(r.sponsor.committedStroops).toBe(own.toString())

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

  it('marks a capped range, and gives no committed total that would be short', async () => {
    const t = convexTest(schema, modules)
    await deploy(t, null)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('sponsoredCalls').first())!
      const { _id, _creationTime, ...copy } = row
      void _id
      void _creationTime
      for (let i = 0; i < LIMIT; i++)
        await ctx.db.insert('sponsoredCalls', { ...copy, requestId: `r${i}` })
    })
    const r = await t.query(internal.windowCounts.read, {})
    expect(r.sponsor.calls.submitting).toEqual({ count: LIMIT, capped: true })
    expect(r.sponsor.committedStroops).toBeNull()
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

  it('reports listed PASSKEY_BACKUP count without exposing any contract address', async () => {
    const addr1 = StrKey.encodeContract(Buffer.alloc(32, 11))
    const addr2 = StrKey.encodeContract(Buffer.alloc(32, 22))
    vi.stubEnv('PASSKEY_BACKUP', `${addr1}, ${addr2}`)
    try {
      const t = convexTest(schema, modules)
      const r = await t.query(internal.windowCounts.read, {})
      expect(r.backup.switch).toEqual({ state: 'listed', count: 2 })
      const text = JSON.stringify(r)
      expect(text).not.toContain(addr1)
      expect(text).not.toContain(addr2)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe('the scheduled-jobs read', () => {
    async function jobs(n: number) {
      const t = convexTest(schema, modules)
      await t.run(async (ctx) => {
        for (let i = 0; i < n; i++)
          await ctx.scheduler.runAfter(
            60_000,
            internal.passkeys.pruneChallenges,
            {}
          )
      })
      return t
    }
    const open = (r: { scheduled: { open: Record<string, number> } }) =>
      Object.values(r.scheduled.open)

    it('reads the newest SCHEDULED_READ jobs by default, and says it stopped', async () => {
      const t = await jobs(SCHEDULED_READ + 5)
      const r = await t.query(internal.windowCounts.read, {})
      expect(r.scheduled.read).toBe(SCHEDULED_READ)
      expect(r.scheduled.complete).toBe(false)
      expect(open(r)).toEqual([SCHEDULED_READ])
    })

    it('reads all jobs when fewer exist than asked for', async () => {
      const t = await jobs(3)
      const r = await t.query(internal.windowCounts.read, { scheduled: 10 })
      expect(r.scheduled).toMatchObject({ read: 3, complete: true })
      expect(open(r)).toEqual([3])
    })

    it('never reads more than SCHEDULED_READ_MAX jobs', async () => {
      const t = await jobs(SCHEDULED_READ_MAX + 5)
      const r = await t.query(internal.windowCounts.read, { scheduled: 2000 })
      expect(r.scheduled.read).toBe(SCHEDULED_READ_MAX)
      expect(r.scheduled.complete).toBe(false)
      expect(open(r)).toEqual([SCHEDULED_READ_MAX])
    })

    it('reads none at 0 or below', async () => {
      const t = await jobs(3)
      for (const scheduled of [0, -1]) {
        const r = await t.query(internal.windowCounts.read, { scheduled })
        expect(r.scheduled).toEqual({ open: {}, read: 0, complete: false })
      }
    })
  })
})
