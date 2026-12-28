import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { bindingIsCurrent, bindingStatus } from '../../convex/lib/liveSession'
import {
  assertBackupSponsorCallAllowed,
  assertBackupTipAllowed,
  assertPracticeBackupAllowed,
  isBackupIntakeClosed,
  isKeyCut,
} from '../../convex/lib/passkey/backupCut'
import { passkeyConsent } from '../../convex/lib/passkey/sessionCredential'
import {
  BACKUP_RENT_EXTEND_TO_LEDGERS,
  BACKUP_RENT_MAX_FEE_STROOPS,
  BACKUP_RENT_RENEW_BELOW_LEDGERS,
  payBackupRent,
} from '../../convex/lib/passkey/backupRent'
import {
  followUpDelayMs,
  freshBackupEnvelopeMaxTime,
  isSurvivorUsableForLedger,
  probeBackupTxHashes,
  readSponsorBalanceStroops,
  readTabNextKeyId,
  readTabNextKeyIdAfterLedger,
  runDailyBackupRentRenewal,
  sendInBackupSponsorLine,
  submitSignedBackupCall,
  type BackupActionServer,
  type BackupSponsorPriority,
} from '../../convex/lib/passkey/backupActions'
import {
  BACKUP_ADD_BALANCE_FLOOR_STROOPS,
  BACKUP_ADD_MAX_FEE_STROOPS,
  BACKUP_ADD_POOL_DAILY_STROOPS,
  BACKUP_EXPIRE_AHEAD_LEDGERS,
  BACKUP_EXPIRE_MAX_TIME_S,
  BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  BACKUP_RECOVERY_POOL_DAILY_STROOPS,
  BACKUP_SIG_EXPIRY_LEDGERS,
  BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS,
  buildSignedAuthEntryForTest,
} from '../../convex/lib/passkey/backupSponsor'
import { BACKUP_RECOVERY_LATER_RESERVE_STROOPS } from '../../convex/lib/passkey/removalPlan'
import { practiceOffer } from '../../convex/practiceOffer'
import {
  instanceKey,
  ruleKey,
  signerKey,
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'
import {
  Account,
  Keypair,
  SorobanDataBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'

const modules = import.meta.glob('../../convex/**/*.*s')

const PASSPHRASE = 'Test SDF Network ; September 2015'
const ACCOUNT = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE'
const VERIFIER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const POLICY = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')

const PUB_1 =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const PUB_2 =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const CRED_1 = 'Y3JlZC0xLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const CRED_2 = 'Y3JlZC0yLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const KEY_1 = signerKeyHexFor(PUB_1, CRED_1)!
const KEY_2 = signerKeyHexFor(PUB_2, CRED_2)!

const NOW = 1_750_000_000_000
const EST_ADD = {
  estimatedAddFeeStroops: '462942',
  estimatedRentFeeStroops: '2031364',
  estimatedRemovalFeeStroops: '358476',
}
const EST_PREP_ADD = {
  estimatedFeeStroops: '462942',
  estimatedRentFeeStroops: '2031364',
  estimatedRemovalFeeStroops: '358476',
}
const EST_REM = { estimatedFeeStroops: '358476' }

function healthyRule(
  id: number,
  keyHex: string,
  name = `Key ${id}`
): ResolvedRule {
  return {
    id,
    type: 'Default',
    of: [],
    name,
    validUntil: null,
    signerIds: [id + 1],
    policyIds: [],
    signers: [{ kind: 'External', verifier: VERIFIER, keyHex }],
    policies: [],
  }
}

function completeReading(
  ledger: number,
  next: number,
  rules: ResolvedRule[]
): RulesReading {
  return {
    state: 'complete',
    ledger,
    next,
    count: rules.length,
    wasm: WASM_HASH,
    rules,
  }
}

async function seedAccount(now = NOW) {
  const t = convexTest(schema, modules)
  const seeded = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'reader_d1',
      usernameLower: 'reader_d1',
      name: 'Reader D1',
      stellarAddress: ACCOUNT,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      stellarAddressVerifiedAt: now - 10_000,
      createdAt: now - 10_000,
      updatedAt: now - 10_000,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: CRED_1,
      publicKey: 'cose-k1',
      publicKeyRaw: PUB_1,
      userHandle: 'uh-k1',
      rpId: 'quilltip.org',
      counter: 1,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: ACCOUNT,
        salt: '11'.repeat(32),
        deployer: 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7',
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        birthWasmHash: WASM_HASH,
        birthConstructorArgsHash: '22'.repeat(32),
        creationTransactionHash: '33'.repeat(32),
        creationLedger: 900,
        updatedAt: now - 10_000,
      },
      createdAt: now - 10_000,
      lastUsedAt: now - 5_000,
    })
    const k1Session = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: now + 3_600_000,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId: k1Session,
      userId,
      parentId,
      credentialId: CRED_1,
      generation: 0,
      verifiedAt: now - 5_000,
      expiresAt: now + 3_600_000,
    })
    return { userId, parentId, k1Session }
  })
  return { t, ...seeded }
}

async function addK2ToAccount(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  k1Session: Id<'authSessions'>,
  ledger = 1_000,
  now = NOW
) {
  const enr = await t.mutation(internal.passkeyBackupStore.beginEnrollment, {
    userId,
    sessionId: k1Session,
    challenge: 'ch-enr-1',
    origin: 'https://quilltip.org',
    rpId: 'quilltip.org',
    ...EST_ADD,
    now,
    allowClosedSwitch: true,
  })
  const proof = await t.mutation(
    internal.passkeyBackupStore.submitCandidateAndIssueProof,
    {
      enrollmentId: enr.enrollmentId,
      candidate: {
        credentialId: CRED_2,
        publicKey: 'cose-k2',
        publicKeyRaw: PUB_2,
        userHandle: 'uh-k2',
        label: 'Mac Chrome',
        counter: 0,
        backupEligible: false,
        backedUp: false,
        aaguid: '00000000-0000-0000-0000-000000000000',
      },
      proofChallenge: 'proof-ch-2',
      now: now + 1_000,
      allowClosedSwitch: true,
    }
  )
  await t.mutation(internal.passkeyBackupStore.completeCandidateProof, {
    enrollmentId: enr.enrollmentId,
    proofChallenge: proof.proofChallenge,
    credentialId: CRED_2,
    now: now + 2_000,
    allowClosedSwitch: true,
  })
  const prep = await t.mutation(internal.passkeyBackupStore.prepareBackupAdd, {
    userId,
    sessionId: k1Session,
    enrollmentId: enr.enrollmentId,
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    nonce: '1001',
    reading: completeReading(ledger, 1, [healthyRule(0, KEY_1, 'Phone')]),
    ...EST_PREP_ADD,
    now: now + 3_000,
    allowClosedSwitch: true,
  })
  const signed = buildSignedAuthEntryForTest({
    preparedEntryB64: prep.preparedEntryB64,
    ruleId: 0,
    verifierContractId: VERIFIER,
    signerKeyHex: KEY_1,
  })
  await t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
    opId: prep.opId,
    userId,
    sessionId: k1Session,
    signedEntryB64: signed,
    txHash: 'aa'.repeat(32),
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    reading: completeReading(ledger + 1, 1, [healthyRule(0, KEY_1, 'Phone')]),
    now: now + 4_000,
    sponsorBalanceStroops: '900000000',
    allowClosedSwitch: true,
  })
  const rec = await t.mutation(internal.passkeyBackupStore.reconcileBackupAdd, {
    opId: prep.opId,
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    reading: completeReading(ledger + 2, 2, [
      healthyRule(0, KEY_1, 'Phone'),
      healthyRule(1, KEY_2, 'Mac Chrome'),
    ]),
    actualFeeStroops: '100000',
    now: now + 5_000,
  })
  expect(rec).toEqual({ state: 'landed', ruleId: 1 })
  return { enr, prep }
}

async function createK2Session(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  parentId: Id<'passkeyCredentials'>,
  generation: number,
  verifiedAt = NOW + 6_000
): Promise<Id<'authSessions'>> {
  return t.run(async (ctx) => {
    const s = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: verifiedAt + 3_600_000,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId: s,
      userId,
      parentId,
      credentialId: CRED_2,
      generation,
      verifiedAt,
      expiresAt: verifiedAt + 3_600_000,
    })
    return s
  })
}

