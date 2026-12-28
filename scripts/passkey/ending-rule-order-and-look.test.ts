/// <reference types="vite/client" />
/**
 * Rules that end by themselves stay in the removal list, at its back, and a
 * look is planned only when nothing else is left: never beside a rule that
 * stays, never for an end that is far away, and never twice.
 */
import { convexTest } from 'convex-test'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import { planBackupRemoval } from '../../convex/lib/passkey/removalPlan'
import { BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS } from '../../convex/lib/passkey/backupSponsor'
import {
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'

const net = vi.hoisted(() => ({
  reading: null as RulesReading | null,
}))

vi.mock('../../convex/lib/passkey/rules', async (original) => ({
  ...(await original<typeof import('../../convex/lib/passkey/rules')>()),
  readRules: async () => net.reading!,
}))

vi.mock('../../convex/lib/passkey/backupActions', async (original) => ({
  ...(await original<
    typeof import('../../convex/lib/passkey/backupActions')
  >()),
  probeBackupTxHashes: async () => ({
    observedFeeStroops: '100000',
    observedFeeTxHashes: ['aa'.repeat(32)],
    provenAbsentTxHashes: [],
    anyLanded: true,
  }),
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
const PUB_LOST =
  '04c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721211e780a5a8c6b29f33ef637f92b28558cf1248545c3cf892f0f5c528cf1f720'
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

const endingPolicyRule = (validUntil: number, id = 2): ResolvedRule => ({
  id,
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

const stayingRule = (id: number): ResolvedRule => ({
  ...endingPolicyRule(0, id),
  name: 'Staying',
  validUntil: null,
  policyIds: [],
  policies: [],
})

const complete = (ledger: number, rules: ResolvedRule[]): RulesReading => ({
  state: 'complete',
  ledger,
  next: 6,
  count: rules.length,
  wasm: WASM_HASH,
  rules,
})

/** A removal of rule 0 that was sent and is not booked yet. */
async function seedSentRemoval() {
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
      landedRemovalsInRecovery: 0,
      recoveryTargetRuleIds: [0],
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
      txHash: 'aa'.repeat(32),
      txHashes: ['aa'.repeat(32)],
      feeState: 'open',
      status: 'submitted',
      open: true,
      createdAt: NOW,
      updatedAt: NOW,
    })
    return { opId }
  })
  return { t, ...seeded }
}

beforeEach(() => {
  net.reading = null
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout'] })
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  vi.stubEnv('NETWORK_PASSPHRASE', PASSPHRASE)
  vi.stubEnv('STELLAR_RPC_URL', 'http://127.0.0.1:9/')
  vi.stubEnv('SPONSOR_ACCOUNT_VERIFIER', VERIFIER)
  vi.stubEnv('SPONSOR_ACCOUNT_WASM_HASH', WASM_HASH)
  vi.stubEnv('TAB_CONTRACT_ID', TAB_CONTRACT)
  vi.stubGlobal('fetch', async () => {
    throw new Error('This test asks no network')
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

type Seeded = Awaited<ReturnType<typeof seedSentRemoval>>

/** Seconds from now to each planned look. */
const plannedLooks = (t: Seeded['t']) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query('_scheduled_functions').collect())
      .filter(
        (j) => j.state.kind === 'pending' && j.name.includes('followUpBackupOp')
      )
      .map((j) => Math.round((j.scheduledTime - Date.now()) / 1_000))
  )

const book = ({ t, opId }: Seeded, reading: RulesReading) =>
  t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
    opId,
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    reading,
    actualFeeStroops: '100000',
    now: NOW,
  })

describe('the removal list with rules that end by themselves', () => {
  const plan = (
    reason: Parameters<typeof planBackupRemoval>[0]['reason'],
    targetRuleId: number,
    rules: ResolvedRule[]
  ) =>
    planBackupRemoval({
      reason,
      opKind: 'backup_remove',
      reading: complete(1_010, rules),
      expectedWasmHash: WASM_HASH,
      verifierContractId: VERIFIER,
      accountKeys: [
        {
          credentialId: CRED_2,
          publicKeyRaw: PUB_2,
          active: true,
          proven: true,
          preferredRuleId: 1,
        },
        {
          credentialId: 'bG9zdC1rZXktMTIzNDU2Nzg5MA',
          publicKeyRaw: PUB_LOST,
          active: true,
          proven: true,
          preferredRuleId: 0,
        },
      ],
      approverCredentialId: CRED_2,
      targetRuleId,
      expireAtLedger: 1_046,
    }).orderedTargetRuleIds

  const lostRule = (id: number): ResolvedRule => ({
    ...survivorRule,
    id,
    name: 'Lost',
    signers: [
      {
        kind: 'External',
        verifier: VERIFIER,
        keyHex: signerKeyHexFor(PUB_LOST, 'bG9zdC1rZXktMTIzNDU2Nzg5MA')!,
      },
    ],
  })

  it('keeps an unknown rule that ends soon in the list of a lost passkey', () => {
    expect(
      plan(
        { kind: 'lost', lostCredentialId: 'bG9zdC1rZXktMTIzNDU2Nzg5MA' },
        4,
        [survivorRule, endingPolicyRule(1_040), stayingRule(3), lostRule(4)]
      )
    ).toEqual([4, 3, 2])
  })

  it('puts it behind the other unknown rules when no passkey is lost', () => {
    expect(
      plan({ kind: 'stray' }, 5, [
        lostRule(0),
        survivorRule,
        endingPolicyRule(1_040),
        stayingRule(3),
        stayingRule(5),
      ])
    ).toEqual([5, 3, 2])
  })
})

describe('the look after the last end', () => {
  it('is not planned while a rule without an end is left', async () => {
    const seeded = await seedSentRemoval()
    const booked = await book(
      seeded,
      complete(1_010, [survivorRule, endingPolicyRule(1_030), stayingRule(3)])
    )
    expect(booked).toEqual({
      state: 'more_rules_remain',
      remainingActiveCount: 2,
      remainingTargetRuleIds: [],
    })
    expect(await plannedLooks(seeded.t)).toEqual([])
  })

  it('is planned up to the longest wait of a take-over and not for a later end', async () => {
    const longest = BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS + 1
    const near = await seedSentRemoval()
    await book(
      near,
      complete(1_010, [survivorRule, endingPolicyRule(1_010 + longest)])
    )
    expect(await plannedLooks(near.t)).toEqual([(longest + 1) * 5])

    const far = await seedSentRemoval()
    const booked = await book(
      far,
      complete(1_010, [survivorRule, endingPolicyRule(1_011 + longest)])
    )
    expect(booked.state).toBe('more_rules_remain')
    expect(await plannedLooks(far.t)).toEqual([])
  })

  it('is planned once when the follow-up job itself finds the removal', async () => {
    const { t, opId } = await seedSentRemoval()
    net.reading = complete(1_010, [survivorRule, endingPolicyRule(1_020)])
    const look = await t.action(internal.passkeyBackup.followUpBackupOp, {
      opId,
      now: NOW,
    })
    expect(look).toEqual({ state: 'more_rules_remain' })
    // 1020 - 1010 + 1 = 11 ledgers = 55 s.
    expect(await plannedLooks(t)).toEqual([55])
  })
})
