/// <reference types="vite/client" />
/**
 * Verifies the Step 1 view fields piggybacked on `balance.session` and
 * `users.getCurrentUser`, plus every `passkeyAccountWaits` write through the
 * real `claimBackupRemovalSubmit`, `reconcileBackupRemoval`, and
 * `reconcileDrift` mutations:
 * - No guard or `open` guard preserves today's exact answer (no `backupClosed`
 *   field; no `passkeyBackup` field on 1-key open accounts when switch is off).
 * - Each closed state (`closed_recovery` / `closed_drift`, `'act'` / `'wait'`)
 *   in both `status: 'none'` and `status: 'open'` answers of `balance.session`.
 * - `'wait'` transitions to `'act'` strictly by a stored row write (never a
 *   clock), including `prepared` ops, superseded-recovery ops, and rules kept
 *   for tomorrow (`recoveryDeferredRuleIds`).
 * - Real reconciler transitions: multi-step `backup_expire` + intervening
 *   `reconcileDrift`, first-of-two `backup_expire` leaving second actionable,
 *   last step `not_landed_kept_closed`, `waiting_practice_grants`,
 *   `awaiting_tab_cut_read`, and clean wait deletion on every reopen/claim so
 *   a subsequent closure never starts with a stale `'wait'`.
 * - Practice first-gift and refill offers disappear while closed and return
 *   once intake reopens, while `started`, `grantsOn`, `grantWaiting`, and
 *   `giftCents` remain intact.
 * - `users.getCurrentUser` keeps `passkeyBackup` visible with `PASSKEY_BACKUP`
 *   off whenever the account has >= 2 keys, an unproven backup, or closed
 *   intake.
 */
import { convexTest } from 'convex-test'
import { StrKey } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { backupClosedStatus } from '../../convex/lib/passkey/backupCut'
import { buildSignedAuthEntryForTest } from '../../convex/lib/passkey/backupSponsor'
import {
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'
import {
  EPOCH,
  LEDGER,
  READER,
  T0,
  modules,
  seed,
  withTabEnv,
} from '../chain/tab-kit'
import { bindFixtureSession } from '../chain/fixtures/passkeySession'

type T = ReturnType<typeof convexTest>
const PASSPHRASE = 'Test SDF Network ; September 2015'
const TREASURY_PUB = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7'
const VERIFIER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const POLICY = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')
const DAY = 86_400_000
const XLM = BigInt(10_000_000)
const NOW = T0
const PUB_1 =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const PUB_2 =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const CRED_1 = 'Y3JlZC0xLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const CRED_2 = 'Y3JlZC0yLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const KEY_1 = signerKeyHexFor(PUB_1, CRED_1)!
const KEY_2 = signerKeyHexFor(PUB_2, CRED_2)!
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

function policyRule(
  id: number,
  validUntil: number | null = null
): ResolvedRule {
  return {
    id,
    type: 'Default',
    of: [],
    name: `x${id}`,
    validUntil,
    signerIds: [id + 1],
    policyIds: [1],
    signers: [{ kind: 'External', verifier: VERIFIER, keyHex: KEY_1 }],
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

function makeCredential(
  userId: Id<'users'>,
  account: string,
  credId: string,
  at = NOW
) {
  return {
    userId,
    credentialId: credId,
    publicKey: 'pk-1',
    publicKeyRaw: PUB_1,
    userHandle: 'handle-1',
    rpId: 'localhost',
    counter: 0,
    backupEligible: true,
    backedUp: true,
    aaguid: '00000000-0000-0000-0000-000000000000',
    account: {
      contractId: account,
      salt: '00'.repeat(32),
      deployer: TREASURY_PUB,
      network: PASSPHRASE,
      stage: 'deployed' as const,
      attempts: 1,
      birthWasmHash: WASM_HASH,
      updatedAt: at,
    },
    createdAt: at,
    lastUsedAt: at,
  }
}

async function seedReadinessAndPrice(t: T, at = NOW) {
  await t.run(async (ctx) => {
    const existingPrice = await ctx.db.query('xlmPriceCache').first()
    if (!existingPrice) {
      await ctx.db.insert('xlmPriceCache', {
        priceUsd: 0.25,
        source: 'test',
        fetchedAt: at,
      })
    }
    for (const service of ['sponsor', 'practice']) {
      const existing = (await ctx.db.query('signerReadiness').collect()).find(
        (r) => r.service === service
      )
      if (!existing) {
        const cap = String(BigInt(1_000) * XLM)
        await ctx.db.insert('signerReadiness', {
          service,
          ready: true,
          readyUntil: at + DAY,
          failed: [],
          warnings: [],
          fingerprint: 'test',
          checkedAt: at,
          ...(service === 'practice'
            ? { grantLimits: { dailyCap: cap, readerCap: cap, keyCap: cap } }
            : {}),
        })
      }
    }
  })
}

async function seedOpenReaderWithLowPractice(t: T) {
  const s = await seed(t)
  const credId = CRED_1
  let parentId!: Id<'passkeyCredentials'>
  let sessionId!: Id<'authSessions'>
  await t.run(async (ctx) => {
    parentId = await ctx.db.insert(
      'passkeyCredentials',
      makeCredential(s.readerId, READER, credId, NOW)
    )
    await ctx.db.insert('authAccounts', {
      userId: s.readerId,
      provider: 'passkey',
      providerAccountId: credId,
    })
    sessionId = await ctx.db.insert('authSessions', {
      userId: s.readerId,
      expirationTime: NOW + DAY,
    })
    const sess = (await ctx.db.get(sessionId))!
    await ctx.db.patch(parentId, { lastUsedAt: sess._creationTime })
    await bindFixtureSession(ctx, sessionId)
    const tab = (await ctx.db.query('tabAccounts').collect()).find(
      (a) => a.userId === s.readerId
    )!
    const gift = String(XLM)
    await ctx.db.patch(tab._id, {
      confirmedBalance: gift,
      gift,
      outstanding: '0',
    })
    const keyRow = (await ctx.db.query('tabSessionKeys').collect()).find(
      (k) => k.tabAccountId === tab._id
    )!
    await ctx.db.patch(keyRow._id, {
      granted: true,
      validUntilLedger: LEDGER + 7 * 17_280,
      spendLimit: gift,
    })
    await ctx.db.insert('practiceCents', {
      userId: s.readerId,
      grantedCents: 500,
      spentCents: 400,
      updatedAt: NOW,
    })
    await ctx.db.insert('practiceGrants', {
      userId: s.readerId,
      reader: READER,
      kind: 'session',
      amount: String(BigInt(5) * XLM),
      cents: 500,
      keyId: keyRow.keyId,
      day: '2026-12-26',
      status: 'sent',
      indexedAt: NOW - 2 * DAY,
      createdAt: NOW - 2 * DAY,
      updatedAt: NOW - 2 * DAY,
    })
  })
  await seedReadinessAndPrice(t, NOW)
  return {
    s,
    parentId,
    credId,
    sessionId,
    reader: t.withIdentity({ subject: `${s.readerId}|${sessionId}` }),
  }
}

async function seedNoneReaderPasskey(t: T) {
  const account = StrKey.encodeContract(Buffer.alloc(32, 42))
  const credId = CRED_1
  let userId!: Id<'users'>
  let parentId!: Id<'passkeyCredentials'>
  let sessionId!: Id<'authSessions'>
  await t.run(async (ctx) => {
    userId = await ctx.db.insert('users', {
      username: 'freshreader',
      name: 'Fresh Reader',
      stellarAddress: account,
      stellarAddressVerifiedAt: NOW,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: NOW,
      updatedAt: NOW,
    })
    parentId = await ctx.db.insert(
      'passkeyCredentials',
      makeCredential(userId, account, credId, NOW)
    )
    await ctx.db.insert('authAccounts', {
      userId,
      provider: 'passkey',
      providerAccountId: credId,
    })
    sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: NOW + DAY,
    })
    const sess = (await ctx.db.get(sessionId))!
    await ctx.db.patch(parentId, { lastUsedAt: sess._creationTime })
    await bindFixtureSession(ctx, sessionId)
    await ctx.db.insert('ledgerMarks', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      latestLedger: LEDGER,
      readAt: NOW,
      stopped: false,
    })
  })
  await seedReadinessAndPrice(t, NOW)
  return {
    userId,
    account,
    parentId,
    credId,
    sessionId,
    reader: t.withIdentity({ subject: `${userId}|${sessionId}` }),
  }
}

