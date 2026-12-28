/// <reference types="vite/client" />
/**
 * When a landed recovery removal leaves only soon-ending rules, the follow-up
 * job schedules one look right after the last of them expires (rescheduling if
 * ledgers closed more slowly than 5 s) and reopens the account with its Tab cut
 * once the ledger passes that expiry.
 */
import { convexTest } from 'convex-test'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import {
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'

const net = vi.hoisted(() => ({
  reading: null as RulesReading | null,
  tabRead: null as { nextKeyId: number; readAtLedger: number } | null,
  fetchCalls: 0,
}))

vi.mock('../../convex/lib/passkey/rules', async (original) => ({
  ...(await original<typeof import('../../convex/lib/passkey/rules')>()),
  readRules: async () => net.reading!,
}))

vi.mock('../../convex/lib/passkey/backupActions', async (original) => ({
  ...(await original<
    typeof import('../../convex/lib/passkey/backupActions')
  >()),
  readTabNextKeyIdAfterLedger: async () => net.tabRead,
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

async function seedLandedRecovery() {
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
    const approverSessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: NOW + 3_600_000,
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
      updatedAt: NOW,
    })
    const opId = await ctx.db.insert('passkeyBackupOps', {
      parentId,
      userId,
      account: ACCOUNT,
      recoveryId: 'rec-exp',
      recoveryListSeq: 1,
      kind: 'backup_remove',
      pool: 'recovery',
      day: '2025-06-15',
      approverCredentialId: CRED_2,
      approverRuleId: 1,
      approverSessionId,
      targetRuleId: 0,
      reason: { kind: 'stray' },
      preparedEntryB64: 'prepared',
      preparedNonce: '1',
      signatureExpirationLedger: 1_065,
      maxTime: Math.floor(NOW / 1000) + 300,
      preparedLedger: 1_005,
      preparedNextId: 3,
      preparedCount: 3,
      maxFeeStroops: '500000',
      actualFeeStroops: '100000',
      txHash: 'aa'.repeat(32),
      txHashes: ['aa'.repeat(32)],
      feeState: 'paid',
      status: 'landed',
      landedLedger: 1_008,
      createdAt: NOW,
      updatedAt: NOW,
    })
    return { userId, opId }
  })
  return { t, ...seeded }
}

beforeEach(() => {
  net.reading = null
  net.tabRead = null
  net.fetchCalls = 0
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout'] })
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  vi.stubEnv('NETWORK_PASSPHRASE', PASSPHRASE)
  vi.stubEnv('STELLAR_RPC_URL', 'http://127.0.0.1:9/')
  vi.stubEnv('SPONSOR_ACCOUNT_VERIFIER', VERIFIER)
  vi.stubEnv('SPONSOR_ACCOUNT_WASM_HASH', WASM_HASH)
  vi.stubEnv('TAB_CONTRACT_ID', TAB_CONTRACT)
  vi.stubGlobal('fetch', async () => {
    net.fetchCalls += 1
    throw new Error('Unexpected fetch call for already-landed op')
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('followUpBackupOp waiting for a soon-ending remaining rule', () => {
  it('reschedules one ledger past expiry when waking early, then reopens with Tab cut once expired', async () => {
    const { t, opId } = await seedLandedRecovery()

    // Early wake-up (ledgers took slightly longer than 5 s): ledger 1019 <= 1020.
    net.reading = {
      state: 'complete',
      ledger: 1_019,
      next: 3,
      count: 2,
      wasm: WASM_HASH,
      rules: [survivorRule, endingPolicyRule(1_020)],
    }
    const early = await t.action(internal.passkeyBackup.followUpBackupOp, {
      opId,
      now: NOW + 65_000,
    })
    expect(early).toEqual({ state: 'more_rules_remain' })
    expect(net.fetchCalls).toBe(0)
    const planned = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect())
        .filter((j) => j.state.kind === 'pending')
        .map((j) => Math.round((j.scheduledTime - Date.now()) / 1_000))
    )
    // 1020 - 1019 + 1 = 2 ledgers = 10 s.
    expect(planned).toEqual([10])

    // Next wake-up at ledger 1021 (> 1020): rule 2 has ended, Tab cut reopens account.
    net.reading = {
      state: 'complete',
      ledger: 1_021,
      next: 3,
      count: 2,
      wasm: WASM_HASH,
      rules: [survivorRule, endingPolicyRule(1_020)],
    }
    net.tabRead = { nextKeyId: 7, readAtLedger: 1_022 }
    const done = await t.action(internal.passkeyBackup.followUpBackupOp, {
      opId,
      attempt: 1,
      now: NOW + 75_000,
    })
    expect(done).toEqual({ state: 'completed_and_reopened' })
    expect(net.fetchCalls).toBe(0)
    const guard = await t.run((ctx) =>
      ctx.db.query('passkeyAccountGuards').first()
    )
    expect(guard?.intakeState).toBe('open')
    expect(guard?.minKeyId).toBe(7)
  })
})
