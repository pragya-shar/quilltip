/// <reference types="vite/client" />
/**
 * Verifies that `reconcileDriftAction` pre-schedules its backstop look while
 * an account is closed (up to 40 attempts, after which the daily job is the
 * net) so a thrown RPC read, `incomplete` reading, `stale_reading`, missing
 * Tab read, or pending practice grant never strands a `wait` state, and
 * cancels the backstop once intake reopens cleanly.
 */
import { convexTest } from 'convex-test'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { backupClosedStatus } from '../../convex/lib/passkey/backupCut'
import { internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'

const net = vi.hoisted(() => ({
  reading: null as RulesReading | null,
  tabRead: null as { nextKeyId: number; readAtLedger: number } | null,
  onTabRead: null as null | (() => Promise<void>),
  throwRead: false,
}))

vi.mock('../../convex/lib/passkey/rules', async (original) => ({
  ...(await original<typeof import('../../convex/lib/passkey/rules')>()),
  readRules: async () => {
    if (net.throwRead) throw new Error('fetch failed')
    return net.reading!
  },
}))

vi.mock('../../convex/lib/passkey/backupActions', async (original) => ({
  ...(await original<
    typeof import('../../convex/lib/passkey/backupActions')
  >()),
  readTabNextKeyIdAfterLedger: async () => {
    if (net.onTabRead) await net.onTabRead()
    return net.tabRead
  },
}))

const modules = import.meta.glob('../../convex/**/*.*s')
const PASSPHRASE = 'Test SDF Network ; September 2015'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')
const ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 1))
const VERIFIER = StrKey.encodeContract(Buffer.alloc(32, 2))
const POLICY = StrKey.encodeContract(Buffer.alloc(32, 3))
const TAB_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 4))
const CRED_2 = 'Y3JlZC0yLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const PUB_2 =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const PUB_X =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const NOW = 1_750_000_000_000

const survivorRule: ResolvedRule = {
  id: 1,
  type: 'Default',
  of: [],
  name: 'Survivor',
  validUntil: null,
  signerIds: [2],
  policyIds: [],
  signers: [
    {
      kind: 'External',
      verifier: VERIFIER,
      keyHex: signerKeyHexFor(PUB_2, CRED_2)!,
    },
  ],
  policies: [],
}

const endingPolicyRule = (validUntil: number): ResolvedRule => ({
  id: 2,
  type: 'Default',
  of: [],
  name: 'Ending soon',
  validUntil,
  signerIds: [3],
  policyIds: [1],
  signers: [
    {
      kind: 'External',
      verifier: VERIFIER,
      keyHex: signerKeyHexFor(PUB_X, 'c3RyYXkta2V5LTEyMzQ1Njc4OTA')!,
    },
  ],
  policies: [POLICY],
})

async function seedClosedAccount() {
  const t = convexTest(schema, modules)
  const seeded = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'reader',
      name: 'Reader',
      stellarAddress: ACCOUNT,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: CRED_2,
      publicKey: 'cose',
      publicKeyRaw: PUB_2,
      userHandle: 'handle',
      rpId: 'localhost',
      counter: 1,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: ACCOUNT,
        salt: '11'.repeat(32),
        deployer: Keypair.random().publicKey(),
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        birthWasmHash: WASM_HASH,
        updatedAt: NOW,
      },
      createdAt: NOW,
      lastUsedAt: NOW,
    })
    await ctx.db.insert('passkeyAccountGuards', {
      parentId,
      userId,
      account: ACCOUNT,
      intakeState: 'closed_recovery',
      closedByRecoveryId: 'rec-exp',
      recoveryListSeq: 1,
      landedRemovalsInRecovery: 1,
      recoveryTargetRuleIds: [0, 2],
      recoveryReason: { kind: 'stray' },
      recoveryApproverCredentialId: CRED_2,
      lastSnapshotLedger: 1_010,
      updatedAt: NOW,
    })
    return { userId, parentId }
  })
  return { t, ...seeded }
}

type T = Awaited<ReturnType<typeof seedClosedAccount>>['t']

const pendingDriftLooks = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query('_scheduled_functions').collect())
      .filter(
        (j) =>
          j.state.kind === 'pending' && j.name.includes('reconcileDriftAction')
      )
      .map((j) => ({
        id: j._id,
        attempt: (j.args[0] as { attempt?: number })?.attempt,
        delaySec: Math.round((j.scheduledTime - Date.now()) / 1_000),
      }))
  )

const cancelAllPending = (t: T) =>
  t.run(async (ctx) => {
    for (const j of await ctx.db.system
      .query('_scheduled_functions')
      .collect()) {
      if (j.state.kind === 'pending') await ctx.scheduler.cancel(j._id)
    }
  })

const closedMode = (t: T) =>
  t.run(
    async (ctx) =>
      (
        await backupClosedStatus(
          ctx,
          await ctx.db.query('passkeyAccountGuards').first()
        )
      )?.mode ?? 'open'
  )