describe('backup passkey & recovery safeguards', () => {
  beforeEach(() => {
    vi.stubEnv('SPONSOR_ENABLED', 'true')
    vi.stubEnv('SPONSOR_SEND_STOP', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('keeps PASSKEY_BACKUP closed by default while recovery stays open on 2-key accounts', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'c',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        ...EST_ADD,
        now: NOW,
      })
    ).rejects.toThrow()

    await addK2ToAccount(t, userId, k1Session)
    const k2Session = await createK2Session(t, userId, parentId, 0)
    // Recovery prepares cleanly even with PASSKEY_BACKUP off!
    const remPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-closed-switch',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '2001',
        reading: completeReading(1_010, 2, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        ...EST_REM,
        now: NOW + 7_000,
      }
    )
    expect(remPrep.approverRuleId).toBe(1)
    expect(remPrep.signatureExpirationLedger).toBe(
      1_010 + BACKUP_SIG_EXPIRY_LEDGERS
    )
  })

  it('refuses voluntary removal while backup key is unproven, allows lost-device recovery, and allows voluntary removal after proof', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2Session = await createK2Session(t, userId, parentId, 0)
    const twoRules = completeReading(1_010, 2, [
      healthyRule(0, KEY_1),
      healthyRule(1, KEY_2),
    ])

    // Voluntary removal while K2 is still added_unproven -> refused.
    await expect(
      t.mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-vol-1',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'replace', replaceCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '2002',
        reading: twoRules,
        ...EST_REM,
        now: NOW + 7_000,
      })
    ).rejects.toThrow(/BACKUP_SURVIVOR_UNPROVEN|prove it works/)

    // K1 cannot remove itself (LAST_SIGNER_GUARD).
    await expect(
      t.mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-self',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '2003',
        reading: twoRules,
        ...EST_REM,
        now: NOW + 7_000,
      })
    ).rejects.toThrow(/LAST_SIGNER_GUARD|own rule/)

    // K2 proves itself usable -> voluntary removal now allowed.
    await t.mutation(internal.passkeyBackupStore.markSignerProvenUsable, {
      userId,
      sessionId: k2Session,
      credentialId: CRED_2,
      ruleId: 1,
      now: NOW + 8_000,
    })
    const prep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-vol-ok',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'replace', replaceCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '2004',
        reading: twoRules,
        ...EST_REM,
        now: NOW + 9_000,
      }
    )
    expect(prep.targetRuleId).toBe(0)
  })

  it('prepare does not mutate account state, blocks second tab, and submit rejects stale screen, tampered approver rule, or altered expiry', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2Session = await createK2Session(t, userId, parentId, 0)
    const twoRules = completeReading(1_010, 2, [
      healthyRule(0, KEY_1),
      healthyRule(1, KEY_2),
    ])

    // Prepare changes nothing for K1 (no quarantine, no generation bump, no guard closure).
    const prep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-s7',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '3001',
        reading: twoRules,
        ...EST_REM,
        now: NOW + 7_000,
      }
    )
    const afterPrep = await t.run(async (ctx) => {
      const parent = await ctx.db.get(parentId)
      const k1 = await ctx.db.get(k1Session)
      const closed = await isBackupIntakeClosed(ctx, userId)
      const k1Rule = await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) => q.eq('credentialId', CRED_1))
        .unique()
      return { gen: parent?.convertedGeneration, k1Alive: !!k1, closed, k1Rule }
    })
    expect(afterPrep.gen).toBe(0)
    expect(afterPrep.k1Alive).toBe(true)
    expect(afterPrep.closed).toBe(false)
    expect(afterPrep.k1Rule?.lifecycle).toBe('proven_usable')

    // Prepared changes lock nobody: another passkey can prepare concurrently
    // without cancelling K2's prepared op (first claim wins).
    const otherPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-2nd-tab',
        kind: 'backup_remove',
        targetRuleId: 1,
        reason: { kind: 'lost', lostCredentialId: CRED_2 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '3002',
        reading: twoRules,
        ...EST_REM,
        now: NOW + 7_500,
      }
    )
    expect(otherPrep.opId).not.toBe(prep.opId)

    // Altered signatureExpirationLedger rejected at submit.
    const badExpSigned = buildSignedAuthEntryForTest({
      preparedEntryB64: prep.preparedEntryB64,
      ruleId: 1,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_2,
      signatureExpirationLedger: prep.signatureExpirationLedger + 10,
    })
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2Session,
        signedEntryB64: badExpSigned,
        txHash: 'bb'.repeat(32),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: twoRules,
        now: NOW + 8_000,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
    ).rejects.toThrow(/BACKUP_EXPIRY_MISMATCH|expiration ledger/)

    // Approver's rule tampered with a second signer on chain -> rejected before mutating DB.
    const validSigned = buildSignedAuthEntryForTest({
      preparedEntryB64: prep.preparedEntryB64,
      ruleId: 1,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_2,
    })
    const tamperedApprover = completeReading(1_011, 2, [
      healthyRule(0, KEY_1),
      {
        ...healthyRule(1, KEY_2),
        signerIds: [2, 99],
        signers: [
          { kind: 'External', verifier: VERIFIER, keyHex: KEY_2 },
          { kind: 'External', verifier: VERIFIER, keyHex: KEY_1 },
        ],
      },
    ])
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2Session,
        signedEntryB64: validSigned,
        txHash: 'cc'.repeat(32),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: tamperedApprover,
        now: NOW + 8_500,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
    ).rejects.toThrow(/APPROVER_RULE_UNHEALTHY|modified on chain/)

    // Stale screen: target already removed by another device -> rejected before mutating DB.
    const alreadyGone = completeReading(1_011, 2, [healthyRule(1, KEY_2)])
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2Session,
        signedEntryB64: validSigned,
        txHash: 'dd'.repeat(32),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: alreadyGone,
        now: NOW + 9_000,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
    ).rejects.toThrow(/TARGET_RULE_NOT_FOUND|already gone/)
  })

  it('holds closed past maxTime until signatureExpirationLedger, then reopens cleanly with no cut when 0 removals landed', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2Session = await createK2Session(t, userId, parentId, 0)
    const twoRules = completeReading(1_010, 2, [
      healthyRule(0, KEY_1),
      healthyRule(1, KEY_2),
    ])

    const prep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-s10',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '4001',
        reading: twoRules,
        ...EST_REM,
        now: NOW + 7_000,
      }
    )
    const signed = buildSignedAuthEntryForTest({
      preparedEntryB64: prep.preparedEntryB64,
      ruleId: 1,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_2,
    })
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: prep.opId,
      userId,
      sessionId: k2Session,
      signedEntryB64: signed,
      txHash: 'ee'.repeat(32),
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: twoRules,
      now: NOW + 8_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })

    // I-15: K1 session ended, K2 session preserved at generation 1!
    const sessionsCheck = await t.run(async (ctx) => {
      const k1Alive = (await ctx.db.get(k1Session)) !== null
      const k2Binding = await ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', k2Session))
        .unique()
      const k2Status = k2Binding
        ? await bindingStatus(ctx, k2Binding, NOW + 8_500)
        : null
      const closed = await isBackupIntakeClosed(ctx, userId)
      return { k1Alive, k2Gen: k2Binding?.generation, k2Status, closed }
    })
    expect(sessionsCheck).toEqual({
      k1Alive: false,
      k2Gen: 1,
      k2Status: 'current',
      closed: true,
    })

    // S10: At ledger === signatureExpirationLedger (even after tx maxTime!),
    // MUST stay closed_recovery & waiting_signature_expiry.
    const stillWaiting = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: prep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(prep.signatureExpirationLedger, 2, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        now: NOW + 300_000,
      }
    )
    expect(stillWaiting).toEqual({
      state: 'waiting_signature_expiry',
      untilLedger: prep.signatureExpirationLedger,
    })

    // S11 (I-12): At ledger === signatureExpirationLedger + 1 with 0 landed ->
    // quarantine lifted and intake reopens with NO cut!
    const reopened = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: prep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(prep.signatureExpirationLedger + 1, 2, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        now: NOW + 310_000,
      }
    )
    expect(reopened).toEqual({ state: 'not_landed_reopened' })
    const state = await t.query(internal.passkeyBackupStore.guardState, {
      userId,
    })
    expect(state?.guard?.intakeState).toBe('open')
    expect(state?.guard?.minKeyId).toBeUndefined()
    expect(state?.rules.find((r) => r.credentialId === CRED_1)?.lifecycle).toBe(
      'proven_usable'
    )
  })

  it('handles policy-blocked backup_expire, practice gift drain wait, Tab cut, post-cut practice key, and no false drift', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2Session = await createK2Session(t, userId, parentId, 0)

    const hostileRule: ResolvedRule = {
      id: 2,
      type: 'Default',
      of: [],
      name: 'Hostile',
      validUntil: null,
      signerIds: [9],
      policyIds: [1],
      signers: [{ kind: 'External', verifier: VERIFIER, keyHex: KEY_1 }],
      policies: [POLICY],
    }

    // Insert both an unsigned pending grant (closed immediately on submit claim)
    // and an already-signed in-flight grant (recovery waits until it settles).
    const unsignedGrantId = await t.run(async (ctx) =>
      ctx.db.insert('practiceGrants', {
        userId,
        reader: ACCOUNT,
        kind: 'session',
        day: '2025-06-15',
        status: 'pending',
        amount: '1000000',
        devicePublicKey: 'aa'.repeat(32),
        expectedEvent: 'session_granted',
        createdAt: NOW,
        updatedAt: NOW,
      })
    )
    const pendingGrantId = await t.run(async (ctx) =>
      ctx.db.insert('practiceGrants', {
        userId,
        reader: ACCOUNT,
        kind: 'session',
        day: '2025-06-15',
        status: 'pending',
        txHash: 'cc'.repeat(32),
        amount: '1000000',
        devicePublicKey: 'ab'.repeat(32),
        expectedEvent: 'session_granted',
        createdAt: NOW,
        updatedAt: NOW,
      })
    )

    // Step 1: K2 removes rule 0 (lost K1).
    const r0Prep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-hostile',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '5001',
        reading: completeReading(2_000, 3, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
          hostileRule,
        ]),
        ...EST_REM,
        now: NOW + 10_000,
      }
    )
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: r0Prep.opId,
      userId,
      sessionId: k2Session,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: r0Prep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: '11'.repeat(32),
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: completeReading(2_000, 3, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        hostileRule,
      ]),
      now: NOW + 11_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    // Rule 0 landed, but policy-guarded rule 2 still active -> stays closed_recovery.
    // Verify unsigned pending grant was closed immediately on submit claim.
    const unsignedAfterB3 = await t.run(async (ctx) =>
      ctx.db.get(unsignedGrantId)
    )
    expect(unsignedAfterB3?.status).toBe('failed')
    expect(unsignedAfterB3?.error).toBe('PRACTICE_RECOVERY_IN_PROGRESS')
    const afterR0 = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: r0Prep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_002, 3, [
          healthyRule(1, KEY_2),
          hostileRule,
        ]),
        actualFeeStroops: '100000',
        now: NOW + 12_000,
      }
    )
    expect(afterR0).toMatchObject({
      state: 'more_rules_remain',
      remainingActiveCount: 1,
      remainingTargetRuleIds: [2],
    })

    // Step 2: K2 expires hostile rule 2 using backup_expire (+36 ledgers, maxTime +150 s).
    const expNow = NOW + 13_000
    const expPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-hostile',
        kind: 'backup_expire',
        targetRuleId: 2,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '5002',
        reading: completeReading(2_005, 3, [
          healthyRule(1, KEY_2),
          hostileRule,
        ]),
        ...EST_REM,
        now: expNow,
      }
    )
    expect(expPrep.targetValidUntil).toBe(2_005 + BACKUP_EXPIRE_AHEAD_LEDGERS)
    expect(expPrep.maxTime).toBe(
      Math.floor(expNow / 1000) + BACKUP_EXPIRE_MAX_TIME_S
    )

    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: expPrep.opId,
      userId,
      sessionId: k2Session,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: expPrep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: '22'.repeat(32),
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: completeReading(2_005, 3, [healthyRule(1, KEY_2), hostileRule]),
      now: expNow + 1_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })

    const expiredHostile: ResolvedRule = {
      ...hostileRule,
      validUntil: expPrep.targetValidUntil!,
    }
    // At ledger === targetValidUntil: rule 2 is STILL valid (strict <), so MUST wait!
    const atBoundary = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: expPrep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(expPrep.targetValidUntil!, 3, [
          healthyRule(1, KEY_2),
          expiredHostile,
        ]),
        actualFeeStroops: '100000',
        now: expNow + 180_000,
      }
    )
    expect(atBoundary).toEqual({
      state: 'waiting_rule_expiry',
      untilLedger: expPrep.targetValidUntil!,
    })

    // At ledger === targetValidUntil + 1: rule 2 is dead (Count=2), but
    // reserved-not-signed practice grant still blocks cut.
    const postExpiryLedger = expPrep.targetValidUntil! + 1
    const waitingGrant = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: expPrep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(postExpiryLedger, 3, [
          healthyRule(1, KEY_2),
          expiredHostile,
        ]),
        now: expNow + 185_000,
      }
    )
    expect(waitingGrant).toEqual({ state: 'waiting_practice_grants' })

    // Settle the pending grant, then require Tab.next_key_id at a STRICTLY LATER ledger!
    await t.run(async (ctx) => {
      await ctx.db.patch(pendingGrantId, { status: 'failed' })
    })
    const sameLedgerCut = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: expPrep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(postExpiryLedger, 3, [
          healthyRule(1, KEY_2),
          expiredHostile,
        ]),
        tabNextKeyId: { nextKeyId: 4, readAtLedger: postExpiryLedger },
        now: expNow + 186_000,
      }
    )
    expect(sameLedgerCut).toEqual({
      state: 'awaiting_tab_cut_read',
      afterLedger: postExpiryLedger,
    })

    // Strictly later ledger -> cut written, endedRuleIds=[2], intakeState='open'!
    const cutAtNow = expNow + 190_000
    const done = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: expPrep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(postExpiryLedger, 3, [
          healthyRule(1, KEY_2),
          expiredHostile,
        ]),
        tabNextKeyId: { nextKeyId: 4, readAtLedger: postExpiryLedger + 1 },
        now: cutAtNow,
      }
    )
    expect(done).toEqual({
      state: 'completed_and_reopened',
      minKeyId: 4,
      endedRuleIds: [2],
    })

    // Later complete read with Count=2 (ended rule 2 still on chain) is clean
    // and not flagged as drift.
    const driftCheck = await t.mutation(
      internal.passkeyBackupStore.reconcileDrift,
      {
        userId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(postExpiryLedger + 50, 3, [
          healthyRule(1, KEY_2),
          expiredHostile,
        ]),
        now: cutAtNow + 5_000,
      }
    )
    expect(driftCheck).toEqual({ state: 'clean', endedRuleIds: [2] })

    // Cut blocks Tab keyId < 4, allows >= 4; blocks pre-cut session from
    // getting a new practice key, allows post-cut K2 session.
    await t.run(async (ctx) => {
      await expect(assertBackupTipAllowed(ctx, userId, 3)).rejects.toThrow(
        /TAB_KEY_REVOKED|turned off/
      )
      await expect(
        assertBackupTipAllowed(ctx, userId, 4)
      ).resolves.toBeUndefined()
      // Renewing cut key 3 refused
      await expect(
        assertPracticeBackupAllowed(ctx, userId, k2Session, 'key', 3)
      ).rejects.toThrow(/PRACTICE_NOT_RENEWABLE|turned off/)
      // Pre-cut K2 session (verifiedAt < cutAt) cannot grab post-cut practice key
      await expect(
        assertPracticeBackupAllowed(ctx, userId, k2Session, 'key')
      ).rejects.toThrow(/SIGN_IN_AGAIN|surviving passkey/)
    })
    const postCutK2Session = await createK2Session(
      t,
      userId,
      parentId,
      2,
      cutAtNow + 1_000
    )
    await t.run(async (ctx) => {
      await expect(
        assertPracticeBackupAllowed(ctx, userId, postCutK2Session, 'key')
      ).resolves.toBeUndefined()
    })
  })

  it('detects outside removal on fresh read, quarantines missing key, preserves live survivor session, and closes drift', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2Session = await createK2Session(t, userId, parentId, 0)

    const drift = await t.mutation(internal.passkeyBackupStore.reconcileDrift, {
      userId,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      // Rule 0 (K1) was removed directly on chain outside Quilltip.
      reading: completeReading(3_000, 2, [healthyRule(1, KEY_2)]),
      now: NOW + 20_000,
    })
    expect(drift).toEqual({
      state: 'drift_detected',
      missingCredentials: [CRED_1],
      unknownActiveRuleIds: [],
    })

    const after = await t.run(async (ctx) => {
      const k1Alive = (await ctx.db.get(k1Session)) !== null
      const k2Alive = (await ctx.db.get(k2Session)) !== null
      const k2Binding = await ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', k2Session))
        .unique()
      const k2Status = k2Binding
        ? await bindingStatus(ctx, k2Binding, NOW + 21_000)
        : null
      const closed = await isBackupIntakeClosed(ctx, userId)
      return {
        k1Alive,
        k2Alive,
        k2Gen: k2Binding?.generation,
        k2Status,
        closed,
      }
    })
    expect(after).toEqual({
      k1Alive: false,
      k2Alive: true,
      k2Gen: 1,
      k2Status: 'current',
      closed: true,
    })
  })

  it('supports dual active signers, resend on rejection, intake closure across sponsor and practice stores, cut-key masking, and single surviving recovery session', async () => {
    const liveNow = Date.now()
    const { t, userId, parentId, k1Session } = await seedAccount(liveNow)
    await addK2ToAccount(t, userId, k1Session, 1_000, liveNow)

    // Seed authAccounts for passkeyConsent (`PASSKEY_PROVIDER`)
    await t.run(async (ctx) => {
      await ctx.db.insert('authAccounts', {
        userId,
        provider: 'passkey',
        providerAccountId: CRED_1,
      })
    })

    // With both K1 and K2 active, credentialForSignIn finds K2, recordSignIn
    // advances `lastUsedAt` on the original row and binds K2's credentialId,
    // and both K1 and K2 pass bindingIsCurrent, passkeyConsent, and myPasskey.
    const k2Lookup = await t.query(internal.passkeys.credentialForSignIn, {
      credentialId: CRED_2,
    })
    expect(k2Lookup).not.toBeNull()
    expect(k2Lookup?.credentialId).toBe(CRED_2)
    expect(k2Lookup?.signerRowId).toBeDefined()

    const k2SignIn = await t.mutation(internal.passkeys.recordSignIn, {
      rowId: k2Lookup!.rowId,
      signerRowId: k2Lookup!.signerRowId,
      counter: 1,
      backedUp: false,
      nonce: 'nonce-k2-signin-1',
      origin: 'https://quilltip.org',
      rpId: 'quilltip.org',
      expiresAt: Date.now() + 300_000,
    })
    const k2Session = k2SignIn.sessionId

    // Verify original row's lastUsedAt matches K2's new binding verifiedAt,
    // AND passkeyConsent succeeds for K2 while K1 is also active!
    const dualCheck = await t.run(async (ctx) => {
      const parent = (await ctx.db.get(parentId))!
      const k1Bind = (await ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', k1Session))
        .unique())!
      const k2Bind = (await ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', k2Session))
        .unique())!
      const nowMs = Date.now()
      const k1Current = await bindingIsCurrent(ctx, k1Bind, nowMs)
      const k2Current = await bindingIsCurrent(ctx, k2Bind, nowMs)
      const k2Consent = await passkeyConsent(ctx, {
        userId,
        reader: ACCOUNT,
        passphrase: PASSPHRASE,
        sessionId: k2Session,
        now: nowMs,
      })
      return {
        parentLastUsed: parent.lastUsedAt,
        k2VerifiedAt: k2Bind.verifiedAt,
        k1Current,
        k2Current,
        k2Consent,
      }
    })
    expect(dualCheck.parentLastUsed).toBe(dualCheck.k2VerifiedAt)
    expect(dualCheck.k1Current).toBe(true)
    expect(dualCheck.k2Current).toBe(true)
    expect(typeof dualCheck.k2Consent).toBe('object')
    expect((dualCheck.k2Consent as { credentialId: string }).credentialId).toBe(
      CRED_2
    )

    // myPasskey with K2 session active returns K2's signer (not null!)
    const asK2 = t.withIdentity({ subject: `${userId}|${k2Session}` })
    const statusK2 = await asK2.query(api.passkeys.myPasskey, {})
    expect(statusK2?.signer?.credentialId).toBe(CRED_2)

    // Create a second K2 browser session before submit claim; only the submitting session survives.
    const k2SecondSession = await createK2Session(
      t,
      userId,
      parentId,
      0,
      Date.now()
    )

    // Prepare + claim removal of K1 using k2Session
    const prepNow = Date.now()
    const remPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-b-points',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '8001',
        reading: completeReading(4_000, 2, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        ...EST_REM,
        now: prepNow,
      }
    )
    const firstHash = 'd1'.repeat(32)
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: remPrep.opId,
      userId,
      sessionId: k2Session,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: remPrep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: firstHash,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: completeReading(4_000, 2, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ]),
      now: prepNow + 500,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })

    // Both k1Session and k2SecondSession are deleted; only k2Session survives,
    // and credentialForSignIn refuses quarantined K1.
    const afterClaim = await t.run(async (ctx) => ({
      k1Alive: (await ctx.db.get(k1Session)) !== null,
      k2SecondAlive: (await ctx.db.get(k2SecondSession)) !== null,
      k2SubmitterAlive: (await ctx.db.get(k2Session)) !== null,
    }))
    expect(afterClaim).toEqual({
      k1Alive: false,
      k2SecondAlive: false,
      k2SubmitterAlive: true,
    })
    expect(
      await t.query(internal.passkeys.credentialForSignIn, {
        credentialId: CRED_1,
      })
    ).toBeNull()

    // While closed_recovery:
    // - checkTabTip / assertBackupTipAllowed uses existing TAB_RECONCILE_PENDING
    // - sponsorStore blocks register_key & open_session, allows withdraw & revoke_key
    // - practiceStore.claimToSign & markSigned(beforeSign: true) refuse with PRACTICE_NOT_READY
    const closedGrantId = await t.run(async (ctx) =>
      ctx.db.insert('practiceGrants', {
        userId,
        sessionId: k2Session,
        reader: ACCOUNT,
        kind: 'key',
        day: '2025-06-15',
        status: 'pending',
        signClaim: 'claim-1',
        signClaimAt: Date.now(),
        amount: '0',
        devicePublicKey: 'ef'.repeat(32),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    await t.run(async (ctx) => {
      await expect(assertBackupTipAllowed(ctx, userId, 5)).rejects.toThrow(
        /TAB_RECONCILE_PENDING/
      )
      await expect(
        assertBackupSponsorCallAllowed(ctx, userId, 'register_key')
      ).rejects.toThrow(/SPONSOR_UNAVAILABLE/)
      await expect(
        assertBackupSponsorCallAllowed(ctx, userId, 'open_session')
      ).rejects.toThrow(/SPONSOR_UNAVAILABLE/)
      await expect(
        assertBackupSponsorCallAllowed(ctx, userId, 'withdraw')
      ).resolves.toBeUndefined()
      await expect(
        assertBackupSponsorCallAllowed(ctx, userId, 'revoke_key')
      ).resolves.toBeUndefined()
    })
    const claimRes = await t.mutation(internal.practiceStore.claimToSign, {
      grantId: closedGrantId,
      claim: 'claim-1',
      now: Date.now(),
    })
    expect(claimRes).toEqual({
      ok: false,
      why: 'refused',
      code: 'PRACTICE_NOT_READY',
    })
    await expect(
      t.mutation(internal.practiceStore.markSigned, {
        grantId: closedGrantId,
        txHash: 'ee'.repeat(32),
        beforeSign: true,
        claim: 'claim-1',
        maxTime: Math.floor(Date.now() / 1000) + 120,
        now: Date.now(),
      })
    ).rejects.toThrow(/PRACTICE_NOT_READY/)
    // Clean up test grant so reconcile can finish
    await t.run(async (ctx) => {
      await ctx.db.patch(closedGrantId, { status: 'failed' })
    })

    // Explicit-rejection resend (`txBadSeq`): replaceBackupOpTxHash with same signed entry -> lands.
    const secondHash = 'd2'.repeat(32)
    await expect(
      t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
        opId: remPrep.opId,
        expectedPreviousTxHash: firstHash,
        newTxHash: secondHash,
        readingLedger: remPrep.signatureExpirationLedger, // expired!
        now: prepNow + 1_000,
      })
    ).rejects.toThrow(/BACKUP_OP_EXPIRED/)
    const replaced = await t.mutation(
      internal.passkeyBackupStore.replaceBackupOpTxHash,
      {
        opId: remPrep.opId,
        expectedPreviousTxHash: firstHash,
        newTxHash: secondHash,
        readingLedger: 4_001,
        now: prepNow + 1_000,
      }
    )
    expect(replaced.txHash).toBe(secondHash)

    // Reconcile landing + Tab cut minKeyId = 4
    const done = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: remPrep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(4_003, 2, [healthyRule(1, KEY_2)]),
        actualFeeStroops: '100000',
        tabNextKeyId: { nextKeyId: 4, readAtLedger: 4_004 },
        now: prepNow + 2_000,
      }
    )
    expect(done).toEqual({
      state: 'completed_and_reopened',
      minKeyId: 4,
      endedRuleIds: [],
    })
    // Once landed, replaceBackupOpTxHash is refused!
    await expect(
      t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
        opId: remPrep.opId,
        expectedPreviousTxHash: secondHash,
        newTxHash: 'd3'.repeat(32),
        readingLedger: 4_005,
        now: prepNow + 3_000,
      })
    ).rejects.toThrow(/BACKUP_BAD_STATE/)

    // isKeyCut masks keys < 4 in reader views without mutating raw tabSessionKeys rows.
    expect(isKeyCut(3, 4)).toBe(true)
    expect(isKeyCut(4, 4)).toBe(false)
    expect(isKeyCut(3, null)).toBe(false)
  })

  it('keeps survivor active when removing a duplicate rule, accepts hex CreateContract rules, and syncs moved rule ids across store and myPasskey', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2Session = await createK2Session(t, userId, parentId, 0)
    const common = {
      userId,
      sessionId: k2Session,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
    }

    // Prove K2 first so voluntary stray removal of duplicate K2 rule 2 is allowed.
    await t.mutation(internal.passkeyBackupStore.markSignerProvenUsable, {
      userId,
      sessionId: k2Session,
      credentialId: CRED_2,
      ruleId: 1,
      now: NOW + 6_500,
    })
    // Duplicate K2 rule (rule 2) and a CreateContract(hash) rule (rule 3, hex in `of`).
    const byHash: ResolvedRule = {
      ...healthyRule(3, KEY_1, 'make a contract'),
      type: 'CreateContract',
      of: ['07'.repeat(32)],
    }
    const fourRules = [
      healthyRule(0, KEY_1),
      healthyRule(1, KEY_2),
      healthyRule(2, KEY_2, 'again'),
      byHash,
    ]
    const prepDup = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        ...common,
        recoveryId: 'rec-f-dup',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        nonce: '9002',
        reading: completeReading(1_010, 4, fourRules),
        ...EST_REM,
        now: NOW + 7_000,
      }
    )
    expect(prepDup.targetRuleId).toBe(2)
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      ...common,
      opId: prepDup.opId,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: prepDup.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: 'cc'.repeat(32),
      reading: completeReading(1_011, 4, fourRules),
      now: NOW + 8_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
      opId: prepDup.opId,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: completeReading(1_012, 4, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ]),
      tabNextKeyId: { nextKeyId: 1, readAtLedger: 1_013 },
      now: NOW + 9_000,
    })
    // K2 stays active (never quarantined or retired) and can immediately remove rule 0.
    const nextPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        ...common,
        recoveryId: 'rec-f-dup-2',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        nonce: '9003',
        reading: completeReading(1_014, 4, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        ...EST_REM,
        now: NOW + 10_000,
      }
    )
    expect(nextPrep.targetRuleId).toBe(0)

    // Outside Quilltip, K2 moved from rule 1 to rule 3 -> reconcileDrift updates stored ruleId to 3
    // and clears paid rent status because new persistent entries only have short default rent.
    const moved = await seedAccount(Date.now())
    await addK2ToAccount(
      moved.t,
      moved.userId,
      moved.k1Session,
      1_000,
      Date.now()
    )
    await moved.t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId: moved.userId,
      now: Date.now() + 6_000,
      sponsorBalanceStroops: '900000000',
    })
    await moved.t.mutation(internal.passkeyBackupStore.recordBackupRentResult, {
      userId: moved.userId,
      ok: true,
      minLiveUntilLedger: 1_005 + BACKUP_RENT_EXTEND_TO_LEDGERS,
      verifiedAtLedger: 1_006,
      coveredEntries: 5,
      actualFeeStroops: '1440000',
      now: Date.now() + 7_000,
    })
    expect(
      (
        await moved.t.query(internal.passkeyBackupStore.backupRentState, {
          userId: moved.userId,
          currentLedger: 1_010,
        })
      )?.rentProtected
    ).toBe(true)
    const liveK2Session = await createK2Session(
      moved.t,
      moved.userId,
      moved.parentId,
      0,
      Date.now() + 6_000
    )
    const driftRes = await moved.t.mutation(
      internal.passkeyBackupStore.reconcileDrift,
      {
        userId: moved.userId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_020, 4, [
          healthyRule(0, KEY_1),
          healthyRule(3, KEY_2),
        ]),
        now: Date.now() + 20_000,
      }
    )
    expect(driftRes).toEqual({ state: 'clean', endedRuleIds: [] })
    const storedK2 = await moved.t.run((ctx) =>
      ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) => q.eq('credentialId', CRED_2))
        .unique()
    )
    expect(storedK2?.ruleId).toBe(3)
    expect(
      (
        await moved.t.query(internal.passkeyBackupStore.backupRentState, {
          userId: moved.userId,
          currentLedger: 1_021,
        })
      )?.rentProtected
    ).toBe(false)
    const asMovedK2 = moved.t.withIdentity({
      subject: `${moved.userId}|${liveK2Session}`,
    })
    const mine = await asMovedK2.query(api.passkeys.myPasskey, {})
    expect(mine?.signer).toEqual({
      credentialId: CRED_2,
      publicKey: PUB_2,
      ruleId: 3,
    })
  })

  it('refunds practice day budget via failGrant, treats old or finished ops as no-ops, allows post-cut added passkeys, requires Tab cut to reopen drift, counts failed-on-ledger fees, and ends saved tips cleanly', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2 = await createK2Session(t, userId, parentId, 0)
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const both = (l: number) =>
      completeReading(l, 2, [healthyRule(0, KEY_1), healthyRule(1, KEY_2)])
    const only2 = (l: number) => completeReading(l, 2, [healthyRule(1, KEY_2)])

    // Unsigned pending practice grant + waiting saved tip closed on submit claim.
    const { grantId, savedTipId } = await t.run(async (ctx) => {
      await ctx.db.insert('practiceDays', {
        day: '2025-06-15',
        givenStroops: '1000000',
        feeStroops: '5000',
      })
      const articleId = await ctx.db.insert('articles', {
        authorId: userId,
        authorUsername: 'reader_d1',
        title: 'A',
        slug: 'a-saved',
        content: {},
        excerpt: 'A',
        published: true,
        publishedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const stId = await ctx.db.insert('savedTips', {
        userId,
        requestId: '11111111-1111-4111-8111-111111111111',
        status: 'saved',
        devicePublicKey: 'aa'.repeat(32),
        reader: ACCOUNT,
        network: 'TESTNET',
        chainEpoch: 'e1',
        tabContractId: POLICY,
        articleId,
        articleTitle: 'A',
        writerName: 'Reader D1',
        writerAddress: ACCOUNT,
        amountCents: 100,
        amount: '1000000',
        priceUsd: 0.1,
        priceSource: 'test',
        priceFetchedAt: NOW,
        clientRef: '11'.repeat(32),
        contentHash: '22'.repeat(32),
        articleKey: '33'.repeat(32),
        highlightId: null,
        articleUpdatedAt: NOW,
        textHash: '44'.repeat(32),
        sessionId: k1Session,
        credentialId: CRED_1,
        runningUntil: NOW + 60_000,
        expiresAt: NOW + 3_600_000,
        nextTryAt: NOW + 60_000,
        tries: 0,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const gId = await ctx.db.insert('practiceGrants', {
        userId,
        reader: ACCOUNT,
        kind: 'session',
        day: '2025-06-15',
        status: 'pending',
        amount: '1000000',
        feeStroops: '5000',
        savedTipId: stId,
        devicePublicKey: 'aa'.repeat(32),
        expectedEvent: 'session_granted',
        createdAt: NOW,
        updatedAt: NOW,
      })
      return { grantId: gId, savedTipId: stId }
    })

    const submitRem = async (ledger: number, at: number, n: string) => {
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: `rec-${n}`,
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: n,
          reading: both(ledger),
          ...EST_REM,
          now: at,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: n.padEnd(64, '0'),
        ...fixed,
        reading: both(ledger + 1),
        now: at + 1_000,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
      return prep
    }

    const op1 = await submitRem(1_010, NOW + 7_000, '7001')
    const afterB1 = await t.run(async (ctx) => ({
      grant: await ctx.db.get(grantId),
      day: await ctx.db.query('practiceDays').first(),
      tip: await ctx.db.get(savedTipId),
    }))
    expect(afterB1.grant?.status).toBe('failed')
    expect(afterB1.day).toMatchObject({ givenStroops: '0', feeStroops: '0' })
    expect(afterB1.tip).toMatchObject({
      status: 'ended',
      reason: 'stopped',
      updatedAt: NOW + 8_000,
    })
    expect(afterB1.tip?.runningUntil).toBeUndefined()

    // op1 fails on ledger (actualFeeStroops: '100000') -> fee counted in recovery pool.
    const notLanded = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: op1.opId,
        ...fixed,
        reading: both(1_200),
        actualFeeStroops: '100000',
        now: NOW + 900_000,
      }
    )
    expect(notLanded).toEqual({ state: 'not_landed_reopened' })
    const poolAfterFailed = await t.run(async (ctx) =>
      ctx.db
        .query('passkeyBackupPoolDays')
        .withIndex('by_day_pool', (q) =>
          q.eq('day', '2025-06-15').eq('pool', 'recovery')
        )
        .unique()
    )
    expect(poolAfterFailed?.spentStroops).toBe('100000')

    // Start newer op2, then re-read old not_landed op1 -> must be noop and keep intake closed.
    const op2 = await submitRem(1_201, NOW + 901_000, '7002')
    expect(await t.run((ctx) => isBackupIntakeClosed(ctx, userId))).toBe(true)
    expect(
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: op1.opId,
        ...fixed,
        reading: both(1_203),
        now: NOW + 903_000,
      })
    ).toEqual({ state: 'noop' })
    expect(await t.run((ctx) => isBackupIntakeClosed(ctx, userId))).toBe(true)

    // op2 lands with no actualFeeStroops -> books ceiling maxFeeStroops (10_000_000),
    // writes minKeyId=3, and re-reading op2 with nextKeyId=4 is a noop keeping minKeyId=3.
    expect(
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: op2.opId,
        ...fixed,
        reading: only2(1_210),
        tabNextKeyId: { nextKeyId: 3, readAtLedger: 1_211 },
        now: NOW + 920_000,
      })
    ).toMatchObject({ state: 'completed_and_reopened', minKeyId: 3 })
    expect(
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: op2.opId,
        ...fixed,
        reading: only2(1_290),
        tabNextKeyId: { nextKeyId: 4, readAtLedger: 1_291 },
        now: NOW + 990_000,
      })
    ).toEqual({ state: 'noop' })
    const guardAfterOp2 = await t.run((ctx) =>
      ctx.db.query('passkeyAccountGuards').first()
    )
    expect(guardAfterOp2?.minKeyId).toBe(3)
    const poolAfterOp2 = await t.run(async (ctx) =>
      ctx.db
        .query('passkeyBackupPoolDays')
        .withIndex('by_day_pool', (q) =>
          q.eq('day', '2025-06-15').eq('pool', 'recovery')
        )
        .unique()
    )
    expect(poolAfterOp2?.spentStroops).toBe(
      (BigInt(100_000) + BACKUP_RECOVERY_MAX_FEE_STROOPS).toString()
    )

    // A third active passkey added after recovery, signed in at/after cutAt,
    // is allowed for both 'gift' and 'key'.
    const CRED_3 = 'Y3JlZC0zLWRlc2lnbjEtMTIzNDU2Nzg5MA'
    await t.run(async (ctx) => {
      const parent = (await ctx.db.get(parentId))!
      const second = (await ctx.db
        .query('passkeySigners')
        .withIndex('by_credential', (q) => q.eq('credentialId', CRED_2))
        .unique())!
      const { _id, _creationTime, ...rest } = second
      await ctx.db.insert('passkeySigners', { ...rest, credentialId: CRED_3 })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_3,
        publicKeyRaw: 'third',
        ruleId: 2,
        lifecycle: 'proven_usable',
        label: 'New phone',
        createdAt: NOW + 930_000,
        updatedAt: NOW + 930_000,
      })
      const at = NOW + 960_000
      const s3 = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: at + 3_600_000,
      })
      await ctx.db.insert('passkeySessionBindings', {
        sessionId: s3,
        userId,
        parentId,
        credentialId: CRED_3,
        generation: parent.convertedGeneration!,
        verifiedAt: at,
        expiresAt: at + 3_600_000,
      })
      await expect(
        assertPracticeBackupAllowed(ctx, userId, s3, 'gift')
      ).resolves.toBeUndefined()
      await expect(
        assertPracticeBackupAllowed(ctx, userId, s3, 'key')
      ).resolves.toBeUndefined()
    })

    // Outside removal closes intake as closed_drift; a clean reading without
    // tabNextKeyId stays closed (awaiting_tab_cut_read), and with tabNextKeyId at
    // strictly later ledger takes the cut and reopens.
    const d = await seedAccount()
    await addK2ToAccount(d.t, d.userId, d.k1Session)
    expect(
      await d.t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId: d.userId,
        ...fixed,
        reading: only2(3_000),
        now: NOW + 20_000,
      })
    ).toMatchObject({ state: 'drift_detected', missingCredentials: [CRED_1] })
    // Without tabNextKeyId -> stays closed!
    expect(
      await d.t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId: d.userId,
        ...fixed,
        reading: only2(3_100),
        now: NOW + 50_000,
      })
    ).toEqual({ state: 'awaiting_tab_cut_read', afterLedger: 3_100 })
    expect(await d.t.run((ctx) => isBackupIntakeClosed(ctx, d.userId))).toBe(
      true
    )
    // With tabNextKeyId at strictly later ledger -> cuts & reopens!
    expect(
      await d.t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId: d.userId,
        ...fixed,
        reading: only2(3_100),
        tabNextKeyId: { nextKeyId: 5, readAtLedger: 3_101 },
        now: NOW + 60_000,
      })
    ).toEqual({ state: 'drift_reopened', minKeyId: 5, endedRuleIds: [] })
    expect(await d.t.run((ctx) => isBackupIntakeClosed(ctx, d.userId))).toBe(
      false
    )
    const driftGuard = await d.t.run((ctx) =>
      ctx.db.query('passkeyAccountGuards').first()
    )
    expect(driftGuard?.minKeyId).toBe(5)
    expect(driftGuard?.cutAt).toBe(NOW + 60_000)
  })

  it('enforces separate 0.2 and 1.0 XLM fee ceilings, requires all estimates, books ceilings until actual fee is known, checks recovery pool room before enrollment, and leaves state untouched on refusal', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }

    // Missing estimates on beginEnrollment are refused with zero enrollment rows.
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-missing',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        now: NOW,
        allowClosedSwitch: true,
      } as never)
    ).rejects.toThrow()

    // beginEnrollment refused before creating any enrollment row when removal
    // estimate passes recovery cap (10_000_001 > 10_000_000).
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-6c',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        estimatedAddFeeStroops: '350000',
        estimatedRentFeeStroops: '2031364',
        estimatedRemovalFeeStroops: (
          BACKUP_RECOVERY_MAX_FEE_STROOPS + BigInt(1)
        ).toString(),
        now: NOW,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/BACKUP_RECOVERY_FEE_OVER_CAP/)
    // Add estimate over add cap (2_000_001) also refused with zero rows.
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-add-cap',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        estimatedAddFeeStroops: (
          BACKUP_ADD_MAX_FEE_STROOPS + BigInt(1)
        ).toString(),
        estimatedRentFeeStroops: '2031364',
        estimatedRemovalFeeStroops: '250000',
        now: NOW,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/BACKUP_FEE_OVER_CAP/)
    expect(
      await t.run((ctx) => ctx.db.query('passkeyBackupEnrollments').collect())
    ).toHaveLength(0)

    // Recovery pool boundary (books recovery ceiling = 10M, not estimate):
    // 90_000_001 spent (1 stroop short of 10M ceiling) stops enrollment,
    // while 90_000_000 spent allows enrollment.
    const poolRowId = await t.run(async (ctx) =>
      ctx.db.insert('passkeyBackupPoolDays', {
        day: '2025-06-15',
        pool: 'recovery',
        spentStroops: (
          BACKUP_RECOVERY_POOL_DAILY_STROOPS -
          BACKUP_RECOVERY_MAX_FEE_STROOPS +
          BigInt(1)
        ).toString(),
      })
    )
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-6e-short',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        estimatedAddFeeStroops: '350000',
        estimatedRentFeeStroops: '2031364',
        estimatedRemovalFeeStroops: '250000',
        now: NOW,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/BACKUP_POOL_EXHAUSTED/)
    expect(
      await t.run((ctx) => ctx.db.query('passkeyBackupEnrollments').collect())
    ).toHaveLength(0)

    await t.run(async (ctx) => {
      await ctx.db.patch(poolRowId, {
        spentStroops: (
          BACKUP_RECOVERY_POOL_DAILY_STROOPS - BACKUP_RECOVERY_MAX_FEE_STROOPS
        ).toString(),
      })
    })
    const okEnr = await t.mutation(
      internal.passkeyBackupStore.beginEnrollment,
      {
        userId,
        sessionId: k1Session,
        challenge: 'ch-6e-exact',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        estimatedAddFeeStroops: '350000',
        estimatedRentFeeStroops: '2031364',
        estimatedRemovalFeeStroops: '250000',
        now: NOW,
        allowClosedSwitch: true,
      }
    )
    expect(okEnr.account).toBe(ACCOUNT)

    // Reset pool and add K2 so we can test removal caps and ceiling booking.
    await t.run(async (ctx) => {
      await ctx.db.delete(poolRowId)
    })
    await addK2ToAccount(t, userId, k1Session)
    const k2 = await createK2Session(t, userId, parentId, 0)
    const both = (l: number) =>
      completeReading(l, 2, [healthyRule(0, KEY_1), healthyRule(1, KEY_2)])

    // Removal estimate just over 1 XLM cap (10_000_001) refused before any
    // op/prompt/quarantine; guard, signers, ops, and pool stay untouched.
    await expect(
      t.mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
        userId,
        sessionId: k2,
        recoveryId: 'rec-6b',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '6001',
        reading: both(1_010),
        estimatedFeeStroops: (
          BACKUP_RECOVERY_MAX_FEE_STROOPS + BigInt(1)
        ).toString(),
        now: NOW + 10_000,
      })
    ).rejects.toThrow(/Nothing changed, and both passkeys still work/i)
    const after6b = await t.run(async (ctx) => ({
      guard: await ctx.db.query('passkeyAccountGuards').first(),
      rules: (await ctx.db.query('passkeySignerRules').collect()).map((r) => [
        r.credentialId,
        r.lifecycle,
      ]),
      remOps: (await ctx.db.query('passkeyBackupOps').collect()).filter(
        (o) => o.kind !== 'backup_add'
      ),
      recPool: await ctx.db
        .query('passkeyBackupPoolDays')
        .withIndex('by_day_pool', (q) =>
          q.eq('day', '2025-06-15').eq('pool', 'recovery')
        )
        .unique(),
    }))
    expect(after6b.guard).toBeNull()
    expect(after6b.remOps).toHaveLength(0)
    expect(after6b.recPool).toBeNull()
    expect(after6b.rules.every(([, l]) => l !== 'quarantined')).toBe(true)

    // Operator count recorded cleanly without touching guard/pool/ops.
    const refCount = await t.mutation(
      internal.passkeyBackupStore.recordBackupFeeRefusal,
      {
        kind: 'backup_remove',
        estimatedFeeStroops: '10000001',
        now: NOW + 10_000,
      }
    )
    expect(refCount).toEqual({
      day: '2025-06-15',
      kind: 'backup_remove',
      count: 1,
    })
    const refusals = await t.query(
      internal.passkeyBackupStore.backupFeeRefusals,
      { day: '2025-06-15' }
    )
    expect(refusals).toHaveLength(1)
    expect(refusals[0]?.maxSeenStroops).toBe('10000001')

    // A prepared removal that is never sent can be prepared again immediately
    // by the same session (superseding the unsent op), or cancelled explicitly
    // via cancelPreparedBackupOp, and books the 10M ceiling (not the estimate).
    const firstPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-6b-retry',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '6010',
        reading: both(1_011),
        estimatedFeeStroops: '358473',
        now: NOW + 10_500,
      }
    )
    expect(
      (await t.run((ctx) => ctx.db.get(firstPrep.opId)))?.maxFeeStroops
    ).toBe(BACKUP_RECOVERY_MAX_FEE_STROOPS.toString())
    const secondPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-6b-retry',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '6011',
        reading: both(1_012),
        ...EST_REM,
        now: NOW + 11_000,
      }
    )
    expect(secondPrep.opId).not.toBe(firstPrep.opId)
    expect((await t.run((ctx) => ctx.db.get(firstPrep.opId)))?.status).toBe(
      'cancelled'
    )
    expect(
      await t.mutation(internal.passkeyBackupStore.cancelPreparedBackupOp, {
        opId: secondPrep.opId,
        userId,
        sessionId: k2,
        now: NOW + 11_500,
      })
    ).toEqual({ cancelled: true })

    // Removal just under 1 XLM cap (9_800_000) succeeds; pool is charged with
    // what the network actually took (9_123_456), not the cap.
    const prep6a = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-6a',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '6002',
        reading: both(1_015),
        estimatedFeeStroops: '9800000',
        now: NOW + 12_000,
      }
    )
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: prep6a.opId,
      userId,
      sessionId: k2,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: prep6a.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: '6a'.repeat(32),
      ...fixed,
      reading: both(1_016),
      now: NOW + 13_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    expect(
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: prep6a.opId,
        ...fixed,
        reading: completeReading(1_020, 2, [healthyRule(1, KEY_2)]),
        actualFeeStroops: '9123456',
        tabNextKeyId: { nextKeyId: 2, readAtLedger: 1_021 },
        now: NOW + 14_000,
      })
    ).toMatchObject({ state: 'completed_and_reopened', minKeyId: 2 })
    const pool6a = await t.run(async (ctx) =>
      ctx.db
        .query('passkeyBackupPoolDays')
        .withIndex('by_day_pool', (q) =>
          q.eq('day', '2025-06-15').eq('pool', 'recovery')
        )
        .unique()
    )
    expect(pool6a?.spentStroops).toBe('9123456')
  })

  it('lets a backup passkey be added at the highest rent price below the state target', async () => {
    // Estimates measured on a local network at 10,000 stroops a KB, for an
    // account unused for over a week: 191-byte key, 20-byte label, five entries.
    const { t, userId, k1Session } = await seedAccount()
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-high-price',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        estimatedAddFeeStroops: '4658084',
        estimatedRentFeeStroops: '22132181',
        estimatedRemovalFeeStroops: '3905679',
        sponsorBalanceStroops: (
          BACKUP_ADD_BALANCE_FLOOR_STROOPS +
          BACKUP_ADD_MAX_FEE_STROOPS +
          BACKUP_RENT_MAX_FEE_STROOPS
        ).toString(),
        now: NOW,
        allowClosedSwitch: true,
      })
    ).resolves.toBeDefined()
  })

  it('accepts at and refuses 1 stroop past each backup add, rent, daily pool, and sponsor balance limit', async () => {
    expect(BACKUP_ADD_MAX_FEE_STROOPS).toBe(BigInt(5_000_000))
    expect(BACKUP_RENT_MAX_FEE_STROOPS).toBe(BigInt(25_000_000))
    expect(BACKUP_ADD_POOL_DAILY_STROOPS).toBe(BigInt(100_000_000))

    const minAddSponsorBalance =
      BACKUP_ADD_BALANCE_FLOOR_STROOPS +
      BACKUP_ADD_MAX_FEE_STROOPS +
      BACKUP_RENT_MAX_FEE_STROOPS
    expect(minAddSponsorBalance).toBe(BigInt(230_000_000))

    const baseArgs = (
      userId: Id<'users'>,
      sessionId: Id<'authSessions'>,
      challenge: string
    ) => ({
      userId,
      sessionId,
      challenge,
      origin: 'https://quilltip.org',
      rpId: 'quilltip.org',
      estimatedAddFeeStroops: BACKUP_ADD_MAX_FEE_STROOPS.toString(),
      estimatedRentFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS.toString(),
      estimatedRemovalFeeStroops: '3905679',
      sponsorBalanceStroops: minAddSponsorBalance.toString(),
      now: NOW,
      allowClosedSwitch: true,
    })

    // 1. Add cap: 5_000_000 (0.5 test XLM) passes; 5_000_001 refuses.
    {
      const { t, userId, k1Session } = await seedAccount()
      await expect(
        t.mutation(internal.passkeyBackupStore.beginEnrollment, {
          ...baseArgs(userId, k1Session, 'ch-add-over'),
          estimatedAddFeeStroops: (
            BACKUP_ADD_MAX_FEE_STROOPS + BigInt(1)
          ).toString(),
        })
      ).rejects.toThrow(/BACKUP_FEE_OVER_CAP/)
      await expect(
        t.mutation(
          internal.passkeyBackupStore.beginEnrollment,
          baseArgs(userId, k1Session, 'ch-add-exact')
        )
      ).resolves.toBeDefined()
    }

    // 2. Rent cap: 25_000_000 (2.5 test XLM) passes; 25_000_001 refuses.
    {
      const { t, userId, k1Session } = await seedAccount()
      await expect(
        t.mutation(internal.passkeyBackupStore.beginEnrollment, {
          ...baseArgs(userId, k1Session, 'ch-rent-over'),
          estimatedRentFeeStroops: (
            BACKUP_RENT_MAX_FEE_STROOPS + BigInt(1)
          ).toString(),
        })
      ).rejects.toThrow(/BACKUP_RENT_FEE_OVER_CAP/)
      await expect(
        t.mutation(
          internal.passkeyBackupStore.beginEnrollment,
          baseArgs(userId, k1Session, 'ch-rent-exact')
        )
      ).resolves.toBeDefined()
    }

    // 3. Daily add pool: 100_000_000 (10 test XLM) with exact 30_000_000 left
    //    (0.5 add + 2.5 rent) passes; 1 stroop short refuses.
    {
      const { t, userId, k1Session } = await seedAccount()
      const maxSpentBeforeAdd =
        BACKUP_ADD_POOL_DAILY_STROOPS -
        (BACKUP_ADD_MAX_FEE_STROOPS + BACKUP_RENT_MAX_FEE_STROOPS)
      expect(maxSpentBeforeAdd).toBe(BigInt(70_000_000))
      const poolRowId = await t.run((ctx) =>
        ctx.db.insert('passkeyBackupPoolDays', {
          day: '2025-06-15',
          pool: 'add',
          spentStroops: (maxSpentBeforeAdd + BigInt(1)).toString(),
        })
      )
      await expect(
        t.mutation(
          internal.passkeyBackupStore.beginEnrollment,
          baseArgs(userId, k1Session, 'ch-pool-over')
        )
      ).rejects.toThrow(/BACKUP_POOL_EXHAUSTED/)
      await t.run((ctx) =>
        ctx.db.patch(poolRowId, {
          spentStroops: maxSpentBeforeAdd.toString(),
        })
      )
      await expect(
        t.mutation(
          internal.passkeyBackupStore.beginEnrollment,
          baseArgs(userId, k1Session, 'ch-pool-exact')
        )
      ).resolves.toBeDefined()
    }

    // 4. Sponsor balance floor for an add: 23 test XLM passes; 1 stroop short refuses.
    {
      const { t, userId, k1Session } = await seedAccount()
      await expect(
        t.mutation(internal.passkeyBackupStore.beginEnrollment, {
          ...baseArgs(userId, k1Session, 'ch-bal-low'),
          sponsorBalanceStroops: (minAddSponsorBalance - BigInt(1)).toString(),
        })
      ).rejects.toThrow(/BACKUP_SPONSOR_BALANCE_LOW/)
      await expect(
        t.mutation(
          internal.passkeyBackupStore.beginEnrollment,
          baseArgs(userId, k1Session, 'ch-bal-exact')
        )
      ).resolves.toBeDefined()
    }
  })

  it('tracks 90-day rent ahead, verifies entry count and unknown currentLedger, enforces single-flight claims and abandoned ceiling booking, avoids retry starvation, and clears hasLivingBackup after removal', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }

    // With zero living-backup accounts, daily batch is empty and startSnapshot
    // schedules nothing for backup rent.
    expect(
      await t.query(internal.passkeyBackupStore.dueBackupRentBatch, {
        currentLedger: 10_000,
      })
    ).toEqual([])
    expect(
      await t.mutation(internal.passkeyBackupStore.sweepDueBackupRent, {
        currentLedger: 10_000,
        now: NOW,
      })
    ).toEqual({ count: 0, accountIds: [] })
    expect(await t.mutation(internal.counts.startSnapshot, {})).toBe('started')
    const scheduledEmpty = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect())
        .map((x) => x.name)
        .filter((n) => n.includes('passkeyBackup'))
    )
    expect(scheduledEmpty).toEqual([])

    // Pre-passkey check: rent over its cap refused before enrollment row exists.
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-rent-cap',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        estimatedAddFeeStroops: '350000',
        estimatedRentFeeStroops: (
          BACKUP_RENT_MAX_FEE_STROOPS + BigInt(1)
        ).toString(),
        estimatedRemovalFeeStroops: '250000',
        now: NOW,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/BACKUP_RENT_FEE_OVER_CAP/)
    // 20M left in the add pool: not enough for the 5M add + 25M rent ceilings.
    await t.run(async (ctx) => {
      await ctx.db.insert('passkeyBackupPoolDays', {
        day: '2025-06-15',
        pool: 'add',
        spentStroops: (
          BACKUP_ADD_POOL_DAILY_STROOPS - BigInt(20_000_000)
        ).toString(),
      })
    })
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-rent-pool',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        estimatedAddFeeStroops: '350000',
        estimatedRentFeeStroops: '5000000',
        estimatedRemovalFeeStroops: '250000',
        now: NOW,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/BACKUP_POOL_EXHAUSTED/)
    expect(
      await t.run((ctx) => ctx.db.query('passkeyBackupEnrollments').collect())
    ).toHaveLength(0)

    // Clear pool and land K2 add -> rent row starts unpaid (`rentProtected: false`).
    await t.run(async (ctx) => {
      const p = await ctx.db.query('passkeyBackupPoolDays').first()
      if (p) await ctx.db.delete(p._id)
    })
    await addK2ToAccount(t, userId, k1Session, 1_000, NOW)
    const unpaidState = await t.query(
      internal.passkeyBackupStore.backupRentState,
      { userId, currentLedger: 1_002 }
    )
    expect(unpaidState).toMatchObject({
      hasRow: true,
      status: 'unpaid',
      rentProtected: false,
      needsRenewal: true,
      hasLivingBackup: true,
    })

    // With a living backup account, startSnapshot schedules the renewal action
    // (clear the earlier snapshot run from the empty-state check above first).
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('countsSnapshotRuns').collect()) {
        await ctx.db.delete(r._id)
      }
    })
    expect(await t.mutation(internal.counts.startSnapshot, {})).toBe('started')
    const scheduledLive = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect())
        .map((x) => x.name)
        .filter((n) => n.includes('passkeyBackup'))
    )
    expect(scheduledLive).toContain('passkeyBackup:renewDueBackupRent')

    // Claim rent payment (books 10M cap in-flight against add pool), refuse a
    // concurrent second claim, then record failure -> status stays unpaid,
    // retry scheduled, operator count +1.
    const claimed = await t.mutation(
      internal.passkeyBackupStore.claimBackupRentPayment,
      { userId, now: NOW + 6_000, sponsorBalanceStroops: '900000000' }
    )
    expect(claimed.maxFeeStroops).toBe(BACKUP_RENT_MAX_FEE_STROOPS.toString())
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
        userId,
        now: NOW + 6_500,
        sponsorBalanceStroops: '900000000',
      })
    ).rejects.toThrow(/BACKUP_RENT_IN_PROGRESS/)
    const failedRes = await t.mutation(
      internal.passkeyBackupStore.recordBackupRentResult,
      {
        userId,
        ok: false,
        error: 'BACKUP_FEE_OVER_CAP',
        estimatedFeeStroops: '10500000',
        now: NOW + 7_000,
      }
    )
    expect(failedRes).toMatchObject({ status: 'unpaid', failureCount: 1 })
    expect(failedRes.nextRetryAt).toBeGreaterThan(NOW + 7_000)
    const refusals = await t.query(
      internal.passkeyBackupStore.backupFeeRefusals,
      { day: '2025-06-15' }
    )
    expect(refusals.find((r) => r.kind === 'backup_rent')?.count).toBe(1)

    // Partial coverage (3 entries while 2 keys live) must NOT mark paid, while
    // still booking the fee actually spent.
    await t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId,
      now: NOW + 8_000,
      sponsorBalanceStroops: '900000000',
    })
    const liveUntil = 1_005 + BACKUP_RENT_EXTEND_TO_LEDGERS
    const partialRes = await t.mutation(
      internal.passkeyBackupStore.recordBackupRentResult,
      {
        userId,
        ok: true,
        minLiveUntilLedger: liveUntil,
        verifiedAtLedger: 1_006,
        coveredEntries: 3,
        actualFeeStroops: '400000',
        txHash: '8b'.repeat(32),
        now: NOW + 8_500,
      }
    )
    expect(partialRes).toMatchObject({
      status: 'unpaid',
      incompleteCoverage: true,
    })
    expect(
      (
        await t.query(internal.passkeyBackupStore.backupRentState, {
          userId,
          currentLedger: 1_010,
        })
      )?.rentProtected
    ).toBe(false)

    // Abandoned claim (server stopped between claim and result): after 10 min,
    // the next claim books the abandoned ceiling into the add pool before
    // claiming again.
    await t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId,
      now: NOW + 9_000,
      sponsorBalanceStroops: '900000000',
    })
    await t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId,
      now: NOW + 3_600_000,
      sponsorBalanceStroops: '900000000',
    })
    const paidRes = await t.mutation(
      internal.passkeyBackupStore.recordBackupRentResult,
      {
        userId,
        ok: true,
        minLiveUntilLedger: liveUntil,
        verifiedAtLedger: 1_006,
        coveredEntries: 5,
        actualFeeStroops: '1440000',
        txHash: '8a'.repeat(32),
        now: NOW + 3_601_000,
      }
    )
    expect(paidRes).toEqual({
      status: 'paid',
      minLiveUntilLedger: liveUntil,
      renewAtLedger: liveUntil - BACKUP_RENT_RENEW_BELOW_LEDGERS,
    })
    const addPool = await t.run(async (ctx) =>
      ctx.db
        .query('passkeyBackupPoolDays')
        .withIndex('by_day_pool', (q) =>
          q.eq('day', '2025-06-15').eq('pool', 'add')
        )
        .unique()
    )
    // 100_000 (add) + 400_000 (partial) + the abandoned ceiling + 1_440_000 (paid)
    expect(addPool?.spentStroops).toBe(
      (BigInt(1_940_000) + BACKUP_RENT_MAX_FEE_STROOPS).toString()
    )

    // Unknown currentLedger must never report rentProtected: true!
    expect(
      (
        await t.query(internal.passkeyBackupStore.backupRentState, {
          userId,
        })
      )?.rentProtected
    ).toBe(false)
    expect(
      (
        await t.query(internal.passkeyBackupStore.backupRentState, {
          userId,
          currentLedger: 1_010,
        })
      )?.rentProtected
    ).toBe(true)
    expect(
      (
        await t.query(internal.passkeyBackupStore.backupRentState, {
          userId,
          currentLedger: liveUntil + 1,
        })
      )?.rentProtected
    ).toBe(false)

    // Above 45 days left AND at exact 45 days left -> NOT due!
    const exact45Ledger = liveUntil - BACKUP_RENT_RENEW_BELOW_LEDGERS
    expect(
      await t.query(internal.passkeyBackupStore.dueBackupRentBatch, {
        currentLedger: exact45Ledger - 1,
        now: NOW + 3_602_000,
      })
    ).toHaveLength(0)
    expect(
      await t.query(internal.passkeyBackupStore.dueBackupRentBatch, {
        currentLedger: exact45Ledger,
        now: NOW + 3_602_000,
      })
    ).toHaveLength(0)
    expect(
      await t.query(internal.passkeyBackupStore.backupRentState, {
        userId,
        currentLedger: exact45Ledger,
      })
    ).toMatchObject({ rentProtected: true, needsRenewal: false })

    // Strictly below 45 days left -> due in daily batch AND not starved by 20
    // failing unpaid accounts whose nextRetryAt is in the future!
    const failingIds = await t.run(async (ctx) => {
      const ids: Id<'passkeyBackupRent'>[] = []
      for (let i = 0; i < 20; i++) {
        ids.push(
          await ctx.db.insert('passkeyBackupRent', {
            parentId,
            userId,
            account: `failing-${i}`,
            status: 'unpaid',
            hasLivingBackup: true,
            renewAtLedger: 0,
            attempts: 9,
            failureCount: 9,
            nextRetryAt: NOW + 9_000_000_000,
            updatedAt: NOW,
          })
        )
      }
      return ids
    })
    const dueWithFailing = await t.mutation(
      internal.passkeyBackupStore.sweepDueBackupRent,
      {
        currentLedger: exact45Ledger + 1,
        now: NOW + 3_605_000,
      }
    )
    expect(dueWithFailing.accountIds).toContain(ACCOUNT)
    await t.run(async (ctx) => {
      for (const id of failingIds) await ctx.db.delete(id)
    })

    // After K2 removes K1, hasLivingBackup flips to false so daily batch skips it.
    const k2 = await createK2Session(t, userId, parentId, 0, NOW + 3_610_000)
    const prep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-8e',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '8801',
        reading: completeReading(2_000, 2, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        ...EST_REM,
        now: NOW + 3_611_000,
      }
    )
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: prep.opId,
      userId,
      sessionId: k2,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: prep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: '8e'.repeat(32),
      ...fixed,
      reading: completeReading(2_001, 2, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ]),
      now: NOW + 3_612_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
      opId: prep.opId,
      ...fixed,
      reading: completeReading(2_002, 2, [healthyRule(1, KEY_2)]),
      actualFeeStroops: '16000',
      tabNextKeyId: { nextKeyId: 1, readAtLedger: 2_003 },
      now: NOW + 3_613_000,
    })
    const remainingDue = await t.query(
      internal.passkeyBackupStore.dueBackupRentBatch,
      {
        currentLedger: liveUntil + 100,
        now: NOW + 3_614_000,
      }
    )
    expect(remainingDue.map((r) => r.account)).not.toContain(ACCOUNT)
    expect(
      await t.query(internal.passkeyBackupStore.backupRentState, {
        userId,
        currentLedger: exact45Ledger + 1,
      })
    ).toMatchObject({ hasLivingBackup: false, needsRenewal: true })
  })

  it('not-landed removal keeps closed_drift intact (both pre-existing and mid-removal drift) until a clean reading takes the Tab cut', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const PUB_X =
      '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
    const KEY_X = signerKeyHexFor(PUB_X, 'dW5rbm93bi1rZXktMTIzNDU2Nzg5MDEyMzQ')!
    const R1 = healthyRule(1, KEY_2)
    const RX = healthyRule(2, KEY_X, 'Unknown')

    // Case 1: K1 removed outside (closed_drift) before K2 attempts to remove unknown rule 2.
    const a = await seedAccount()
    await addK2ToAccount(a.t, a.userId, a.k1Session)
    const aK2 = await createK2Session(a.t, a.userId, a.parentId, 0)
    await a.t.mutation(internal.passkeyBackupStore.markSignerProvenUsable, {
      userId: a.userId,
      sessionId: aK2,
      credentialId: CRED_2,
      ruleId: 1,
      now: NOW + 6_500,
    })
    expect(
      await a.t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId: a.userId,
        ...fixed,
        reading: completeReading(1_010, 3, [R1, RX]),
        now: NOW + 7_000,
      })
    ).toMatchObject({ state: 'drift_detected' })
    const aPrep = await a.t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId: a.userId,
        sessionId: aK2,
        recoveryId: 'rec-drift-1',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        ...fixed,
        nonce: '7101',
        reading: completeReading(1_020, 3, [R1, RX]),
        ...EST_REM,
        now: NOW + 8_000,
      }
    )
    await a.t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: aPrep.opId,
      userId: a.userId,
      sessionId: aK2,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: aPrep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: 'a1'.repeat(32),
      ...fixed,
      reading: completeReading(1_021, 3, [R1, RX]),
      now: NOW + 9_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    expect(
      await a.t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: aPrep.opId,
        ...fixed,
        reading: completeReading(1_200, 3, [R1, RX]),
        now: NOW + 900_000,
      })
    ).toEqual({ state: 'not_landed_drift' })
    expect(await a.t.run((ctx) => isBackupIntakeClosed(ctx, a.userId))).toBe(
      true
    )
    // Later clean reading takes the Tab cut before reopening.
    expect(
      await a.t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId: a.userId,
        ...fixed,
        reading: completeReading(1_300, 3, [R1]),
        tabNextKeyId: { nextKeyId: 4, readAtLedger: 1_301 },
        now: NOW + 1_000_000,
      })
    ).toEqual({ state: 'drift_reopened', minKeyId: 4, endedRuleIds: [] })
    expect(isKeyCut(1, 4)).toBe(true)

    // Case 2: Drift arrives while the removal is in flight and does not land.
    const b = await seedAccount()
    await addK2ToAccount(b.t, b.userId, b.k1Session)
    const bK2 = await createK2Session(b.t, b.userId, b.parentId, 0)
    await b.t.mutation(internal.passkeyBackupStore.markSignerProvenUsable, {
      userId: b.userId,
      sessionId: bK2,
      credentialId: CRED_2,
      ruleId: 1,
      now: NOW + 6_500,
    })
    const bPrep = await b.t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId: b.userId,
        sessionId: bK2,
        recoveryId: 'rec-drift-2',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        ...fixed,
        nonce: '7102',
        reading: completeReading(1_010, 3, [healthyRule(0, KEY_1), R1, RX]),
        ...EST_REM,
        now: NOW + 7_000,
      }
    )
    await b.t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: bPrep.opId,
      userId: b.userId,
      sessionId: bK2,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: bPrep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: 'b1'.repeat(32),
      ...fixed,
      reading: completeReading(1_011, 3, [healthyRule(0, KEY_1), R1, RX]),
      now: NOW + 8_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    expect(
      await b.t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId: b.userId,
        ...fixed,
        reading: completeReading(1_015, 3, [R1, RX]),
        now: NOW + 9_000,
      })
    ).toMatchObject({ state: 'drift_detected' })
    expect(
      await b.t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: bPrep.opId,
        ...fixed,
        reading: completeReading(1_200, 3, [R1, RX]),
        now: NOW + 900_000,
      })
    ).toEqual({ state: 'not_landed_drift' })
    expect(await b.t.run((ctx) => isBackupIntakeClosed(ctx, b.userId))).toBe(
      true
    )
    expect(
      await b.t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId: b.userId,
        ...fixed,
        reading: completeReading(1_300, 3, [R1]),
        tabNextKeyId: { nextKeyId: 5, readAtLedger: 1_301 },
        now: NOW + 1_000_000,
      })
    ).toEqual({ state: 'drift_reopened', minKeyId: 5, endedRuleIds: [] })
  })

  it.each(['prepared and left', 'sent, not landed, same recovery id'])(
    'finishes a stranded closed_recovery via reconcileDrift when the last unknown rule expires on its own (%s)',
    async (how) => {
      const fixed = {
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
      }
      const PUB_X =
        '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
      const KEY_X = signerKeyHexFor(
        PUB_X,
        'dW5rbm93bi1rZXktMTIzNDU2Nzg5MDEyMzQ'
      )!
      const K1 = healthyRule(0, KEY_1)
      const R1 = healthyRule(1, KEY_2)
      const EX: ResolvedRule = {
        ...healthyRule(2, KEY_X, 'Unknown'),
        validUntil: 1_500,
      }

      const { t, userId, parentId, k1Session } = await seedAccount()
      await addK2ToAccount(t, userId, k1Session)
      const k2 = await createK2Session(t, userId, parentId, 0)

      const one = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-strand-1',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '7201',
          reading: completeReading(1_010, 3, [K1, R1, EX]),
          ...EST_REM,
          now: NOW + 7_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: one.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: one.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: 'c1'.repeat(32),
        ...fixed,
        reading: completeReading(1_011, 3, [K1, R1, EX]),
        now: NOW + 8_000,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
      expect(
        await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
          opId: one.opId,
          ...fixed,
          reading: completeReading(1_020, 3, [R1, EX]),
          now: NOW + 20_000,
        })
      ).toMatchObject({ state: 'more_rules_remain' })

      const sent = how.startsWith('sent')
      // Continuation strictly refuses a mismatched recoveryId.
      await expect(
        t.mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
          userId,
          sessionId: k2,
          recoveryId: 'rec-strand-2',
          kind: 'backup_remove',
          targetRuleId: 2,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '7202',
          reading: completeReading(1_030, 3, [R1, EX]),
          ...EST_REM,
          now: NOW + 30_000,
        })
      ).rejects.toThrow(/BACKUP_RECOVERY_SUPERSEDED/)

      const two = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-strand-1',
          kind: 'backup_remove',
          targetRuleId: 2,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '7202',
          reading: completeReading(1_030, 3, [R1, EX]),
          ...EST_REM,
          now: NOW + 30_000,
        }
      )
      if (sent) {
        await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
          opId: two.opId,
          userId,
          sessionId: k2,
          signedEntryB64: buildSignedAuthEntryForTest({
            preparedEntryB64: two.preparedEntryB64,
            ruleId: 1,
            verifierContractId: VERIFIER,
            signerKeyHex: KEY_2,
          }),
          txHash: 'c2'.repeat(32),
          ...fixed,
          reading: completeReading(1_031, 3, [R1, EX]),
          now: NOW + 31_000,
          submittedMaxFeeStroops: '45000',
          sponsorBalanceStroops: '900000000',
        })
        await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
          opId: two.opId,
          ...fixed,
          reading: completeReading(1_200, 3, [R1, EX]),
          now: NOW + 900_000,
        })
      }

      // Past EX's end date (1_500): reconcileDrift finishes recovery with Tab cut.
      const res = await t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId,
        ...fixed,
        reading: completeReading(1_602, 3, [R1, EX]),
        tabNextKeyId: { nextKeyId: 4, readAtLedger: 1_603 },
        now: NOW + 3_000_000,
      })
      expect(res).toEqual({
        state: 'drift_reopened',
        minKeyId: 4,
        endedRuleIds: [2],
      })
      expect(await t.run((ctx) => isBackupIntakeClosed(ctx, userId))).toBe(
        false
      )
      const guard = await t.run((ctx) =>
        ctx.db.query('passkeyAccountGuards').first()
      )
      expect(guard?.minKeyId).toBe(4)
    }
  )

  it('moving-clock daily rent renewal: day 44 and exact day 45 do nothing, day 46 renews once, lost answer reads end dates before paying again, and empty pool retries next UTC day with operator count', async () => {
    const DAY_MS = 24 * 60 * 60_000
    const DAY_LEDGERS = 17_280 // 86_400 s / 5 s
    const DAY0_NOW = Date.UTC(2026, 5, 1, 12, 0, 0)
    const DAY0_LEDGER = 10_000

    const { t, userId } = await seedAccount(DAY0_NOW)
    await addK2ToAccount(
      t,
      userId,
      await t.run(
        async (ctx) => (await ctx.db.query('authSessions').first())!._id
      ),
      DAY0_LEDGER,
      DAY0_NOW
    )

    // Initial payment on day 0: 90 days ahead (1_555_200 ledgers).
    let chainLiveUntil = DAY0_LEDGER + BACKUP_RENT_EXTEND_TO_LEDGERS
    let payCalls = 0
    let lostAnswerNext = false

    const runDay = async (dayOffset: number, extraMs = 0) => {
      const now = DAY0_NOW + dayOffset * DAY_MS + extraMs
      const ledger = DAY0_LEDGER + dayOffset * DAY_LEDGERS
      return runDailyBackupRentRenewal({
        now,
        verifierContractId: VERIFIER,
        getLatestLedger: async () => ledger,
        listDue: (q) =>
          t.query(internal.passkeyBackupStore.dueBackupRentBatch, q),
        getAccountContext: (uid) =>
          t.query(internal.passkeyBackupStore.rentAccountContext, {
            userId: uid,
          }),
        readAccountRules: async () =>
          completeReading(ledger, 2, [
            healthyRule(0, KEY_1, 'Phone'),
            healthyRule(1, KEY_2, 'Mac Chrome'),
          ]),
        readLives: async (keys) => ({
          latestLedger: ledger,
          entries: keys.map((key) => ({
            key,
            liveUntilLedgerSeq: chainLiveUntil,
            archived: chainLiveUntil < ledger,
          })),
          minLiveUntilLedger: chainLiveUntil,
        }),
        claim: (c) =>
          t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
            ...c,
            sponsorBalanceStroops: '900000000',
          }),
        pay: async ({ keys, extendTo }) => {
          payCalls += 1
          if (lostAnswerNext) {
            lostAnswerNext = false
            // Transaction actually lands on chain, but RPC confirmation times out / answer is lost!
            chainLiveUntil = ledger + extendTo
            return {
              ok: false,
              stage: 'pending',
              code: 'RENT_PENDING',
              txHash: 'fe'.repeat(32),
              feeStroops: BACKUP_RENT_MAX_FEE_STROOPS.toString(),
            }
          }
          chainLiveUntil = ledger + extendTo
          return {
            ok: true,
            restored: false,
            txHash: `f${payCalls}`.padEnd(64, '0'),
            ledger,
            feeStroops: '1500000',
            minLiveUntilLedger: chainLiveUntil,
            verifiedAtLedger: ledger + 1,
            entries: keys.map((key) => ({
              key,
              liveUntilLedgerSeq: chainLiveUntil,
              archived: false,
            })),
          }
        },
        recordResult: (r) =>
          t.mutation(internal.passkeyBackupStore.recordBackupRentResult, r),
      })
    }

    // Seed day 0 paid state (90 days ahead).
    await t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId,
      now: DAY0_NOW + 6_000,
      sponsorBalanceStroops: '900000000',
    })
    await t.mutation(internal.passkeyBackupStore.recordBackupRentResult, {
      userId,
      ok: true,
      minLiveUntilLedger: chainLiveUntil,
      verifiedAtLedger: DAY0_LEDGER + 1,
      coveredEntries: 5,
      actualFeeStroops: '1500000',
      txHash: 'd0'.repeat(32),
      now: DAY0_NOW + 7_000,
    })

    // Day 44 (46 days left): nothing.
    expect(await runDay(44)).toMatchObject({ checked: 0, paid: 0 })
    expect(payCalls).toBe(0)

    // Day 45 (exact 45 days left): nothing.
    expect(await runDay(45)).toMatchObject({ checked: 0, paid: 0 })
    expect(payCalls).toBe(0)

    // Day 46 (44 days left): one payment!
    expect(await runDay(46)).toMatchObject({ checked: 1, paid: 1 })
    expect(payCalls).toBe(1)

    // Move another 46 days ahead (day 92, 44 days left since day 46 payment),
    // and simulate a payment whose answer is lost (tx lands on chain!).
    lostAnswerNext = true
    expect(await runDay(92)).toMatchObject({
      checked: 1,
      paid: 0,
      skippedInProgress: 1,
    })
    expect(payCalls).toBe(2)

    // 2 minutes later (within 10-min window): skipped, no second payment!
    expect(await runDay(92, 2 * 60_000)).toMatchObject({ checked: 0, paid: 0 })
    expect(payCalls).toBe(2)

    // 15 minutes later (past 10-min window): reads the 5 end dates first, sees
    // the lost-answer payment landed (>= 45 days left), marks paid with ZERO
    // second payment!
    expect(await runDay(92, 15 * 60_000)).toMatchObject({
      checked: 1,
      paid: 0,
      alreadyPaid: 1,
    })
    expect(payCalls).toBe(2)
    // Lost-answer payment booked its 10M ceiling into day 92's add pool.
    const day92Str = new Date(DAY0_NOW + 92 * DAY_MS).toISOString().slice(0, 10)
    const day92Pool = await t.run(async (ctx) =>
      ctx.db
        .query('passkeyBackupPoolDays')
        .withIndex('by_day_pool', (q) =>
          q.eq('day', day92Str).eq('pool', 'add')
        )
        .unique()
    )
    expect(day92Pool?.spentStroops).toBe(BACKUP_RENT_MAX_FEE_STROOPS.toString())

    // Day 138 (44 days left since day 92): exhaust the add pool for day 138!
    const day138Str = new Date(DAY0_NOW + 138 * DAY_MS)
      .toISOString()
      .slice(0, 10)
    await t.run(async (ctx) => {
      await ctx.db.insert('passkeyBackupPoolDays', {
        day: day138Str,
        pool: 'add',
        spentStroops: BACKUP_ADD_POOL_DAILY_STROOPS.toString(),
      })
    })
    expect(await runDay(138)).toMatchObject({
      checked: 1,
      paid: 0,
      poolExhausted: true,
      failed: 1,
    })
    expect(payCalls).toBe(2)
    const day138Refusals = await t.query(
      internal.passkeyBackupStore.backupFeeRefusals,
      { day: day138Str }
    )
    expect(day138Refusals.find((r) => r.kind === 'backup_rent')?.count).toBe(1)

    // Later the same UTC day: nextRetryAt is tomorrow UTC, so not retried yet.
    expect(await runDay(138, 2 * 60 * 60_000)).toMatchObject({
      checked: 0,
      paid: 0,
    })
    expect(payCalls).toBe(2)

    // Day 139 (next UTC day, fresh pool): retries and pays once!
    expect(await runDay(139)).toMatchObject({ checked: 1, paid: 1 })
    expect(payCalls).toBe(3)
  })

  it('enforces SPONSOR_ENABLED and SPONSOR_SEND_STOP across adds, rent, started recoveries, resends, and read-only reopen', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const { t, userId, parentId, k1Session } = await seedAccount()

    // With SPONSOR_ENABLED off: enrollment and add refuse before creating rows.
    vi.stubEnv('SPONSOR_ENABLED', 'false')
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-off',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        ...EST_ADD,
        now: NOW,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/SPONSOR_DISABLED/)
    expect(
      await t.query(internal.passkeyBackupStore.guardState, { userId })
    ).toMatchObject({
      sponsorEnabled: false,
      sponsorStopped: false,
      stopReason: 'SPONSOR_DISABLED',
    })

    // Turn sponsor on, add K2 -> reconcileBackupAdd schedules payPostAddBackupRent automatically.
    vi.stubEnv('SPONSOR_ENABLED', 'true')
    await addK2ToAccount(t, userId, k1Session)
    const afterAddScheduled = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).map(
        (x) => x.name
      )
    )
    expect(afterAddScheduled).toContain('passkeyBackup:followUpBackupOp')
    expect(afterAddScheduled).toContain('passkeyBackup:payPostAddBackupRent')

    const k2 = await createK2Session(t, userId, parentId, 0)
    const stray = healthyRule(2, KEY_2, 'extra copy')
    const threeRules = [healthyRule(0, KEY_1), healthyRule(1, KEY_2), stray]

    // Prepare first removal (rules [0, 2]), then turn SPONSOR_ENABLED off before claim ->
    // claim refuses and account stays open.
    const p1 = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-sw',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '8101',
        reading: completeReading(1_010, 3, threeRules),
        ...EST_REM,
        now: NOW + 7_000,
      }
    )
    const s1 = buildSignedAuthEntryForTest({
      preparedEntryB64: p1.preparedEntryB64,
      ruleId: 1,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_2,
    })
    vi.stubEnv('SPONSOR_ENABLED', 'false')
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: p1.opId,
        userId,
        sessionId: k2,
        signedEntryB64: s1,
        txHash: '10'.repeat(32),
        ...fixed,
        reading: completeReading(1_011, 3, threeRules),
        now: NOW + 8_000,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
    ).rejects.toThrow(/SPONSOR_DISABLED/)
    expect(await t.run((ctx) => isBackupIntakeClosed(ctx, userId))).toBe(false)

    // Turn sponsor on to claim step 1 -> stores signedEntryB64, reserves rule 2 at 0.05, schedules followUp.
    vi.stubEnv('SPONSOR_ENABLED', 'true')
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: p1.opId,
      userId,
      sessionId: k2,
      signedEntryB64: s1,
      txHash: '10'.repeat(32),
      ...fixed,
      reading: completeReading(1_011, 3, threeRules),
      now: NOW + 8_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    expect((await t.run((ctx) => ctx.db.get(p1.opId)))?.signedEntryB64).toBe(s1)

    // Turn SPONSOR_ENABLED off AFTER claim:
    // - claimed removal resend (`replaceBackupOpTxHash`) still works!
    // - rent claim refuses with SPONSOR_DISABLED!
    vi.stubEnv('SPONSOR_ENABLED', 'false')
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
        userId,
        now: NOW + 8_500,
        sponsorBalanceStroops: '900000000',
      })
    ).rejects.toThrow(/SPONSOR_DISABLED/)
    const r2 = await t.mutation(
      internal.passkeyBackupStore.replaceBackupOpTxHash,
      {
        opId: p1.opId,
        expectedPreviousTxHash: '10'.repeat(32),
        newTxHash: '11'.repeat(32),
        readingLedger: 1_012,
        now: NOW + 9_000,
      }
    )
    expect(r2.sendCount).toBe(2)

    // Global SPONSOR_SEND_STOP=true blocks even claimed removal resends!
    vi.stubEnv('SPONSOR_SEND_STOP', 'true')
    expect(
      await t.query(internal.passkeyBackupStore.guardState, { userId })
    ).toMatchObject({
      sponsorEnabled: false,
      sponsorStopped: true,
      stopReason: 'SPONSOR_SENDING_STOPPED',
    })
    await expect(
      t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
        opId: p1.opId,
        expectedPreviousTxHash: '11'.repeat(32),
        newTxHash: '12'.repeat(32),
        readingLedger: 1_013,
        now: NOW + 9_500,
      })
    ).rejects.toThrow(/SPONSOR_SENDING_STOPPED/)

    // Reading and booking still proceed while SPONSOR_SEND_STOP=true!
    // Step 1 lands, deletes signedEntryB64, promotes K2 to proven_usable, and keeps rule 2 pre-reserved.
    const landed1 = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: p1.opId,
        ...fixed,
        reading: completeReading(1_015, 3, threeRules.slice(1)),
        actualFeeStroops: '250000',
        now: NOW + 10_000,
      }
    )
    expect(landed1).toMatchObject({
      state: 'more_rules_remain',
      remainingTargetRuleIds: [2],
    })
    const op1After = await t.run((ctx) => ctx.db.get(p1.opId))
    expect(op1After?.signedEntryB64).toBeUndefined()
    const k2RuleAfter = await t.run((ctx) =>
      ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) => q.eq('credentialId', CRED_2))
        .unique()
    )
    expect(k2RuleAfter?.lifecycle).toBe('proven_usable')

    // Clear global stop while keeping SPONSOR_ENABLED=false:
    // A new session of the SAME surviving passkey finishes pre-reserved rule 2 even with switch off!
    vi.stubEnv('SPONSOR_SEND_STOP', '')
    const k2FreshSession = await createK2Session(
      t,
      userId,
      parentId,
      1,
      NOW + 11_000
    )
    const p2 = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2FreshSession,
        recoveryId: 'rec-sw',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '8102',
        reading: completeReading(1_020, 3, threeRules.slice(1)),
        ...EST_REM,
        now: NOW + 12_000,
      }
    )
    expect(p2.targetRuleId).toBe(2)
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: p2.opId,
      userId,
      sessionId: k2FreshSession,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: p2.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: '20'.repeat(32),
      submittedMaxFeeStroops: BACKUP_RECOVERY_LATER_RESERVE_STROOPS.toString(),
      ...fixed,
      reading: completeReading(1_021, 3, threeRules.slice(1)),
      now: NOW + 13_000,
      sponsorBalanceStroops: '900000000',
    })
    const done = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: p2.opId,
        ...fixed,
        reading: completeReading(1_025, 3, [healthyRule(1, KEY_2)]),
        actualFeeStroops: '18000',
        tabNextKeyId: { nextKeyId: 2, readAtLedger: 1_026 },
        now: NOW + 14_000,
      }
    )
    expect(done).toMatchObject({ state: 'completed_and_reopened', minKeyId: 2 })
  })

  it('covers all 10 raised-reserve cases across same day, next UTC day, switch off, cap/pool boundaries, double claim, and zero retry jobs on wait', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const DAY1 = '2025-06-15'
    const DAY2 = '2025-06-16'
    const DAY_MS = 24 * 60 * 60_000

    const poolSpent = (
      t: Awaited<ReturnType<typeof seedAccount>>['t'],
      day: string
    ) =>
      t.run(async (ctx) => {
        const row = await ctx.db
          .query('passkeyBackupPoolDays')
          .withIndex('by_day_pool', (q) =>
            q.eq('day', day).eq('pool', 'recovery')
          )
          .unique()
        return BigInt(row?.spentStroops ?? '0')
      })

    const setupStartedTwoLater = async () => {
      const s = await seedAccount(NOW)
      await addK2ToAccount(s.t, s.userId, s.k1Session, 1_000, NOW)
      const k2 = await createK2Session(
        s.t,
        s.userId,
        s.parentId,
        0,
        NOW + 6_000
      )
      const r0 = healthyRule(0, KEY_1)
      const r1 = healthyRule(1, KEY_2)
      const r2 = healthyRule(2, KEY_2, 'extra-2')
      const r3 = healthyRule(3, KEY_2, 'extra-3')
      const all4 = [r0, r1, r2, r3]
      const p0 = await s.t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId: s.userId,
          sessionId: k2,
          recoveryId: 'rec-5b',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '501',
          reading: completeReading(1_010, 4, all4),
          ...EST_REM,
          now: NOW + 7_000,
        }
      )
      await s.t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: p0.opId,
        userId: s.userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: p0.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: '50'.repeat(32),
        ...fixed,
        reading: completeReading(1_011, 4, all4),
        now: NOW + 8_000,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
      await s.t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: p0.opId,
        ...fixed,
        reading: completeReading(1_015, 4, [r1, r2, r3]),
        actualFeeStroops: '1000000',
        now: NOW + 9_000,
      })
      // Prepare step 2 (rule 2, pre-reserved at 0.05 on DAY1; rule 3 also pre-reserved at 0.05 on DAY1).
      const prepareStep2 = async (at: number, nonce: string) => {
        const sess = await createK2Session(
          s.t,
          s.userId,
          s.parentId,
          1,
          at - 500
        )
        const p2 = await s.t.mutation(
          internal.passkeyBackupStore.prepareBackupRemoval,
          {
            userId: s.userId,
            sessionId: sess,
            recoveryId: 'rec-5b',
            kind: 'backup_remove',
            targetRuleId: 2,
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            ...fixed,
            nonce,
            reading: completeReading(1_020, 4, [r1, r2, r3]),
            ...EST_REM,
            now: at,
          }
        )
        const signed = buildSignedAuthEntryForTest({
          preparedEntryB64: p2.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        })
        return { p2, sess, signed, left: [r1, r2, r3], after2: [r1, r3] }
      }
      return { ...s, prepareStep2 }
    }

    // 1. Exact 0.05 (500_000) stays at 0.05 on DAY1 (not raised), even with switch off.
    {
      const w = await setupStartedTwoLater()
      const { p2, sess, signed, left } = await w.prepareStep2(
        NOW + 12_000,
        '511'
      )
      vi.stubEnv('SPONSOR_ENABLED', 'false')
      const res = await w.t.mutation(
        internal.passkeyBackupStore.claimBackupRemovalSubmit,
        {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '51'.repeat(32),
          submittedMaxFeeStroops: '500000',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: NOW + 13_000,
          sponsorBalanceStroops: '900000000',
        }
      )
      expect(res).toMatchObject({
        maxFeeStroops: '500000',
        raisedReserve: false,
      })
      vi.stubEnv('SPONSOR_ENABLED', 'true')
    }

    // 2 & 9. 1 stroop more (500_001) raises on today; booked with actualFeeStroops;
    //    8. second concurrent claim on same opId is refused cleanly.
    {
      const w = await setupStartedTwoLater()
      const { p2, sess, signed, left, after2 } = await w.prepareStep2(
        NOW + 12_000,
        '512'
      )
      const res = await w.t.mutation(
        internal.passkeyBackupStore.claimBackupRemovalSubmit,
        {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '52'.repeat(32),
          submittedMaxFeeStroops: '500001',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: NOW + 13_000,
          sponsorBalanceStroops: '900000000',
        }
      )
      expect(res).toMatchObject({
        maxFeeStroops: '500001',
        raisedReserve: true,
      })
      await expect(
        w.t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '52'.repeat(32),
          submittedMaxFeeStroops: '500001',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: NOW + 13_100,
          sponsorBalanceStroops: '900000000',
        })
      ).rejects.toThrow(/BACKUP_BAD_STATE/)
      await w.t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: p2.opId,
        ...fixed,
        reading: completeReading(1_025, 4, after2),
        actualFeeStroops: '412345',
        now: NOW + 14_000,
      })
      expect(await poolSpent(w.t, DAY1)).toBe(BigInt(1_412_345))
    }

    // 3, 4, 5, 6, 10. 1.00 exact taken; 1.00 + 1 stroop waits; switch off waits;
    // pool 1 stroop short waits; none schedules a job or changes state on wait.
    {
      const w = await setupStartedTwoLater()
      const { p2, sess, signed, left } = await w.prepareStep2(
        NOW + 12_000,
        '513'
      )
      const scheduledBefore = await w.t.run(
        async (ctx) =>
          (await ctx.db.system.query('_scheduled_functions').collect()).length
      )

      // 4. 10_000_001 -> refused BACKUP_FEE_OVER_CAP, zero jobs added.
      await expect(
        w.t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '53'.repeat(32),
          submittedMaxFeeStroops: '10000001',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: NOW + 13_000,
          sponsorBalanceStroops: '900000000',
        })
      ).rejects.toThrow(/BACKUP_FEE_OVER_CAP/)

      // 5. Switch off with 500_001 -> refused SPONSOR_DISABLED.
      vi.stubEnv('SPONSOR_ENABLED', 'false')
      await expect(
        w.t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '53'.repeat(32),
          submittedMaxFeeStroops: '500001',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: NOW + 13_100,
          sponsorBalanceStroops: '900000000',
        })
      ).rejects.toThrow(/SPONSOR_DISABLED/)
      vi.stubEnv('SPONSOR_ENABLED', 'true')

      // 6. Pool 1 stroop short for 10_000_000 (rule 3 still holds 500_000 on DAY1,
      //    so spent = 89_500_001 leaves 100M - 89_500_001 - 500_000 = 9_999_999!).
      await w.t.run(async (ctx) => {
        const row = await ctx.db
          .query('passkeyBackupPoolDays')
          .withIndex('by_day_pool', (q) =>
            q.eq('day', DAY1).eq('pool', 'recovery')
          )
          .unique()
        await ctx.db.patch(row!._id, { spentStroops: '89500001' })
      })
      await expect(
        w.t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '53'.repeat(32),
          submittedMaxFeeStroops: '10000000',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: NOW + 13_200,
          sponsorBalanceStroops: '900000000',
        })
      ).rejects.toThrow(/BACKUP_POOL_EXHAUSTED/)

      // 10. Zero scheduled jobs added and op still prepared after all three waits.
      const afterWaits = await w.t.run(async (ctx) => ({
        jobs: (await ctx.db.system.query('_scheduled_functions').collect())
          .length,
        opStatus: (await ctx.db.get(p2.opId))?.status,
        reserves: (await ctx.db.query('passkeyAccountGuards').first())
          ?.recoveryRuleReserves,
      }))
      expect(afterWaits).toEqual({
        jobs: scheduledBefore,
        opStatus: 'prepared',
        reserves: [
          { ruleId: 2, reserveStroops: '500000' },
          { ruleId: 3, reserveStroops: '500000' },
        ],
      })

      // 3. Free 1 stroop (spent = 89_500_000 -> available = 10_000_000 after releasing rule 2's 500_000):
      //    exact 10_000_000 succeeds!
      await w.t.run(async (ctx) => {
        const row = await ctx.db
          .query('passkeyBackupPoolDays')
          .withIndex('by_day_pool', (q) =>
            q.eq('day', DAY1).eq('pool', 'recovery')
          )
          .unique()
        await ctx.db.patch(row!._id, { spentStroops: '89500000' })
      })
      const exact1 = await w.t.mutation(
        internal.passkeyBackupStore.claimBackupRemovalSubmit,
        {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '53'.repeat(32),
          submittedMaxFeeStroops: '10000000',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: NOW + 13_300,
          sponsorBalanceStroops: '900000000',
        }
      )
      expect(exact1).toMatchObject({
        maxFeeStroops: '10000000',
        raisedReserve: true,
      })
    }

    // 7. First claim yesterday (DAY1), raise rule 2 today (DAY2):
    //    DAY1 drops rule 2's 0.05 while keeping rule 3's 0.05; DAY2 takes the raised fee!
    {
      const w = await setupStartedTwoLater()
      const day2Now = NOW + DAY_MS + 10_000
      const { p2, sess, signed, left, after2 } = await w.prepareStep2(
        day2Now,
        '514'
      )
      const res = await w.t.mutation(
        internal.passkeyBackupStore.claimBackupRemovalSubmit,
        {
          opId: p2.opId,
          userId: w.userId,
          sessionId: sess,
          signedEntryB64: signed,
          txHash: '54'.repeat(32),
          submittedMaxFeeStroops: '786000',
          ...fixed,
          reading: completeReading(1_021, 4, left),
          now: day2Now + 1_000,
          sponsorBalanceStroops: '900000000',
        }
      )
      expect(res).toMatchObject({
        maxFeeStroops: '786000',
        raisedReserve: true,
      })
      const mid = await w.t.run(async (ctx) => ({
        op: await ctx.db.get(p2.opId),
        guard: await ctx.db.query('passkeyAccountGuards').first(),
      }))
      expect(mid.op?.day).toBe(DAY2)
      expect(mid.op?.raisedFromReserveDay).toBe(DAY1)
      expect(mid.guard?.recoveryReservedDay).toBe(DAY1)
      expect(mid.guard?.recoveryRuleReserves).toEqual([
        { ruleId: 3, reserveStroops: '500000' },
      ])
      await w.t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: p2.opId,
        ...fixed,
        reading: completeReading(1_025, 4, after2),
        actualFeeStroops: '681000',
        now: day2Now + 2_000,
      })
      expect(await poolSpent(w.t, DAY1)).toBe(BigInt(1_000_000))
      expect(await poolSpent(w.t, DAY2)).toBe(BigInt(681_000))
    }
  })

  it('tracks multi-hash fee proof, retry/24h/switch-off alerts, sponsor balance floors, distinct public-key counts, stray reopen keeping both keys, and sign-in usability proof', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const { t, userId, parentId, k1Session } = await seedAccount()

    // Balance floor enforcement: 20.187 XLM fails add (needs 20 + 3 = 23 XLM),
    // succeeds when sufficient, and 20.187 XLM succeeds for recovery (floor 5 XLM).
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-bal-low',
        origin: 'https://quilltip.org',
        rpId: 'quilltip.org',
        ...EST_ADD,
        sponsorBalanceStroops: (
          BACKUP_ADD_BALANCE_FLOOR_STROOPS + BigInt(1_870_000)
        ).toString(),
        now: NOW,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/BACKUP_SPONSOR_BALANCE_LOW/)

    await addK2ToAccount(t, userId, k1Session)

    // Verified WebAuthn sign-in via passkeys.recordSignIn promotes added_unproven K2 -> proven_usable.
    const k2Signer = await t.run((ctx) =>
      ctx.db
        .query('passkeySigners')
        .withIndex('by_credential', (q) => q.eq('credentialId', CRED_2))
        .unique()
    )
    await t.mutation(internal.passkeys.recordSignIn, {
      rowId: parentId,
      signerRowId: k2Signer!._id,
      counter: 1,
      backedUp: false,
      nonce: 'signin-proof-k2',
      origin: 'https://quilltip.org',
      rpId: 'quilltip.org',
      expiresAt: Date.now() + 60_000,
    })
    const k2Rule = await t.run((ctx) =>
      ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) => q.eq('credentialId', CRED_2))
        .unique()
    )
    expect(k2Rule?.lifecycle).toBe('proven_usable')

    // Removing a stray rule keeps BOTH known keys active and keeps hasLivingBackup=true.
    const k2 = await createK2Session(t, userId, parentId, 0)
    const strayRule = healthyRule(
      2,
      signerKeyHexFor(PUB_1, 'c3RyYXkta2V5LTEyMzQ1Njc4OTA')!,
      'stray'
    )
    const strayPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-stray',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        ...fixed,
        nonce: '9101',
        reading: completeReading(1_010, 3, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
          strayRule,
        ]),
        ...EST_REM,
        sponsorBalanceStroops: (
          BACKUP_RECOVERY_BALANCE_FLOOR_STROOPS + BigInt(151_870_000)
        ).toString(),
        now: NOW + 7_000,
      }
    )
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: strayPrep.opId,
      userId,
      sessionId: k2,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: strayPrep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: 'aa11'.padEnd(64, '0'),
      ...fixed,
      reading: completeReading(1_011, 3, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        strayRule,
      ]),
      now: NOW + 8_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    // Resend twice (sendCount reaches 3) -> retry_over_3 operator alert increments!
    await t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
      opId: strayPrep.opId,
      expectedPreviousTxHash: 'aa11'.padEnd(64, '0'),
      newTxHash: 'aa22'.padEnd(64, '0'),
      readingLedger: 1_012,
      now: NOW + 8_500,
    })
    const thirdSend = await t.mutation(
      internal.passkeyBackupStore.replaceBackupOpTxHash,
      {
        opId: strayPrep.opId,
        expectedPreviousTxHash: 'aa22'.padEnd(64, '0'),
        newTxHash: 'aa33'.padEnd(64, '0'),
        readingLedger: 1_013,
        now: NOW + 9_000,
      }
    )
    expect(thirdSend.sendCount).toBe(3)
    const alertsAfter3 = await t.query(
      internal.passkeyBackupStore.backupOpAlerts,
      { day: '2025-06-15' }
    )
    expect(alertsAfter3.find((a) => a.kind === 'retry_over_3')?.count).toBe(1)

    // Unindexed sent practice grant at ledger 500 does not block Tab cut at 1_016.
    await t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId,
        reader: ACCOUNT,
        kind: 'session',
        amount: '50000000',
        day: '2025-05-15',
        status: 'sent',
        txHash: '5e'.repeat(32),
        ledger: 500,
        keyId: 0,
        createdAt: NOW - 30 * 86_400_000,
        updatedAt: NOW - 30 * 86_400_000,
      })
    )
    const strayDone = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: strayPrep.opId,
        ...fixed,
        reading: completeReading(1_015, 3, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        actualFeeStroops: '21000',
        tabNextKeyId: { nextKeyId: 1, readAtLedger: 1_016 },
        now: NOW + 10_000,
      }
    )
    expect(strayDone).toMatchObject({ state: 'completed_and_reopened' })
    const rentStillLiving = await t.query(
      internal.passkeyBackupStore.backupRentState,
      { userId, currentLedger: 1_020 }
    )
    expect(rentStillLiving?.hasLivingBackup).toBe(true)

    // Multi-hash not_landed proof: absent ONLY when EVERY hash in txHashes is proven absent.
    const k2Gen1 = await createK2Session(t, userId, parentId, 1, NOW + 11_000)
    const notLandPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2Gen1,
        recoveryId: 'rec-absent',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '9102',
        reading: completeReading(1_020, 3, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        ...EST_REM,
        now: NOW + 12_000,
      }
    )
    const h1 = 'bb11'.padEnd(64, '0')
    const h2 = 'bb22'.padEnd(64, '0')
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: notLandPrep.opId,
      userId,
      sessionId: k2Gen1,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: notLandPrep.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: h1,
      ...fixed,
      reading: completeReading(1_021, 3, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ]),
      now: NOW + 13_000,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
    })
    await t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
      opId: notLandPrep.opId,
      expectedPreviousTxHash: h1,
      newTxHash: h2,
      readingLedger: 1_022,
      now: NOW + 14_000,
    })

    // Daily alerts > 24 h open recovery + switch-off low rent (< 14 days).
    vi.stubEnv('SPONSOR_ENABLED', 'false')
    const dailyAlerts = await t.mutation(
      internal.passkeyBackupStore.recordDailyBackupAlerts,
      { currentLedger: 1_025, now: NOW + 25 * 60 * 60_000 }
    )
    expect(dailyAlerts).toMatchObject({
      staleRecoveries: 1,
      lowRentSwitchOff: 1,
      openSubmittedOpIds: [notLandPrep.opId],
    })
    vi.stubEnv('SPONSOR_ENABLED', 'true')

    // Settle past signatureExpirationLedger proving BOTH hashes absent -> feeState='absent', 0 charged,
    // AND passing a newer global expectedWasmHash still uses the account's own birthWasmHash!
    const reopened = await t.mutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: notLandPrep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: 'ff'.repeat(32),
        reading: completeReading(notLandPrep.signatureExpirationLedger + 1, 3, [
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
        ]),
        provenAbsentTxHashes: [h1, h2],
        now: NOW + 900_000,
      }
    )
    expect(reopened).toEqual({ state: 'not_landed_reopened' })
    expect((await t.run((ctx) => ctx.db.get(notLandPrep.opId)))?.feeState).toBe(
      'absent'
    )

    // Outside removal of K1 leaving K2 in TWO healthy rules counts as 1 public key:
    // reconcileDrift reopens with cutByCredentialId=CRED_2 and hasLivingBackup=false.
    const dupK2 = [healthyRule(1, KEY_2), healthyRule(2, KEY_2, 'dup')]
    await t.mutation(internal.passkeyBackupStore.reconcileDrift, {
      userId,
      ...fixed,
      reading: completeReading(2_000, 4, dupK2),
      now: NOW + 1_000_000,
    })
    const driftDone = await t.mutation(
      internal.passkeyBackupStore.reconcileDrift,
      {
        userId,
        ...fixed,
        reading: completeReading(2_000, 4, dupK2),
        tabNextKeyId: { nextKeyId: 3, readAtLedger: 2_001 },
        now: NOW + 1_010_000,
      }
    )
    expect(driftDone).toMatchObject({ state: 'drift_reopened', minKeyId: 3 })
    const finalState = await t.query(internal.passkeyBackupStore.guardState, {
      userId,
    })
    expect(finalState?.guard?.cutByCredentialId).toBe(CRED_2)
    expect(finalState?.rent?.hasLivingBackup).toBe(false)
  })

  it('fairly schedules due paid rent accounts ahead of 20 daily-failing retries', async () => {
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    await t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId,
      now: NOW + 6_000,
      sponsorBalanceStroops: '900000000',
    })
    const liveUntil = 1_005 + BACKUP_RENT_EXTEND_TO_LEDGERS
    await t.mutation(internal.passkeyBackupStore.recordBackupRentResult, {
      userId,
      ok: true,
      minLiveUntilLedger: liveUntil,
      verifiedAtLedger: 1_006,
      coveredEntries: 5,
      actualFeeStroops: '1440000',
      txHash: '77'.repeat(32),
      now: NOW + 7_000,
    })
    // Insert 20 accounts whose hourly retry is already due 24 h later.
    await t.run(async (ctx) => {
      for (let i = 0; i < 20; i++) {
        await ctx.db.insert('passkeyBackupRent', {
          parentId,
          userId,
          account: `daily-fail-${i}`,
          status: 'unpaid',
          hasLivingBackup: true,
          renewAtLedger: 0,
          attempts: 9,
          failureCount: 9,
          nextRetryAt: NOW + 3_600_000,
          updatedAt: NOW,
        })
      }
    })
    const batch = await t.query(
      internal.passkeyBackupStore.dueBackupRentBatch,
      {
        currentLedger: liveUntil - 700_000,
        now: NOW + 86_400_000,
      }
    )
    expect(batch.map((r) => r.account)).toContain(ACCOUNT)
  })

  it('verifies action-layer helpers for survivor usability, read-only Tab next_key_id, balance reader, tx hash proof, and global send stop', async () => {
    const kInst = instanceKey(ACCOUNT)
    const kRule = ruleKey(ACCOUNT, 1)
    const kSign = signerKey(ACCOUNT, 2)
    const reading = completeReading(1_000, 2, [healthyRule(1, KEY_2)])

    // 1. Survivor usability check: all 3 entries strictly past signatureExpirationLedger -> usable.
    const liveServer = {
      getLedgerEntries: async () => ({
        latestLedger: 1_000,
        entries: [
          { key: kInst, liveUntilLedgerSeq: 1_100 },
          { key: kRule, liveUntilLedgerSeq: 1_100 },
          { key: kSign, liveUntilLedgerSeq: 1_100 },
        ],
      }),
    }
    expect(
      await isSurvivorUsableForLedger(liveServer, {
        account: ACCOUNT,
        reading,
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        approverCredentialId: CRED_2,
        approverPublicKeyRaw: PUB_2,
        approverRuleId: 1,
        requiredLivePastLedger: 1_060,
      })
    ).toEqual({ usable: true, minLiveUntilLedger: 1_100 })

    // Too short TTL (=== requiredLivePastLedger) or RPC error -> unusable, send nothing.
    expect(
      await isSurvivorUsableForLedger(
        {
          getLedgerEntries: async () => ({
            latestLedger: 1_000,
            entries: [
              { key: kInst, liveUntilLedgerSeq: 1_100 },
              { key: kRule, liveUntilLedgerSeq: 1_060 },
              { key: kSign, liveUntilLedgerSeq: 1_100 },
            ],
          }),
        },
        {
          account: ACCOUNT,
          reading,
          expectedWasmHash: WASM_HASH,
          verifierContractId: VERIFIER,
          approverCredentialId: CRED_2,
          approverPublicKeyRaw: PUB_2,
          approverRuleId: 1,
          requiredLivePastLedger: 1_060,
        }
      )
    ).toEqual({ usable: false, reason: 'survivor_ttl_too_short' })

    // 2. Read-only Tab.account(reader).next_key_id: None -> 0; ReaderAccount -> next_key_id.
    expect(
      await readTabNextKeyId(
        {
          simulateTransaction: async () =>
            ({
              latestLedger: 2_005,
              result: { retval: xdr.ScVal.scvVoid() },
            }) as never,
        },
        { tabContractId: POLICY, passphrase: PASSPHRASE, account: ACCOUNT }
      )
    ).toEqual({ nextKeyId: 0, readAtLedger: 2_005 })

    expect(
      await readTabNextKeyId(
        {
          simulateTransaction: async () =>
            ({
              latestLedger: 2_006,
              result: {
                retval: nativeToScVal({
                  balance: BigInt(0),
                  next_key_id: 7,
                  withdraw_unlock: 0,
                }),
              },
            }) as never,
        },
        { tabContractId: POLICY, passphrase: PASSPHRASE, account: ACCOUNT }
      )
    ).toEqual({ nextKeyId: 7, readAtLedger: 2_006 })

    // 3. Sponsor balance reader via getAccountEntry.
    const sponsor = Keypair.random()
    expect(
      await readSponsorBalanceStroops(
        {
          getAccountEntry: async () => ({ balance: '250000000' }),
        } as unknown as BackupActionServer,
        sponsor.publicKey()
      )
    ).toBe('250000000')

    // 4. Multi-hash proof: NOT_FOUND proves absent only when node history covers [preparedLedger, signatureExpirationLedger].
    expect(
      await probeBackupTxHashes(
        {
          getTransaction: async (hash) =>
            (hash === 'h1'
              ? { status: 'NOT_FOUND', oldestLedger: 990, latestLedger: 1_070 }
              : {
                  status: 'NOT_FOUND',
                  oldestLedger: 1_005,
                  latestLedger: 1_070,
                }) as never,
        },
        {
          txHashes: ['h1', 'h2'],
          preparedLedger: 1_000,
          signatureExpirationLedger: 1_060,
        }
      )
    ).toEqual({
      observedFeeStroops: null,
      observedFeeTxHashes: [],
      provenAbsentTxHashes: ['h1'],
      anyLanded: false,
    })

    // 5. submitSignedBackupCall stops on SPONSOR_SEND_STOP=true before sendTransaction is called.
    const sendSpy = vi.fn()
    const fakeServer: BackupActionServer = {
      getLatestLedger: async () => ({ sequence: 1_010 }),
      getAccount: async () =>
        ({
          accountId: () => sponsor.publicKey(),
          sequenceNumber: () => '10',
          incrementSequenceNumber: () => undefined,
        }) as never,
      getLedgerEntries: async () => ({ latestLedger: 1_010, entries: [] }),
      simulateTransaction: async () =>
        ({
          transactionData: {
            build: () =>
              new xdr.SorobanTransactionData({
                ext: xdr.ExtensionPoint.fromXDR(Buffer.alloc(4, 0)),
                resources: new xdr.SorobanResources({
                  footprint: new xdr.LedgerFootprint({
                    readOnly: [],
                    readWrite: [],
                  }),
                  instructions: 100,
                  diskReadBytes: 0,
                  writeBytes: 0,
                }),
                resourceFee: xdr.Int64.fromString('200000'),
              }),
          },
        }) as never,
      sendTransaction: sendSpy as never,
      getTransaction: async () => ({ status: 'NOT_FOUND' }) as never,
    }
    const prepEntry = buildSignedAuthEntryForTest({
      preparedEntryB64: await (async () => {
        const s = await seedAccount()
        await addK2ToAccount(s.t, s.userId, s.k1Session)
        const k2 = await createK2Session(s.t, s.userId, s.parentId, 0)
        const p = await s.t.mutation(
          internal.passkeyBackupStore.prepareBackupRemoval,
          {
            userId: s.userId,
            sessionId: k2,
            recoveryId: 'rec-stop-send',
            kind: 'backup_remove',
            targetRuleId: 0,
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            nonce: '9999',
            reading: completeReading(1_010, 2, [
              healthyRule(0, KEY_1),
              healthyRule(1, KEY_2),
            ]),
            ...EST_REM,
            now: NOW + 7_000,
          }
        )
        return p.preparedEntryB64
      })(),
      ruleId: 1,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_2,
    })
    vi.stubEnv('SPONSOR_SEND_STOP', 'true')
    const stoppedRes = await submitSignedBackupCall(
      { server: fakeServer, passphrase: PASSPHRASE, sponsor },
      {
        spec: { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
        signedEntryB64: prepEntry,
        maxTime: Math.floor(NOW / 1000) + 180,
      }
    )
    expect(stoppedRes).toMatchObject({
      ok: false,
      stage: 'send',
      code: 'SPONSOR_SENDING_STOPPED',
      notQueued: true,
    })
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('keeps tips closed after a not-landed removal when an unknown rule came and went across all three drift marks and controls', async () => {
    const PUB_U =
      '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
    const KEY_U = signerKeyHexFor(PUB_U, 'dW5rbm93bi1rZXktMTIzNDU2Nzg5MDEyMzQ')!
    const r0 = healthyRule(0, KEY_1)
    const r1 = healthyRule(1, KEY_2)
    const rx = healthyRule(2, KEY_U, 'Unknown')
    const ex = { ...rx, validUntil: 1_500 }

    async function setupProven() {
      const s = await seedAccount()
      await addK2ToAccount(s.t, s.userId, s.k1Session)
      const k2 = await createK2Session(s.t, s.userId, s.parentId, 0)
      await s.t.mutation(internal.passkeyBackupStore.markSignerProvenUsable, {
        userId: s.userId,
        sessionId: k2,
        credentialId: CRED_2,
        ruleId: 1,
        now: NOW + 6_500,
      })
      return { ...s, k2 }
    }

    // Mark (a): closed for drift earlier, unknown rule removed outside before removal, removal does not land -> stays closed_drift until Tab cut.
    {
      const { t, userId, k2 } = await setupProven()
      await t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_010, 3, [r0, r1, rx]),
        now: NOW + 7_000,
      })
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-mark-a',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8101',
          reading: completeReading(1_100, 3, [r0, r1]),
          ...EST_REM,
          now: NOW + 8_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: '8101'.padEnd(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_101, 3, [r0, r1]),
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 9_000,
      })
      const nl = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: prep.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(1_300, 3, [r0, r1]),
          provenAbsentTxHashes: ['8101'.padEnd(64, '0')],
          now: NOW + 900_000,
        }
      )
      expect(nl).toEqual({ state: 'not_landed_drift' })
      const mid = await t.run((ctx) =>
        ctx.db.query('passkeyAccountGuards').first()
      )
      expect(mid?.intakeState).toBe('closed_drift')
      const opened = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(1_400, 3, [r0, r1]),
          tabNextKeyId: { nextKeyId: 4, readAtLedger: 1_401 },
          now: NOW + 1_000_000,
        }
      )
      expect(opened).toMatchObject({ state: 'drift_reopened', minKeyId: 4 })
    }

    // Mark (b): no prior drift reading, expiring unknown rule on fixed list ends while removal does not land -> stays closed_drift.
    {
      const { t, userId, k2 } = await setupProven()
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-mark-b',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8102',
          reading: completeReading(1_470, 3, [r0, r1, ex]),
          ...EST_REM,
          now: NOW + 8_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: '8102'.padEnd(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_471, 3, [r0, r1, ex]),
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 9_000,
      })
      const nl = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: prep.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(1_600, 3, [r0, r1, ex]),
          provenAbsentTxHashes: ['8102'.padEnd(64, '0')],
          now: NOW + 900_000,
        }
      )
      expect(nl).toEqual({ state: 'not_landed_drift' })
    }

    // Mark (c): NextId advances while removal is in flight and does not land -> stays closed_drift.
    {
      const { t, userId, k2 } = await setupProven()
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-mark-c',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8103',
          reading: completeReading(1_010, 3, [r0, r1]),
          ...EST_REM,
          now: NOW + 8_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: '8103'.padEnd(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_011, 3, [r0, r1]),
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 9_000,
      })
      const nl = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: prep.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(1_200, 4, [r0, r1]),
          provenAbsentTxHashes: ['8103'.padEnd(64, '0')],
          now: NOW + 900_000,
        }
      )
      expect(nl).toEqual({ state: 'not_landed_drift' })
    }

    // Control: clean account with no unknown rule (and an already-cut ended rule) reopens without a new cut,
    // and an unproven key stays added_unproven when its removal does not land.
    {
      const { t, userId, k1Session } = await seedAccount()
      await addK2ToAccount(t, userId, k1Session)
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k1Session,
          recoveryId: 'rec-unproven',
          kind: 'backup_remove',
          targetRuleId: 1,
          reason: { kind: 'lost', lostCredentialId: CRED_2 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8104',
          reading: completeReading(1_010, 2, [r0, r1]),
          ...EST_REM,
          now: NOW + 8_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 0,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_1,
        }),
        txHash: '8104'.padEnd(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_011, 2, [r0, r1]),
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 9_000,
      })
      const nl = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: prep.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(1_200, 2, [r0, r1]),
          provenAbsentTxHashes: ['8104'.padEnd(64, '0')],
          now: NOW + 900_000,
        }
      )
      expect(nl).toEqual({ state: 'not_landed_reopened' })
      const k2Rule = await t.run((ctx) =>
        ctx.db
          .query('passkeySignerRules')
          .withIndex('by_credential', (q) => q.eq('credentialId', CRED_2))
          .unique()
      )
      expect(k2Rule?.lifecycle).toBe('added_unproven')
    }
  })

  it('enforces the two-passkey cap on concurrent adds, in-flight submitted adds, and duplicate public keys under another credential ID', async () => {
    const PUB_3 =
      '04ef844b2dc640d7829e9f55b84ac6aad7e19c92986d68092fbf19d497c868f6f45ffdf26c871f8d3446c7b875bcbcb0dbebbfaba2fb1fcfdba2e15c96ab8c60f5'
    const CRED_3 = 'Y3JlZC0zLWRlc2lnbjEtMTIzNDU2Nzg5MA'
    const CRED_1_ALT = 'Y3JlZC0xLWFsdC0xMjM0NTY3ODkwMTIzNA'

    async function enrollCandidate(
      t: ReturnType<typeof convexTest>,
      userId: Id<'users'>,
      sessionId: Id<'authSessions'>,
      cand: { credentialId: string; publicKeyRaw: string; label: string },
      now: number
    ) {
      const enr = await t.mutation(
        internal.passkeyBackupStore.beginEnrollment,
        {
          userId,
          sessionId,
          challenge: `ch-${cand.credentialId}-${now}`,
          origin: 'https://quilltip.org',
          rpId: 'quilltip.org',
          ...EST_ADD,
          now,
          allowClosedSwitch: true,
        }
      )
      const proof = await t.mutation(
        internal.passkeyBackupStore.submitCandidateAndIssueProof,
        {
          enrollmentId: enr.enrollmentId,
          candidate: {
            credentialId: cand.credentialId,
            publicKey: `cose-${cand.credentialId}`,
            publicKeyRaw: cand.publicKeyRaw,
            userHandle: `uh-${cand.credentialId}`,
            label: cand.label,
            counter: 0,
            backupEligible: false,
            backedUp: false,
            aaguid: '00000000-0000-0000-0000-000000000000',
          },
          proofChallenge: `proof-${cand.credentialId}-${now}`,
          now: now + 100,
          allowClosedSwitch: true,
        }
      )
      await t.mutation(internal.passkeyBackupStore.completeCandidateProof, {
        enrollmentId: enr.enrollmentId,
        proofChallenge: proof.proofChallenge,
        credentialId: cand.credentialId,
        now: now + 200,
        allowClosedSwitch: true,
      })
      return enr.enrollmentId
    }

    // 1. Two adds at once from two sessions of the same account: first claim wins, second is refused.
    {
      const { t, userId, parentId, k1Session } = await seedAccount()
      const k1SecondDevice = await t.run(async (ctx) => {
        const s = await ctx.db.insert('authSessions', {
          userId,
          expirationTime: NOW + 3_600_000,
        })
        await ctx.db.insert('passkeySessionBindings', {
          sessionId: s,
          userId,
          parentId,
          credentialId: CRED_1,
          generation: 0,
          verifiedAt: NOW,
          expiresAt: NOW + 3_600_000,
        })
        return s
      })
      const enrA = await enrollCandidate(
        t,
        userId,
        k1Session,
        { credentialId: CRED_2, publicKeyRaw: PUB_2, label: 'Device A' },
        NOW
      )
      const enrB = await enrollCandidate(
        t,
        userId,
        k1SecondDevice,
        { credentialId: CRED_3, publicKeyRaw: PUB_3, label: 'Device B' },
        NOW + 300
      )
      const oneRule = completeReading(1_000, 1, [healthyRule(0, KEY_1)])
      const prepA = await t.mutation(
        internal.passkeyBackupStore.prepareBackupAdd,
        {
          userId,
          sessionId: k1Session,
          enrollmentId: enrA,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8201',
          reading: oneRule,
          ...EST_PREP_ADD,
          now: NOW + 1_000,
          allowClosedSwitch: true,
        }
      )
      // Same key preparing again replaces its own prior prepared op; Device B's prepare succeeds and cancels prepA.
      const prepB = await t.mutation(
        internal.passkeyBackupStore.prepareBackupAdd,
        {
          userId,
          sessionId: k1SecondDevice,
          enrollmentId: enrB,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8202',
          reading: oneRule,
          ...EST_PREP_ADD,
          now: NOW + 1_100,
          allowClosedSwitch: true,
        }
      )
      // Claiming the superseded prepared op fails; claiming prepB succeeds.
      await expect(
        t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
          opId: prepA.opId,
          userId,
          sessionId: k1Session,
          signedEntryB64: buildSignedAuthEntryForTest({
            preparedEntryB64: prepA.preparedEntryB64,
            ruleId: 0,
            verifierContractId: VERIFIER,
            signerKeyHex: KEY_1,
          }),
          txHash: '8201'.padEnd(64, '0'),
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: oneRule,
          sponsorBalanceStroops: '900000000',
          now: NOW + 1_200,
          allowClosedSwitch: true,
        })
      ).rejects.toThrow(/BACKUP_BAD_STATE/)

      await t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
        opId: prepB.opId,
        userId,
        sessionId: k1SecondDevice,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prepB.preparedEntryB64,
          ruleId: 0,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_1,
        }),
        txHash: '8202'.padEnd(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: oneRule,
        sponsorBalanceStroops: '900000000',
        now: NOW + 1_300,
        allowClosedSwitch: true,
      })

      // 2. While prepB is submitted with no outcome yet, a new enrollment/add is refused as already at two passkeys.
      await expect(
        t.mutation(internal.passkeyBackupStore.beginEnrollment, {
          userId,
          sessionId: k1Session,
          challenge: 'ch-while-submitted',
          origin: 'https://quilltip.org',
          rpId: 'quilltip.org',
          ...EST_ADD,
          now: NOW + 2_000,
          allowClosedSwitch: true,
        })
      ).rejects.toThrow(/BACKUP_MAX_KEYS_REACHED/)

      // Even a direct claim against an earlier verified enrollment is refused at claim while prepB is submitted.
      await expect(
        t.mutation(internal.passkeyBackupStore.prepareBackupAdd, {
          userId,
          sessionId: k1Session,
          enrollmentId: enrA,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8203',
          reading: oneRule,
          ...EST_PREP_ADD,
          now: NOW + 2_500,
          allowClosedSwitch: true,
        })
      ).rejects.toThrow(/BACKUP_MAX_KEYS_REACHED/)

      // Once prepB settles as not_landed past expiry, adding a second key is allowed again.
      await t.mutation(internal.passkeyBackupStore.reconcileBackupAdd, {
        opId: prepB.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(prepB.signatureExpirationLedger + 1, 1, [
          healthyRule(0, KEY_1),
        ]),
        provenAbsentTxHashes: ['8202'.padEnd(64, '0')],
        now: NOW + 400_000,
      })
      const retryPrep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupAdd,
        {
          userId,
          sessionId: k1Session,
          enrollmentId: enrA,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8204',
          reading: completeReading(prepB.signatureExpirationLedger + 2, 1, [
            healthyRule(0, KEY_1),
          ]),
          ...EST_PREP_ADD,
          now: NOW + 401_000,
          allowClosedSwitch: true,
        }
      )
      expect(retryPrep.opId).toBeTruthy()
    }

    // 3. Same 65-byte public key under another credential ID: refused as duplicate,
    //    and two active rules holding the same public key still count as one key (allowing a 2nd distinct key, refusing a 3rd).
    {
      const { t, userId, parentId, k1Session } = await seedAccount()
      await expect(
        enrollCandidate(
          t,
          userId,
          k1Session,
          { credentialId: CRED_1_ALT, publicKeyRaw: PUB_1, label: 'Same key' },
          NOW
        )
      ).rejects.toThrow(/BACKUP_DUPLICATE_KEY/)

      // Seed a second active credential row carrying K1's same 65-byte public key.
      await t.run(async (ctx) => {
        await ctx.db.patch(parentId, { convertedGeneration: 0 })
        await ctx.db.insert('passkeySigners', {
          parentId,
          credentialId: CRED_1,
          publicKey: 'cose-k1',
          publicKeyRaw: PUB_1,
          userHandle: 'uh-k1',
          rpId: 'quilltip.org',
          counter: 1,
          backupEligible: true,
          backedUp: true,
          aaguid: '00000000-0000-0000-0000-000000000000',
          state: 'active',
          createdAt: NOW - 10_000,
          lastUsedAt: NOW - 5_000,
        })
        await ctx.db.insert('passkeySigners', {
          parentId,
          credentialId: CRED_1_ALT,
          publicKey: 'cose-k1-alt',
          publicKeyRaw: PUB_1,
          userHandle: 'uh-k1-alt',
          rpId: 'quilltip.org',
          counter: 1,
          backupEligible: true,
          backedUp: true,
          aaguid: '00000000-0000-0000-0000-000000000000',
          state: 'active',
          createdAt: NOW - 9_000,
          lastUsedAt: NOW - 5_000,
        })
      })
      // Still counts as 1 distinct public key -> adding K2 succeeds.
      await addK2ToAccount(t, userId, k1Session, 1_010, NOW + 5_000)
      // Now 2 distinct public keys exist -> adding a 3rd distinct public key is refused.
      await expect(
        t.mutation(internal.passkeyBackupStore.beginEnrollment, {
          userId,
          sessionId: k1Session,
          challenge: 'ch-third-key',
          origin: 'https://quilltip.org',
          rpId: 'quilltip.org',
          ...EST_ADD,
          now: NOW + 20_000,
          allowClosedSwitch: true,
        })
      ).rejects.toThrow(/BACKUP_MAX_KEYS_REACHED/)
    }
  })

  it('supports lost-key take-over of an unfinished stray list, keeps stray sessions, queues behind an open old op, uses 110-ledger expiry, and enforces 0.05 margin cap and multi-hash booking', async () => {
    const PUB_S =
      '04c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721211e780a5a8c6b29f33ef637f92b28558cf1248545c3cf892f0f5c528cf1f720'
    const s2 = healthyRule(
      2,
      signerKeyHexFor(PUB_S, 'c3RyYXkta2V5LTEyMzQ1Njc4OTA')!,
      'Stray 2'
    )
    const s3 = healthyRule(
      3,
      signerKeyHexFor(PUB_S, 'c3RyYXkta2V5LTItMTIzNDU2Nzg5')!,
      'Stray 3'
    )
    const r0 = healthyRule(0, KEY_1)
    const r1 = healthyRule(1, KEY_2)

    // 1. Margin cap at 0.05 XLM when signed simulation asks <= 0.05 XLM (e.g. 0.04 XLM).
    {
      const src = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7'
      const simServer = (resourceFee: number): BackupActionServer =>
        ({
          getLatestLedger: async () => ({ sequence: 1_020 }),
          getAccount: async () => new Account(src, '7'),
          getLedgerEntries: async () => ({ latestLedger: 1_020, entries: [] }),
          simulateTransaction: async () => ({
            id: '1',
            latestLedger: 1_020,
            events: [],
            minResourceFee: String(resourceFee),
            transactionData: new SorobanDataBuilder().setResourceFee(
              resourceFee
            ),
            result: { auth: [], retval: xdr.ScVal.scvVoid() },
            _parsed: true,
          }),
          sendTransaction: async () => ({ status: 'PENDING', hash: 'aa' }),
          getTransaction: async () => ({ status: 'SUCCESS', ledger: 1_022 }),
        }) as unknown as BackupActionServer

      const s = await seedAccount()
      await addK2ToAccount(s.t, s.userId, s.k1Session)
      const k2 = await createK2Session(s.t, s.userId, s.parentId, 0)
      const prep = await s.t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId: s.userId,
          sessionId: k2,
          recoveryId: 'rec-margin',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8301',
          reading: completeReading(1_020, 2, [r0, r1]),
          ...EST_REM,
          now: NOW + 7_000,
        }
      )
      let feeFor04 = ''
      await submitSignedBackupCall(
        {
          server: simServer(399_900),
          passphrase: PASSPHRASE,
          sponsor: Keypair.random(),
        },
        {
          spec: { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
          signedEntryB64: prep.preparedEntryB64,
          maxTime: prep.maxTime,
          onBeforeSend: async ({ maxFeeStroops }) => {
            feeFor04 = maxFeeStroops
            return { sendNow: false }
          },
        }
      )
      expect(feeFor04).toBe(BACKUP_RECOVERY_LATER_RESERVE_STROOPS.toString())

      let feeOver05 = ''
      await submitSignedBackupCall(
        {
          server: simServer(500_000),
          passphrase: PASSPHRASE,
          sponsor: Keypair.random(),
        },
        {
          spec: { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
          signedEntryB64: prep.preparedEntryB64,
          maxTime: prep.maxTime,
          onBeforeSend: async ({ maxFeeStroops }) => {
            feeOver05 = maxFeeStroops
            return { sendNow: false }
          },
        }
      )
      expect(BigInt(feeOver05)).toBeGreaterThan(
        BACKUP_RECOVERY_LATER_RESERVE_STROOPS
      )
    }

    // 2. Stray claim keeps K2's session; K2 takes over while K1's stray op is still submitted ->
    //    K2 gets 110-ledger expiry, queued behind K1's op, K1 cannot resend or claim more,
    //    booking K1's op does not open the account and unlocks markQueuedBackupRemovalSubmitted.
    {
      const { t, userId, parentId, k1Session } = await seedAccount()
      await addK2ToAccount(t, userId, k1Session)
      const k2Session = await createK2Session(t, userId, parentId, 0)
      await t.mutation(internal.passkeyBackupStore.markSignerProvenUsable, {
        userId,
        sessionId: k2Session,
        credentialId: CRED_2,
        ruleId: 1,
        now: NOW + 6_500,
      })
      const four = completeReading(1_010, 4, [r0, r1, s2, s3])
      const k1Prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k1Session,
          recoveryId: 'rec-stray',
          kind: 'backup_remove',
          targetRuleId: 2,
          reason: { kind: 'stray' },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8310',
          reading: four,
          ...EST_REM,
          now: NOW + 7_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: k1Prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: k1Prep.preparedEntryB64,
          ruleId: 0,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_1,
        }),
        txHash: '8310'.padEnd(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_011, 4, [r0, r1, s2, s3]),
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 8_000,
      })

      // K2's session stayed alive and updated to the new generation after K1's stray claim.
      const k2Alive = await t.run(async (ctx) => {
        const sess = await ctx.db.get(k2Session)
        const b = await ctx.db
          .query('passkeySessionBindings')
          .withIndex('by_session', (q) => q.eq('sessionId', k2Session))
          .unique()
        const p = await ctx.db.get(parentId)
        return Boolean(sess && b && b.generation === p?.convertedGeneration)
      })
      expect(k2Alive).toBe(true)

      // K2 takes over with a lost-key list while K1's op is still submitted.
      const k2Prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2Session,
          recoveryId: 'rec-takeover',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8311',
          reading: completeReading(1_015, 4, [r0, r1, s2, s3]),
          ...EST_REM,
          now: NOW + 12_000,
        }
      )
      expect(k2Prep.signatureExpirationLedger).toBe(
        1_015 + BACKUP_TAKEOVER_SIG_EXPIRY_LEDGERS
      )
      const k2Claim = await t.mutation(
        internal.passkeyBackupStore.claimBackupRemovalSubmit,
        {
          opId: k2Prep.opId,
          userId,
          sessionId: k2Session,
          signedEntryB64: buildSignedAuthEntryForTest({
            preparedEntryB64: k2Prep.preparedEntryB64,
            ruleId: 1,
            verifierContractId: VERIFIER,
            signerKeyHex: KEY_2,
          }),
          txHash: '8311'.padEnd(64, '0'),
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(1_016, 4, [r0, r1, s2, s3]),
          submittedMaxFeeStroops: '45000',
          sponsorBalanceStroops: '900000000',
          now: NOW + 13_000,
        }
      )
      expect(k2Claim.queued).toBe(true)
      expect(k2Claim.waitingForOpId).toBe(k1Prep.opId)

      // Superseded old stray op cannot be resent and queued op cannot submit while old op is still open.
      await expect(
        t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
          opId: k1Prep.opId,
          expectedPreviousTxHash: '8310'.padEnd(64, '0'),
          newTxHash: '8310b'.padEnd(64, '0'),
          readingLedger: 1_017,
          now: NOW + 14_000,
        })
      ).rejects.toThrow(/BACKUP_RECOVERY_SUPERSEDED/)
      await expect(
        t.mutation(
          internal.passkeyBackupStore.markQueuedBackupRemovalSubmitted,
          {
            opId: k2Prep.opId,
            txHash: '8311s'.padEnd(64, '0'),
            readingLedger: 1_017,
            now: NOW + 14_500,
          }
        )
      ).rejects.toThrow(/BACKUP_OP_IN_PROGRESS/)

      // Settling K1's superseded op books its fee without opening the account, then K2's queued op can transition to submitted.
      const oldBooked = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: k1Prep.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(1_018, 4, [r0, r1, s3]),
          actualFeeStroops: '20000',
          now: NOW + 15_000,
        }
      )
      expect(oldBooked).toEqual({ state: 'superseded_landed' })
      await t.mutation(
        internal.passkeyBackupStore.markQueuedBackupRemovalSubmitted,
        {
          opId: k2Prep.opId,
          txHash: '8311s'.padEnd(64, '0'),
          readingLedger: 1_019,
          now: NOW + 16_000,
        }
      )
      const k2OpRow = await t.run((ctx) => ctx.db.get(k2Prep.opId))
      expect(k2OpRow?.status).toBe('submitted')
      expect(k2OpRow?.txHash).toBe('8311s'.padEnd(64, '0'))
    }

    // 3. Multi-hash booking: sent twice, one failed for 12,564, other unproven -> books 12,564 + cap;
    //    and daily job surfaces closed_drift + submitted adds + landed removals awaiting cut;
    //    and sponsorStore.markSigned + public offer queries respect SPONSOR_SEND_STOP=true.
    {
      const { t, userId, k1Session } = await seedAccount()
      await addK2ToAccount(t, userId, k1Session)
      const k2 = await createK2Session(
        t,
        userId,
        (await t.run((ctx) => ctx.db.query('passkeyCredentials').first()))!._id,
        0
      )
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-multi-hash',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8320',
          reading: completeReading(1_010, 2, [r0, r1]),
          ...EST_REM,
          now: NOW + 7_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: '8320a'.padEnd(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_011, 2, [r0, r1]),
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 8_000,
      })
      await t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
        opId: prep.opId,
        expectedPreviousTxHash: '8320a'.padEnd(64, '0'),
        newTxHash: '8320b'.padEnd(64, '0'),
        readingLedger: 1_012,
        now: NOW + 9_000,
      })
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: prep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(prep.signatureExpirationLedger + 1, 2, [
          r0,
          r1,
        ]),
        actualFeeStroops: '12564',
        provenAbsentTxHashes: [],
        now: NOW + 600_000,
      })
      const dayRow = await t.run((ctx) =>
        ctx.db
          .query('passkeyBackupPoolDays')
          .withIndex('by_day_pool', (q) =>
            q
              .eq('day', new Date(NOW + 8_000).toISOString().slice(0, 10))
              .eq('pool', 'recovery')
          )
          .unique()
      )
      expect(BigInt(dayRow!.spentStroops)).toBe(
        BigInt(12_564) + BACKUP_RECOVERY_MAX_FEE_STROOPS
      )

      // sponsorStore.markSigned and all three public offer reads honor SPONSOR_SEND_STOP=true
      // while behaving identically when SPONSOR_SEND_STOP is absent.
      vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
      vi.stubEnv('CHAIN_V2_ENABLED', 'true')
      vi.stubEnv('CORE_CONTRACT_ID', VERIFIER)
      vi.stubEnv('TAB_CONTRACT_ID', POLICY)
      vi.stubEnv('TOKEN_CONTRACT_ID', ACCOUNT)
      vi.stubEnv('STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org')
      vi.stubEnv('STELLAR_NETWORK_PASSPHRASE', PASSPHRASE)
      await t.run(async (ctx) => {
        for (const service of ['sponsor', 'practice'] as const) {
          await ctx.db.insert('signerReadiness', {
            service,
            ready: true,
            failed: [],
            warnings: [],
            checkedAt: NOW,
            readyUntil: NOW + 9e8,
            fingerprint: 'f',
          } as never)
        }
      })
      expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(true)
      expect(
        (await t.query(api.sponsorStore.passkeyWriterAvailability, {}))
          .turnOnTips
      ).toBe(true)
      const offerEnv = {
        NEXT_PUBLIC_STELLAR_NETWORK: 'testnet',
        STELLAR_NETWORK_PASSPHRASE: PASSPHRASE,
        SPONSOR_ENABLED: 'true',
        PRACTICE_GRANTS_ENABLED: 'true',
        TAB_CONTRACT_ID: POLICY,
        PRACTICE_TREASURY_PUBLIC_KEY: Keypair.random().publicKey(),
        PASSKEY_REGISTRATION: 'open',
        SETTLEMENT_ENABLED: 'true',
      }
      expect(practiceOffer(offerEnv)).toEqual({ mode: 'grant', giftCents: 500 })
      const { requestId } = await t.mutation(
        internal.sponsorStore.reserveDeploy,
        {
          reader: ACCOUNT,
          commitStroops: '100',
          dailyBudgetStroops: '1000000',
          now: NOW,
        }
      )
      vi.stubEnv('SPONSOR_SEND_STOP', 'true')
      expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(
        false
      )
      expect(
        (await t.query(api.sponsorStore.passkeyWriterAvailability, {}))
          .turnOnTips
      ).toBe(false)
      expect(practiceOffer({ ...offerEnv, SPONSOR_SEND_STOP: 'true' })).toEqual(
        { mode: 'none', giftCents: null }
      )
      await expect(
        t.mutation(internal.sponsorStore.markSigned, {
          requestId,
          txHash: 'ab'.repeat(32),
          envelopeFee: '100',
          maxTime: Math.floor(NOW / 1000) + 60,
          now: NOW,
        })
      ).rejects.toThrow(/SPONSOR_SENDING_STOPPED/)
    }

    // 4. Same-hash resend after TRY_AGAIN_LATER keeps txHashes deduplicated while incrementing sendCount,
    //    readTabNextKeyIdAfterLedger waits past afterLedger without re-reading rules, and
    //    freshBackupEnvelopeMaxTime computes a fresh upper bound on resends and queued sends.
    {
      vi.stubEnv('SPONSOR_SEND_STOP', '')
      const { t, userId, parentId, k1Session } = await seedAccount()
      await addK2ToAccount(t, userId, k1Session)
      const k2 = await createK2Session(t, userId, parentId, 0)
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-same-hash-resend',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: '8330',
          reading: completeReading(1_010, 2, [r0, r1]),
          ...EST_REM,
          now: NOW + 7_000,
        }
      )
      const sameHash = '8330a'.padEnd(64, '0')
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: sameHash,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(1_011, 2, [r0, r1]),
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 8_000,
      })
      const resent = await t.mutation(
        internal.passkeyBackupStore.replaceBackupOpTxHash,
        {
          opId: prep.opId,
          expectedPreviousTxHash: sameHash,
          newTxHash: sameHash,
          readingLedger: 1_012,
          now: NOW + 9_000,
        }
      )
      expect(resent.sendCount).toBe(2)
      const opAfter = await t.run((ctx) => ctx.db.get(prep.opId))
      expect(opAfter?.txHashes).toEqual([sameHash])
      expect(opAfter?.sendCount).toBe(2)

      // readTabNextKeyIdAfterLedger retries when the first read lands in the same ledger and succeeds on the next ledger.
      let simCalls = 0
      const tabAfter = await readTabNextKeyIdAfterLedger(
        {
          simulateTransaction: async () => {
            simCalls += 1
            return {
              latestLedger: simCalls === 1 ? 1_050 : 1_051,
              result: { retval: xdr.ScVal.scvVoid() },
            } as never
          },
        },
        {
          tabContractId: POLICY,
          passphrase: PASSPHRASE,
          account: ACCOUNT,
          afterLedger: 1_050,
          timeoutMs: 2_000,
          pollMs: 10,
        }
      )
      expect(simCalls).toBe(2)
      expect(tabAfter).toEqual({ nextKeyId: 0, readAtLedger: 1_051 })

      // freshBackupEnvelopeMaxTime refreshes maxTime from now instead of reusing a stale prepare maxTime.
      const laterMs = NOW + 240_000
      const freshRemove = freshBackupEnvelopeMaxTime({
        kind: 'backup_remove',
        signatureExpirationLedger: 1_070,
        readingLedger: 1_050,
        nowMs: laterMs,
      })
      expect(freshRemove).toBeGreaterThan(Math.floor(laterMs / 1000) + 60)
      const freshExpire = freshBackupEnvelopeMaxTime({
        kind: 'backup_expire',
        signatureExpirationLedger: 1_120,
        targetValidUntil: 1_121,
        readingLedger: 1_070,
        nowMs: laterMs,
      })
      expect(freshExpire).toBe(Math.floor(laterMs / 1000) + 150)
    }
  })

  it('sendInBackupSponsorLine requests a turn before first send and retries TRY_AGAIN_LATER / txBadSeq on the same approval', async () => {
    // 1. Two TRY_AGAIN_LATER refusals followed by success on the third send:
    //    requests waitForTurn before the first send and before every retry with
    //    the same opId and 'recovery' priority, reusing the same approval.
    const events: string[] = []
    const delays: number[] = []
    let sendCount = 0
    const res = await sendInBackupSponsorLine({
      opId: 'op-recovery-1',
      priority: 'recovery',
      retryDelaysMs: [10, 20, 30],
      sleep: async (ms) => {
        delays.push(ms)
      },
      waitForTurn: async (opId: string, priority: BackupSponsorPriority) => {
        events.push(`turn:${opId}:${priority}`)
      },
      firstSend: async () => {
        sendCount += 1
        events.push(`first:${sendCount}`)
        return {
          ok: false,
          stage: 'send',
          code: 'BACKUP_TRY_AGAIN_LATER',
          txHash: 'same-hash',
          notQueued: true,
          feeStroops: '0',
        }
      },
      canRetry: async () => {
        events.push('canRetry')
        return { ok: true, readingLedger: 1_010 + sendCount }
      },
      resendSameApproval: async (prevHash, readingLedger) => {
        sendCount += 1
        events.push(`resend:${sendCount}:${prevHash}:${readingLedger}`)
        if (sendCount === 2) {
          return {
            ok: false,
            stage: 'send',
            code: 'BACKUP_TRY_AGAIN_LATER',
            txHash: prevHash,
            notQueued: true,
            feeStroops: '0',
          }
        }
        return {
          ok: true,
          txHash: prevHash,
          ledger: readingLedger + 1,
          feeStroops: '22000',
          maxFeeStroops: '30000',
        }
      },
    })
    expect(res.ok).toBe(true)
    expect(sendCount).toBe(3)
    expect(delays).toEqual([10, 20])
    expect(events).toEqual([
      'turn:op-recovery-1:recovery',
      'first:1',
      'canRetry',
      'turn:op-recovery-1:recovery',
      'resend:2:same-hash:1011',
      'canRetry',
      'turn:op-recovery-1:recovery',
      'resend:3:same-hash:1012',
    ])

    // 2. Stops immediately without sleeping or resending on SPONSOR_SENDING_STOPPED.
    const stoppedSleeps: number[] = []
    let stoppedResends = 0
    const stoppedRes = await sendInBackupSponsorLine({
      opId: 'op-stopped',
      priority: 'recovery',
      retryDelaysMs: [10, 20],
      sleep: async (ms) => {
        stoppedSleeps.push(ms)
      },
      waitForTurn: async () => {},
      firstSend: async () => ({
        ok: false,
        stage: 'send',
        code: 'SPONSOR_SENDING_STOPPED',
        txHash: 'h-stop',
        notQueued: true,
        feeStroops: '0',
      }),
      canRetry: async () => ({ ok: true, readingLedger: 1_020 }),
      resendSameApproval: async () => {
        stoppedResends += 1
        return {
          ok: true,
          txHash: 'h-stop',
          ledger: 1_021,
          feeStroops: '1000',
          maxFeeStroops: '2000',
        }
      },
    })
    expect(stoppedRes.ok).toBe(false)
    expect(stoppedRes.ok ? '' : stoppedRes.code).toBe('SPONSOR_SENDING_STOPPED')
    expect(stoppedSleeps).toEqual([])
    expect(stoppedResends).toBe(0)

    // 3. Stops when canRetry returns false (e.g. approval expired or SPONSOR_ENABLED off for add).
    let expiredResends = 0
    const expiredRes = await sendInBackupSponsorLine({
      opId: 'op-add-1',
      priority: 'normal',
      retryDelaysMs: [0, 0],
      waitForTurn: async () => {},
      firstSend: async () => ({
        ok: false,
        stage: 'send',
        code: 'BACKUP_TX_BAD_SEQ',
        txHash: 'h-add',
        notQueued: true,
        feeStroops: '0',
      }),
      canRetry: async () => ({ ok: false }),
      resendSameApproval: async () => {
        expiredResends += 1
        return {
          ok: true,
          txHash: 'h-add',
          ledger: 1_021,
          feeStroops: '1000',
          maxFeeStroops: '2000',
        }
      },
    })
    expect(expiredRes.ok).toBe(false)
    expect(expiredResends).toBe(0)

    // 4. Does not retry queued take-over or failed/pending outcomes.
    for (const nonRetry of [
      {
        ok: false as const,
        stage: 'pending' as const,
        code: 'BACKUP_QUEUED_AFTER_TAKEOVER',
        queued: true,
        feeStroops: '0',
      },
      {
        ok: false as const,
        stage: 'failed' as const,
        code: 'BACKUP_TX_FAILED',
        txHash: 'h-fail',
        feeStroops: '12564',
      },
    ]) {
      let retried = 0
      const r = await sendInBackupSponsorLine({
        opId: 'op-noretry',
        priority: 'recovery',
        retryDelaysMs: [0],
        waitForTurn: async () => {},
        firstSend: async () => nonRetry,
        canRetry: async () => ({ ok: true, readingLedger: 1_010 }),
        resendSameApproval: async () => {
          retried += 1
          return {
            ok: true,
            txHash: 'x',
            ledger: 1_011,
            feeStroops: '100',
            maxFeeStroops: '200',
          }
        },
      })
      expect(r).toEqual(nonRetry)
      expect(retried).toBe(0)
    }

    // 5. payBackupRent calls waitForTurn('rent:<userId>', 'normal') before reading
    //    the fresh sponsor sequence number and sending.
    const rentTurns: string[] = []
    const sponsor = Keypair.random()
    const keyInst = instanceKey(ACCOUNT)
    const rentRes = await payBackupRent(
      {
        passphrase: PASSPHRASE,
        sponsor,
        pollMs: 1,
        confirmTimeoutMs: 1_000,
        server: {
          getAccount: async () => {
            rentTurns.push('getAccount')
            return new Account(sponsor.publicKey(), '10')
          },
          simulateTransaction: async () =>
            ({
              transactionData: new SorobanDataBuilder().setResourceFee(50_000),
            }) as never,
          sendTransaction: async () => {
            rentTurns.push('sendTransaction')
            return { status: 'PENDING' } as never
          },
          getTransaction: async () =>
            ({
              status: 'SUCCESS',
              ledger: 1_050,
            }) as never,
          getLedgerEntries: async () => ({
            latestLedger: 1_050,
            entries: [
              {
                key: keyInst,
                liveUntilLedgerSeq: 1_050 + BACKUP_RENT_EXTEND_TO_LEDGERS,
              },
            ],
          }),
        },
      },
      {
        keys: [keyInst],
        opId: 'rent:user-1',
        waitForTurn: async (opId, priority) => {
          rentTurns.push(`turn:${opId}:${priority}`)
        },
      }
    )
    expect(rentRes.ok).toBe(true)
    // First getAccount is for simulation; waitForTurn runs BEFORE the second
    // getAccount (fresh sequence number) and BEFORE sendTransaction.
    expect(rentTurns).toEqual([
      'getAccount',
      'turn:rent:user-1:normal',
      'getAccount',
      'sendTransaction',
    ])

    // 6. followUpDelayMs caps queued/superseded take-over ops at 15 s at any attempt.
    expect(followUpDelayMs(5)).toBe(300_000)
    expect(followUpDelayMs(5, { queuedOrSuperseded: true })).toBe(15_000)
    expect(followUpDelayMs(0, { queuedOrSuperseded: true })).toBe(15_000)

    // 7. If a concurrent follow-up worker already moved or closed the op,
    //    replaceBackupOpTxHash answers stage: 'claim' / BACKUP_BAD_STATE;
    //    sendInBackupSponsorLine stops and returns the prior send result.
    let raceResends = 0
    const firstNotQueued = {
      ok: false as const,
      stage: 'send' as const,
      code: 'BACKUP_TRY_AGAIN_LATER',
      txHash: 'h-race',
      notQueued: true,
      feeStroops: '0',
    }
    const raceRes = await sendInBackupSponsorLine({
      opId: 'op-race',
      priority: 'recovery',
      retryDelaysMs: [0, 0],
      waitForTurn: async () => {},
      firstSend: async () => firstNotQueued,
      canRetry: async () => ({ ok: true, readingLedger: 1_015 }),
      resendSameApproval: async () => {
        raceResends += 1
        return {
          ok: false,
          stage: 'claim',
          code: 'BACKUP_BAD_STATE',
          txHash: 'h-race',
          feeStroops: '0',
        }
      },
    })
    expect(raceRes).toEqual(firstNotQueued)
    expect(raceResends).toBe(1)
  })

  it('refuses backup_expire at prepare and at claim when the rule ends on its own at or before our target end ledger', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const POLICY = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
    const PUB_X =
      '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
    const KEY_X = signerKeyHexFor(PUB_X, 'dW5rbm93bi1rZXktMTIzNDU2Nzg5MDEyMzQ')!
    const R0 = healthyRule(0, KEY_1)
    const R1 = healthyRule(1, KEY_2)
    const policyRule = (validUntil: number | null): ResolvedRule => ({
      ...healthyRule(2, KEY_X, 'Unknown policy'),
      policies: [POLICY],
      policyIds: [1],
      validUntil,
    })

    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2 = await createK2Session(t, userId, parentId, 0)

    // Remove K1 first so rule 2 (policy-blocked) is next in recovery.
    const r0 = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-exp-own',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '9201',
        reading: completeReading(1_005, 3, [R0, R1, policyRule(1_020)]),
        ...EST_REM,
        now: NOW + 8_000,
      }
    )
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: r0.opId,
      userId,
      sessionId: k2,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: r0.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: 'e1'.repeat(32),
      ...fixed,
      reading: completeReading(1_006, 3, [R0, R1, policyRule(1_020)]),
      now: NOW + 9_000,
      submittedMaxFeeStroops: '100000',
      sponsorBalanceStroops: '900000000',
    })
    await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
      opId: r0.opId,
      ...fixed,
      reading: completeReading(1_008, 3, [R1, policyRule(1_020)]),
      actualFeeStroops: '100000',
      now: NOW + 20_000,
    })

    // At ledger 1_009, targetValidUntil = 1_009 + 36 = 1_045.
    // Rule ending at 1_020 (< 1_045) or 1_045 (=== 1_045) must be refused at prepare.
    for (const ownEnd of [1_020, 1_045]) {
      await expect(
        t.mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
          userId,
          sessionId: k2,
          recoveryId: 'rec-exp-own',
          kind: 'backup_expire',
          targetRuleId: 2,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: `9202${ownEnd}`,
          reading: completeReading(1_009, 3, [R1, policyRule(ownEnd)]),
          ...EST_REM,
          now: NOW + 21_000,
        })
      ).rejects.toThrow(/BACKUP_RULE_ENDING_SOON/)
    }

    // Rule ending at 1_046 (> 1_045) is allowed at prepare, because our target strictly shortens it.
    const prepOk = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-exp-own',
        kind: 'backup_expire',
        targetRuleId: 2,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '9203',
        reading: completeReading(1_009, 3, [R1, policyRule(1_046)]),
        ...EST_REM,
        now: NOW + 22_000,
      }
    )
    expect(prepOk.targetValidUntil).toBe(1_045)

    // If the rule's own end was shortened externally to <= 1_045 before claim,
    // claim refuses and never submits or books the op.
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prepOk.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prepOk.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: 'e2'.repeat(32),
        ...fixed,
        reading: completeReading(1_010, 3, [R1, policyRule(1_030)]),
        now: NOW + 23_000,
        submittedMaxFeeStroops: '100000',
        sponsorBalanceStroops: '900000000',
      })
    ).rejects.toThrow(/BACKUP_RULE_ENDING_SOON/)
    expect((await t.run((ctx) => ctx.db.get(prepOk.opId)))?.status).toBe(
      'prepared'
    )
  })

  it('allows a lost take-over to queue behind an open stray removal that holds a raised reserve', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const PUB_X =
      '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
    const KEY_X = signerKeyHexFor(PUB_X, 'dW5rbm93bi1rZXktMTIzNDU2Nzg5MDEyMzQ')!
    const R0 = healthyRule(0, KEY_1)
    const R1 = healthyRule(1, KEY_2)
    const RX = healthyRule(2, KEY_X, 'Unknown 1')
    const RY = healthyRule(3, KEY_X, 'Unknown 2')
    const RZ = healthyRule(4, KEY_X, 'Unknown 3')

    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2 = await createK2Session(t, userId, parentId, 0)
    await t.mutation(internal.passkeyBackupStore.markSignerProvenUsable, {
      userId,
      sessionId: k2,
      credentialId: CRED_2,
      ruleId: 1,
      now: NOW + 7_000,
    })

    // K1 starts a stray list and lands rule 2.
    const a = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-stray-raised',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        ...fixed,
        nonce: '9301',
        reading: completeReading(1_010, 5, [R0, R1, RX, RY, RZ]),
        ...EST_REM,
        now: NOW + 8_000,
      }
    )
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: a.opId,
      userId,
      sessionId: k1Session,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: a.preparedEntryB64,
        ruleId: 0,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_1,
      }),
      txHash: 'f1'.repeat(32),
      ...fixed,
      reading: completeReading(1_011, 5, [R0, R1, RX, RY, RZ]),
      now: NOW + 9_000,
      submittedMaxFeeStroops: '100000',
      sponsorBalanceStroops: '900000000',
    })
    await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
      opId: a.opId,
      ...fixed,
      reading: completeReading(1_013, 5, [R0, R1, RY, RZ]),
      actualFeeStroops: '100000',
      now: NOW + 20_000,
    })

    // K1 claims second stray rule (rule 3) with a raised reserve (0.09 XLM > 0.05 XLM base).
    const b = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-stray-raised',
        kind: 'backup_remove',
        targetRuleId: 3,
        reason: { kind: 'stray' },
        ...fixed,
        nonce: '9302',
        reading: completeReading(1_020, 5, [R0, R1, RY, RZ]),
        ...EST_REM,
        now: NOW + 30_000,
      }
    )
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: b.opId,
      userId,
      sessionId: k1Session,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: b.preparedEntryB64,
        ruleId: 0,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_1,
      }),
      txHash: 'f2'.repeat(32),
      ...fixed,
      reading: completeReading(1_021, 5, [R0, R1, RY, RZ]),
      now: NOW + 31_000,
      submittedMaxFeeStroops: '900000',
      sponsorBalanceStroops: '900000000',
    })
    expect((await t.run((ctx) => ctx.db.get(b.opId)))?.isRaisedReserve).toBe(
      true
    )

    // Non-takeover continuation while b holds a raised reserve is still refused.
    const dup = await t
      .mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-stray-raised',
        kind: 'backup_remove',
        targetRuleId: 4,
        reason: { kind: 'stray' },
        ...fixed,
        nonce: '9303',
        reading: completeReading(1_022, 5, [R0, R1, RY, RZ]),
        ...EST_REM,
        now: NOW + 35_000,
      })
      .catch((e: unknown) => e)
    expect(
      String((dup as { data?: { code?: string } })?.data?.code ?? dup)
    ).toMatch(/BACKUP_OP_IN_PROGRESS|BACKUP_RULE_ORDER/)

    // K2 starts a `lost` take-over for K1 while b (with raised reserve) is submitted:
    // claim succeeds and queues behind b.
    const c = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-lost-takeover-raised',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '9304',
        reading: completeReading(1_022, 5, [R0, R1, RY, RZ]),
        ...EST_REM,
        now: NOW + 40_000,
      }
    )
    const claimed = await t.mutation(
      internal.passkeyBackupStore.claimBackupRemovalSubmit,
      {
        opId: c.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: c.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: 'f3'.repeat(32),
        ...fixed,
        reading: completeReading(1_024, 5, [R0, R1, RY, RZ]),
        now: NOW + 50_000,
        submittedMaxFeeStroops: '100000',
        sponsorBalanceStroops: '900000000',
      }
    )
    expect(claimed).toMatchObject({ queued: true })
    expect((await t.run((ctx) => ctx.db.get(c.opId)))?.status).toBe('queued')
    expect((await t.run((ctx) => ctx.db.get(b.opId)))?.isRaisedReserve).toBe(
      true
    )
  })

  it('soon-ending policy rules go to the back of the list so actionable rules claim immediately', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const { t, userId, parentId, k1Session } = await seedAccount()
    await addK2ToAccount(t, userId, k1Session)
    const k2 = await createK2Session(t, userId, parentId, 0)
    const R1 = healthyRule(1, KEY_2)
    const guardedSoon: ResolvedRule = {
      ...healthyRule(3, KEY_1, 'Phone guarded soon'),
      policies: [POLICY],
      policyIds: [1],
      validUntil: 1_040,
    }
    const plainK1 = healthyRule(4, KEY_1, 'Phone plain')
    const rules = [R1, guardedSoon, plainK1]

    // Rule 3 ends at 1040 (<= 1010 + 36 = 1046): expiring rule 3 is refused,
    // and removing rule 4 prepares and claims immediately, closing the account.
    await expect(
      t.mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
        userId,
        sessionId: k2,
        recoveryId: 'rec-soon-back',
        kind: 'backup_expire',
        targetRuleId: 3,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '9401',
        reading: completeReading(1_010, 5, rules),
        ...EST_REM,
        now: NOW + 8_000,
      })
    ).rejects.toThrow(/BACKUP_RULE_ENDING_SOON/)

    const prep4 = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId: k2,
        recoveryId: 'rec-soon-back',
        kind: 'backup_remove',
        targetRuleId: 4,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        ...fixed,
        nonce: '9402',
        reading: completeReading(1_010, 5, rules),
        ...EST_REM,
        now: NOW + 8_500,
      }
    )
    expect(prep4.orderedTargetRuleIds).toEqual([4, 3])

    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: prep4.opId,
      userId,
      sessionId: k2,
      signedEntryB64: buildSignedAuthEntryForTest({
        preparedEntryB64: prep4.preparedEntryB64,
        ruleId: 1,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_2,
      }),
      txHash: 'f4'.repeat(32),
      ...fixed,
      reading: completeReading(1_011, 5, rules),
      now: NOW + 9_000,
      submittedMaxFeeStroops: '100000',
      sponsorBalanceStroops: '900000000',
    })
    const guardAfterClaim = await t.run((ctx) =>
      ctx.db.query('passkeyAccountGuards').first()
    )
    expect(guardAfterClaim?.intakeState).toBe('closed_recovery')
    expect(guardAfterClaim?.recoveryTargetRuleIds).toEqual([4, 3])
  })

  it('plans one follow-up look one ledger after the last soon-ending remaining rule', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const PUB_X =
      '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
    const KEY_X = signerKeyHexFor(PUB_X, 'dW5rbm93bi1rZXktMTIzNDU2Nzg5MDEyMzQ')!
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    try {
      const { t, userId, parentId, k1Session } = await seedAccount()
      await addK2ToAccount(t, userId, k1Session)
      const k2 = await createK2Session(t, userId, parentId, 0)
      const R0 = healthyRule(0, KEY_1)
      const R1 = healthyRule(1, KEY_2)
      const P1: ResolvedRule = {
        ...healthyRule(2, KEY_X, 'Policy 1'),
        policies: [POLICY],
        policyIds: [1],
        validUntil: 1_020,
      }
      const P2: ResolvedRule = {
        ...healthyRule(3, KEY_X, 'Policy 2'),
        policies: [POLICY],
        policyIds: [1],
        validUntil: 1_026,
      }

      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-soon-look',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '9501',
          reading: completeReading(1_005, 4, [R0, R1, P1, P2]),
          ...EST_REM,
          now: NOW + 8_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: 'f5'.repeat(32),
        ...fixed,
        reading: completeReading(1_006, 4, [R0, R1, P1, P2]),
        now: NOW + 9_000,
        submittedMaxFeeStroops: '100000',
        sponsorBalanceStroops: '900000000',
      })

      const beforeJobs = await t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect()).map(
          (j) => j._id
        )
      )
      vi.setSystemTime(NOW + 20_000)
      const landed = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: prep.opId,
          ...fixed,
          reading: completeReading(1_008, 4, [R1, P1, P2]),
          actualFeeStroops: '100000',
          now: NOW + 20_000,
        }
      )
      // Last soon-ending rule expires at 1026 -> 1026 - 1008 + 1 = 19 ledgers = 95 s.
      expect(landed).toMatchObject({
        state: 'more_rules_remain',
        remainingActiveCount: 2,
        nextExpiryLedger: 1_026,
        scheduledExpiryLook: true,
      })
      const addedJobs = await t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter(
            (j) =>
              !beforeJobs.includes(j._id) &&
              j.state.kind === 'pending' &&
              j.name.includes('followUpBackupOp')
          )
          .map((j) => Math.round((j.scheduledTime - Date.now()) / 1_000))
      )
      expect(addedJobs).toEqual([95])

      // One ledger after the last expiry (1027), reconciling opens the account with its cut.
      const opened = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: prep.opId,
          ...fixed,
          reading: completeReading(1_027, 4, [R1, P1, P2]),
          tabNextKeyId: { nextKeyId: 5, readAtLedger: 1_028 },
          now: NOW + 120_000,
        }
      )
      expect(opened).toMatchObject({
        state: 'completed_and_reopened',
        minKeyId: 5,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('plans a look when a second op fails not_landed_kept_closed after the last rule ended or while only soon-ending rules remain', async () => {
    const fixed = { verifierContractId: VERIFIER, expectedWasmHash: WASM_HASH }
    const PUB_X =
      '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
    const KEY_X = signerKeyHexFor(PUB_X, 'dW5rbm93bi1rZXktMTIzNDU2Nzg5MDEyMzQ')!
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    try {
      const { t, userId, parentId, k1Session } = await seedAccount()
      await addK2ToAccount(t, userId, k1Session)
      const k2 = await createK2Session(t, userId, parentId, 0)
      const R0 = healthyRule(0, KEY_1)
      const R1 = healthyRule(1, KEY_2)
      const P2: ResolvedRule = {
        ...healthyRule(2, KEY_X, 'Policy soon'),
        policies: [POLICY],
        policyIds: [1],
        validUntil: 1_020,
      }
      const R3 = healthyRule(3, KEY_X, 'Plain stray')

      // 1. Remove rule 0 first; policy rule 2 (ends at 1020) remains.
      const p1 = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-not-landed-look',
          kind: 'backup_remove',
          targetRuleId: 0,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '9601',
          reading: completeReading(1_005, 4, [R0, R1, P2]),
          ...EST_REM,
          now: NOW + 8_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: p1.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: p1.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: 'f6'.repeat(32),
        ...fixed,
        reading: completeReading(1_006, 4, [R0, R1, P2]),
        now: NOW + 9_000,
        submittedMaxFeeStroops: '100000',
        sponsorBalanceStroops: '900000000',
      })
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: p1.opId,
        ...fixed,
        reading: completeReading(1_008, 4, [R1, P2]),
        actualFeeStroops: '100000',
        now: NOW + 20_000,
      })

      // 2. Claim a second op (`backup_remove`) for rule 2 while rule 2 is still
      //    active at ledger 1009; rule 2 stays in the contract's rule map after
      //    expiring at ledger 1020 so p2 never lands.
      const p2 = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-not-landed-look',
          kind: 'backup_remove',
          targetRuleId: 2,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '9602',
          reading: completeReading(1_009, 4, [R1, P2]),
          ...EST_REM,
          now: NOW + 21_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: p2.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: p2.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: 'f7'.repeat(32),
        ...fixed,
        reading: completeReading(1_010, 4, [R1, P2]),
        now: NOW + 22_000,
        submittedMaxFeeStroops: '100000',
        sponsorBalanceStroops: '900000000',
      })

      // While p2 is open, p1's look returns noop.
      const blocked = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: p1.opId,
          ...fixed,
          reading: completeReading(1_021, 4, [R1, P2]),
          now: NOW + 90_000,
        }
      )
      expect(blocked).toEqual({ state: 'noop' })

      // Case A: p2 fails not_landed_kept_closed at ledger 1071 when P2 (validUntil
      // 1020) has already ended -> schedules an immediate (0 s) follow-up look on p1.
      const jobsBeforeA = await t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect()).map(
          (j) => j._id
        )
      )
      vi.setSystemTime(NOW + 350_000)
      const failedA = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: p2.opId,
          ...fixed,
          reading: completeReading(1_071, 4, [R1, P2]),
          provenAbsentTxHashes: ['f7'.repeat(32)],
          now: NOW + 350_000,
        }
      )
      expect(failedA).toEqual({ state: 'not_landed_kept_closed' })
      const addedA = await t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter(
            (j) =>
              !jobsBeforeA.includes(j._id) &&
              j.state.kind === 'pending' &&
              j.name.includes('followUpBackupOp')
          )
          .map((j) => Math.round((j.scheduledTime - Date.now()) / 1_000))
      )
      expect(addedA).toEqual([0])

      // Case B: another op fails not_landed_kept_closed while only a soon-ending
      // rule (validUntil 1150 at ledger 1134 -> 17 * 5 = 85 s) remains.
      const R3Soon: ResolvedRule = { ...R3, validUntil: 1_150 }
      const p3 = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId,
          sessionId: k2,
          recoveryId: 'rec-not-landed-look',
          kind: 'backup_remove',
          targetRuleId: 3,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          ...fixed,
          nonce: '9603',
          reading: completeReading(1_072, 5, [R1, R3Soon]),
          ...EST_REM,
          now: NOW + 355_000,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: p3.opId,
        userId,
        sessionId: k2,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: p3.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: 'f8'.repeat(32),
        ...fixed,
        reading: completeReading(1_073, 5, [R1, R3Soon]),
        now: NOW + 356_000,
        submittedMaxFeeStroops: '100000',
        sponsorBalanceStroops: '900000000',
      })
      const jobsBeforeB = await t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect()).map(
          (j) => j._id
        )
      )
      vi.setSystemTime(NOW + 700_000)
      const failedB = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: p3.opId,
          ...fixed,
          reading: completeReading(1_134, 5, [R1, R3Soon]),
          provenAbsentTxHashes: ['f8'.repeat(32)],
          now: NOW + 700_000,
        }
      )
      expect(failedB).toEqual({ state: 'not_landed_kept_closed' })
      const addedB = await t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter(
            (j) =>
              !jobsBeforeB.includes(j._id) &&
              j.state.kind === 'pending' &&
              j.name.includes('followUpBackupOp')
          )
          .map((j) => Math.round((j.scheduledTime - Date.now()) / 1_000))
      )
      expect(addedB).toEqual([85])
    } finally {
      vi.useRealTimers()
    }
  })
})