async function setWaitRow(
  t: T,
  parentId: Id<'passkeyCredentials'>,
  waitKind: 'rule_expiry' | 'practice_grants' | 'tab_cut' | null
) {
  await t.run(async (ctx) => {
    const existing = (await ctx.db.query('passkeyAccountWaits').collect()).find(
      (w) => w.parentId === parentId
    )
    if (waitKind === null) {
      if (existing) await ctx.db.delete(existing._id)
      return
    }
    if (existing) await ctx.db.patch(existing._id, { waitKind, updatedAt: NOW })
    else
      await ctx.db.insert('passkeyAccountWaits', {
        parentId,
        waitKind,
        updatedAt: NOW,
      })
  })
}

async function setupTwoKeyReconcilerWorld() {
  const t = convexTest(schema, modules)
  const n = await seedNoneReaderPasskey(t)
  const enr = await t.mutation(internal.passkeyBackupStore.beginEnrollment, {
    userId: n.userId,
    sessionId: n.sessionId,
    challenge: 'ch-enr-1',
    origin: 'https://quilltip.org',
    rpId: 'quilltip.org',
    ...EST_ADD,
    now: NOW,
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
        label: 'backup',
        counter: 0,
        backupEligible: false,
        backedUp: false,
        aaguid: '00000000-0000-0000-0000-000000000000',
      },
      proofChallenge: 'proof-ch-2',
      now: NOW + 1_000,
      allowClosedSwitch: true,
    }
  )
  await t.mutation(internal.passkeyBackupStore.completeCandidateProof, {
    enrollmentId: enr.enrollmentId,
    proofChallenge: proof.proofChallenge,
    credentialId: CRED_2,
    now: NOW + 2_000,
    allowClosedSwitch: true,
  })
  const prep = await t.mutation(internal.passkeyBackupStore.prepareBackupAdd, {
    userId: n.userId,
    sessionId: n.sessionId,
    enrollmentId: enr.enrollmentId,
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    nonce: '1001',
    reading: completeReading(1_000, 1, [healthyRule(0, KEY_1)]),
    ...EST_PREP_ADD,
    now: NOW + 3_000,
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
    userId: n.userId,
    sessionId: n.sessionId,
    signedEntryB64: signed,
    txHash: 'aa'.repeat(32),
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    reading: completeReading(1_001, 1, [healthyRule(0, KEY_1)]),
    now: NOW + 4_000,
    sponsorBalanceStroops: '900000000',
    allowClosedSwitch: true,
  })
  const added = await t.mutation(
    internal.passkeyBackupStore.reconcileBackupAdd,
    {
      opId: prep.opId,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: completeReading(1_002, 2, [
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ]),
      actualFeeStroops: '100000',
      now: NOW + 5_000,
    }
  )
  expect(added).toEqual({ state: 'landed', ruleId: 1 })
  const k2Session = await t.run(async (ctx) => {
    const s = await ctx.db.insert('authSessions', {
      userId: n.userId,
      expirationTime: NOW + DAY,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId: s,
      userId: n.userId,
      parentId: n.parentId,
      credentialId: CRED_2,
      generation: 0,
      verifiedAt: NOW + 6_000,
      expiresAt: NOW + DAY,
    })
    return s
  })
  return { t, ...n, k2Session }
}

