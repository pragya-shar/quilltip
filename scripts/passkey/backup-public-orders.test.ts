/// <reference types="vite/client" />
/**
 * Step 1 public API & order tests for `convex/passkeyBackupPublic.ts` and
 * `convex/lib/passkey/backupPublicFlow.ts`:
 * - Live `myPasskeys` query returns opaque server handles (never raw
 *   credential IDs), `here`, `tested`, `addedAt`, and live `now` state.
 * - Journey 1A add flow with real WebAuthn registration + proof assertion:
 *   - Works on any live passkey session regardless of session age (live UV=required
 *     passkey approval + server-side WebAuthn UP/UV/type/origin checks protect adds).
 *   - Neutral on-chain rule name `'backup'` (zero user-typed labels).
 * - Proving an `added_unproven` backup key via dedicated `'backupProve'` HMAC
 *   token + fresh healthy `readRules` check.
 * - Journey 2 removal flow:
 *   - Opaque `passkeyId` resolution on server (rejects unknown / raw cred IDs).
 *   - Multi-step `lost` preview (`doneCount: 0`, `totalToday`, `nextUsesEndDate`).
 *   - Automatic `BACKUP_SIM_FAILED` -> `backup_expire` fallback on policy rules.
 *   - Strict surviving-key `unfinishedVariantFromReading` (never claims `only_stay_key`
 *     when a policy, another signer, or another key exists, or read is incomplete).
 *   - Works even while `PASSKEY_BACKUP` is off once 2 keys exist.
 *   - Error scrubbing: internal RPC/config text goes to `logDetail`, never to
 *     the returned `answer`.
 */
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { ActionCtx } from '../../convex/_generated/server'
import {
  openProveToken,
  runBeginProveBackup,
  runCompleteAddProofAndPrepare,
  runCompleteProveBackup,
  runInspectAccount,
  runPrepareRemoval,
  runPreviewRemoval,
  runStartAddBackup,
  runSubmitAdd,
  runSubmitAddCandidate,
  runSubmitRemoval,
  unfinishedVariantFromReading,
  type BackupPublicChainDeps,
  type ChainReadResult,
} from '../../convex/lib/passkey/backupPublicFlow'
import { StrKey } from '@stellar/stellar-sdk'
import {
  backupAddEnabledFor,
  backupClosedStatus,
  parsePasskeyBackupSetting,
} from '../../convex/lib/passkey/backupCut'
import {
  buildSignedAuthEntryForTest,
  verifySignedBackupEntry,
} from '../../convex/lib/passkey/backupSponsor'
import {
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'
import { openSignInChallenge } from '../../convex/lib/passkey/signInChallenge'
import { createCredential, getAssertion } from './authenticator'

const modules = import.meta.glob('../../convex/**/*.*s')

const ORIGIN = 'http://localhost:3000'
const RP_ID = 'localhost'
const PASSPHRASE = 'Test SDF Network ; September 2015'
const ACCOUNT = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE'
const VERIFIER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const POLICY = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')
const NOW = 1_750_000_000_000

const PUB_1 =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const PUB_2 =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const CRED_1 = 'Y3JlZC0xLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const CRED_2 = 'Y3JlZC0yLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const KEY_1 = signerKeyHexFor(PUB_1, CRED_1)!
const KEY_2 = signerKeyHexFor(PUB_2, CRED_2)!

function healthyRule(
  id: number,
  keyHex: string,
  name = 'backup'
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

function policyRule(
  id: number,
  keyHex: string,
  validUntil: number | null = null
): ResolvedRule {
  return {
    id,
    type: 'Default',
    of: [],
    name: `p${id}`,
    validUntil,
    signerIds: [id + 1],
    policyIds: [1],
    signers: [{ kind: 'External', verifier: VERIFIER, keyHex }],
    policies: [POLICY],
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

type T = ReturnType<typeof convexTest>

/** Minimal ActionCtx shim delegating runQuery/runMutation/runAction to convexTest. */
function makeActionCtx(t: T): ActionCtx {
  return {
    runQuery: ((fn: unknown, args: unknown) =>
      (t.query as (f: unknown, a: unknown) => Promise<unknown>)(
        fn,
        args
      )) as ActionCtx['runQuery'],
    runMutation: ((fn: unknown, args: unknown) =>
      (t.mutation as (f: unknown, a: unknown) => Promise<unknown>)(
        fn,
        args
      )) as ActionCtx['runMutation'],
    runAction: ((fn: unknown, args: unknown) =>
      (t.action as (f: unknown, a: unknown) => Promise<unknown>)(
        fn,
        args
      )) as ActionCtx['runAction'],
    scheduler: {
      runAfter: async () => '' as Id<'_scheduled_functions'>,
      runAt: async () => '' as Id<'_scheduled_functions'>,
      cancel: async () => {},
    },
  } as unknown as ActionCtx
}

async function seedPrimaryAccount(now = NOW) {
  const t = convexTest(schema, modules)
  const seeded = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'pub_reader',
      usernameLower: 'pub_reader',
      name: 'Public Reader',
      stellarAddress: ACCOUNT,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      stellarAddressVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: CRED_1,
      publicKey: 'cose-k1',
      publicKeyRaw: PUB_1,
      userHandle: 'uh-k1',
      rpId: RP_ID,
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
        updatedAt: now,
      },
      createdAt: now,
      lastUsedAt: now,
    })
    const sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: now + 3_600_000,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId,
      userId,
      parentId,
      credentialId: CRED_1,
      generation: 0,
      verifiedAt: now,
      expiresAt: now + 3_600_000,
    })
    return { userId, parentId, sessionId }
  })
  return { t, ...seeded }
}

function makeDeps(
  state: {
    now: number
    reading: RulesReading
    logs?: Array<{ source: string; code: string; detail: string }>
  },
  overrides: Partial<BackupPublicChainDeps> = {}
): BackupPublicChainDeps {
  const logs = state.logs ?? []
  let nonce = 9000
  return {
    readAccountRules: async (): Promise<ChainReadResult> => ({
      reading: state.reading,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      sponsorBalanceStroops: '900000000',
    }),
    estimateAddFees: async () => ({
      ok: true,
      estimatedAddFeeStroops: '462942',
      estimatedRentFeeStroops: '2031364',
      estimatedRemovalFeeStroops: '358476',
      unsignedAddStroops: '231471',
      unsignedRemoveStroops: '119492',
      sponsorBalanceStroops: '900000000',
      removalProbeRuleId: 0,
    }),
    estimateRemovalFee: async () => ({
      ok: true,
      estimatedFeeStroops: '358476',
      unsignedFeeStroops: '119492',
      sponsorBalanceStroops: '900000000',
    }),
    submitSignedAdd: async () => ({
      ok: true,
      txHash: 'ab'.repeat(32),
      feeStroops: '120000',
    }),
    submitSignedRemoval: async () => ({
      ok: true,
      txHash: 'cd'.repeat(32),
      feeStroops: '90000',
    }),
    reconcileDrift: async () => ({ state: 'clean' }),
    scheduleRentRenewal: async () => {},
    logDetail: async (line) => {
      logs.push(line)
    },
    now: () => state.now,
    randomNonce: () => String(++nonce),
    env: () => ({
      ...process.env,
      JWT_PRIVATE_KEY: 'test-jwt-secret-key-for-prove-token',
      PASSKEY_RP_ID: RP_ID,
      PASSKEY_ORIGINS: ORIGIN,
    }),
    ...overrides,
  }
}

