/// <reference types="vite/client" />
/**
 * Backup passkey operator alerts, acknowledgement watermark, switch status in
 * `windowCounts:read`, and `chain/config:getChainConfig({ health: true })`
 * `needsAttention` wiring.
 */
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'
import { StrKey } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  BACKUP_ALERT_SCAN,
  BACKUP_FEE_REFUSAL_FRESH_MS,
  backupNeedsAttention,
} from '../../convex/lib/passkey/backupAlerts'
import { utcDay } from '../../convex/sponsorStore'

const modules = import.meta.glob('../../convex/**/*.ts')
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0)
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

const ADDR_1 = StrKey.encodeContract(Buffer.alloc(32, 31))
const ADDR_2 = StrKey.encodeContract(Buffer.alloc(32, 42))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  vi.stubEnv('PASSKEY_BACKUP', '')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('backup passkey operator alerts and needsAttention', () => {
  it('is clear on empty tables and adds zero backup reads to ordinary getChainConfig({})', async () => {
    const t = convexTest(schema, modules)

    const health = await t.query(api.chain.config.getChainConfig, {
      health: true,
    })
    expect(health.needsAttention).toBe(false)

    // Ordinary reader without `health: true` omits `needsAttention` completely.
    await t.run(async (ctx) => {
      await ctx.db.insert('passkeyBackupOpAlerts', {
        day: utcDay(T0),
        kind: 'retry_over_3',
        count: 1,
        updatedAt: T0,
      })
    })
    const ordinary = await t.query(api.chain.config.getChainConfig, {})
    expect('needsAttention' in ordinary).toBe(false)
    expect('lookedUntil' in ordinary).toBe(false)

    // With `health: true`, the alert surfaces immediately.
    const withHealth = await t.query(api.chain.config.getChainConfig, {
      health: true,
    })
    expect(withHealth.needsAttention).toBe(true)
  })

  it.each([
    'retry_over_3',
    'recovery_over_24h',
    'rent_under_14d_switch_off',
  ] as const)(
    'alert kind %s stays open past 24 h, clears only on seenAt ack, and re-opens on repeat',
    async (kind) => {
      const t = convexTest(schema, modules)
      await t.run(async (ctx) => {
        await ctx.db.insert('passkeyBackupOpAlerts', {
          day: utcDay(T0),
          kind,
          count: 2,
          updatedAt: T0,
        })
      })

      // Still open 48 hours later without acknowledgement (never auto-expires).
      vi.setSystemTime(T0 + 2 * DAY)
      const beforeAck = await t.query(internal.windowCounts.read, {})
      expect(beforeAck.backup.needsAttention).toBe(true)
      expect(beforeAck.backup.alerts[kind]).toBe(2)
      expect(beforeAck.backup.alerts.capped).toBe(false)
      const healthBefore = await t.query(api.chain.config.getChainConfig, {
        health: true,
      })
      expect(healthBefore.needsAttention).toBe(true)

      // Operator acknowledges with the `at` timestamp returned by windowCounts:read.
      const ack = await t.mutation(
        internal.passkeyBackupStore.acknowledgeBackupAlerts,
        { seenAt: beforeAck.at, note: 'checked rpc logs' }
      )
      expect(ack).toEqual({
        acknowledged: true,
        ackedAt: beforeAck.at,
        ackDay: utcDay(beforeAck.at),
      })

      const afterAck = await t.query(internal.windowCounts.read, {})
      expect(afterAck.backup.needsAttention).toBe(false)
      expect(afterAck.backup.ackedAt).toBe(beforeAck.at)
      expect(afterAck.backup.alerts[kind]).toBe(0)
      const healthAfter = await t.query(api.chain.config.getChainConfig, {
        health: true,
      })
      expect(healthAfter.needsAttention).toBe(false)

      // A repeat alert on the same day raises needsAttention again.
      const repeatSameDay = beforeAck.at + 60_000
      vi.setSystemTime(repeatSameDay)
      await t.run(async (ctx) => {
        await ctx.db.insert('passkeyBackupOpAlerts', {
          day: utcDay(repeatSameDay),
          kind,
          count: 1,
          updatedAt: repeatSameDay,
        })
      })
      const afterRepeat = await t.query(internal.windowCounts.read, {})
      expect(afterRepeat.backup.needsAttention).toBe(true)
      expect(afterRepeat.backup.alerts[kind]).toBe(1)
      const healthRepeat = await t.query(api.chain.config.getChainConfig, {
        health: true,
      })
      expect(healthRepeat.needsAttention).toBe(true)
    }
  )

  it('keeps an alert that arrives between windowCounts:read and acknowledgeBackupAlerts open', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      await ctx.db.insert('passkeyBackupOpAlerts', {
        day: utcDay(T0),
        kind: 'retry_over_3',
        count: 1,
        updatedAt: T0,
      })
    })

    // Operator reads at T0 + 1_000.
    const readTime = T0 + 1_000
    vi.setSystemTime(readTime)
    const firstRead = await t.query(internal.windowCounts.read, {})
    expect(firstRead.at).toBe(readTime)
    expect(firstRead.backup.alerts.retry_over_3).toBe(1)

    // New alert arrives at T0 + 5_000, AFTER the operator read counts.
    const concurrentAt = T0 + 5_000
    vi.setSystemTime(concurrentAt)
    await t.run(async (ctx) => {
      await ctx.db.insert('passkeyBackupOpAlerts', {
        day: utcDay(concurrentAt),
        kind: 'recovery_over_24h',
        count: 1,
        updatedAt: concurrentAt,
      })
    })

    // Operator acknowledges using the earlier read's `at` at T0 + 10_000.
    const ackCallAt = T0 + 10_000
    vi.setSystemTime(ackCallAt)
    await t.mutation(internal.passkeyBackupStore.acknowledgeBackupAlerts, {
      seenAt: firstRead.at,
    })

    // The first alert is cleared, but the concurrent alert stays open!
    const afterFirstAck = await t.query(internal.windowCounts.read, {})
    expect(afterFirstAck.backup.needsAttention).toBe(true)
    expect(afterFirstAck.backup.alerts.retry_over_3).toBe(0)
    expect(afterFirstAck.backup.alerts.recovery_over_24h).toBe(1)
    const healthMid = await t.query(api.chain.config.getChainConfig, {
      health: true,
    })
    expect(healthMid.needsAttention).toBe(true)

    // Second read + acknowledge clears the concurrent alert too.
    await t.mutation(internal.passkeyBackupStore.acknowledgeBackupAlerts, {
      seenAt: afterFirstAck.at,
    })
    const afterSecondAck = await t.query(internal.windowCounts.read, {})
    expect(afterSecondAck.backup.needsAttention).toBe(false)
    expect(afterSecondAck.backup.alerts.recovery_over_24h).toBe(0)
  })

  it('refuses future or invalid seenAt timestamps and never moves ackedAt backwards', async () => {
    const t = convexTest(schema, modules)

    await expect(
      t.mutation(internal.passkeyBackupStore.acknowledgeBackupAlerts, {
        seenAt: T0 + 1,
      })
    ).rejects.toThrow(/BACKUP_ACK_IN_FUTURE|future/i)

    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        t.mutation(internal.passkeyBackupStore.acknowledgeBackupAlerts, {
          seenAt: bad,
        })
      ).rejects.toThrow(/BACKUP_ACK_INVALID|finite/i)
    }

    const first = await t.mutation(
      internal.passkeyBackupStore.acknowledgeBackupAlerts,
      { seenAt: T0 }
    )
    expect(first).toEqual({
      acknowledged: true,
      ackedAt: T0,
      ackDay: utcDay(T0),
    })

    // An older seenAt does not move the watermark backwards.
    const stale = await t.mutation(
      internal.passkeyBackupStore.acknowledgeBackupAlerts,
      { seenAt: T0 - 60_000 }
    )
    expect(stale).toEqual({
      acknowledged: false,
      ackedAt: T0,
      ackDay: utcDay(T0),
    })
  })

  it('handles fee refusals across UTC midnight, clears on ack OR after 24 h, and re-opens on repeat', async () => {
    const t = convexTest(schema, modules)
    const lateYesterday = Date.UTC(2026, 11, 27, 23, 30, 0)
    await t.mutation(internal.passkeyBackupStore.recordBackupFeeRefusal, {
      kind: 'backup_add',
      estimatedFeeStroops: '3000000',
      now: lateYesterday,
    })

    // 1.5 hours later (across UTC midnight): still fresh and raises needsAttention.
    const earlyToday = Date.UTC(2026, 11, 28, 1, 0, 0)
    vi.setSystemTime(earlyToday)
    const readCrossDay = await t.query(internal.windowCounts.read, {})
    expect(readCrossDay.backup.needsAttention).toBe(true)
    expect(readCrossDay.backup.feeRefusals.backup_add).toBe(1)

    // Exactly 24 hours after the refusal: auto-clears without acknowledgement.
    vi.setSystemTime(lateYesterday + BACKUP_FEE_REFUSAL_FRESH_MS)
    const readExpired = await t.query(internal.windowCounts.read, {})
    expect(readExpired.backup.needsAttention).toBe(false)
    expect(readExpired.backup.feeRefusals.backup_add).toBe(0)
    const healthExpired = await t.query(api.chain.config.getChainConfig, {
      health: true,
    })
    expect(healthExpired.needsAttention).toBe(false)

    // A new refusal opens it again; acknowledging clears it immediately.
    const newRefusalAt = lateYesterday + BACKUP_FEE_REFUSAL_FRESH_MS + HOUR
    vi.setSystemTime(newRefusalAt)
    await t.mutation(internal.passkeyBackupStore.recordBackupFeeRefusal, {
      kind: 'backup_remove',
      estimatedFeeStroops: '15000000',
      now: newRefusalAt,
    })
    const readFresh = await t.query(internal.windowCounts.read, {})
    expect(readFresh.backup.needsAttention).toBe(true)
    expect(readFresh.backup.feeRefusals.backup_remove).toBe(1)

    await t.mutation(internal.passkeyBackupStore.acknowledgeBackupAlerts, {
      seenAt: readFresh.at,
    })
    const readAcked = await t.query(internal.windowCounts.read, {})
    expect(readAcked.backup.needsAttention).toBe(false)
    expect(readAcked.backup.feeRefusals.backup_remove).toBe(0)
  })

  it('treats a capped scan as needsAttention === true (never null), even when all sampled rows are already acked or stale', async () => {
    // 1. Capped passkeyBackupOpAlerts: > BACKUP_ALERT_SCAN rows on/after ackDay,
    //    all with updatedAt <= ackedAt -> still returns needsAttention: true!
    {
      const t = convexTest(schema, modules)
      const day = utcDay(T0)
      await t.run(async (ctx) => {
        for (let i = 0; i < BACKUP_ALERT_SCAN + 1; i++) {
          await ctx.db.insert('passkeyBackupOpAlerts', {
            day,
            kind: 'retry_over_3',
            count: 1,
            updatedAt: T0 - 1_000,
          })
        }
      })
      await t.mutation(internal.passkeyBackupStore.acknowledgeBackupAlerts, {
        seenAt: T0,
      })

      const r = await t.query(internal.windowCounts.read, {})
      expect(r.backup.alerts.capped).toBe(true)
      expect(r.backup.alerts.retry_over_3).toBe(0)
      expect(r.backup.needsAttention).toBe(true)
      const health = await t.query(api.chain.config.getChainConfig, {
        health: true,
      })
      expect(health.needsAttention).toBe(true)

      // Next UTC day: acknowledging moves ackDay past the crowded day so scan clears.
      vi.setSystemTime(T0 + DAY)
      await t.mutation(internal.passkeyBackupStore.acknowledgeBackupAlerts, {
        seenAt: T0 + DAY,
      })
      const nextDay = await t.query(internal.windowCounts.read, {})
      expect(nextDay.backup.alerts.capped).toBe(false)
      expect(nextDay.backup.needsAttention).toBe(false)
    }

    // 2. Capped passkeyBackupFeeRefusals: > BACKUP_ALERT_SCAN stale rows on
    //    yesterday's day (> 24 h old) -> still returns needsAttention: true!
    {
      vi.setSystemTime(T0)
      const t = convexTest(schema, modules)
      const staleAt = T0 - BACKUP_FEE_REFUSAL_FRESH_MS - 1_000
      const yesterday = utcDay(T0 - DAY)
      await t.run(async (ctx) => {
        for (let i = 0; i < BACKUP_ALERT_SCAN + 1; i++) {
          await ctx.db.insert('passkeyBackupFeeRefusals', {
            day: yesterday,
            kind: 'backup_rent',
            count: 1,
            maxSeenStroops: '10000000',
            updatedAt: staleAt,
          })
        }
      })

      const r = await t.query(internal.windowCounts.read, {})
      expect(r.backup.feeRefusals.capped).toBe(true)
      expect(r.backup.feeRefusals.backup_rent).toBe(0)
      expect(r.backup.needsAttention).toBe(true)
      const health = await t.query(api.chain.config.getChainConfig, {
        health: true,
      })
      expect(health.needsAttention).toBe(true)
    }
  })

  it('surfaces PASSKEY_BACKUP switch state in windowCounts:read without leaking any C-address', async () => {
    const t = convexTest(schema, modules)

    vi.stubEnv('PASSKEY_BACKUP', '')
    expect(
      (await t.query(internal.windowCounts.read, {})).backup.switch
    ).toEqual({ state: 'off' })

    vi.stubEnv('PASSKEY_BACKUP', 'true')
    expect(
      (await t.query(internal.windowCounts.read, {})).backup.switch
    ).toEqual({ state: 'all' })

    vi.stubEnv('PASSKEY_BACKUP', `${ADDR_1}, ${ADDR_2}`)
    const listed = await t.query(internal.windowCounts.read, {})
    expect(listed.backup.switch).toEqual({ state: 'listed', count: 2 })
    const serialized = JSON.stringify(listed)
    expect(serialized).not.toContain(ADDR_1)
    expect(serialized).not.toContain(ADDR_2)

    for (const bad of ['TRUE', 'on', `${ADDR_1},`, `${ADDR_1}, bad`]) {
      vi.stubEnv('PASSKEY_BACKUP', bad)
      expect(
        (await t.query(internal.windowCounts.read, {})).backup.switch
      ).toEqual({ state: 'unreadable' })
    }
  })

  it('returns null from backupNeedsAttention only on unexpected read error, and true wins over null in getChainConfig', async () => {
    const throwingCtx = {
      db: {
        query: () => {
          throw new Error('simulated read failure')
        },
      },
    } as never
    expect(await backupNeedsAttention(throwingCtx, T0)).toBeNull()

    // Even when fundingQueue/tipAlerts could be null or false, an active backup
    // alert forces getChainConfig({ health: true }).needsAttention to true.
    const t = convexTest(schema, modules)
    await t.mutation(internal.sponsorStore.reserveDeploy, {
      reader: ADDR_1,
      commitStroops: '100',
      dailyBudgetStroops: '20000000000',
      now: T0,
    })
    await t.run(async (ctx) => {
      const seed = (await ctx.db.query('sponsoredCalls').first())!
      const { _id, _creationTime, ...base } = seed
      void _id
      void _creationTime
      await ctx.db.patch(seed._id, {
        status: 'sent',
        fundingNextCheckAt: T0 + HOUR,
      })
      // Make fundingCounts capped (401 open rows) -> fundingQueue.needsAttention returns null.
      for (let i = 0; i < 400; i++) {
        await ctx.db.insert('sponsoredCalls', {
          ...base,
          requestId: `cap-${i}`,
          status: 'sent',
          fundingNextCheckAt: T0 + HOUR,
        })
      }
    })
    const nullWithoutBackup = await t.query(api.chain.config.getChainConfig, {
      health: true,
    })
    expect(nullWithoutBackup.needsAttention).toBeNull()

    await t.run(async (ctx) => {
      await ctx.db.insert('passkeyBackupOpAlerts', {
        day: utcDay(T0),
        kind: 'retry_over_3',
        count: 1,
        updatedAt: T0,
      })
    })
    const trueWithBackup = await t.query(api.chain.config.getChainConfig, {
      health: true,
    })
    expect(trueWithBackup.needsAttention).toBe(true)
  })
})