describe('balance.session backupClosed and users.getCurrentUser passkeyBackup', () => {
  withTabEnv()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.stubEnv('PASSKEY_BACKUP', '')
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
    vi.stubEnv('PRACTICE_TREASURY_PUBLIC_KEY', TREASURY_PUB)
    vi.stubEnv('SPONSOR_ENABLED', 'true')
    vi.stubEnv('SPONSOR_SEND_STOP', '')
    vi.stubEnv('PASSKEY_REGISTRATION', 'open')
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    vi.stubEnv('TAB_PRE_GRANT_WASM', '')
    vi.stubEnv('PRACTICE_READER_DAILY_STROOPS', '2000000000')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('omits backupClosed when there is no guard or guard is open, in both none and open answers', async () => {
    const tNone = convexTest(schema, modules)
    const n = await seedNoneReaderPasskey(tNone)
    const noneBaseline = (await n.reader.query(api.balance.session, {}))!
    expect(noneBaseline.status).toBe('none')
    expect('backupClosed' in noneBaseline).toBe(false)

    await tNone.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId: n.parentId,
        userId: n.userId,
        account: n.account,
        intakeState: 'open',
        landedRemovalsInRecovery: 0,
        updatedAt: NOW,
      })
    )
    const noneOpenGuard = (await n.reader.query(api.balance.session, {}))!
    expect(noneOpenGuard).toEqual(noneBaseline)
    expect('backupClosed' in noneOpenGuard).toBe(false)

    const tOpen = convexTest(schema, modules)
    const o = await seedOpenReaderWithLowPractice(tOpen)
    const openBaseline = (await o.reader.query(api.balance.session, {}))!
    expect(openBaseline.status).toBe('open')
    expect('backupClosed' in openBaseline).toBe(false)

    await tOpen.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId: o.parentId,
        userId: o.s.readerId,
        account: READER,
        intakeState: 'open',
        landedRemovalsInRecovery: 0,
        updatedAt: NOW,
      })
    )
    const openWithOpenGuard = (await o.reader.query(api.balance.session, {}))!
    expect(openWithOpenGuard).toEqual(openBaseline)
    expect('backupClosed' in openWithOpenGuard).toBe(false)
  })

  it('reports act/wait in both none and open answers, enforces prepared/other-recovery/deferred rules, and never depends on the clock', async () => {
    for (const which of ['none', 'open'] as const) {
      const t = convexTest(schema, modules)
      const ctxInfo =
        which === 'none'
          ? await seedNoneReaderPasskey(t)
          : await (async () => {
              const o = await seedOpenReaderWithLowPractice(t)
              return {
                userId: o.s.readerId,
                account: READER,
                parentId: o.parentId,
                credId: o.credId,
                sessionId: o.sessionId,
                reader: o.reader,
              }
            })()

      const guardId = await t.run((ctx) =>
        ctx.db.insert('passkeyAccountGuards', {
          parentId: ctxInfo.parentId,
          userId: ctxInfo.userId,
          account: ctxInfo.account,
          intakeState: 'closed_drift',
          closedAt: NOW,
          landedRemovalsInRecovery: 0,
          updatedAt: NOW,
        })
      )
      let res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.status).toBe(which)
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'outside' })

      await setWaitRow(t, ctxInfo.parentId, 'tab_cut')
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'outside' })

      await setWaitRow(t, ctxInfo.parentId, null)
      await t.run((ctx) =>
        ctx.db.patch(guardId, {
          intakeState: 'closed_recovery',
          closedByRecoveryId: 'rec-active',
          recoveryTargetRuleIds: [0],
          landedRemovalsInRecovery: 0,
        })
      )

      // Rule 1: a `prepared` (unsent) op NEVER causes 'wait'.
      const opId = await t.run((ctx) =>
        ctx.db.insert('passkeyBackupOps', {
          parentId: ctxInfo.parentId,
          userId: ctxInfo.userId,
          account: ctxInfo.account,
          recoveryId: 'rec-active',
          kind: 'backup_remove',
          pool: 'recovery',
          day: '2026-12-28',
          open: true,
          approverCredentialId: ctxInfo.credId,
          approverRuleId: 1,
          approverSessionId: ctxInfo.sessionId,
          targetRuleId: 0,
          preparedEntryB64: 'entry',
          preparedNonce: '1',
          signatureExpirationLedger: LEDGER + 60,
          maxTime: Math.floor(NOW / 1000) + 180,
          preparedLedger: LEDGER,
          preparedNextId: 2,
          preparedCount: 2,
          maxFeeStroops: '10000000',
          feeState: 'reserved',
          status: 'prepared',
          createdAt: NOW,
          updatedAt: NOW,
        })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'removal' })

      // Rule 2: a `submitted` op from a DIFFERENT (superseded) recovery NEVER causes 'wait'.
      await t.run((ctx) =>
        ctx.db.patch(opId, { status: 'submitted', recoveryId: 'rec-old' })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'removal' })

      // Matching recovery + final step submitted -> 'wait'.
      await t.run((ctx) => ctx.db.patch(opId, { recoveryId: 'rec-active' }))
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'removal' })

      // Advancing clock alone NEVER flips 'wait' to 'act'.
      vi.setSystemTime(NOW + 12 * 60 * 60_000)
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'removal' })

      // Rule 3: a rule kept for tomorrow (`recoveryDeferredRuleIds`) means 'act'.
      await t.run((ctx) =>
        ctx.db.patch(guardId, { recoveryDeferredRuleIds: [4] })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'removal' })

      // Clearing deferred rule returns to 'wait'; closing op flips 'wait' -> 'act'.
      await t.run((ctx) =>
        ctx.db.patch(guardId, { recoveryDeferredRuleIds: undefined })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'removal' })

      await t.run((ctx) =>
        ctx.db.patch(opId, { status: 'not_landed', open: undefined })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'removal' })

      vi.setSystemTime(NOW)
    }
  })

  it('real reconcilers maintain passkeyAccountWaits accurately across multi-step expire, daily drift look, practice grants, not-landed, and clean reopen', async () => {
    let nonceSeq = 6000
    const modeOf = (t: T, userId: Id<'users'>) =>
      t.run(async (ctx) => {
        const g = (await ctx.db.query('passkeyAccountGuards').collect()).find(
          (x) => x.userId === userId
        )
        const m = await backupClosedStatus(ctx, g ?? null)
        return m ? `${m.mode}/${m.cause}` : 'open'
      })
    const waitKindOf = (t: T, parentId: Id<'passkeyCredentials'>) =>
      t.run(async (ctx) => {
        const rows = (
          await ctx.db.query('passkeyAccountWaits').collect()
        ).filter((w) => w.parentId === parentId)
        return rows.length === 1 ? rows[0]!.waitKind : null
      })
    const waitRowCount = (t: T, parentId: Id<'passkeyCredentials'>) =>
      t.run(
        async (ctx) =>
          (await ctx.db.query('passkeyAccountWaits').collect()).filter(
            (w) => w.parentId === parentId
          ).length
      )
    const sendStep = async (
      t: T,
      w: { userId: Id<'users'>; k2Session: Id<'authSessions'> },
      kind: 'backup_remove' | 'backup_expire',
      target: number,
      ledger: number,
      next: number,
      rules: ResolvedRule[],
      at: number,
      recoveryId = 'rec-real'
    ) => {
      const prep = await t.mutation(
        internal.passkeyBackupStore.prepareBackupRemoval,
        {
          userId: w.userId,
          sessionId: w.k2Session,
          recoveryId,
          kind,
          targetRuleId: target,
          reason: { kind: 'lost', lostCredentialId: CRED_1 },
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          nonce: String(++nonceSeq),
          reading: completeReading(ledger, next, rules),
          ...EST_REM,
          now: at,
        }
      )
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId: w.userId,
        sessionId: w.k2Session,
        signedEntryB64: buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 1,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_2,
        }),
        txHash: String(nonceSeq).padStart(64, '0'),
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(ledger, next, rules),
        now: at + 1_000,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
      })
      return prep
    }

    // Way 1: 2-step removal (remove 0, expire 2) + intervening daily reconcileDrift
    // preserves 'wait/removal', then waiting_practice_grants -> 'wait/removal',
    // awaiting_tab_cut_read -> 'wait/removal', completed_and_reopened -> 'open'
    // with 0 leftover wait rows!
    {
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      expect(await modeOf(t, userId)).toBe('open')

      const a = await sendStep(
        t,
        w,
        'backup_remove',
        0,
        2_000,
        3,
        [healthyRule(0, KEY_1), healthyRule(1, KEY_2), policyRule(2)],
        NOW + 10_000
      )
      // Step 1 of 2 sent -> 'act' (2nd step still needs user approval).
      expect(await modeOf(t, userId)).toBe('act/removal')

      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: a.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_002, 3, [
          healthyRule(1, KEY_2),
          policyRule(2),
        ]),
        now: NOW + 12_000,
      })
      expect(await modeOf(t, userId)).toBe('act/removal')
      expect(await waitRowCount(t, parentId)).toBe(0)

      const e = await sendStep(
        t,
        w,
        'backup_expire',
        2,
        2_005,
        3,
        [healthyRule(1, KEY_2), policyRule(2)],
        NOW + 13_000
      )
      // Final step 2 of 2 sent -> 'wait'.
      expect(await modeOf(t, userId)).toBe('wait/removal')

      const end = e.targetValidUntil!
      const landedExp = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: e.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_010, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
          ]),
          now: NOW + 40_000,
        }
      )
      expect(landedExp.state).toBe('waiting_rule_expiry')
      expect(await modeOf(t, userId)).toBe('wait/removal')
      expect(await waitRowCount(t, parentId)).toBe(1)

      // An intervening daily reconcileDrift MUST NOT clobber 'wait/removal' to 'act'!
      const driftDuringWait = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_012, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
          ]),
          now: NOW + 50_000,
        }
      )
      expect(driftDuringWait.state).toBe('drift_detected')
      expect(await modeOf(t, userId)).toBe('wait/removal')

      // Insert a pending practice grant -> waiting_practice_grants keeps 'wait/removal'.
      const grantId = await t.run((ctx) =>
        ctx.db.insert('practiceGrants', {
          userId,
          reader: w.account,
          kind: 'gift',
          amount: String(XLM),
          cents: 500,
          day: '2026-12-28',
          status: 'pending',
          createdAt: NOW + 60_000,
          updatedAt: NOW + 60_000,
        })
      )
      const waitGrant = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: e.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(end + 1, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
          ]),
          now: NOW + 190_000,
        }
      )
      expect(waitGrant.state).toBe('waiting_practice_grants')
      expect(await modeOf(t, userId)).toBe('wait/removal')
      expect(await waitKindOf(t, parentId)).toBe('practice_grants')

      await t.run((ctx) => ctx.db.patch(grantId, { status: 'failed' }))
      const waitCut = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: e.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(end + 1, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
          ]),
          now: NOW + 200_000,
        }
      )
      expect(waitCut.state).toBe('awaiting_tab_cut_read')
      expect(await modeOf(t, userId)).toBe('wait/removal')
      expect(await waitKindOf(t, parentId)).toBe('tab_cut')

      const done = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: e.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(end + 1, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
          ]),
          tabNextKeyId: { nextKeyId: 4, readAtLedger: end + 2 },
          now: NOW + 210_000,
        }
      )
      expect(done.state).toBe('completed_and_reopened')
      expect(await modeOf(t, userId)).toBe('open')
      // Crucial: wait row deleted on reopen so a future closure never starts with a stale 'wait'!
      expect(await waitRowCount(t, parentId)).toBe(0)
    }

    // Way 2: First of 2 rules ends via backup_expire while rule 3 is NOT started.
    // Even though reconcileBackupRemoval returns waiting_rule_expiry, mode MUST
    // be 'act/removal' because the reader can approve rule 3 immediately!
    {
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_expire',
        2,
        2_000,
        4,
        [healthyRule(1, KEY_2), policyRule(2), policyRule(3)],
        NOW + 10_000,
        'rec-way2'
      )
      const end = a.targetValidUntil!
      expect(await modeOf(t, userId)).toBe('act/removal')

      const r = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: a.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_004, 4, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
            policyRule(3),
          ]),
          now: NOW + 30_000,
        }
      )
      expect(r.state).toBe('waiting_rule_expiry')
      expect(await modeOf(t, userId)).toBe('act/removal')
      expect(await waitRowCount(t, parentId)).toBe(0)

      // Reader approves rule 3 immediately -> now final step is submitted -> 'wait/removal'.
      await sendStep(
        t,
        w,
        'backup_expire',
        3,
        2_006,
        4,
        [healthyRule(1, KEY_2), policyRule(2, end), policyRule(3)],
        NOW + 40_000,
        'rec-way2'
      )
      expect(await modeOf(t, userId)).toBe('wait/removal')
    }

    // Way 3: Last step fails past signature expiry (not_landed_kept_closed) ->
    // flips cleanly from 'wait/removal' to 'act/removal' with 0 wait rows.
    {
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_remove',
        0,
        2_000,
        3,
        [healthyRule(0, KEY_1), healthyRule(1, KEY_2), policyRule(2)],
        NOW + 10_000,
        'rec-way3'
      )
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: a.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_002, 3, [
          healthyRule(1, KEY_2),
          policyRule(2),
        ]),
        now: NOW + 12_000,
      })
      const b = await sendStep(
        t,
        w,
        'backup_remove',
        2,
        2_005,
        3,
        [healthyRule(1, KEY_2), policyRule(2)],
        NOW + 13_000,
        'rec-way3'
      )
      expect(await modeOf(t, userId)).toBe('wait/removal')

      const failed = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: b.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_200, 3, [
            healthyRule(1, KEY_2),
            policyRule(2),
          ]),
          now: NOW + 900_000,
        }
      )
      expect(failed.state).toBe('not_landed_kept_closed')
      expect(await modeOf(t, userId)).toBe('act/removal')
      expect(await waitRowCount(t, parentId)).toBe(0)
    }

    // Way 4: Drift detected -> clean reading waits on practice grant
    // ('wait/outside', practice_grants) -> awaits tab cut ('wait/outside',
    // tab_cut) -> drift_reopened deletes wait row cleanly.
    {
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const det = await t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_000, 2, [healthyRule(1, KEY_2)]),
        now: NOW + 10_000,
      })
      expect(det.state).toBe('drift_detected')
      expect(await modeOf(t, userId)).toBe('act/outside')

      const grantId = await t.run((ctx) =>
        ctx.db.insert('practiceGrants', {
          userId,
          reader: w.account,
          kind: 'gift',
          amount: String(XLM),
          cents: 500,
          day: '2026-12-28',
          status: 'pending',
          createdAt: NOW + 12_000,
          updatedAt: NOW + 12_000,
        })
      )
      const waitGrant = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_001, 2, [healthyRule(1, KEY_2)]),
          now: NOW + 14_000,
        }
      )
      expect(waitGrant.state).toBe('waiting_practice_grants')
      expect(await modeOf(t, userId)).toBe('wait/outside')
      expect(await waitKindOf(t, parentId)).toBe('practice_grants')

      await t.run((ctx) => ctx.db.patch(grantId, { status: 'failed' }))
      const waitCut = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_001, 2, [healthyRule(1, KEY_2)]),
          now: NOW + 15_000,
        }
      )
      expect(waitCut.state).toBe('awaiting_tab_cut_read')
      expect(await modeOf(t, userId)).toBe('wait/outside')
      expect(await waitKindOf(t, parentId)).toBe('tab_cut')
      expect(await waitRowCount(t, parentId)).toBe(1)

      const reopened = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_001, 2, [healthyRule(1, KEY_2)]),
          tabNextKeyId: { nextKeyId: 2, readAtLedger: 2_002 },
          now: NOW + 20_000,
        }
      )
      expect(reopened.state).toBe('drift_reopened')
      expect(await modeOf(t, userId)).toBe('open')
      expect(await waitRowCount(t, parentId)).toBe(0)
    }

    // Way 5: Claiming a multi-step removal clears any prior wait row, and a
    // non-landed first step reopening/drifting also leaves zero wait rows.
    {
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      await setWaitRow(t, parentId, 'tab_cut')
      const a = await sendStep(
        t,
        w,
        'backup_remove',
        0,
        2_000,
        3,
        [healthyRule(0, KEY_1), healthyRule(1, KEY_2), policyRule(2)],
        NOW + 10_000,
        'rec-way5'
      )
      // Claim MUST clear prior wait row so step 1 of 2 is 'act/removal'.
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')

      // If a stale wait row somehow existed when step 1 expires unlanded,
      // not_landed_drift MUST delete it so the account is 'act/outside'.
      await setWaitRow(t, parentId, 'tab_cut')
      const missed = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: a.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_200, 3, [
            healthyRule(0, KEY_1),
            healthyRule(1, KEY_2),
            policyRule(2),
          ]),
          now: NOW + 900_000,
        }
      )
      expect(missed.state).toBe('not_landed_drift')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/outside')
    }

    // Way 6: Remaining rule already ending within horizon sets 'rule_expiry' on
    // both more_rules_remain and not_landed_kept_closed; if the lost key later
    // strips its own validUntil, reconcileDrift clears the wait back to 'act'.
    {
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_remove',
        0,
        2_000,
        3,
        [healthyRule(0, KEY_1), healthyRule(1, KEY_2), policyRule(2, 2_030)],
        NOW + 10_000,
        'rec-way6a'
      )
      const afterA = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: a.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_002, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, 2_030),
          ]),
          now: NOW + 12_000,
        }
      )
      expect(afterA.state).toBe('more_rules_remain')
      expect(await modeOf(t, userId)).toBe('wait/removal')
      expect(await waitKindOf(t, parentId)).toBe('rule_expiry')

      // Hostile: rule 2 strips its own validUntil -> reconcileDrift MUST clear
      // the wait row so the reader sees 'act/removal' again.
      const stripped = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_010, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, null),
          ]),
          now: NOW + 20_000,
        }
      )
      expect(stripped.state).toBe('drift_detected')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')
    }
    {
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_remove',
        0,
        2_000,
        3,
        [healthyRule(0, KEY_1), healthyRule(1, KEY_2), policyRule(2, 2_090)],
        NOW + 10_000,
        'rec-way6b'
      )
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: a.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_002, 3, [
          healthyRule(1, KEY_2),
          policyRule(2, 2_090),
        ]),
        now: NOW + 12_000,
      })
      const b = await sendStep(
        t,
        w,
        'backup_remove',
        2,
        2_005,
        3,
        [healthyRule(1, KEY_2), policyRule(2, 2_090)],
        NOW + 13_000,
        'rec-way6b'
      )
      // Step 2 expires unlanded at ledger 2_070 (> sigExp 2_065), by which time
      // rule 2 (validUntil 2_090 <= 2_070 + 36) ends within horizon -> 'wait'.
      const missedB = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: b.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_070, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, 2_090),
          ]),
          now: NOW + 350_000,
        }
      )
      expect(missedB.state).toBe('not_landed_kept_closed')
      expect(await waitKindOf(t, parentId)).toBe('rule_expiry')
      expect(await modeOf(t, userId)).toBe('wait/removal')
    }

    // Way 7: `remainingEndingSoonLedger` boundary rules (unknown active rule,
    // rule ending beyond the horizon, and zero remaining rules under WASM
    // mismatch), plus daily drift look clearing wait when a known key is missing,
    // plus `not_landed_kept_closed` setting `tab_cut` when all rules have ended.
    {
      // 7a. Unknown active rule outside recoveryTargetRuleIds prevents
      // `waiting_rule_expiry` and `reconcileDrift` from claiming `'rule_expiry'`.
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_expire',
        2,
        2_000,
        3,
        [healthyRule(1, KEY_2), policyRule(2)],
        NOW + 10_000,
        'rec-way7a'
      )
      const end = a.targetValidUntil!
      const extraUnknown = policyRule(9, null)
      const r = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: a.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_004, 10, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
            extraUnknown,
          ]),
          now: NOW + 20_000,
        }
      )
      expect(r.state).toBe('waiting_rule_expiry')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')

      const driftWithUnknown = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_005, 10, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
            extraUnknown,
          ]),
          now: NOW + 25_000,
        }
      )
      expect(driftWithUnknown.state).toBe('drift_detected')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')
    }
    {
      // 7b. A remaining rule whose non-null `validUntil` lies beyond the
      // expiry-look horizon (`ledger + 111`) does NOT set `'rule_expiry'`.
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_expire',
        2,
        2_000,
        4,
        [healthyRule(1, KEY_2), policyRule(2), policyRule(3, 2_300)],
        NOW + 10_000,
        'rec-way7b'
      )
      const end = a.targetValidUntil!
      const r = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: a.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_004, 4, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
            policyRule(3, 2_300),
          ]),
          now: NOW + 20_000,
        }
      )
      expect(r.state).toBe('waiting_rule_expiry')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')

      const driftBeyondHorizon = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_005, 4, [
            healthyRule(1, KEY_2),
            policyRule(2, end),
            policyRule(3, 2_300),
          ]),
          now: NOW + 25_000,
        }
      )
      expect(driftBeyondHorizon.state).toBe('drift_detected')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')
    }
    {
      // 7c. Zero remaining rules under WASM mismatch MUST NOT count as
      // "all rules ending soon" in `reconcileDrift` (vacuous truth guard).
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_expire',
        2,
        2_000,
        3,
        [healthyRule(1, KEY_2), policyRule(2)],
        NOW + 10_000,
        'rec-way7c'
      )
      const end = a.targetValidUntil!
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: a.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_004, 3, [
          healthyRule(1, KEY_2),
          policyRule(2, end),
        ]),
        now: NOW + 20_000,
      })
      expect(await waitKindOf(t, parentId)).toBe('rule_expiry')

      // After rule 2 ends, zero active target/unknown rules remain, but the
      // account WASM no longer matches -> `drift_detected` MUST clear wait.
      const wasmMismatch: RulesReading = {
        state: 'complete',
        ledger: end + 1,
        next: 3,
        count: 2,
        wasm: 'ff'.repeat(32),
        rules: [healthyRule(1, KEY_2), policyRule(2, end)],
      }
      const driftWasm = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: wasmMismatch,
          now: NOW + 180_000,
        }
      )
      expect(driftWasm.state).toBe('drift_detected')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')
    }
    {
      // 7d. Daily `reconcileDrift` clears `'rule_expiry'` when a known signer
      // goes missing on chain even while an ending rule still lives.
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_expire',
        2,
        2_000,
        3,
        [healthyRule(1, KEY_2), policyRule(2)],
        NOW + 10_000,
        'rec-way7d'
      )
      const end = a.targetValidUntil!
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: a.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_004, 3, [
          healthyRule(1, KEY_2),
          policyRule(2, end),
        ]),
        now: NOW + 20_000,
      })
      expect(await waitKindOf(t, parentId)).toBe('rule_expiry')

      const missingKeyDrift = await t.mutation(
        internal.passkeyBackupStore.reconcileDrift,
        {
          userId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_008, 3, [policyRule(2, end)]),
          now: NOW + 30_000,
        }
      )
      expect(missingKeyDrift.state).toBe('drift_detected')
      expect(await waitRowCount(t, parentId)).toBe(0)
      expect(await modeOf(t, userId)).toBe('act/removal')
    }
    {
      // 7e. `not_landed_kept_closed` when all remaining rules have already
      // ended sets `waitKind: 'tab_cut'` and `mode: 'wait/removal'`.
      const w = await setupTwoKeyReconcilerWorld()
      const { t, userId, parentId } = w
      const a = await sendStep(
        t,
        w,
        'backup_remove',
        0,
        2_000,
        3,
        [healthyRule(0, KEY_1), healthyRule(1, KEY_2), policyRule(2, 2_068)],
        NOW + 10_000,
        'rec-way7e'
      )
      await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
        opId: a.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(2_002, 3, [
          healthyRule(1, KEY_2),
          policyRule(2, 2_068),
        ]),
        now: NOW + 12_000,
      })
      const b = await sendStep(
        t,
        w,
        'backup_remove',
        2,
        2_005,
        3,
        [healthyRule(1, KEY_2), policyRule(2, 2_068)],
        NOW + 13_000,
        'rec-way7e'
      )
      // Step 2 expires unlanded at ledger 2_070 (> sigExp 2_065 AND > rule 2's
      // validUntil 2_068), so every target rule is already cleared.
      const missedAllClear = await t.mutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: b.opId,
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: completeReading(2_070, 3, [
            healthyRule(1, KEY_2),
            policyRule(2, 2_068),
          ]),
          now: NOW + 350_000,
        }
      )
      expect(missedAllClear.state).toBe('not_landed_kept_closed')
      expect(await waitKindOf(t, parentId)).toBe('tab_cut')
      expect(await modeOf(t, userId)).toBe('wait/removal')
    }
  })

  it('suppresses practice first-gift and refill offers while closed and restores both on reopen', async () => {
    const tNone = convexTest(schema, modules)
    const n = await seedNoneReaderPasskey(tNone)
    const beforeNone = (await n.reader.query(api.balance.session, {}))!
    expect(beforeNone.status).toBe('none')
    expect(beforeNone.practice.grantsOn).toBe(true)
    expect(beforeNone.practice.started).toBe(false)
    expect(beforeNone.practice.grantWaiting).toBe(false)
    expect(beforeNone.practice.giftCents).toBeGreaterThan(0)
    expect(beforeNone.practice.first).toBe(n.credId)

    const noneGuardId = await tNone.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId: n.parentId,
        userId: n.userId,
        account: n.account,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        landedRemovalsInRecovery: 0,
        updatedAt: NOW,
      })
    )
    const closedNone = (await n.reader.query(api.balance.session, {}))!
    expect(closedNone.backupClosed).toEqual({ mode: 'act', cause: 'removal' })
    expect(closedNone.practice.first).toBeUndefined()
    expect(closedNone.practice.grantsOn).toBe(true)
    expect(closedNone.practice.started).toBe(false)
    expect(closedNone.practice.grantWaiting).toBe(false)
    expect(closedNone.practice.giftCents).toBe(beforeNone.practice.giftCents)

    await tNone.run((ctx) => ctx.db.patch(noneGuardId, { intakeState: 'open' }))
    const reopenedNone = (await n.reader.query(api.balance.session, {}))!
    expect('backupClosed' in reopenedNone).toBe(false)
    expect(reopenedNone.practice.first).toBe(n.credId)

    const tOpen = convexTest(schema, modules)
    const o = await seedOpenReaderWithLowPractice(tOpen)
    const beforeOpen = (await o.reader.query(api.balance.session, {}))!
    expect(beforeOpen.status).toBe('open')
    expect(beforeOpen.practice.grantsOn).toBe(true)
    expect(beforeOpen.practice.started).toBe(true)
    expect(beforeOpen.practice.refillKeyId).toBeDefined()
    expect(beforeOpen.practice.refillFor).toBeDefined()

    const openGuardId = await tOpen.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId: o.parentId,
        userId: o.s.readerId,
        account: READER,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        landedRemovalsInRecovery: 0,
        updatedAt: NOW,
      })
    )
    const closedOpen = (await o.reader.query(api.balance.session, {}))!
    expect(closedOpen.backupClosed).toEqual({ mode: 'act', cause: 'removal' })
    expect(closedOpen.practice.refillKeyId).toBeUndefined()
    expect(closedOpen.practice.refillFor).toBeUndefined()
    expect(closedOpen.practice.refillNew).toBeUndefined()
    expect(closedOpen.practice.started).toBe(true)
    expect(closedOpen.practice.grantsOn).toBe(true)
    expect(closedOpen.practice.grantWaiting).toBe(false)
    expect(closedOpen.practice.giftCents).toBe(beforeOpen.practice.giftCents)

    await tOpen.run((ctx) => ctx.db.patch(openGuardId, { intakeState: 'open' }))
    const reopenedOpen = (await o.reader.query(api.balance.session, {}))!
    expect('backupClosed' in reopenedOpen).toBe(false)
    expect(reopenedOpen.practice.refillKeyId).toBe(
      beforeOpen.practice.refillKeyId
    )
    expect(reopenedOpen.practice.refillFor).toBe(beforeOpen.practice.refillFor)
  })

  it('users.getCurrentUser omits passkeyBackup when switch is off on a 1-key open account, and sends it when switch is on, >= 2 keys, unproven, or closed', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNoneReaderPasskey(t)

    let me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyAccount).toBe(true)
    expect('passkeyBackup' in me).toBe(false)

    vi.stubEnv('PASSKEY_BACKUP', 'true')
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({ addEnabled: true, state: 'one' })

    const rule2Id = await t.run(async (ctx) => {
      await ctx.db.insert('passkeySignerRules', {
        parentId: n.parentId,
        credentialId: n.credId,
        publicKeyRaw: PUB_1,
        ruleId: 0,
        lifecycle: 'listed',
        label: 'primary',
        createdAt: NOW,
        updatedAt: NOW,
      })
      return ctx.db.insert('passkeySignerRules', {
        parentId: n.parentId,
        credentialId: CRED_2,
        publicKeyRaw: PUB_2,
        ruleId: 1,
        lifecycle: 'added_unproven',
        label: 'backup',
        createdAt: NOW,
        updatedAt: NOW,
      })
    })
    vi.stubEnv('PASSKEY_BACKUP', '')
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({ addEnabled: false, state: 'unproven' })

    await t.run((ctx) =>
      ctx.db.patch(rule2Id, { lifecycle: 'proven_usable', provenAt: NOW })
    )
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({ addEnabled: false, state: 'two' })

    const guardId = await t.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId: n.parentId,
        userId: n.userId,
        account: n.account,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        landedRemovalsInRecovery: 1,
        updatedAt: NOW,
      })
    )
    await setWaitRow(t, n.parentId, 'tab_cut')
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({
      addEnabled: false,
      state: 'closed_removal',
      closedMode: 'wait',
    })

    await setWaitRow(t, n.parentId, null)
    await t.run((ctx) => ctx.db.patch(guardId, { intakeState: 'closed_drift' }))
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({
      addEnabled: false,
      state: 'closed_outside',
      closedMode: 'act',
    })
  })

  it('users.getCurrentUser enforces shared passkey-account rules for pending, deploying, mismatched/unverified address, and ambiguous multi-row users', async () => {
    vi.stubEnv('PASSKEY_BACKUP', 'true')
    const makeAuthedUser = async (
      t: T,
      opts: {
        stellarAddress?: string
        verified?: boolean
        rows: Array<{
          credId: string
          account:
            | (Omit<ReturnType<typeof makeCredential>['account'], 'stage'> & {
                stage: 'pending' | 'deploying' | 'deployed' | 'failed'
              })
            | null
        }>
      }
    ) => {
      let userId!: Id<'users'>
      let sessionId!: Id<'authSessions'>
      await t.run(async (ctx) => {
        userId = await ctx.db.insert('users', {
          username: 'edgeuser',
          name: 'Edge User',
          ...(opts.stellarAddress
            ? { stellarAddress: opts.stellarAddress }
            : {}),
          ...(opts.verified
            ? {
                stellarAddressVerifiedAt: NOW,
                stellarAddressVerifiedNetwork: PASSPHRASE,
              }
            : {}),
          createdAt: NOW,
          updatedAt: NOW,
        })
        for (const r of opts.rows) {
          const base = makeCredential(
            userId,
            r.account?.contractId ?? StrKey.encodeContract(Buffer.alloc(32, 9)),
            r.credId,
            NOW
          )
          await ctx.db.insert('passkeyCredentials', {
            ...base,
            account: r.account,
          })
        }
        sessionId = await ctx.db.insert('authSessions', {
          userId,
          expirationTime: NOW + DAY,
        })
      })
      return t.withIdentity({ subject: `${userId}|${sessionId}` })
    }

    const contractA = StrKey.encodeContract(Buffer.alloc(32, 71))
    const contractB = StrKey.encodeContract(Buffer.alloc(32, 72))

    // 1. Ambiguous two-row user (even with failed/absent deploy stages) counts
    // as a passkey account, while omitting passkeyBackup.
    {
      const t = convexTest(schema, modules)
      const authed = await makeAuthedUser(t, {
        rows: [
          { credId: CRED_1, account: null },
          { credId: CRED_2, account: null },
        ],
      })
      const me = (await authed.query(api.users.getCurrentUser, {}))!
      expect(me.passkeyAccount).toBe(true)
      expect('passkeyBackup' in me).toBe(false)
    }

    // 2. Deployed passkey credential whose contractId does not match the
    // user's verified stellarAddress is NOT a passkey account.
    {
      const t = convexTest(schema, modules)
      const authed = await makeAuthedUser(t, {
        stellarAddress: contractB,
        verified: true,
        rows: [
          {
            credId: CRED_1,
            account: makeCredential('u' as Id<'users'>, contractA, CRED_1)
              .account,
          },
        ],
      })
      const me = (await authed.query(api.users.getCurrentUser, {}))!
      expect(me.passkeyAccount).toBe(false)
      expect('passkeyBackup' in me).toBe(false)
    }

    // 3. Matching contractId without verified stellarAddress is NOT a passkey account.
    {
      const t = convexTest(schema, modules)
      const authed = await makeAuthedUser(t, {
        stellarAddress: contractA,
        verified: false,
        rows: [
          {
            credId: CRED_1,
            account: makeCredential('u' as Id<'users'>, contractA, CRED_1)
              .account,
          },
        ],
      })
      const me = (await authed.query(api.users.getCurrentUser, {}))!
      expect(me.passkeyAccount).toBe(false)
      expect('passkeyBackup' in me).toBe(false)
    }

    // 4. Single credential still in stage 'pending' or 'deploying' counts as a
    // passkey account (never allows replacing wallet), while omitting passkeyBackup.
    for (const stage of ['pending', 'deploying'] as const) {
      const t = convexTest(schema, modules)
      const baseAccount = makeCredential(
        'u' as Id<'users'>,
        contractA,
        CRED_1
      ).account
      const authed = await makeAuthedUser(t, {
        rows: [
          {
            credId: CRED_1,
            account: { ...baseAccount, stage },
          },
        ],
      })
      const me = (await authed.query(api.users.getCurrentUser, {}))!
      expect(me.passkeyAccount).toBe(true)
      expect('passkeyBackup' in me).toBe(false)
    }
  })
})