const cleanReading = (
  ledger: number,
  over: Partial<Extract<RulesReading, { state: 'complete' }>> = {}
): RulesReading => ({
  state: 'complete',
  ledger,
  next: 3,
  count: 2,
  wasm: WASM_HASH,
  rules: [survivorRule, endingPolicyRule(1_020)],
  ...over,
})

const insertPendingGrant = (t: T, userId: Id<'users'>) =>
  t.run((ctx) =>
    ctx.db.insert('practiceGrants', {
      userId,
      reader: ACCOUNT,
      kind: 'gift',
      amount: '10000000',
      cents: 500,
      day: '2025-06-15',
      status: 'pending',
      createdAt: NOW,
      updatedAt: NOW,
    })
  )

describe('reconcileDriftAction follow-up promises', () => {
  beforeEach(() => {
    net.reading = null
    net.tabRead = null
    net.onTabRead = null
    net.throwRead = false
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout'] })
    vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
    vi.stubEnv('NETWORK_PASSPHRASE', PASSPHRASE)
    vi.stubEnv('STELLAR_RPC_URL', 'http://127.0.0.1:9/')
    vi.stubEnv('SPONSOR_ACCOUNT_VERIFIER', VERIFIER)
    vi.stubEnv('SPONSOR_ACCOUNT_WASM_HASH', WASM_HASH)
    vi.stubEnv('TAB_CONTRACT_ID', TAB_CONTRACT)
    vi.stubGlobal('fetch', async () => {
      throw new Error('Unexpected live fetch call in mocked drift look test')
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('reopens cleanly and cancels backstop when Tab cut succeeds, cancels on drift_detected, and never schedules for open accounts', async () => {
    // 1. Clean reopen cancels backstop.
    {
      const { t, userId } = await seedClosedAccount()
      net.reading = cleanReading(1_030)
      net.tabRead = { nextKeyId: 7, readAtLedger: 1_031 }

      const res = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
      })
      expect(res.state).toBe('drift_reopened')
      expect(await closedMode(t)).toBe('open')
      expect(await pendingDriftLooks(t)).toEqual([])
    }

    // 2. Closed account that still has active drift cancels backstop (no 15 s loop).
    {
      const { t, userId } = await seedClosedAccount()
      net.reading = cleanReading(1_010)
      const res = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
      })
      expect(res.state).toBe('drift_detected')
      expect(await pendingDriftLooks(t)).toEqual([])
    }

    // 3. Open account schedules zero backstop looks even when readRules throws.
    {
      const { t, userId } = await seedClosedAccount()
      await t.run(async (ctx) => {
        const g = (await ctx.db.query('passkeyAccountGuards').first())!
        await ctx.db.patch(g._id, { intakeState: 'open' })
      })
      net.throwRead = true
      await expect(
        t.action(internal.passkeyBackup.reconcileDriftAction, { userId })
      ).rejects.toThrow(/fetch failed/)
      expect(await pendingDriftLooks(t)).toEqual([])
      net.throwRead = false
    }

    // 4. Second reconcileDrift seeing stale_reading (concurrent advance during Tab read) keeps backstop.
    {
      const { t, userId } = await seedClosedAccount()
      net.reading = cleanReading(1_030)
      net.tabRead = { nextKeyId: 7, readAtLedger: 1_031 }
      net.onTabRead = async () => {
        await t.run(async (ctx) => {
          const g = (await ctx.db.query('passkeyAccountGuards').first())!
          await ctx.db.patch(g._id, { lastSnapshotLedger: 1_050 })
        })
      }
      const res = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
        attempt: 1,
      })
      expect(res.state).toBe('stale_reading')
      expect(await pendingDriftLooks(t)).toMatchObject([
        { attempt: 2, delaySec: 15 },
      ])
      net.onTabRead = null
    }

    // 5. readTabNextKeyIdAfterLedger throwing keeps the 15 s backstop.
    {
      const { t, userId } = await seedClosedAccount()
      net.reading = cleanReading(1_030)
      net.onTabRead = async () => {
        throw new Error('tab rpc failed')
      }
      await expect(
        t.action(internal.passkeyBackup.reconcileDriftAction, {
          userId,
          attempt: 1,
        })
      ).rejects.toThrow(/tab rpc failed/)
      expect(await pendingDriftLooks(t)).toMatchObject([
        { attempt: 2, delaySec: 15 },
      ])
      net.onTabRead = null
    }
  })

  it('schedules a 6 s follow-up when Tab read returns null or same-ledger, and keeps backstop on throw, incomplete, and stale_reading', async () => {
    const cases: Array<{
      name: string
      setup: () => void
      expectState: string | 'throws'
      expectDelaySec: number
    }> = [
      {
        name: 'tab read returns null',
        setup: () => {
          net.reading = cleanReading(1_040)
          net.tabRead = null
        },
        expectState: 'awaiting_tab_cut_read',
        expectDelaySec: 6,
      },
      {
        name: 'second reconcileDrift sees same-ledger tab read',
        setup: () => {
          net.reading = cleanReading(1_040)
          net.tabRead = { nextKeyId: 7, readAtLedger: 1_040 }
        },
        expectState: 'awaiting_tab_cut_read',
        expectDelaySec: 6,
      },
      {
        name: 'network throws during readRules',
        setup: () => {
          net.throwRead = true
        },
        expectState: 'throws',
        expectDelaySec: 15,
      },
      {
        name: 'reading is incomplete',
        setup: () => {
          net.reading = {
            state: 'incomplete',
            ledger: 1_040,
            next: 3,
            count: 2,
            found: [1],
            missingSigners: [],
            missingPolicies: [],
          }
        },
        expectState: 'incomplete',
        expectDelaySec: 15,
      },
      {
        name: 'stale_reading from a node behind lastSnapshotLedger',
        setup: () => {
          net.reading = cleanReading(1_005)
        },
        expectState: 'stale_reading',
        expectDelaySec: 15,
      },
    ]

    for (const c of cases) {
      const { t, userId } = await seedClosedAccount()
      // First look enters awaiting_tab_cut_read (sets wait='tab_cut' & lastSnapshotLedger=1030).
      net.reading = cleanReading(1_030)
      net.tabRead = null
      net.throwRead = false
      const first = await t.action(
        internal.passkeyBackup.reconcileDriftAction,
        { userId }
      )
      expect(first.state).toBe('awaiting_tab_cut_read')
      expect(await closedMode(t)).toBe('wait')
      expect(await pendingDriftLooks(t)).toHaveLength(1)
      await cancelAllPending(t)

      c.setup()
      if (c.expectState === 'throws') {
        await expect(
          t.action(internal.passkeyBackup.reconcileDriftAction, {
            userId,
            attempt: 1,
          })
        ).rejects.toThrow(/fetch failed/)
      } else {
        const second = await t.action(
          internal.passkeyBackup.reconcileDriftAction,
          { userId, attempt: 1 }
        )
        expect(second.state).toBe(c.expectState)
      }
      expect(await closedMode(t)).toBe('wait')
      const looks = await pendingDriftLooks(t)
      expect(looks).toHaveLength(1)
      expect(looks[0]).toMatchObject({
        attempt: 2,
        delaySec: c.expectDelaySec,
      })
    }
  })

  it('schedules 15 s follow-up on waiting_practice_grants (both first and after Tab read) and stops at attempt 40', async () => {
    // 1. waiting_practice_grants on first reconcileDrift
    {
      const { t, userId } = await seedClosedAccount()
      await insertPendingGrant(t, userId)
      net.reading = cleanReading(1_030)
      const r1 = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
        attempt: 1,
      })
      expect(r1.state).toBe('waiting_practice_grants')
      expect(await closedMode(t)).toBe('wait')
      expect(await pendingDriftLooks(t)).toMatchObject([
        { attempt: 2, delaySec: 15 },
      ])

      // Hard cap at attempt 40 -> zero new looks scheduled.
      await cancelAllPending(t)
      const r40 = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
        attempt: 40,
      })
      expect(r40.state).toBe('waiting_practice_grants')
      expect(await pendingDriftLooks(t)).toEqual([])
    }

    // 2. waiting_practice_grants on second reconcileDrift (grant inserted during Tab read)
    {
      const { t, userId } = await seedClosedAccount()
      net.reading = cleanReading(1_030)
      net.tabRead = { nextKeyId: 7, readAtLedger: 1_031 }
      net.onTabRead = async () => {
        await insertPendingGrant(t, userId)
      }
      const r1 = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
        attempt: 1,
      })
      expect(r1.state).toBe('waiting_practice_grants')
      expect(await closedMode(t)).toBe('wait')
      expect(await pendingDriftLooks(t)).toMatchObject([
        { attempt: 2, delaySec: 15 },
      ])

      // Hard cap at attempt 40 on second path too -> zero new looks scheduled.
      await cancelAllPending(t)
      net.onTabRead = null
      const r40 = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
        attempt: 40,
      })
      expect(r40.state).toBe('waiting_practice_grants')
      expect(await pendingDriftLooks(t)).toEqual([])
    }

    // 3. Hard cap at attempt 40 on tab-read failure & throw -> zero new looks scheduled.
    {
      const { t, userId } = await seedClosedAccount()
      net.reading = cleanReading(1_030)
      net.tabRead = null
      const r40 = await t.action(internal.passkeyBackup.reconcileDriftAction, {
        userId,
        attempt: 40,
      })
      expect(r40.state).toBe('awaiting_tab_cut_read')
      expect(await pendingDriftLooks(t)).toEqual([])

      net.throwRead = true
      await expect(
        t.action(internal.passkeyBackup.reconcileDriftAction, {
          userId,
          attempt: 40,
        })
      ).rejects.toThrow(/fetch failed/)
      expect(await pendingDriftLooks(t)).toEqual([])
    }
  })
})