describe('Step 1 public backup passkey API & orders', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.stubEnv('PASSKEY_BACKUP', 'true')
    vi.stubEnv('SPONSOR_ENABLED', 'true')
    vi.stubEnv('SPONSOR_SEND_STOP', '')
    vi.stubEnv('JWT_PRIVATE_KEY', 'test-jwt-secret-key-for-prove-token')
    vi.stubEnv('PASSKEY_RP_ID', RP_ID)
    vi.stubEnv('PASSKEY_ORIGINS', ORIGIN)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('myPasskeys returns opaque server handles (never raw credentialId) and live now state, or null signed out', async () => {
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    expect(await t.query(api.passkeyBackupPublic.myPasskeys, {})).toBeNull()

    const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
    const initial = (await asUser.query(
      api.passkeyBackupPublic.myPasskeys,
      {}
    ))!
    expect(initial).toEqual({
      addEnabled: true,
      passkeys: [{ id: 'primary', here: true, tested: true, addedAt: NOW }],
      now: null,
    })
    expect(JSON.stringify(initial)).not.toContain(CRED_1)

    // Add 2nd key (unproven) -> opaque DB id, never CRED_1 or CRED_2.
    const rule2Id = await t.run(async (ctx) => {
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      return ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'added_unproven',
        label: 'backup',
        createdAt: NOW + 500,
        updatedAt: NOW + 500,
      })
    })
    const two = (await asUser.query(api.passkeyBackupPublic.myPasskeys, {}))!
    expect(two.passkeys).toHaveLength(2)
    expect(two.passkeys.find((p) => p.here)?.tested).toBe(true)
    expect(two.passkeys.find((p) => !p.here)).toEqual({
      id: String(rule2Id),
      here: false,
      tested: false,
      addedAt: NOW + 500,
    })
    expect(JSON.stringify(two)).not.toContain(CRED_1)
    expect(JSON.stringify(two)).not.toContain(CRED_2)
  })

  it('Journey 1A: allows live sessions older than 10 min to add with neutral on-chain rule name, and proves K2 via dedicated token', async () => {
    const { t, userId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const state = {
      now: NOW + 15 * 60_000, // older than 10 min -> still allowed on live session!
      reading: completeReading(1_000, 1, [healthyRule(0, KEY_1)]),
      logs: [] as Array<{ source: string; code: string; detail: string }>,
    }

    // 1. Live session at minute 15 starts add cleanly (no 10-min sign-in wall).
    const started = await runStartAddBackup(act, id, ORIGIN, makeDeps(state))
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.options.excludeCredentials).toEqual([
      { id: CRED_1, type: 'public-key' },
    ])

    // 2. Complete candidate + proof + prepare + submit on the same session.
    state.now = NOW + 19 * 60_000
    const created = await createCredential({
      challenge: started.options.challenge,
      origin: ORIGIN,
      rpId: RP_ID,
      userHandle: started.options.user.id,
    })
    const cand = await runSubmitAddCandidate(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(created.response),
      },
      makeDeps(state)
    )
    expect(cand.ok).toBe(true)
    if (!cand.ok) return

    const proofResp = await getAssertion(created.credential, {
      challenge: cand.proofChallenge,
      origin: ORIGIN,
      rpId: RP_ID,
    })
    const prep = await runCompleteAddProofAndPrepare(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(proofResp),
      },
      makeDeps(state)
    )
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    // Neutral on-chain rule name — never user-typed text — plus preparedLedger/verifier/network.
    expect(prep.targetName).toBe('backup')
    expect(prep.approverRuleId).toBe(0)
    expect(prep.preparedLedger).toBe(1_000)
    expect(prep.verifierContractId).toBe(VERIFIER)
    expect(prep.network).toBe(PASSPHRASE)
    expect(prep.credentialId).toBe(created.credential.id)

    // Cancel prepared op (as when the user dismisses the approve prompt) and
    // re-prepare the same verified candidate without re-creating or re-checking!
    const cancelledPrep = await t
      .withIdentity({ subject: `${userId}|${sessionId}` })
      .mutation(api.passkeyBackupPublic.cancelPrepared, { opId: prep.opId })
    expect(cancelledPrep).toEqual({ cancelled: true })
    const rePrepped = await runCompleteAddProofAndPrepare(
      act,
      id,
      { enrollmentId: started.enrollmentId },
      makeDeps(state)
    )
    expect(rePrepped.ok).toBe(true)
    if (!rePrepped.ok) return
    expect(rePrepped.targetName).toBe('backup')
    expect(rePrepped.targetSignerKeyHex).toBe(prep.targetSignerKeyHex)
    expect(rePrepped.credentialId).toBe(created.credential.id)

    // Submit add + reconcile K2 onto DB (as live submitSignedBackupAdd does).
    const signedAdd = buildSignedAuthEntryForTest({
      preparedEntryB64: rePrepped.preparedEntryB64,
      ruleId: 0,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_1,
    })
    const submitted = await runSubmitAdd(
      act,
      id,
      { opId: rePrepped.opId, signedEntryB64: signedAdd },
      makeDeps(state, {
        submitSignedAdd: async (args) => {
          await t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
            opId: args.opId,
            userId: args.userId,
            sessionId: args.sessionId,
            signedEntryB64: args.signedEntryB64,
            txHash: 'bb'.repeat(32),
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            reading: state.reading,
            now: state.now,
            sponsorBalanceStroops: '900000000',
          })
          state.reading = completeReading(1_002, 2, [
            healthyRule(0, KEY_1),
            healthyRule(1, prep.targetSignerKeyHex, 'backup'),
          ])
          await t.mutation(internal.passkeyBackupStore.reconcileBackupAdd, {
            opId: args.opId,
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            reading: state.reading,
            actualFeeStroops: '100000',
            now: state.now + 1_000,
          })
          return { ok: true, txHash: 'bb'.repeat(32), feeStroops: '100000' }
        },
      })
    )
    expect(submitted).toEqual({
      ok: true,
      txHash: 'bb'.repeat(32),
      answer: { kind: 'done', action: 'add', onlyStayKeyVerified: false },
    })

    // 4. Prove K2 directly from K1's session (same-device "Test backup passkey"
    // button, without signing out of K1!) via dedicated backupProve token.
    const deps = makeDeps(state)
    const begunProve = await runBeginProveBackup(act, id, ORIGIN, deps)
    expect(begunProve.ok).toBe(true)
    if (!begunProve.ok) return
    expect(begunProve.credentialId).toBe(created.credential.id)

    // Dedicated token MUST be refused by sign-in challenge verifier (no cross-purpose replay).
    await expect(
      openSignInChallenge(deps.env(), begunProve.token, state.now)
    ).rejects.toThrow()
    // And accepted by openProveToken only for the exact session/user/target credential.
    await expect(
      openProveToken(deps.env(), begunProve.token, {
        userId: String(userId),
        sessionId: String(sessionId),
        credentialId: CRED_1, // wrong credential (K1 instead of K2)!
        now: state.now,
      })
    ).rejects.toThrow()

    // Picking K1 instead of K2 in a discoverable prompt is cleanly refused (needs_test).
    const wrongCredResp = await runCompleteProveBackup(
      act,
      id,
      {
        token: begunProve.token,
        responseJson: JSON.stringify({
          ...(await getAssertion(created.credential, {
            challenge: begunProve.challenge,
            origin: ORIGIN,
            rpId: RP_ID,
          })),
          id: CRED_1,
          rawId: CRED_1,
        }),
      },
      deps
    )
    expect(wrongCredResp).toEqual({
      ok: false,
      answer: { kind: 'needs_test' },
    })

    // Presenting K2's real assertion promotes K2 to tested: true!
    const k2Assertion = await getAssertion(created.credential, {
      challenge: begunProve.challenge,
      origin: ORIGIN,
      rpId: RP_ID,
    })
    const proved = await runCompleteProveBackup(
      act,
      id,
      {
        token: begunProve.token,
        responseJson: JSON.stringify(k2Assertion),
      },
      deps
    )
    expect(proved).toEqual({
      ok: true,
      answer: { kind: 'done', action: 'add', onlyStayKeyVerified: false },
    })
    const k1ViewAfterTest = (await t
      .withIdentity({ subject: `${userId}|${sessionId}` })
      .query(api.passkeyBackupPublic.myPasskeys, {}))!
    expect(k1ViewAfterTest.passkeys.find((p) => !p.here)?.tested).toBe(true)
  })

  it('Journey 2: resolves opaque passkeyId, auto-switches policy rule to backup_expire on BACKUP_SIM_FAILED, works with switch off, and scrubs raw RPC errors', async () => {
    const { t, userId, parentId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)

    // Seed two active rules (K1 at 0, K2 at 1) + K2 session, then turn PASSKEY_BACKUP OFF!
    const { k1RuleId, k2Session } = await t.run(async (ctx) => {
      await ctx.db.patch(parentId, { convertedGeneration: 0 })
      await ctx.db.insert('passkeySigners', {
        parentId,
        credentialId: CRED_1,
        publicKey: 'cose-k1',
        publicKeyRaw: PUB_1,
        userHandle: 'uh-k1',
        rpId: RP_ID,
        counter: 1,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        state: 'active',
        createdAt: NOW,
        lastUsedAt: NOW,
      })
      const k1RuleId = await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'proven_usable',
        label: 'backup',
        provenAt: NOW,
        createdAt: NOW + 100,
        updatedAt: NOW + 100,
      })
      await ctx.db.insert('passkeySigners', {
        parentId,
        credentialId: CRED_2,
        publicKey: 'cose-k2',
        publicKeyRaw: PUB_2,
        userHandle: 'uh-k2',
        rpId: RP_ID,
        counter: 1,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        state: 'active',
        createdAt: NOW + 100,
        lastUsedAt: NOW + 100,
      })
      const k2Session = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: NOW + 3_600_000,
      })
      await ctx.db.insert('passkeySessionBindings', {
        sessionId: k2Session,
        userId,
        parentId,
        credentialId: CRED_2,
        generation: 0,
        verifiedAt: NOW + 200,
        expiresAt: NOW + 3_600_000,
      })
      return { k1RuleId, k2Session }
    })
    vi.stubEnv('PASSKEY_BACKUP', '') // Switch OFF — removal MUST still work!

    const k2Id = { userId, sessionId: k2Session }
    const logs: Array<{ source: string; code: string; detail: string }> = []
    // Rule 0 is policy-protected (fails remove_context_rule simulation with BACKUP_SIM_FAILED).
    const state = {
      now: NOW + 500,
      reading: completeReading(2_000, 2, [
        policyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ]),
      logs,
    }
    const policyDeps = makeDeps(state, {
      estimateRemovalFee: async (input) => {
        if (input.kind === 'backup_remove') {
          return {
            ok: false,
            code: 'BACKUP_SIM_FAILED',
            detail: 'Budget ExceededLimit on uninstall secret-rpc-url.internal',
          }
        }
        return {
          ok: true,
          estimatedFeeStroops: '400000',
          unsignedFeeStroops: '133333',
          sponsorBalanceStroops: '900000000',
        }
      },
    })

    // Raw credentialId passed as passkeyId MUST be refused (opaque handle required!).
    const rawCredAttempt = await runPreviewRemoval(
      act,
      k2Id,
      { kind: 'lost', passkeyId: CRED_1 },
      policyDeps
    )
    expect(rawCredAttempt).toEqual({
      ok: false,
      answer: { kind: 'retry_now', lostStillWorks: false },
    })

    // Valid opaque handle -> preview sees nextUsesEndDate: true, doneCount: 0, totalToday: 1.
    const preview = await runPreviewRemoval(
      act,
      k2Id,
      { kind: 'lost', passkeyId: String(k1RuleId) },
      policyDeps
    )
    expect(preview).toMatchObject({
      ok: true,
      targetCount: 1,
      isTakeover: false,
      answer: {
        kind: 'next_step',
        doneCount: 0,
        totalToday: 1,
        remainingTomorrow: 0,
        nextUsesEndDate: true,
      },
    })

    // prepareRemoval automatically switches from backup_remove to backup_expire!
    const prepared = await runPrepareRemoval(
      act,
      k2Id,
      { reason: { kind: 'lost', passkeyId: String(k1RuleId) } },
      policyDeps
    )
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.kind).toBe('backup_expire')
    expect(prepared.targetRuleId).toBe(0)
    expect(prepared.targetValidUntil).toBe(2_036)
    expect(prepared.preparedLedger).toBe(2_000)
    expect(prepared.verifierContractId).toBe(VERIFIER)
    expect(prepared.network).toBe(PASSPHRASE)
    expect(prepared.step.nextUsesEndDate).toBe(true)

    // Cancel prepared op via public mutation works cleanly.
    const cancelled = await t
      .withIdentity({ subject: `${userId}|${k2Session}` })
      .mutation(api.passkeyBackupPublic.cancelPrepared, { opId: prepared.opId })
    expect(cancelled).toEqual({ cancelled: true })

    // Raw internal RPC throw is scrubbed: answer is null (never leaks RPC details),
    // while detail goes strictly to logDetail.
    const throwingDeps = makeDeps(state, {
      readAccountRules: async () => {
        throw new Error('ECONNREFUSED https://internal-rpc-secret.local:8000')
      },
    })
    const scrubbed = await runPrepareRemoval(
      act,
      k2Id,
      { reason: { kind: 'lost', passkeyId: String(k1RuleId) } },
      throwingDeps
    )
    expect(scrubbed).toEqual({ ok: false, answer: null })
    expect(JSON.stringify(scrubbed)).not.toContain('internal-rpc-secret')
    expect(logs.some((l) => l.detail.includes('internal-rpc-secret'))).toBe(
      true
    )

    // inspectAccount on a closed account invokes reconcileDrift and uses fresh chain read.
    await t.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId,
        userId,
        account: ACCOUNT,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        closedByRecoveryId: 'rec-existing',
        recoveryReason: { kind: 'lost', lostCredentialId: CRED_1 },
        recoveryTargetRuleIds: [0],
        landedRemovalsInRecovery: 1,
        updatedAt: NOW,
      })
    )
    let reconciledCalled = false
    const inspected = await runInspectAccount(
      act,
      k2Id,
      makeDeps(state, {
        reconcileDrift: async () => {
          reconciledCalled = true
          return { state: 'drift_detected' }
        },
      })
    )
    expect(reconciledCalled).toBe(true)
    expect(inspected).toMatchObject({
      ok: true,
      onlyStayKeyVerified: false,
      answer: {
        kind: 'unfinished_removal',
        variant: 'other_rule_active',
        costReason: false,
        cause: 'removal',
        mode: 'act',
      },
    })

    // submitRemoval returning pending maps cleanly to waiting (never failed).
    const preparedAgain = await runPrepareRemoval(
      act,
      k2Id,
      { reason: { kind: 'lost', passkeyId: String(k1RuleId) } },
      policyDeps
    )
    expect(preparedAgain.ok).toBe(true)
    if (!preparedAgain.ok) return
    const pendingRes = await runSubmitRemoval(
      act,
      k2Id,
      { opId: preparedAgain.opId, signedEntryB64: 'signed' },
      makeDeps(state, {
        submitSignedRemoval: async (args) => {
          await t.run(async (ctx) => {
            const op = await ctx.db.get(args.opId)
            await ctx.db.patch(args.opId, { status: 'queued' })
            const g = (
              await ctx.db.query('passkeyAccountGuards').collect()
            ).find((x) => x.parentId === parentId)!
            await ctx.db.patch(g._id, {
              closedByRecoveryId: op?.recoveryId,
              recoveryTargetRuleIds: [0],
              landedRemovalsInRecovery: 0,
            })
          })
          return {
            ok: false,
            stage: 'pending',
            code: 'BACKUP_WAITING_TURN',
            queued: true,
          }
        },
      })
    )
    expect(pendingRes).toEqual({ ok: true, answer: { kind: 'waiting' } })
  })

  it('unfinishedVariantFromReading verifies surviving key strictly (including policy-only rule check)', () => {
    const baseOpts = {
      expectedWasmHash: WASM_HASH,
      verifierContractId: VERIFIER,
      stayingPublicKeyRaw: PUB_2,
    }
    // Incomplete or null -> chain_unreadable.
    expect(unfinishedVariantFromReading(null, baseOpts)).toBe(
      'chain_unreadable'
    )
    expect(
      unfinishedVariantFromReading(
        {
          state: 'incomplete',
          ledger: 100,
          next: 2,
          count: 2,
          found: [0],
          missingSigners: [1],
          missingPolicies: [],
        },
        baseOpts
      )
    ).toBe('chain_unreadable')

    // Only staying key, 1 External signer, pinned verifier, NO policy (plus an already-ended rule) -> only_stay_key!
    expect(
      unfinishedVariantFromReading(
        completeReading(2_050, 3, [
          healthyRule(1, KEY_2),
          policyRule(2, KEY_1, 2_049), // strictly ended (< 2050)
        ]),
        baseOpts
      )
    ).toBe('only_stay_key')

    // Policy-only rule with 0 signers -> MUST be other_rule_active!
    expect(
      unfinishedVariantFromReading(
        completeReading(2_050, 3, [
          healthyRule(1, KEY_2),
          {
            id: 2,
            type: 'Default',
            of: [],
            name: 'policyOnly',
            validUntil: null,
            signerIds: [],
            policyIds: [1],
            signers: [],
            policies: [POLICY],
          },
        ]),
        baseOpts
      )
    ).toBe('other_rule_active')

    // Rule of staying key that ALSO has a policy -> MUST be other_rule_active!
    expect(
      unfinishedVariantFromReading(
        completeReading(2_050, 2, [policyRule(1, KEY_2)]),
        baseOpts
      )
    ).toBe('other_rule_active')

    // Ended rule still valid AT exact ledger (validUntil === ledger) -> other_rule_active!
    expect(
      unfinishedVariantFromReading(
        completeReading(2_050, 3, [
          healthyRule(1, KEY_2),
          policyRule(2, KEY_1, 2_050),
        ]),
        baseOpts
      )
    ).toBe('other_rule_active')
  })

  it('covers cancelAddEnrollment, unproven replace -> needs_test, stray preview, and inspectAccount too-many / reopen', async () => {
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const state = {
      now: NOW + 1_000,
      reading: completeReading(1_000, 1, [healthyRule(0, KEY_1)]),
      logs: [] as Array<{ source: string; code: string; detail: string }>,
    }

    // 1. Start add enrollment and cancel via public cancelAddEnrollment mutation.
    const started = await runStartAddBackup(act, id, ORIGIN, makeDeps(state))
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const asK1 = t.withIdentity({ subject: `${userId}|${sessionId}` })
    const cancelled = await asK1.mutation(
      api.passkeyBackupPublic.cancelAddEnrollment,
      { enrollmentId: started.enrollmentId }
    )
    expect(cancelled).toEqual({ cancelled: 1 })
    const cancelledAgain = await asK1.mutation(
      api.passkeyBackupPublic.cancelAddEnrollment,
      { enrollmentId: started.enrollmentId }
    )
    expect(cancelledAgain).toEqual({ cancelled: 0 })

    // 2. Unproven K2 attempting 'replace' gets needs_test (BACKUP_SURVIVOR_UNPROVEN).
    const { k1RuleId, k2Session } = await t.run(async (ctx) => {
      await ctx.db.patch(parentId, { convertedGeneration: 0 })
      await ctx.db.insert('passkeySigners', {
        parentId,
        credentialId: CRED_1,
        publicKey: 'cose-k1',
        publicKeyRaw: PUB_1,
        userHandle: 'uh-k1',
        rpId: RP_ID,
        counter: 1,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        state: 'active',
        createdAt: NOW,
        lastUsedAt: NOW,
      })
      await ctx.db.insert('passkeySigners', {
        parentId,
        credentialId: CRED_2,
        publicKey: 'cose-k2',
        publicKeyRaw: PUB_2,
        userHandle: 'uh-k2',
        rpId: RP_ID,
        counter: 1,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        state: 'active',
        createdAt: NOW + 100,
        lastUsedAt: NOW + 100,
      })
      const k1RuleId = await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'added_unproven',
        label: 'backup',
        createdAt: NOW + 100,
        updatedAt: NOW + 100,
      })
      const k2Session = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: NOW + 3_600_000,
      })
      await ctx.db.insert('passkeySessionBindings', {
        sessionId: k2Session,
        userId,
        parentId,
        credentialId: CRED_2,
        generation: 0,
        verifiedAt: NOW + 200,
        expiresAt: NOW + 3_600_000,
      })
      return { k1RuleId, k2Session }
    })

    const k2Id = { userId, sessionId: k2Session }
    const strayReading = completeReading(2_000, 3, [
      healthyRule(0, KEY_1),
      healthyRule(1, KEY_2),
      policyRule(2, '04' + 'ab'.repeat(64) + '11'.repeat(16)),
    ])
    state.reading = strayReading

    const unprovenReplace = await runPreviewRemoval(
      act,
      k2Id,
      { kind: 'replace', passkeyId: String(k1RuleId) },
      makeDeps(state)
    )
    expect(unprovenReplace).toEqual({
      ok: false,
      answer: { kind: 'needs_test' },
    })

    // 3. Stray preview picks the unknown rule cleanly while keeping both known keys.
    const strayPreview = await runPreviewRemoval(
      act,
      id,
      { kind: 'stray' },
      makeDeps(state)
    )
    expect(strayPreview).toMatchObject({
      ok: true,
      targetCount: 1,
      answer: {
        kind: 'next_step',
        doneCount: 0,
        totalToday: 1,
        remainingTomorrow: 0,
      },
    })

    // 4. inspectAccount reports cannot_here on too-many rules and done(onlyStayKeyVerified: true) on reopen.
    const tooMany = await runInspectAccount(
      act,
      id,
      makeDeps({
        ...state,
        reading: { state: 'too-many', next: 1001 },
      })
    )
    expect(tooMany).toMatchObject({
      ok: true,
      onlyStayKeyVerified: false,
      answer: { kind: 'cannot_here', reason: 'too_many_rules' },
    })

    await t.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId,
        userId,
        account: ACCOUNT,
        intakeState: 'closed_drift',
        closedAt: NOW,
        landedRemovalsInRecovery: 0,
        updatedAt: NOW,
      })
    )
    const reopened = await runInspectAccount(
      act,
      id,
      makeDeps(
        {
          ...state,
          reading: completeReading(2_100, 2, [healthyRule(0, KEY_1)]),
        },
        {
          reconcileDrift: async () => {
            await t.run(async (ctx) => {
              const g = (
                await ctx.db.query('passkeyAccountGuards').collect()
              ).find((x) => x.parentId === parentId)!
              await ctx.db.patch(g._id, { intakeState: 'open' })
            })
            return { state: 'drift_reopened' }
          },
        }
      )
    )
    expect(reopened).toEqual({
      ok: true,
      reconciled: true,
      onlyStayKeyVerified: true,
      hasUnknownActive: false,
      canRemoveAdded: false,
      canTakeOverStray: false,
      answer: { kind: 'done', action: 'remove', onlyStayKeyVerified: true },
    })
  })

  it('supports continue reason across reloads/tabs, matches preview/prepare refusals, handles clean closed_drift with needsReconcile, and never claims lostStillWorks on inspectAccount rate limit', async () => {
    const { t, userId, parentId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)

    // Seed a 2-step lost recovery where K1 is already quarantined after step 1 landed
    // (rule 0 removed, stray rule 2 remains alongside staying K2 rule 1).
    const { k2Session } = await t.run(async (ctx) => {
      await ctx.db.patch(parentId, { convertedGeneration: 1 })
      await ctx.db.insert('passkeySigners', {
        parentId,
        credentialId: CRED_1,
        publicKey: 'cose-k1',
        publicKeyRaw: PUB_1,
        userHandle: 'uh-k1',
        rpId: RP_ID,
        counter: 1,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        state: 'retired',
        createdAt: NOW,
        lastUsedAt: NOW,
      })
      await ctx.db.insert('passkeySigners', {
        parentId,
        credentialId: CRED_2,
        publicKey: 'cose-k2',
        publicKeyRaw: PUB_2,
        userHandle: 'uh-k2',
        rpId: RP_ID,
        counter: 1,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        state: 'active',
        createdAt: NOW + 100,
        lastUsedAt: NOW + 100,
      })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'quarantined',
        quarantinedAt: NOW + 200,
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW + 200,
      })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'proven_usable',
        provenAt: NOW + 100,
        label: 'backup',
        createdAt: NOW + 100,
        updatedAt: NOW + 100,
      })
      const k2Session = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: NOW + 3_600_000,
      })
      await ctx.db.insert('passkeySessionBindings', {
        sessionId: k2Session,
        userId,
        parentId,
        credentialId: CRED_2,
        generation: 1,
        verifiedAt: NOW + 200,
        expiresAt: NOW + 3_600_000,
      })
      await ctx.db.insert('passkeyAccountGuards', {
        parentId,
        userId,
        account: ACCOUNT,
        intakeState: 'closed_recovery',
        closedAt: NOW + 200,
        recoveryStartedAt: NOW + 200,
        closedByRecoveryId: 'rec-2step',
        recoveryApproverCredentialId: CRED_2,
        recoveryReason: { kind: 'lost', lostCredentialId: CRED_1 },
        recoveryTargetRuleIds: [0, 2],
        recoveryRuleReserves: [{ ruleId: 2, reserveStroops: '10000000' }],
        landedRemovalsInRecovery: 1,
        updatedAt: NOW + 300,
      })
      return { k2Session }
    })

    const k2Id = { userId, sessionId: k2Session }
    const asK2 = t.withIdentity({ subject: `${userId}|${k2Session}` })
    // Reloaded sheet sees ONLY K2 (quarantined K1 is absent from myPasskeys).
    const view = (await asK2.query(api.passkeyBackupPublic.myPasskeys, {}))!
    expect(view.passkeys).toHaveLength(1)
    expect(view.passkeys[0]!.here).toBe(true)

    const strayKey = '04' + 'cd'.repeat(64) + '22'.repeat(16)
    const state = {
      now: NOW + 500,
      reading: completeReading(2_010, 3, [
        healthyRule(1, KEY_2),
        healthyRule(2, strayKey, 'stray'),
      ]),
      logs: [] as Array<{ source: string; code: string; detail: string }>,
    }
    const deps = makeDeps(state)

    // Wrong reason ('stray' during a 'lost' recovery): preview AND prepare MUST agree!
    const strayPreview = await runPreviewRemoval(
      act,
      k2Id,
      { kind: 'stray' },
      deps
    )
    const strayPrepare = await runPrepareRemoval(
      act,
      k2Id,
      { reason: { kind: 'stray' } },
      deps
    )
    expect(strayPreview).toEqual({
      ok: false,
      answer: { kind: 'retry_now', lostStillWorks: false },
    })
    expect(strayPrepare).toEqual(strayPreview)

    // { kind: 'continue' } resolves guard.recoveryReason on server -> both preview and prepare succeed!
    const contPreview = await runPreviewRemoval(
      act,
      k2Id,
      { kind: 'continue' },
      deps
    )
    expect(contPreview).toEqual({
      ok: true,
      recoveryId: 'rec-2step',
      targetCount: 1,
      isTakeover: false,
      answer: {
        kind: 'next_step',
        doneCount: 1,
        totalToday: 2,
        remainingTomorrow: 0,
        nextUsesEndDate: false,
      },
    })
    const contPrep = await runPrepareRemoval(
      act,
      k2Id,
      { reason: { kind: 'continue' } },
      deps
    )
    expect(contPrep.ok).toBe(true)
    if (!contPrep.ok) return
    expect(contPrep.recoveryId).toBe('rec-2step')
    expect(contPrep.targetRuleId).toBe(2)
    expect(contPrep.step).toEqual({
      kind: 'next_step',
      doneCount: 1,
      totalToday: 2,
      remainingTomorrow: 0,
      nextUsesEndDate: false,
    })

    // 13th inspectAccount call within 1 minute on closed_recovery -> lostStillWorks MUST be false!
    for (let i = 0; i < 12; i++) {
      const okInspect = await runInspectAccount(act, k2Id, deps)
      expect(okInspect.ok).toBe(true)
    }
    const limitedRecovery = await runInspectAccount(act, k2Id, deps)
    expect(limitedRecovery).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    })

    // Switch guard to closed_drift with ONLY the staying passkey left on chain:
    // both { kind: 'continue' } and { kind: 'stray' } MUST return retry_now + needsReconcile
    // (never cannot_here / last_passkey), and rate-limited inspectAccount still has lostStillWorks: false.
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('passkeyAccountGuards').collect()).find(
        (x) => x.parentId === parentId
      )!
      await ctx.db.patch(g._id, {
        intakeState: 'closed_drift',
        closedByRecoveryId: undefined,
        recoveryReason: undefined,
        recoveryTargetRuleIds: undefined,
        recoveryRuleReserves: undefined,
        landedRemovalsInRecovery: 0,
      })
    })
    state.reading = completeReading(2_020, 3, [healthyRule(1, KEY_2)])
    const driftCont = await runPreviewRemoval(
      act,
      k2Id,
      { kind: 'continue' },
      deps
    )
    const driftStray = await runPreviewRemoval(
      act,
      k2Id,
      { kind: 'stray' },
      deps
    )
    const driftPrep = await runPrepareRemoval(
      act,
      k2Id,
      { reason: { kind: 'continue' } },
      deps
    )
    const expectedReconcile = {
      ok: false,
      answer: {
        kind: 'retry_now',
        lostStillWorks: false,
        needsReconcile: true,
      },
    }
    expect(driftCont).toEqual(expectedReconcile)
    expect(driftStray).toEqual(expectedReconcile)
    expect(driftPrep).toEqual(expectedReconcile)

    const limitedDrift = await runInspectAccount(act, k2Id, deps)
    expect(limitedDrift).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    })
  })

  it('verifySignedBackupEntry and both claim mutations refuse entries missing UP, missing UV, invalid BE/BS, wrong client_data type, disallowed origin, bad sig length, or malformed XDR before sponsoring', async () => {
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const state = {
      now: NOW,
      reading: completeReading(1_000, 1, [healthyRule(0, KEY_1)]),
      logs: [] as Array<{ source: string; code: string; detail: string }>,
    }
    const deps = makeDeps(state)

    // Prepare a real backup_add op.
    const started = await runStartAddBackup(act, id, ORIGIN, deps)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const k2 = await createCredential({
      challenge: started.options.challenge,
      origin: ORIGIN,
      rpId: RP_ID,
      userHandle: started.options.user.id,
    })
    const cand = await runSubmitAddCandidate(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(k2.response),
      },
      deps
    )
    expect(cand.ok).toBe(true)
    if (!cand.ok) return
    const k2Proof = await getAssertion(k2.credential, {
      challenge: cand.proofChallenge,
      origin: ORIGIN,
      rpId: RP_ID,
    })
    const addPrep = await runCompleteAddProofAndPrepare(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(k2Proof),
      },
      deps
    )
    expect(addPrep.ok).toBe(true)
    if (!addPrep.ok) return

    const badVariants: Array<{
      label: string
      over: Parameters<typeof buildSignedAuthEntryForTest>[0] extends infer P
        ? Partial<P>
        : never
      env?: Record<string, string | undefined>
    }> = [
      { label: 'missing UP (UV only = 0x04)', over: { flags: 0x04 } },
      { label: 'missing UV (UP only = 0x01)', over: { flags: 0x01 } },
      { label: 'missing UP and UV (0x00)', over: { flags: 0x00 } },
      { label: 'invalid BE=0 BS=1 (0x15)', over: { flags: 0x15 } },
      {
        label: 'short authenticator_data (36 bytes)',
        over: { authenticatorData: new Uint8Array(36).fill(0x05) },
      },
      {
        label: 'wrong client_data type (webauthn.create)',
        over: { clientDataType: 'webauthn.create' },
      },
      {
        label: 'foreign origin (https://evil.example)',
        over: { origin: 'https://evil.example' },
      },
      {
        label: 'localhost origin refused when SITE_URL is https://quilltip.me',
        over: { origin: 'http://localhost:3000' },
        env: { SITE_URL: 'https://quilltip.me' },
      },
      {
        label: 'bad signature length (63 bytes)',
        over: { sigBytes: new Uint8Array(63).fill(7) },
      },
      {
        label: 'raw 64-byte non-XDR signature payload',
        over: { rawPayloadBytes: new Uint8Array(64).fill(7) },
      },
      {
        label: 'non-JSON client_data',
        over: { clientDataRaw: new TextEncoder().encode('{not-json') },
      },
    ]

    const addOp = (await t.run((ctx) => ctx.db.get(addPrep.opId)))!
    for (const v of badVariants) {
      const badSigned = buildSignedAuthEntryForTest({
        preparedEntryB64: addPrep.preparedEntryB64,
        ruleId: addPrep.approverRuleId,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_1,
        ...v.over,
      })
      expect(
        () =>
          verifySignedBackupEntry({
            preparedEntryB64: addPrep.preparedEntryB64,
            signedEntryB64: badSigned,
            expectedAccount: ACCOUNT,
            expectedNonce: addOp.preparedNonce,
            expectedSignatureExpirationLedger:
              addPrep.signatureExpirationLedger,
            approverRuleId: addPrep.approverRuleId,
            verifierContractId: VERIFIER,
            approverSignerKeyHex: KEY_1,
            ...(v.env ? { env: v.env } : {}),
          }),
        `add verify should refuse: ${v.label}`
      ).toThrow(/BACKUP_BAD_SIGNATURE/)

      if (!v.env) {
        await expect(
          t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
            opId: addPrep.opId,
            userId,
            sessionId,
            signedEntryB64: badSigned,
            txHash: 'ab'.repeat(32),
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            reading: state.reading,
            sponsorBalanceStroops: '900000000',
            now: NOW + 1_000,
          }),
          `claimBackupAddSubmit should refuse: ${v.label}`
        ).rejects.toThrow(/BACKUP_BAD_SIGNATURE/)
      }
    }

    // Production origin accepted when SITE_URL matches.
    const prodSigned = buildSignedAuthEntryForTest({
      preparedEntryB64: addPrep.preparedEntryB64,
      ruleId: addPrep.approverRuleId,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_1,
      origin: 'https://quilltip.me',
    })
    expect(() =>
      verifySignedBackupEntry({
        preparedEntryB64: addPrep.preparedEntryB64,
        signedEntryB64: prodSigned,
        expectedAccount: ACCOUNT,
        expectedNonce: addOp.preparedNonce,
        expectedSignatureExpirationLedger: addPrep.signatureExpirationLedger,
        approverRuleId: addPrep.approverRuleId,
        verifierContractId: VERIFIER,
        approverSignerKeyHex: KEY_1,
        env: { SITE_URL: 'https://quilltip.me' },
      })
    ).not.toThrow()

    // Prepare a real backup_remove op and verify claimBackupRemovalSubmit refuses every bad variant before paying.
    await t.run(async (ctx) => {
      await ctx.db.patch(addPrep.opId, { status: 'cancelled', open: undefined })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'proven_usable',
        label: 'backup',
        provenAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
    })
    const twoKeysReading = completeReading(1_010, 2, [
      healthyRule(0, KEY_1),
      healthyRule(1, KEY_2),
    ])
    const remPrep = await t.mutation(
      internal.passkeyBackupStore.prepareBackupRemoval,
      {
        userId,
        sessionId,
        recoveryId: 'rec-uv-check',
        kind: 'backup_remove',
        targetRuleId: 1,
        reason: { kind: 'lost', lostCredentialId: CRED_2 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '7777',
        reading: twoKeysReading,
        estimatedFeeStroops: '358476',
        sponsorBalanceStroops: '900000000',
        now: NOW + 2_000,
      }
    )
    for (const v of badVariants.filter((x) => !x.env)) {
      const badRemSigned = buildSignedAuthEntryForTest({
        preparedEntryB64: remPrep.preparedEntryB64,
        ruleId: remPrep.approverRuleId,
        verifierContractId: VERIFIER,
        signerKeyHex: KEY_1,
        ...v.over,
      })
      await expect(
        t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
          opId: remPrep.opId,
          userId,
          sessionId,
          signedEntryB64: badRemSigned,
          txHash: 'cd'.repeat(32),
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: twoKeysReading,
          submittedMaxFeeStroops: '45000',
          sponsorBalanceStroops: '900000000',
          now: NOW + 3_000,
        }),
        `claimBackupRemovalSubmit should refuse: ${v.label}`
      ).rejects.toThrow(/BACKUP_BAD_SIGNATURE/)
    }
    // Confirm op stayed untouched ('prepared', never claimed) and guard stayed null.
    expect((await t.run((ctx) => ctx.db.get(remPrep.opId)))?.status).toBe(
      'prepared'
    )
    expect(
      await t.run((ctx) => ctx.db.query('passkeyAccountGuards').first())
    ).toBeNull()
  })

  it('refuses forged backup proof signature, cross-session proof token, unverified/expired/foreign/ended omitted-response add continuation, and rule retired or deleted mid-proof', async () => {
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const state = {
      now: NOW + 1_000,
      reading: completeReading(1_000, 1, [healthyRule(0, KEY_1)]),
      logs: [] as Array<{ source: string; code: string; detail: string }>,
    }

    // Start add and submit K2 candidate (enrollment is now awaiting_proof, NOT verified).
    const started = await runStartAddBackup(act, id, ORIGIN, makeDeps(state))
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const k2Created = await createCredential({
      challenge: started.options.challenge,
      origin: ORIGIN,
      rpId: RP_ID,
      userHandle: started.options.user.id,
    })
    const cand = await runSubmitAddCandidate(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(k2Created.response),
      },
      makeDeps(state)
    )
    expect(cand.ok).toBe(true)
    if (!cand.ok) return

    // Case 3a: responseJson omitted while enrollment is still awaiting_proof -> refused BEFORE any chain/fee read, no op created.
    let earlyReads = 0
    const countReadDeps = (s = state) =>
      makeDeps(s, {
        readAccountRules: async () => {
          earlyReads += 1
          return {
            reading: s.reading,
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            sponsorBalanceStroops: '900000000',
          }
        },
      })
    const omittedUnverified = await runCompleteAddProofAndPrepare(
      act,
      id,
      { enrollmentId: started.enrollmentId },
      countReadDeps()
    )
    expect(omittedUnverified).toEqual({
      ok: false,
      answer: { kind: 'retry_now', lostStillWorks: false },
    })
    expect(earlyReads).toBe(0)
    expect(
      await t.run((ctx) => ctx.db.query('passkeyBackupOps').collect())
    ).toHaveLength(0)

    // Complete proof once -> enrollment becomes verified and prepares op 1.
    const proofResp = await getAssertion(k2Created.credential, {
      challenge: cand.proofChallenge,
      origin: ORIGIN,
      rpId: RP_ID,
    })
    const prep = await runCompleteAddProofAndPrepare(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(proofResp),
      },
      makeDeps(state)
    )
    expect(prep.ok).toBe(true)
    if (!prep.ok) return

    // Cancel prepared op so only enrollment checks decide whether re-prepare is allowed.
    await t
      .withIdentity({ subject: `${userId}|${sessionId}` })
      .mutation(api.passkeyBackupPublic.cancelPrepared, { opId: prep.opId })

    // Case 3b: responseJson omitted when verified enrollment is expired -> refused before any chain read.
    const expiredRes = await runCompleteAddProofAndPrepare(
      act,
      id,
      { enrollmentId: started.enrollmentId },
      countReadDeps({ ...state, now: started.expiresAt })
    )
    expect(expiredRes).toEqual({
      ok: false,
      answer: { kind: 'retry_now', lostStillWorks: false },
    })
    expect(earlyReads).toBe(0)

    // Case 3c: responseJson omitted by another account -> refused.
    const otherAccount = await t.run(async (ctx) => {
      const otherUserId = await ctx.db.insert('users', {
        username: 'other_reader',
        usernameLower: 'other_reader',
        name: 'Other Reader',
        stellarAddress:
          'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K',
        stellarAddressVerifiedNetwork: PASSPHRASE,
        stellarAddressVerifiedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const otherParentId = await ctx.db.insert('passkeyCredentials', {
        userId: otherUserId,
        credentialId: 'b3RoZXItY3JlZC0xMjM0NTY3ODkw',
        publicKey: 'cose-other',
        publicKeyRaw: PUB_2,
        userHandle: 'uh-other',
        rpId: RP_ID,
        counter: 1,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        account: {
          contractId:
            'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K',
          salt: '33'.repeat(32),
          deployer: 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7',
          network: PASSPHRASE,
          stage: 'deployed',
          attempts: 1,
          birthWasmHash: WASM_HASH,
          updatedAt: NOW,
        },
        createdAt: NOW,
        lastUsedAt: NOW,
      })
      const otherSessionId = await ctx.db.insert('authSessions', {
        userId: otherUserId,
        expirationTime: NOW + 3_600_000,
      })
      await ctx.db.insert('passkeySessionBindings', {
        sessionId: otherSessionId,
        userId: otherUserId,
        parentId: otherParentId,
        credentialId: 'b3RoZXItY3JlZC0xMjM0NTY3ODkw',
        generation: 0,
        verifiedAt: NOW,
        expiresAt: NOW + 3_600_000,
      })
      return { userId: otherUserId, sessionId: otherSessionId }
    })
    const foreignRes = await runCompleteAddProofAndPrepare(
      act,
      otherAccount,
      { enrollmentId: started.enrollmentId },
      countReadDeps()
    )
    expect(foreignRes).toEqual({
      ok: false,
      answer: { kind: 'retry_now', lostStillWorks: false },
    })
    expect(earlyReads).toBe(0)

    // Case 3c (same account, different live session): responseJson omitted -> refused.
    const sameUserOtherSession = await t.run(async (ctx) => {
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
    const siblingAddRes = await runCompleteAddProofAndPrepare(
      act,
      { userId, sessionId: sameUserOtherSession },
      { enrollmentId: started.enrollmentId },
      countReadDeps()
    )
    expect(siblingAddRes).toEqual({
      ok: false,
      answer: { kind: 'retry_now', lostStillWorks: false },
    })
    expect(earlyReads).toBe(0)

    // Case 3d: responseJson omitted after the initiator session ended -> refused.
    const endedSessionId = await t.run(async (ctx) => {
      const s = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: NOW + 500, // already expired at state.now = NOW + 1_000
      })
      await ctx.db.insert('passkeySessionBindings', {
        sessionId: s,
        userId,
        parentId,
        credentialId: CRED_1,
        generation: 0,
        verifiedAt: NOW,
        expiresAt: NOW + 500,
      })
      return s
    })
    const endedRes = await runCompleteAddProofAndPrepare(
      act,
      { userId, sessionId: endedSessionId },
      { enrollmentId: started.enrollmentId },
      makeDeps(state)
    )
    expect(endedRes).toEqual({
      ok: false,
      answer: { kind: 'sign_in_again' },
    })

    // Now land K2 as added_unproven so we can test proof security cases 1, 2, and 4.
    const rePrepped = await runCompleteAddProofAndPrepare(
      act,
      id,
      { enrollmentId: started.enrollmentId },
      makeDeps(state)
    )
    expect(rePrepped.ok).toBe(true)
    if (!rePrepped.ok) return
    const signedAdd = buildSignedAuthEntryForTest({
      preparedEntryB64: rePrepped.preparedEntryB64,
      ruleId: 0,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_1,
    })
    const landed = await runSubmitAdd(
      act,
      id,
      { opId: rePrepped.opId, signedEntryB64: signedAdd },
      makeDeps(state, {
        submitSignedAdd: async (args) => {
          await t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
            opId: args.opId,
            userId: args.userId,
            sessionId: args.sessionId,
            signedEntryB64: args.signedEntryB64,
            txHash: 'cc'.repeat(32),
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            reading: state.reading,
            now: state.now,
            sponsorBalanceStroops: '900000000',
          })
          state.reading = completeReading(1_002, 2, [
            healthyRule(0, KEY_1),
            healthyRule(1, rePrepped.targetSignerKeyHex, 'backup'),
          ])
          await t.mutation(internal.passkeyBackupStore.reconcileBackupAdd, {
            opId: args.opId,
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            reading: state.reading,
            actualFeeStroops: '100000',
            now: state.now + 1_000,
          })
          return { ok: true, txHash: 'cc'.repeat(32), feeStroops: '100000' }
        },
      })
    )
    expect(landed.ok).toBe(true)

    const readK2Rule = () =>
      t.run(async (ctx) =>
        (await ctx.db.query('passkeySignerRules').collect()).find(
          (r) => r.credentialId === k2Created.credential.id
        )
      )
    expect((await readK2Rule())?.lifecycle).toBe('added_unproven')

    const deps = makeDeps(state)
    const begun = await runBeginProveBackup(act, id, ORIGIN, deps)
    expect(begun.ok).toBe(true)
    if (!begun.ok) return

    // Case 1: assertion carries K2's exact credential id, but is signed by a different key -> refused, nothing marked.
    const impostor = await createCredential({
      challenge: 'impostor-ch',
      origin: ORIGIN,
      rpId: RP_ID,
      userHandle: 'uh-impostor',
    })
    const forgedAssertion = await getAssertion(k2Created.credential, {
      challenge: begun.challenge,
      origin: ORIGIN,
      rpId: RP_ID,
      signWith: impostor.credential.keys,
    })
    expect(forgedAssertion.id).toBe(k2Created.credential.id)
    const forgedRes = await runCompleteProveBackup(
      act,
      id,
      { token: begun.token, responseJson: JSON.stringify(forgedAssertion) },
      deps
    )
    expect(forgedRes.ok).toBe(false)
    expect((await readK2Rule())?.lifecycle).toBe('added_unproven')

    // Case 2: proof token belonging to another live session of the SAME account -> refused, nothing marked.
    const siblingSessionId = await t.run(async (ctx) => {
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
        verifiedAt: NOW + 500,
        expiresAt: NOW + 3_600_000,
      })
      return s
    })
    await expect(
      openProveToken(deps.env(), begun.token, {
        userId: String(userId),
        sessionId: String(siblingSessionId),
        credentialId: k2Created.credential.id,
        now: state.now,
      })
    ).rejects.toThrow()
    const validK2Assertion = await getAssertion(k2Created.credential, {
      challenge: begun.challenge,
      origin: ORIGIN,
      rpId: RP_ID,
    })
    const wrongSessionRes = await runCompleteProveBackup(
      act,
      { userId, sessionId: siblingSessionId },
      { token: begun.token, responseJson: JSON.stringify(validK2Assertion) },
      deps
    )
    expect(wrongSessionRes.ok).toBe(false)
    expect((await readK2Rule())?.lifecycle).toBe('added_unproven')

    // Case 4a: rule is retired in DB between readAccountRules and markUnprovenBackupTested -> refused, stays retired.
    const retiredMidFlight = await runCompleteProveBackup(
      act,
      id,
      { token: begun.token, responseJson: JSON.stringify(validK2Assertion) },
      makeDeps(state, {
        readAccountRules: async () => {
          await t.run(async (ctx) => {
            const rule = (
              await ctx.db.query('passkeySignerRules').collect()
            ).find((r) => r.credentialId === k2Created.credential.id)!
            await ctx.db.patch(rule._id, {
              lifecycle: 'retired',
              retiredAt: state.now,
            })
          })
          return {
            reading: state.reading,
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            sponsorBalanceStroops: '900000000',
          }
        },
      })
    )
    expect(retiredMidFlight.ok).toBe(false)
    const ruleAfterRetire = await readK2Rule()
    expect(ruleAfterRetire?.lifecycle).toBe('retired')
    expect(ruleAfterRetire?.provenAt).toBeUndefined()

    // Case 4b: rule is deleted (gone) in DB between readAccountRules and markUnprovenBackupTested -> refused, nothing marked.
    await t.run(async (ctx) => {
      const rule = (await ctx.db.query('passkeySignerRules').collect()).find(
        (r) => r.credentialId === k2Created.credential.id
      )!
      await ctx.db.patch(rule._id, {
        lifecycle: 'added_unproven',
        retiredAt: undefined,
      })
    })
    const deletedMidFlight = await runCompleteProveBackup(
      act,
      id,
      { token: begun.token, responseJson: JSON.stringify(validK2Assertion) },
      makeDeps(state, {
        readAccountRules: async () => {
          await t.run(async (ctx) => {
            const rule = (
              await ctx.db.query('passkeySignerRules').collect()
            ).find((r) => r.credentialId === k2Created.credential.id)!
            await ctx.db.delete(rule._id)
          })
          return {
            reading: state.reading,
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            sponsorBalanceStroops: '900000000',
          }
        },
      })
    )
    expect(deletedMidFlight.ok).toBe(false)
    expect(await readK2Rule()).toBeNull()
  })

  it('myPasskeys and inspectAccount report waiting during any in-flight removal/expire step, report unfinished_removal(wait, outside) for outside waits, and previewRemoval rejects pool-exhausted days', async () => {
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
    const state = {
      now: NOW,
      reading: completeReading(1_000, 4, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        policyRule(2, KEY_2),
        policyRule(3, KEY_2),
      ]),
    }

    await t.run(async (ctx) => {
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'proven_usable',
        label: 'backup',
        provenAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
    })

    // 1. Multi-step recovery (step 1 of 3 in flight): balance.session stays 'act',
    // while myPasskeys and inspectAccount report { kind: 'waiting' } for both
    // backup_remove and backup_expire in queued or submitted status, and stay
    // unfinished_removal(act) when only prepared.
    const guardId = await t.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId,
        userId,
        account: ACCOUNT,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        closedByRecoveryId: 'rec-3step',
        landedRemovalsInRecovery: 0,
        recoveryTargetRuleIds: [1, 2, 3],
        recoveryReason: { kind: 'lost', lostCredentialId: CRED_2 },
        recoveryApproverCredentialId: CRED_1,
        updatedAt: NOW,
      })
    )
    const opId = await t.run((ctx) =>
      ctx.db.insert('passkeyBackupOps', {
        parentId,
        userId,
        account: ACCOUNT,
        recoveryId: 'rec-3step',
        kind: 'backup_remove',
        pool: 'recovery',
        day: '2025-06-15',
        open: true,
        approverCredentialId: CRED_1,
        approverRuleId: 0,
        approverSessionId: sessionId,
        targetRuleId: 1,
        preparedEntryB64: 'entry',
        preparedNonce: '11',
        signatureExpirationLedger: 1_060,
        maxTime: Math.floor(NOW / 1000) + 180,
        preparedLedger: 1_000,
        preparedNextId: 4,
        preparedCount: 4,
        maxFeeStroops: '10000000',
        feeState: 'reserved',
        status: 'prepared',
        createdAt: NOW,
        updatedAt: NOW,
      })
    )

    // Prepared (unsent) -> NOT waiting.
    const preparedMy = (await asUser.query(
      api.passkeyBackupPublic.myPasskeys,
      {}
    ))!
    expect(preparedMy.now).toEqual({
      kind: 'unfinished_removal',
      variant: 'chain_unreadable',
      costReason: false,
      cause: 'removal',
      mode: 'act',
    })
    const preparedInspect = await runInspectAccount(
      act,
      id,
      makeDeps(state, {
        reconcileDrift: async () => ({ state: 'drift_detected' }),
      })
    )
    expect(preparedInspect.ok).toBe(true)
    if (preparedInspect.ok) {
      expect(preparedInspect.answer).toEqual({
        kind: 'unfinished_removal',
        variant: 'other_rule_active',
        costReason: false,
        cause: 'removal',
        mode: 'act',
      })
    }

    for (const kind of ['backup_remove', 'backup_expire'] as const) {
      for (const status of ['queued', 'submitted'] as const) {
        await t.run((ctx) => ctx.db.patch(opId, { kind, status }))
        const closedForBalance = await t.run(async (ctx) =>
          backupClosedStatus(ctx, await ctx.db.get(guardId))
        )
        // balance.session / row stays 'act' because 2 more steps remain.
        expect(closedForBalance).toEqual({ mode: 'act', cause: 'removal' })

        const my = (await asUser.query(api.passkeyBackupPublic.myPasskeys, {}))!
        expect(my.now).toEqual({
          kind: 'waiting',
          left: { step: 1, today: 3, tomorrow: 0 },
        })

        const insp = await runInspectAccount(
          act,
          id,
          makeDeps(state, {
            reconcileDrift: async () => ({ state: 'drift_detected' }),
          })
        )
        expect(insp.ok).toBe(true)
        if (insp.ok) {
          expect(insp.answer).toEqual({
            kind: 'waiting',
            left: { step: 1, today: 3, tomorrow: 0 },
          })
          expect(insp.canRemoveAdded).toBe(false)
        }
      }
    }

    // Close the op; now test wait + cause: 'removal' vs wait + cause: 'outside'.
    await t.run((ctx) =>
      ctx.db.patch(opId, { status: 'not_landed', open: undefined })
    )
    const waitId = await t.run((ctx) =>
      ctx.db.insert('passkeyAccountWaits', {
        parentId,
        waitKind: 'rule_expiry',
        updatedAt: NOW,
      })
    )

    // 2a. wait + cause: 'removal' -> { kind: 'waiting' } in both.
    const remWaitMy = (await asUser.query(
      api.passkeyBackupPublic.myPasskeys,
      {}
    ))!
    expect(remWaitMy.now).toEqual({ kind: 'waiting' })
    const remWaitInsp = await runInspectAccount(
      act,
      id,
      makeDeps(state, {
        reconcileDrift: async () => ({ state: 'drift_detected' }),
      })
    )
    expect(remWaitInsp.ok).toBe(true)
    if (remWaitInsp.ok) expect(remWaitInsp.answer).toEqual({ kind: 'waiting' })

    // 2b. wait + cause: 'outside' -> unfinished_removal with mode: 'wait', cause: 'outside'
    // (chain_unreadable in myPasskeys; real variant in inspectAccount).
    await t.run(async (ctx) => {
      await ctx.db.patch(guardId, { intakeState: 'closed_drift' })
      await ctx.db.patch(waitId, { waitKind: 'tab_cut' })
    })
    const outWaitMy = (await asUser.query(
      api.passkeyBackupPublic.myPasskeys,
      {}
    ))!
    expect(outWaitMy.now).toEqual({
      kind: 'unfinished_removal',
      variant: 'chain_unreadable',
      costReason: false,
      cause: 'outside',
      mode: 'wait',
    })

    // Fresh reading with only staying key -> variant 'only_stay_key'.
    state.reading = completeReading(1_010, 4, [healthyRule(0, KEY_1)])
    const outWaitOnlyStay = await runInspectAccount(
      act,
      id,
      makeDeps(state, {
        reconcileDrift: async () => ({ state: 'awaiting_tab_cut_read' }),
      })
    )
    expect(outWaitOnlyStay.ok).toBe(true)
    if (outWaitOnlyStay.ok) {
      expect(outWaitOnlyStay.answer).toEqual({
        kind: 'unfinished_removal',
        variant: 'only_stay_key',
        costReason: false,
        cause: 'outside',
        mode: 'wait',
      })
    }

    // Fresh reading with another active rule -> variant 'other_rule_active'.
    state.reading = completeReading(1_010, 4, [
      healthyRule(0, KEY_1),
      healthyRule(1, KEY_2),
    ])
    const outWaitOther = await runInspectAccount(
      act,
      id,
      makeDeps(state, {
        reconcileDrift: async () => ({ state: 'waiting_practice_grants' }),
      })
    )
    expect(outWaitOther.ok).toBe(true)
    if (outWaitOther.ok) {
      expect(outWaitOther.answer).toEqual({
        kind: 'unfinished_removal',
        variant: 'other_rule_active',
        costReason: false,
        cause: 'outside',
        mode: 'wait',
      })
    }

    // 3. previewRemoval when today's recovery pool is exhausted returns
    // unfinished_removal (closed) or retry_tomorrow (open), never an invalid next_step.
    await t.run(async (ctx) => {
      await ctx.db.delete(waitId)
      await ctx.db.patch(guardId, {
        intakeState: 'closed_recovery',
        landedRemovalsInRecovery: 1,
        recoveryTargetRuleIds: [1, 2],
        recoveryRuleReserves: [],
      })
      await ctx.db.insert('passkeyBackupPoolDays', {
        pool: 'recovery',
        day: new Date(NOW).toISOString().slice(0, 10),
        spentStroops: '100000000000',
      })
    })
    const closedExhausted = await runPreviewRemoval(
      act,
      id,
      { kind: 'continue' },
      makeDeps(state)
    )
    expect(closedExhausted).toEqual({
      ok: false,
      answer: {
        kind: 'unfinished_removal',
        variant: 'other_rule_active',
        costReason: false,
        cause: 'removal',
        mode: 'act',
      },
    })

    await t.run((ctx) => ctx.db.patch(guardId, { intakeState: 'open' }))
    const k2Handle = (await asUser.query(
      api.passkeyBackupPublic.myPasskeys,
      {}
    ))!.passkeys.find((p) => !p.here)!.id
    const openExhausted = await runPreviewRemoval(
      act,
      id,
      { kind: 'lost', passkeyId: k2Handle },
      makeDeps(state)
    )
    expect(openExhausted).toEqual({
      ok: false,
      answer: {
        kind: 'retry_tomorrow',
        context: 'lost',
        lostStillWorks: true,
      },
    })
  })

  it('parses PASSKEY_BACKUP as off, all ("true"), listed C... allowlist, or unreadable (fail-closed on any typo)', () => {
    const acctA = ACCOUNT
    const acctB = StrKey.encodeContract(Buffer.alloc(32, 77))
    const typoA = acctA.slice(0, -1) + (acctA.endsWith('A') ? 'B' : 'A')
    const classicG = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7'

    expect(parsePasskeyBackupSetting({})).toEqual({ state: 'off' })
    expect(parsePasskeyBackupSetting({ PASSKEY_BACKUP: '' })).toEqual({
      state: 'off',
    })
    expect(parsePasskeyBackupSetting({ PASSKEY_BACKUP: '   ' })).toEqual({
      state: 'off',
    })
    expect(parsePasskeyBackupSetting({ PASSKEY_BACKUP: 'true' })).toEqual({
      state: 'all',
    })
    expect(parsePasskeyBackupSetting({ PASSKEY_BACKUP: ' true ' })).toEqual({
      state: 'all',
    })
    expect(backupAddEnabledFor(acctA, { PASSKEY_BACKUP: 'true' })).toBe(true)

    const single = parsePasskeyBackupSetting({ PASSKEY_BACKUP: acctA })
    expect(single.state).toBe('listed')
    if (single.state === 'listed') {
      expect(single.count).toBe(1)
      expect(single.accounts.has(acctA)).toBe(true)
      expect(single.accounts.has(acctB)).toBe(false)
    }
    expect(backupAddEnabledFor(acctA, { PASSKEY_BACKUP: acctA })).toBe(true)
    expect(backupAddEnabledFor(acctB, { PASSKEY_BACKUP: acctA })).toBe(false)

    const multi = parsePasskeyBackupSetting({
      PASSKEY_BACKUP: ` ${acctA} , ${acctB} , ${acctA} `,
    })
    expect(multi.state).toBe('listed')
    if (multi.state === 'listed') expect(multi.count).toBe(2)
    expect(
      backupAddEnabledFor(acctB, { PASSKEY_BACKUP: `${acctA}, ${acctB}` })
    ).toBe(true)

    for (const bad of [
      'TRUE',
      'on',
      'yes',
      'tru',
      `true,${acctA}`,
      `${acctA},`,
      `,${acctA}`,
      `${acctA},,${acctB}`,
      `${acctA}, ${typoA}`,
      typoA,
      classicG,
    ]) {
      expect(parsePasskeyBackupSetting({ PASSKEY_BACKUP: bad })).toEqual({
        state: 'unreadable',
      })
      expect(backupAddEnabledFor(acctA, { PASSKEY_BACKUP: bad })).toBe(false)
      expect(backupAddEnabledFor(acctB, { PASSKEY_BACKUP: bad })).toBe(false)
    }
  })

  it('with switches absent on a normal 1-passkey open account (with or without a foreign key on chain), all public functions perform zero DB writes and zero outside calls', async () => {
    const foreignPub =
      '0488e858380b6f59e03847f6e6f99f773ef24ff1608a6c13301c2cb5218a96be77a78e66e4e73df8df77d33f70a1c78c8f5829cb6f9c7f99e8be7d94a8b7ce2051'
    const foreignKey = signerKeyHexFor(foreignPub, 'Zm9yZWlnbi1rZXktMTIzNA')!

    const snapshotTables = (t: T) =>
      t.run(async (ctx) => {
        const tables = [
          'rateLimits',
          'sessionConfirmations',
          'passkeyBackupEnrollments',
          'passkeyBackupOps',
          'passkeyAccountGuards',
          'passkeyAccountWaits',
          'passkeySignerRules',
          'passkeySigners',
          'passkeyBackupRent',
          'passkeyBackupPoolDays',
          'passkeyBackupFeeRefusals',
          'passkeyBackupOpAlerts',
          'passkeyBackupAlertAcks',
        ] as const
        const out: Record<string, unknown[]> = {}
        for (const name of tables) {
          out[name] = await ctx.db.query(name).collect()
        }
        return out
      })

    for (const withForeignKey of [false, true]) {
      vi.stubEnv('PASSKEY_BACKUP', '')
      vi.stubEnv('PASSKEY_ADD', '')
      vi.stubEnv('SPONSOR_SEND_STOP', '')
      vi.stubEnv('SPONSOR_ENABLED', 'true')

      const { t, userId, sessionId } = await seedPrimaryAccount()
      const act = makeActionCtx(t)
      const id = { userId, sessionId }
      const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
      const state = {
        now: NOW,
        reading: completeReading(
          1_000,
          withForeignKey ? 2 : 1,
          withForeignKey
            ? [healthyRule(0, KEY_1), healthyRule(1, foreignKey, 'stranger')]
            : [healthyRule(0, KEY_1)]
        ),
      }
      let outsideCalls = 0
      const strictDeps = makeDeps(state, {
        readAccountRules: async () => {
          outsideCalls++
          return {
            reading: state.reading,
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            sponsorBalanceStroops: '900000000',
          }
        },
        estimateAddFees: async () => {
          outsideCalls++
          throw new Error('must not estimateAddFees')
        },
        estimateRemovalFee: async () => {
          outsideCalls++
          throw new Error('must not estimateRemovalFee')
        },
        submitSignedAdd: async () => {
          outsideCalls++
          throw new Error('must not submitSignedAdd')
        },
        submitSignedRemoval: async () => {
          outsideCalls++
          throw new Error('must not submitSignedRemoval')
        },
        reconcileDrift: async () => {
          outsideCalls++
          throw new Error('must not reconcileDrift')
        },
        scheduleRentRenewal: async () => {
          outsideCalls++
          throw new Error('must not scheduleRentRenewal')
        },
        logDetail: async () => {
          outsideCalls++
          throw new Error('must not logDetail')
        },
      })

      const before = await snapshotTables(t)

      // 1. User summary & myPasskeys hide backup surface.
      const me = (await asUser.query(api.users.getCurrentUser, {}))!
      expect('passkeyBackup' in me).toBe(false)
      expect(
        await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
      ).toBeNull()

      // 2. Every public action & mutation refuses with zero writes and zero RPC.
      expect(await runInspectAccount(act, id, strictDeps)).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(await runStartAddBackup(act, id, ORIGIN, strictDeps)).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(
        await runSubmitAddCandidate(
          act,
          id,
          {
            enrollmentId: 'fake' as Id<'passkeyBackupEnrollments'>,
            responseJson: '{}',
          },
          strictDeps
        )
      ).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(
        await runCompleteAddProofAndPrepare(
          act,
          id,
          { enrollmentId: 'fake' as Id<'passkeyBackupEnrollments'> },
          strictDeps
        )
      ).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(
        await runSubmitAdd(
          act,
          id,
          { opId: 'fake' as Id<'passkeyBackupOps'>, signedEntryB64: 'x' },
          strictDeps
        )
      ).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(
        await runPreviewRemoval(act, id, { kind: 'stray' }, strictDeps)
      ).toEqual({
        ok: false,
        answer: {
          kind: 'retry_later',
          context: 'stray',
          lostStillWorks: false,
        },
      })
      expect(
        await runPrepareRemoval(
          act,
          id,
          { reason: { kind: 'stray' } },
          strictDeps
        )
      ).toEqual({
        ok: false,
        answer: {
          kind: 'retry_later',
          context: 'stray',
          lostStillWorks: false,
        },
      })
      expect(
        await runSubmitRemoval(
          act,
          id,
          { opId: 'fake' as Id<'passkeyBackupOps'>, signedEntryB64: 'x' },
          strictDeps
        )
      ).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(await runBeginProveBackup(act, id, ORIGIN, strictDeps)).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(
        await runCompleteProveBackup(
          act,
          id,
          { token: 'a.b', responseJson: '{}' },
          strictDeps
        )
      ).toEqual({
        ok: false,
        answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
      })
      expect(
        await asUser.mutation(api.passkeyBackupPublic.cancelAddEnrollment, {})
      ).toEqual({ cancelled: 0 })

      const after = await snapshotTables(t)
      expect(after).toEqual(before)
      expect(outsideCalls).toBe(0)
    }
  })

  it('PASSKEY_BACKUP C... allowlist gates add at every step through claim while letting an account removed from the list finish a half-done removal', async () => {
    const otherContract = StrKey.encodeContract(Buffer.alloc(32, 88))
    // 1. Account NOT on allowlist sees nothing and is refused.
    vi.stubEnv('PASSKEY_BACKUP', otherContract)
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
    const state = {
      now: NOW,
      reading: completeReading(1_000, 1, [healthyRule(0, KEY_1)]),
    }
    const deps = makeDeps(state)

    expect(
      'passkeyBackup' in (await asUser.query(api.users.getCurrentUser, {}))!
    ).toBe(false)
    expect(
      await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
    ).toBeNull()
    expect(await runStartAddBackup(act, id, ORIGIN, deps)).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    })

    // 2. Put ACCOUNT on allowlist -> can start add, then remove ACCOUNT from list
    // at EACH step (candidate, proof/prepare, submitAdd, claimBackupAddSubmit) ->
    // every step refuses with BACKUP_OFF ("nothing changed").
    vi.stubEnv('PASSKEY_BACKUP', `${otherContract}, ${ACCOUNT}`)
    expect(
      (await asUser.query(api.users.getCurrentUser, {}))?.passkeyBackup
    ).toEqual({ addEnabled: true, state: 'one' })
    expect(
      (await asUser.query(api.passkeyBackupPublic.myPasskeys, {}))?.addEnabled
    ).toBe(true)

    const started = await runStartAddBackup(act, id, ORIGIN, deps)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const k2 = await createCredential({
      challenge: started.options.challenge,
      origin: ORIGIN,
      rpId: RP_ID,
      userHandle: started.options.user.id,
    })

    // Turn off before submitAddCandidate -> refused.
    vi.stubEnv('PASSKEY_BACKUP', otherContract)
    expect(
      await runSubmitAddCandidate(
        act,
        id,
        {
          enrollmentId: started.enrollmentId,
          responseJson: JSON.stringify(k2.response),
        },
        deps
      )
    ).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    })

    // Re-allow for submitAddCandidate, then remove before completeAddProofAndPrepare -> refused.
    vi.stubEnv('PASSKEY_BACKUP', ACCOUNT)
    const cand = await runSubmitAddCandidate(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(k2.response),
      },
      deps
    )
    expect(cand.ok).toBe(true)
    if (!cand.ok) return
    const k2Proof = await getAssertion(k2.credential, {
      challenge: cand.proofChallenge,
      origin: ORIGIN,
      rpId: RP_ID,
    })
    vi.stubEnv('PASSKEY_BACKUP', '')
    expect(
      await runCompleteAddProofAndPrepare(
        act,
        id,
        {
          enrollmentId: started.enrollmentId,
          responseJson: JSON.stringify(k2Proof),
        },
        deps
      )
    ).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    })

    // Re-allow for prepare, then remove before submitAdd AND direct claimBackupAddSubmit -> both refused.
    vi.stubEnv('PASSKEY_BACKUP', ACCOUNT)
    const prepped = await runCompleteAddProofAndPrepare(
      act,
      id,
      {
        enrollmentId: started.enrollmentId,
        responseJson: JSON.stringify(k2Proof),
      },
      deps
    )
    expect(prepped.ok).toBe(true)
    if (!prepped.ok) return
    const signedAdd = buildSignedAuthEntryForTest({
      preparedEntryB64: prepped.preparedEntryB64,
      ruleId: prepped.approverRuleId,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_1,
    })
    vi.stubEnv('PASSKEY_BACKUP', otherContract)
    expect(
      await runSubmitAdd(
        act,
        id,
        { opId: prepped.opId, signedEntryB64: signedAdd },
        deps
      )
    ).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    })
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
        opId: prepped.opId,
        userId,
        sessionId,
        signedEntryB64: signedAdd,
        txHash: 'aa'.repeat(32),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: state.reading,
        sponsorBalanceStroops: '900000000',
        now: NOW + 1_000,
      })
    ).rejects.toThrow(/BACKUP_OFF/)

    // 3. An account taken OFF the list while its removal is half done can still finish it.
    await t.run(async (ctx) => {
      await ctx.db.patch(prepped.opId, { status: 'cancelled', open: undefined })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'quarantined',
        label: 'backup',
        quarantinedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('passkeyAccountGuards', {
        parentId,
        userId,
        account: ACCOUNT,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        closedByRecoveryId: 'rec-half',
        landedRemovalsInRecovery: 1,
        recoveryTargetRuleIds: [1, 2],
        recoveryReason: { kind: 'lost', lostCredentialId: CRED_2 },
        recoveryApproverCredentialId: CRED_1,
        recoveryRuleReserves: [{ ruleId: 2, reserveStroops: '10000000' }],
        updatedAt: NOW,
      })
    })
    state.reading = completeReading(1_010, 3, [
      healthyRule(0, KEY_1),
      policyRule(2, KEY_2),
    ])
    vi.stubEnv('PASSKEY_BACKUP', otherContract) // Account removed from allowlist!
    expect(
      (await asUser.query(api.users.getCurrentUser, {}))?.passkeyBackup
    ).toEqual({
      addEnabled: false,
      state: 'closed_removal',
      closedMode: 'act',
    })
    expect(
      await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
    ).not.toBeNull()
    const contPrev = await runPreviewRemoval(
      act,
      id,
      { kind: 'continue' },
      deps
    )
    expect(contPrev.ok).toBe(true)
    const contPrep = await runPrepareRemoval(
      act,
      id,
      { reason: { kind: 'continue' } },
      deps
    )
    expect(contPrep.ok).toBe(true)
  })

  it('derives recoveryId strictly server-side on continuation and rate-limits previewRemoval/prepareRemoval with a separate wider continuation bucket', async () => {
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const state = {
      now: NOW,
      reading: completeReading(1_000, 3, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        policyRule(2, KEY_2),
      ]),
    }
    let rpcReads = 0
    const deps = makeDeps(state, {
      readAccountRules: async () => {
        rpcReads++
        return {
          reading: state.reading,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          sponsorBalanceStroops: '900000000',
        }
      },
    })

    const rule2Id = await t.run(async (ctx) => {
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      return ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'proven_usable',
        label: 'backup',
        provenAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
    })

    // 1. Exhaust fresh previewRemoval (12/10 min) and fresh prepareRemoval (12/10 min) ->
    // 13th call refuses BEFORE RPC with retry_later (lostStillWorks: true for lost).
    for (let i = 0; i < 12; i++) {
      const p = await runPreviewRemoval(
        act,
        id,
        { kind: 'lost', passkeyId: String(rule2Id) },
        deps
      )
      expect(p.ok).toBe(true)
    }
    const readsBefore13Preview = rpcReads
    const preview13 = await runPreviewRemoval(
      act,
      id,
      { kind: 'lost', passkeyId: String(rule2Id) },
      deps
    )
    expect(preview13).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'lost', lostStillWorks: true },
    })
    expect(rpcReads).toBe(readsBefore13Preview)

    for (let i = 0; i < 12; i++) {
      const p = await runPrepareRemoval(
        act,
        id,
        { reason: { kind: 'lost', passkeyId: String(rule2Id) } },
        deps
      )
      expect(p.ok).toBe(true)
    }
    const readsBefore13Prepare = rpcReads
    const prepare13 = await runPrepareRemoval(
      act,
      id,
      { reason: { kind: 'lost', passkeyId: String(rule2Id) } },
      deps
    )
    expect(prepare13).toEqual({
      ok: false,
      answer: { kind: 'retry_later', context: 'lost', lostStillWorks: true },
    })
    expect(rpcReads).toBe(readsBefore13Prepare)

    // 2. Now move into an active continuation (step 1 of 2 landed, guard.closedByRecoveryId = 'rec-active').
    // Even though BOTH fresh buckets are exhausted, continuation uses its own wider (60/10 min) bucket!
    await t.run(async (ctx) => {
      for (const op of await ctx.db.query('passkeyBackupOps').collect()) {
        await ctx.db.patch(op._id, { status: 'cancelled', open: undefined })
      }
      await ctx.db.patch(rule2Id, {
        lifecycle: 'quarantined',
        quarantinedAt: NOW,
      })
      await ctx.db.insert('passkeyAccountGuards', {
        parentId,
        userId,
        account: ACCOUNT,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        closedByRecoveryId: 'rec-active',
        landedRemovalsInRecovery: 1,
        recoveryTargetRuleIds: [1, 2],
        recoveryReason: { kind: 'lost', lostCredentialId: CRED_2 },
        recoveryApproverCredentialId: CRED_1,
        recoveryRuleReserves: [{ ruleId: 2, reserveStroops: '10000000' }],
        updatedAt: NOW,
      })
    })
    state.reading = completeReading(1_010, 3, [
      healthyRule(0, KEY_1),
      policyRule(2, KEY_2),
    ])

    const contPrev = await runPreviewRemoval(
      act,
      id,
      { kind: 'continue' },
      deps
    )
    expect(contPrev.ok).toBe(true)
    const contPrep = await runPrepareRemoval(
      act,
      id,
      { reason: { kind: 'continue' } },
      deps
    )
    expect(contPrep.ok).toBe(true)
    if (contPrep.ok) {
      expect(contPrep.recoveryId).toBe('rec-active')
    }

    // 3. Direct store defense-in-depth: prepareBackupRemoval refuses a mismatched recoveryId on continuation.
    await expect(
      t.mutation(internal.passkeyBackupStore.prepareBackupRemoval, {
        userId,
        sessionId,
        recoveryId: 'rec-wrong-stale-tab',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'lost', lostCredentialId: CRED_2 },
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        nonce: '9999',
        reading: state.reading,
        estimatedFeeStroops: '358476',
        sponsorBalanceStroops: '900000000',
        now: NOW + 1_000,
      })
    ).rejects.toThrow(/BACKUP_RECOVERY_SUPERSEDED/)
  })

  it('submitRemoval pending carries waiting.left when approvals remain (today or tomorrow) and omits left on the final step', async () => {
    const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
    const act = makeActionCtx(t)
    const id = { userId, sessionId }
    const state = {
      now: NOW,
      reading: completeReading(1_000, 4, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        policyRule(2, KEY_2),
        policyRule(3, KEY_2),
      ]),
    }

    const rule2Id = await t.run(async (ctx) => {
      await ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_1,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      return ctx.db.insert('passkeySignerRules', {
        parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'proven_usable',
        label: 'backup',
        provenAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
    })

    const prep = await runPrepareRemoval(
      act,
      id,
      { reason: { kind: 'lost', passkeyId: String(rule2Id) } },
      makeDeps(state)
    )
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    const signed = buildSignedAuthEntryForTest({
      preparedEntryB64: prep.preparedEntryB64,
      ruleId: prep.approverRuleId,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_1,
    })

    // Case A: Step 1 of 3 returns stage: 'pending' while queued -> left { step: 1, today: 3, tomorrow: 0 }.
    const pending1 = await runSubmitRemoval(
      act,
      id,
      { opId: prep.opId, signedEntryB64: signed },
      makeDeps(state, {
        submitSignedRemoval: async (args) => {
          await t.mutation(
            internal.passkeyBackupStore.claimBackupRemovalSubmit,
            {
              opId: args.opId,
              userId,
              sessionId,
              signedEntryB64: args.signedEntryB64,
              verifierContractId: VERIFIER,
              expectedWasmHash: WASM_HASH,
              reading: state.reading,
              submittedMaxFeeStroops: '45000',
              sponsorBalanceStroops: '900000000',
              now: NOW + 1_000,
            }
          )
          return {
            ok: false,
            stage: 'pending',
            code: 'BACKUP_WAITING_TURN',
            queued: true,
          }
        },
      })
    )
    expect(pending1).toEqual({
      ok: true,
      answer: { kind: 'waiting', left: { step: 1, today: 3, tomorrow: 0 } },
    })

    // Case B: Step 2 of 2 today with 1 deferred tomorrow -> left { step: 2, today: 2, tomorrow: 1 }.
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('passkeyAccountGuards').first())!
      await ctx.db.patch(g._id, {
        landedRemovalsInRecovery: 1,
        recoveryDeferredRuleIds: [3],
      })
    })
    const pending2 = await runSubmitRemoval(
      act,
      id,
      { opId: prep.opId, signedEntryB64: signed },
      makeDeps(state, {
        submitSignedRemoval: async () => ({
          ok: false,
          stage: 'pending',
          code: 'BACKUP_TX_PENDING',
          txHash: 'ef'.repeat(32),
        }),
      })
    )
    expect(pending2).toEqual({
      ok: true,
      txHash: 'ef'.repeat(32),
      answer: { kind: 'waiting', left: { step: 2, today: 2, tomorrow: 1 } },
    })

    // Case C: Final step (3 of 3, 0 deferred) -> plain { kind: 'waiting' } (no left).
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('passkeyAccountGuards').first())!
      await ctx.db.patch(g._id, {
        landedRemovalsInRecovery: 2,
        recoveryDeferredRuleIds: [],
      })
    })
    const pendingFinal = await runSubmitRemoval(
      act,
      id,
      { opId: prep.opId, signedEntryB64: signed },
      makeDeps(state, {
        submitSignedRemoval: async () => ({
          ok: false,
          stage: 'pending',
          code: 'BACKUP_TX_PENDING',
          txHash: 'fe'.repeat(32),
        }),
      })
    )
    expect(pendingFinal).toEqual({
      ok: true,
      txHash: 'fe'.repeat(32),
      answer: { kind: 'waiting' },
    })

    // Case D: Fail-closed when stored recovery cannot prove finality (target list missing).
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('passkeyAccountGuards').first())!
      await ctx.db.patch(g._id, {
        landedRemovalsInRecovery: 0,
        recoveryTargetRuleIds: undefined,
        recoveryDeferredRuleIds: undefined,
      })
    })
    const pendingUnknown = await runSubmitRemoval(
      act,
      id,
      { opId: prep.opId, signedEntryB64: signed },
      makeDeps(state, {
        submitSignedRemoval: async () => ({
          ok: false,
          stage: 'pending',
          code: 'BACKUP_WAITING_TURN',
          queued: true,
        }),
      })
    )
    expect(pendingUnknown).toEqual({
      ok: true,
      answer: { kind: 'waiting', left: { step: 1, today: 2, tomorrow: 0 } },
    })
  })

  it('inspectAccount.canRemoveAdded is true for 3 keys (2 known + 1 unknown) with stray targeting only the unknown rule, and false when a known passkey got a policy (before and after real reconcileDrift)', async () => {
    const pub3 =
      '0488e858380b6f59e03847f6e6f99f773ef24ff1608a6c13301c2cb5218a96be77a78e66e4e73df8df77d33f70a1c78c8f5829cb6f9c7f99e8be7d94a8b7ce2051'
    const key3 = signerKeyHexFor(pub3, 'c3RyYW5nZXIta2V5LTEyMzQ1')!

    const setupTwoKeys = async () => {
      const seeded = await seedPrimaryAccount()
      const { t, userId, parentId } = seeded
      await t.run(async (ctx) => {
        await ctx.db.patch(parentId, { convertedGeneration: 0 })
        await ctx.db.insert('passkeySigners', {
          parentId,
          credentialId: CRED_1,
          publicKey: 'cose-k1',
          publicKeyRaw: PUB_1,
          userHandle: 'uh-k1',
          rpId: RP_ID,
          counter: 0,
          backupEligible: true,
          backedUp: true,
          aaguid: '00000000-0000-0000-0000-000000000000',
          state: 'active',
          createdAt: NOW,
          lastUsedAt: NOW,
        })
        await ctx.db.insert('passkeySigners', {
          parentId,
          credentialId: CRED_2,
          publicKey: 'cose-k2',
          publicKeyRaw: PUB_2,
          userHandle: 'uh-k2',
          rpId: RP_ID,
          counter: 0,
          backupEligible: true,
          backedUp: true,
          aaguid: '00000000-0000-0000-0000-000000000000',
          state: 'active',
          createdAt: NOW,
          lastUsedAt: NOW,
        })
        await ctx.db.insert('passkeySignerRules', {
          parentId,
          credentialId: CRED_1,
          publicKeyRaw: PUB_1,
          ruleId: 0,
          lifecycle: 'listed',
          label: 'primary',
          createdAt: NOW,
          updatedAt: NOW,
        })
        await ctx.db.insert('passkeySignerRules', {
          parentId,
          credentialId: CRED_2,
          publicKeyRaw: PUB_2,
          ruleId: 1,
          lifecycle: 'proven_usable',
          label: 'backup',
          provenAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        })
        await ctx.db.insert('passkeyAccountGuards', {
          parentId,
          userId,
          account: ACCOUNT,
          intakeState: 'closed_drift',
          closedAt: NOW,
          landedRemovalsInRecovery: 0,
          updatedAt: NOW,
        })
      })
      return seeded
    }

    // 1. Three keys on account (K1 healthy, K2 healthy, unknown K3 at rule 2):
    // canRemoveAdded === true, and stray plan targets ONLY rule 2.
    {
      const { t, userId, sessionId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const id = { userId, sessionId }
      const reading = completeReading(2_000, 3, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        healthyRule(2, key3, 'Stranger'),
      ])
      const deps = makeDeps(
        { now: NOW, reading },
        {
          reconcileDrift: async () =>
            t.mutation(internal.passkeyBackupStore.reconcileDrift, {
              userId,
              verifierContractId: VERIFIER,
              expectedWasmHash: WASM_HASH,
              reading,
              now: NOW,
            }),
        }
      )
      const insp = await runInspectAccount(act, id, deps)
      expect(insp.ok).toBe(true)
      if (insp.ok) {
        expect(insp.hasUnknownActive).toBe(true)
        expect(insp.canRemoveAdded).toBe(true)
      }
      const preview = await runPreviewRemoval(act, id, { kind: 'stray' }, deps)
      expect(preview.ok).toBe(true)
      if (preview.ok) expect(preview.targetCount).toBe(1)
      const prep = await runPrepareRemoval(
        act,
        id,
        { reason: { kind: 'stray' } },
        deps
      )
      expect(prep.ok).toBe(true)
      if (prep.ok) expect(prep.targetRuleId).toBe(2)
    }

    // 2. Known passkey K2 has a policy on its sole rule (rule 1):
    // canRemoveAdded === false BOTH without reconcileDrift (K2 still active) AND
    // after real reconcileDrift (K2 quarantined in closed_drift).
    for (const runRealDrift of [false, true]) {
      const { t, userId, sessionId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const id = { userId, sessionId }
      const reading = completeReading(2_000, 2, [
        healthyRule(0, KEY_1),
        policyRule(1, KEY_2),
      ])
      const deps = makeDeps(
        { now: NOW, reading },
        {
          reconcileDrift: runRealDrift
            ? async () =>
                t.mutation(internal.passkeyBackupStore.reconcileDrift, {
                  userId,
                  verifierContractId: VERIFIER,
                  expectedWasmHash: WASM_HASH,
                  reading,
                  now: NOW,
                })
            : async () => ({ state: 'drift_detected' }),
        }
      )
      const insp = await runInspectAccount(act, id, deps)
      expect(insp.ok).toBe(true)
      if (insp.ok) {
        expect(insp.hasUnknownActive).toBe(true)
        expect(insp.canRemoveAdded).toBe(false)
      }
    }

    // 3. Known passkey K2 given an end date outside Quilltip -> canRemoveAdded === false.
    {
      const { t, userId, sessionId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const id = { userId, sessionId }
      const datedK2: ResolvedRule = {
        ...healthyRule(1, KEY_2),
        validUntil: 900_000,
      }
      const reading = completeReading(2_000, 2, [
        healthyRule(0, KEY_1),
        datedK2,
      ])
      const deps = makeDeps(
        { now: NOW, reading },
        {
          reconcileDrift: async () =>
            t.mutation(internal.passkeyBackupStore.reconcileDrift, {
              userId,
              verifierContractId: VERIFIER,
              expectedWasmHash: WASM_HASH,
              reading,
              now: NOW,
            }),
        }
      )
      const insp = await runInspectAccount(act, id, deps)
      expect(insp.ok).toBe(true)
      if (insp.ok) {
        expect(insp.hasUnknownActive).toBe(true)
        expect(insp.canRemoveAdded).toBe(false)
      }
    }
  })

  it('keeps myPasskeys and inspectAccount readable when a removal or add ends after PASSKEY_BACKUP turns off, while still blocking new adds', async () => {
    const readingOneKey = completeReading(2_100, 2, [healthyRule(0, KEY_1)])

    // 1. After a lost-key removal lands and reopens to 1 key with switch off:
    //    passkeyAccountGuards row exists -> myPasskeys, inspectAccount, and
    //    getCurrentUser stay readable, while startAddBackup is still refused.
    {
      vi.stubEnv('PASSKEY_BACKUP', '')
      const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
      await t.run(async (ctx) => {
        await ctx.db.insert('passkeySignerRules', {
          parentId,
          credentialId: CRED_1,
          publicKeyRaw: PUB_1,
          ruleId: 0,
          lifecycle: 'listed',
          label: 'primary',
          createdAt: NOW,
          updatedAt: NOW,
        })
        await ctx.db.insert('passkeySignerRules', {
          parentId,
          credentialId: CRED_2,
          publicKeyRaw: PUB_2,
          ruleId: 1,
          lifecycle: 'retired',
          label: 'backup',
          retiredAt: NOW,
          createdAt: NOW - 10_000,
          updatedAt: NOW,
        })
        await ctx.db.insert('passkeyAccountGuards', {
          parentId,
          userId,
          account: ACCOUNT,
          intakeState: 'open',
          landedRemovalsInRecovery: 0,
          minKeyId: 1,
          cutAt: NOW,
          updatedAt: NOW,
        })
      })
      const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
      const list = await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
      expect(list).not.toBeNull()
      expect(list?.addEnabled).toBe(false)
      expect(list?.passkeys).toHaveLength(1)
      expect(list?.now).toBeNull()

      const me = await asUser.query(api.users.getCurrentUser, {})
      expect(me?.passkeyBackup).toEqual({ addEnabled: false, state: 'one' })

      const act = makeActionCtx(t)
      const id = { userId, sessionId }
      const deps = makeDeps({ now: NOW, reading: readingOneKey })
      const insp = await runInspectAccount(act, id, deps)
      expect(insp).toEqual({
        ok: true,
        reconciled: false,
        onlyStayKeyVerified: true,
        hasUnknownActive: false,
        canRemoveAdded: false,
        canTakeOverStray: false,
        answer: null,
      })

      const addAttempt = await runStartAddBackup(act, id, ORIGIN, deps)
      expect(addAttempt).toEqual({
        ok: false,
        answer: {
          kind: 'retry_later',
          context: 'add',
          lostStillWorks: false,
        },
      })
    }

    // 2. After an outside stray removal finishes and reopens to 1 key with switch off:
    //    myPasskeys and inspectAccount stay readable.
    {
      vi.stubEnv('PASSKEY_BACKUP', '')
      const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
      await t.run(async (ctx) => {
        await ctx.db.insert('passkeyAccountGuards', {
          parentId,
          userId,
          account: ACCOUNT,
          intakeState: 'open',
          landedRemovalsInRecovery: 0,
          updatedAt: NOW,
        })
      })
      const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
      const list = await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
      expect(list?.addEnabled).toBe(false)
      expect(list?.passkeys).toHaveLength(1)

      const act = makeActionCtx(t)
      const insp = await runInspectAccount(
        act,
        { userId, sessionId },
        makeDeps({ now: NOW, reading: readingOneKey })
      )
      expect(insp.ok).toBe(true)
      if (insp.ok) expect(insp.onlyStayKeyVerified).toBe(true)
    }

    // 3. After an add op ends (not_landed) with the switch turned off and no guard row:
    //    passkeyBackupOps history keeps myPasskeys and inspectAccount readable while
    //    the sheet is open, startAddBackup stays refused, and getCurrentUser omits passkeyBackup.
    {
      vi.stubEnv('PASSKEY_BACKUP', '')
      const { t, userId, parentId, sessionId } = await seedPrimaryAccount()
      await t.run(async (ctx) => {
        await ctx.db.insert('passkeyBackupOps', {
          parentId,
          userId,
          account: ACCOUNT,
          kind: 'backup_add',
          pool: 'add',
          day: '2026-12-28',
          approverCredentialId: CRED_1,
          approverRuleId: 0,
          approverSessionId: sessionId,
          preparedEntryB64: 'AAAA',
          preparedNonce: '1',
          signatureExpirationLedger: 2_060,
          maxTime: Math.floor(NOW / 1000) + 300,
          preparedLedger: 2_000,
          preparedNextId: 1,
          preparedCount: 1,
          maxFeeStroops: '100000',
          feeState: 'absent',
          status: 'not_landed',
          createdAt: NOW - 60_000,
          updatedAt: NOW,
        })
      })
      const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
      const list = await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
      expect(list?.addEnabled).toBe(false)
      expect(list?.passkeys).toHaveLength(1)
      expect(list?.now).toBeNull()

      const me = await asUser.query(api.users.getCurrentUser, {})
      expect(me && 'passkeyBackup' in me).toBe(false)

      const act = makeActionCtx(t)
      const id = { userId, sessionId }
      const deps = makeDeps({ now: NOW, reading: readingOneKey })
      const insp = await runInspectAccount(act, id, deps)
      expect(insp.ok).toBe(true)

      const addAttempt = await runStartAddBackup(act, id, ORIGIN, deps)
      expect(addAttempt.ok).toBe(false)
    }
  })

  it('returns prepareRemoval.names from the stored op reason across lost, lost-targeting-stranger, continue, stray (unknown and duplicate), and replace', async () => {
    const pub3 =
      '0488e858380b6f59e03847f6e6f99f773ef24ff1608a6c13301c2cb5218a96be77a78e66e4e73df8df77d33f70a1c78c8f5829cb6f9c7f99e8be7d94a8b7ce2051'
    const key3 = signerKeyHexFor(pub3, 'c3RyYW5nZXIta2V5LWFzZGY')!

    const setupTwoKeys = async () => {
      const seeded = await seedPrimaryAccount()
      const { t, parentId } = seeded
      const ids = await t.run(async (ctx) => {
        await ctx.db.patch(parentId, { convertedGeneration: 0 })
        await ctx.db.insert('passkeySigners', {
          parentId,
          credentialId: CRED_1,
          publicKey: 'cose-k1',
          publicKeyRaw: PUB_1,
          userHandle: 'uh-k1',
          rpId: RP_ID,
          counter: 0,
          backupEligible: true,
          backedUp: true,
          aaguid: '00000000-0000-0000-0000-000000000000',
          state: 'active',
          createdAt: NOW,
          lastUsedAt: NOW,
        })
        await ctx.db.insert('passkeySigners', {
          parentId,
          credentialId: CRED_2,
          publicKey: 'cose-k2',
          publicKeyRaw: PUB_2,
          userHandle: 'uh-k2',
          rpId: RP_ID,
          counter: 0,
          backupEligible: true,
          backedUp: true,
          aaguid: '00000000-0000-0000-0000-000000000000',
          state: 'active',
          createdAt: NOW,
          lastUsedAt: NOW,
        })
        const k1RuleId = await ctx.db.insert('passkeySignerRules', {
          parentId,
          credentialId: CRED_1,
          publicKeyRaw: PUB_1,
          ruleId: 0,
          lifecycle: 'listed',
          label: 'primary',
          createdAt: NOW,
          updatedAt: NOW,
        })
        const k2RuleId = await ctx.db.insert('passkeySignerRules', {
          parentId,
          credentialId: CRED_2,
          publicKeyRaw: PUB_2,
          ruleId: 1,
          lifecycle: 'proven_usable',
          label: 'backup',
          provenAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        })
        return { k1RuleId, k2RuleId }
      })
      return { ...seeded, ...ids }
    }

    // 1. First step of `lost` targeting K2 -> names matches myPasskeys handle.
    {
      const { t, userId, sessionId, k2RuleId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const id = { userId, sessionId }
      const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
      const list = await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
      const k2Handle = list?.passkeys.find((p) => !p.here)?.id
      expect(k2Handle).toBe(String(k2RuleId))

      const prepHealthy = await runPrepareRemoval(
        act,
        id,
        { reason: { kind: 'lost', passkeyId: String(k2RuleId) } },
        makeDeps({
          now: NOW,
          reading: completeReading(2_000, 2, [
            healthyRule(0, KEY_1),
            healthyRule(1, KEY_2),
          ]),
        })
      )
      expect(prepHealthy.ok).toBe(true)
      if (prepHealthy.ok) {
        expect(prepHealthy.names).toEqual({
          reason: 'lost',
          passkeyId: k2Handle,
        })
      }
    }

    // 2. `lost` when the lost passkey's own rule is already gone on chain and
    //    the first target rule is an unknown stranger rule -> names STILL names
    //    the lost passkey from the stored reason.
    {
      const { t, userId, sessionId, k2RuleId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const prepUnknownTarget = await runPrepareRemoval(
        act,
        { userId, sessionId },
        { reason: { kind: 'lost', passkeyId: String(k2RuleId) } },
        makeDeps({
          now: NOW,
          reading: completeReading(2_000, 3, [
            healthyRule(0, KEY_1),
            healthyRule(2, key3, 'stranger'),
          ]),
        })
      )
      expect(prepUnknownTarget.ok).toBe(true)
      if (prepUnknownTarget.ok) {
        expect(prepUnknownTarget.targetRuleId).toBe(2)
        expect(prepUnknownTarget.names).toEqual({
          reason: 'lost',
          passkeyId: String(k2RuleId),
        })
      }
    }

    // 3. Step 2 via `continue` after step 1 quarantined K2 ->
    //    reason is the stored open recovery reason ('lost'), passkeyId is the
    //    quarantined passkey's handle (which is no longer listed in myPasskeys).
    {
      const { t, userId, parentId, sessionId, k2RuleId } = await setupTwoKeys()
      await t.run(async (ctx) => {
        await ctx.db.patch(k2RuleId, {
          lifecycle: 'quarantined',
          quarantinedAt: NOW,
        })
        await ctx.db.insert('passkeyAccountGuards', {
          parentId,
          userId,
          account: ACCOUNT,
          intakeState: 'closed_recovery',
          closedAt: NOW,
          closedByRecoveryId: 'rec-cont-names',
          recoveryReason: { kind: 'lost', lostCredentialId: CRED_2 },
          recoveryApproverCredentialId: CRED_1,
          recoveryTargetRuleIds: [1, 2],
          recoveryRuleReserves: [{ ruleId: 2, reserveStroops: '10000000' }],
          recoveryReservedDay: '2026-12-28',
          landedRemovalsInRecovery: 1,
          updatedAt: NOW,
        })
      })
      const asUser = t.withIdentity({ subject: `${userId}|${sessionId}` })
      const listedIds = (
        await asUser.query(api.passkeyBackupPublic.myPasskeys, {})
      )?.passkeys.map((p) => p.id)
      expect(listedIds).not.toContain(String(k2RuleId))

      const act = makeActionCtx(t)
      const prepCont = await runPrepareRemoval(
        act,
        { userId, sessionId },
        { reason: { kind: 'continue' } },
        makeDeps({
          now: NOW,
          reading: completeReading(2_010, 3, [
            healthyRule(0, KEY_1),
            policyRule(2, KEY_2),
          ]),
        })
      )
      expect(prepCont.ok).toBe(true)
      if (prepCont.ok) {
        expect(prepCont.names).toEqual({
          reason: 'lost',
          passkeyId: String(k2RuleId),
        })
      }
    }

    // 4. `stray` targeting either an unknown rule or a duplicate healthy rule
    //    of a staying passkey -> { reason: 'stray', passkeyId: null }.
    {
      const { t, userId, sessionId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const prepStray = await runPrepareRemoval(
        act,
        { userId, sessionId },
        { reason: { kind: 'stray' } },
        makeDeps({
          now: NOW,
          reading: completeReading(2_000, 3, [
            healthyRule(0, KEY_1),
            healthyRule(1, KEY_2),
            healthyRule(2, key3, 'stranger'),
          ]),
        })
      )
      expect(prepStray.ok).toBe(true)
      if (prepStray.ok) {
        expect(prepStray.names).toEqual({ reason: 'stray', passkeyId: null })
      }
    }
    {
      const { t, userId, sessionId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const prepDup = await runPrepareRemoval(
        act,
        { userId, sessionId },
        { reason: { kind: 'stray' } },
        makeDeps({
          now: NOW,
          reading: completeReading(2_000, 3, [
            healthyRule(0, KEY_1),
            healthyRule(1, KEY_2),
            healthyRule(2, KEY_2, 'backup-dup'),
          ]),
        })
      )
      expect(prepDup.ok).toBe(true)
      if (prepDup.ok) {
        expect(prepDup.targetRuleId).toBe(1)
        expect(prepDup.names).toEqual({ reason: 'stray', passkeyId: null })
      }
    }

    // 5. `replace` targeting K2 -> { reason: 'replace', passkeyId: String(k2RuleId) }.
    {
      const { t, userId, sessionId, k2RuleId } = await setupTwoKeys()
      const act = makeActionCtx(t)
      const prepReplace = await runPrepareRemoval(
        act,
        { userId, sessionId },
        { reason: { kind: 'replace', passkeyId: String(k2RuleId) } },
        makeDeps({
          now: NOW,
          reading: completeReading(2_000, 2, [
            healthyRule(0, KEY_1),
            healthyRule(1, KEY_2),
          ]),
        })
      )
      expect(prepReplace.ok).toBe(true)
      if (prepReplace.ok) {
        expect(prepReplace.names).toEqual({
          reason: 'replace',
          passkeyId: String(k2RuleId),
        })
      }
    }
  })
})
