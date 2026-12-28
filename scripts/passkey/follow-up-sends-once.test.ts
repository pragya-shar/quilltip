/// <reference types="vite/client" />
/**
 * The follow-up job of a passkey change can look at it while its envelope
 * still waits for a ledger, or while a queued end date is no longer wanted.
 * These cases run the real job and the real store. Only the network answers
 * and the sending itself are stand-ins.
 */
import { convexTest } from 'convex-test'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import {
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'

const net = vi.hoisted(() => ({
  reading: null as unknown,
  sends: 0,
}))
vi.mock('../../convex/lib/passkey/rules', async (original) => ({
  ...(await original<typeof import('../../convex/lib/passkey/rules')>()),
  readRules: async () => net.reading,
}))
vi.mock('../../convex/lib/passkey/backupActions', async (original) => ({
  ...(await original<
    typeof import('../../convex/lib/passkey/backupActions')
  >()),
  isSurvivorUsableForLedger: async () => ({ usable: true }),
  sendInBackupSponsorLine: async () => {
    net.sends += 1
    return {
      ok: false,
      stage: 'pending',
      code: 'BACKUP_TX_PENDING',
      feeStroops: '0',
    }
  },
}))

const modules = import.meta.glob('../../convex/**/*.*s')
const PASSPHRASE = 'Test SDF Network ; September 2015'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')
const ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 1))
const VERIFIER = StrKey.encodeContract(Buffer.alloc(32, 2))
const CREDENTIAL = 'Y3JlZC0xLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const PUBLIC_KEY =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const OTHER_KEY =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const NOW = 1_750_000_000_000
const LEDGER = 1_010

const rule = (
  id: number,
  publicKey: string,
  credential: string,
  validUntil: number | null = null
): ResolvedRule => ({
  id,
  type: 'Default',
  of: [],
  name: `Rule ${id}`,
  validUntil,
  signerIds: [id + 1],
  policyIds: [],
  signers: [
    {
      kind: 'External',
      verifier: VERIFIER,
      keyHex: signerKeyHexFor(publicKey, credential)!,
    },
  ],
  policies: [],
})
const kept = rule(0, PUBLIC_KEY, CREDENTIAL)
const target = (validUntil: number | null = null) =>
  rule(2, OTHER_KEY, 'c3RyYXkta2V5LTEyMzQ1Njc4OTA', validUntil)
const reading = (rules: ResolvedRule[]): RulesReading => ({
  state: 'complete',
  ledger: LEDGER,
  next: 3,
  count: rules.length,
  wasm: WASM_HASH,
  rules,
})

/** One account whose passkey changes rule 2, and one look of the job at it. */
async function look(
  op: Partial<Doc<'passkeyBackupOps'>>,
  now: number,
  rules: ResolvedRule[]
) {
  const t = convexTest(schema, modules)
  net.reading = reading(rules)
  const opId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'reader',
      name: 'Reader',
      stellarAddress: ACCOUNT,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: CREDENTIAL,
      publicKey: 'cose',
      publicKeyRaw: PUBLIC_KEY,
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
      closedByRecoveryId: 'list',
      recoveryListSeq: 1,
      landedRemovalsInRecovery: 0,
      recoveryTargetRuleIds: [2],
      recoveryReason: { kind: 'stray' },
      recoveryApproverCredentialId: CREDENTIAL,
      updatedAt: NOW,
    })
    return await ctx.db.insert('passkeyBackupOps', {
      parentId,
      userId,
      account: ACCOUNT,
      recoveryId: 'list',
      recoveryListSeq: 1,
      kind: 'backup_remove',
      pool: 'recovery',
      day: '2025-06-15',
      open: true,
      approverCredentialId: CREDENTIAL,
      approverRuleId: 0,
      approverSessionId,
      targetRuleId: 2,
      reason: { kind: 'stray' },
      preparedEntryB64: 'prepared',
      signedEntryB64: 'signed',
      preparedNonce: '1',
      signatureExpirationLedger: LEDGER + 40,
      maxTime: Math.floor(NOW / 1000) + 300,
      preparedLedger: LEDGER - 5,
      preparedNextId: 3,
      preparedCount: 2,
      maxFeeStroops: '500000',
      feeState: 'open',
      status: 'submitted',
      createdAt: NOW,
      updatedAt: NOW,
      ...op,
    })
  })
  const { state } = await t.action(internal.passkeyBackup.followUpBackupOp, {
    opId,
    now,
  })
  /** Seconds until the next looks. */
  const planned = await t.run(async (ctx) =>
    (await ctx.db.system.query('_scheduled_functions').collect())
      .filter((job) => job.state.kind === 'pending')
      .map((job) => Math.round((job.scheduledTime - Date.now()) / 1000))
  )
  return { state, sends: net.sends, planned }
}

beforeEach(() => {
  net.sends = 0
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout'] })
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  vi.stubEnv('NETWORK_PASSPHRASE', PASSPHRASE)
  vi.stubEnv('STELLAR_RPC_URL', 'http://127.0.0.1:9/')
  vi.stubEnv('SPONSOR_ACCOUNT_VERIFIER', VERIFIER)
  vi.stubEnv('SPONSOR_ACCOUNT_WASM_HASH', WASM_HASH)
  vi.stubEnv('SPONSOR_ENABLED', 'true')
  vi.stubEnv('SPONSOR_SECRET', Keypair.random().secret())
  // The node knows no transaction: that is its answer until a ledger closes.
  vi.stubGlobal(
    'fetch',
    async (input: Request | string, init?: RequestInit) => {
      const body = JSON.parse(
        input instanceof Request ? await input.text() : String(init?.body)
      )
      expect(body.method).toBe('getTransaction')
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          status: 'NOT_FOUND',
          latestLedger: LEDGER,
          latestLedgerCloseTime: '0',
          oldestLedger: 1,
          oldestLedgerCloseTime: '0',
        },
      })
    }
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('a change that was just sent', () => {
  const sent = {
    txHash: 'aa'.repeat(32),
    txHashes: ['aa'.repeat(32)],
    sendCount: 1,
    updatedAt: NOW,
  }

  it('is not sent again 3 s later, and is looked at when its ledger can have closed', async () => {
    const seen = await look(sent, NOW + 3_000, [kept, target()])
    expect(seen).toEqual({
      state: 'waiting_ledger',
      sends: 0,
      planned: [9],
    })
  })

  it('is sent again when the network still does not know it after 12 s', async () => {
    const seen = await look(sent, NOW + 12_000, [kept, target()])
    expect(seen.sends).toBe(1)
  })
})

describe('an end date that waits in the queue', () => {
  const queued = {
    kind: 'backup_expire' as const,
    status: 'queued' as const,
    targetValidUntil: LEDGER + 41,
  }

  it('is sent for a rule without an end, and for one that ends later', async () => {
    for (const end of [null, LEDGER + 42]) {
      net.sends = 0
      const seen = await look(queued, NOW + 3_000, [kept, target(end)])
      expect([end, seen.sends]).toEqual([end, 1])
    }
  })

  it('is not sent when the rule ends first, on the same ledger, or is gone', async () => {
    for (const rules of [
      [kept, target(LEDGER + 10)],
      [kept, target(LEDGER + 41)],
      [kept],
    ]) {
      const seen = await look(queued, NOW + 3_000, rules)
      expect([seen.state, seen.sends]).toEqual(['waiting_rule_expiry', 0])
      expect(seen.planned).toHaveLength(1)
    }
  })
})
