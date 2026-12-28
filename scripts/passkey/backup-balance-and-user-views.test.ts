/// <reference types="vite/client" />
/**
 * Verifies the Step 1 view fields piggybacked on `balance.session` and
 * `users.getCurrentUser`:
 * - No guard or `open` guard preserves today's exact answer (no `backupClosed`
 *   field; no `passkeyBackup` field on 1-key open accounts when switch is off).
 * - Each closed state (`closed_recovery` / `closed_drift`, `'act'` / `'wait'`)
 *   in both `status: 'none'` and `status: 'open'` answers of `balance.session`.
 * - `'wait'` transitions to `'act'` strictly by a stored row write (never a
 *   clock).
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
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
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
const DAY = 86_400_000
const XLM = BigInt(10_000_000)
const NOW = T0
const PUB_1 = '04' + '11'.repeat(64)
const PUB_2 = '04' + '22'.repeat(64)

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
      deployer: 'G',
      network: PASSPHRASE,
      stage: 'deployed' as const,
      attempts: 1,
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
  const credId = 'cred-open-1'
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
    // Mark reader's tab account as holding $1 of practice money (< $5 gift)
    // with one granted key so `refillOffer` is eligible.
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
  const credId = 'cred-none-1'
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

describe('balance.session backupClosed and users.getCurrentUser passkeyBackup', () => {
  withTabEnv()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.stubEnv('PASSKEY_BACKUP', '')
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
    vi.stubEnv('PRACTICE_TREASURY_PUBLIC_KEY', TREASURY_PUB)
    vi.stubEnv('SPONSOR_ENABLED', 'true')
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

  it('reports act and wait for each closed state in both status:none and status:open answers, and transitions wait->act by row write alone', async () => {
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

      // 1. closed_drift with no waitKind -> { mode: 'act', cause: 'outside' }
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

      // 2. closed_drift with waitKind:'tab_cut' -> { mode: 'wait', cause: 'outside' }
      await t.run((ctx) => ctx.db.patch(guardId, { waitKind: 'tab_cut' }))
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'outside' })

      // 3. closed_recovery with a single-step submitted op -> { mode: 'wait', cause: 'removal' }
      await t.run((ctx) =>
        ctx.db.patch(guardId, {
          intakeState: 'closed_recovery',
          closedByRecoveryId: 'rec-1',
          recoveryTargetRuleIds: [0],
          landedRemovalsInRecovery: 0,
          waitKind: undefined,
        })
      )
      const opId = await t.run((ctx) =>
        ctx.db.insert('passkeyBackupOps', {
          parentId: ctxInfo.parentId,
          userId: ctxInfo.userId,
          account: ctxInfo.account,
          recoveryId: 'rec-1',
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
          status: 'submitted',
          createdAt: NOW,
          updatedAt: NOW,
        })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'removal' })

      // Advancing time alone NEVER flips 'wait' to 'act' (zero clock dependency).
      vi.setSystemTime(NOW + 12 * 60 * 60_000)
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'removal' })

      // A row write closing the op without reopening flips 'wait' -> 'act'.
      await t.run((ctx) =>
        ctx.db.patch(opId, { status: 'not_landed', open: undefined })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'removal' })

      // Multi-step op (step 1 of 2 submitted) is 'act' because a 2nd approval is needed.
      await t.run((ctx) =>
        ctx.db.patch(guardId, { recoveryTargetRuleIds: [0, 3] })
      )
      await t.run((ctx) =>
        ctx.db.patch(opId, { status: 'submitted', open: true })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'removal' })

      // Reconciler waitKind ('rule_expiry') shows 'wait', and clearing flips to 'act'.
      await t.run((ctx) =>
        ctx.db.patch(opId, { status: 'landed', open: undefined })
      )
      await t.run((ctx) => ctx.db.patch(guardId, { waitKind: 'rule_expiry' }))
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'wait', cause: 'removal' })

      await t.run((ctx) => ctx.db.patch(guardId, { waitKind: undefined }))
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect(res.backupClosed).toEqual({ mode: 'act', cause: 'removal' })

      // Reopening removes backupClosed cleanly.
      await t.run((ctx) =>
        ctx.db.patch(guardId, {
          intakeState: 'open',
          waitKind: undefined,
          closedByRecoveryId: undefined,
          recoveryTargetRuleIds: undefined,
        })
      )
      res = (await ctxInfo.reader.query(api.balance.session, {}))!
      expect('backupClosed' in res).toBe(false)
      vi.setSystemTime(NOW)
    }
  })

  it('suppresses practice first-gift and refill offers while closed and restores both on reopen', async () => {
    // 1. status: 'none' -> practice.first suppressed while closed, back when open.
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

    // 2. status: 'open' -> refillOffer suppressed while closed, back when open.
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

    // Switch off + 1 key + open -> absent (switch-off parity).
    let me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyAccount).toBe(true)
    expect('passkeyBackup' in me).toBe(false)

    // Switch on + 1 key + open -> { addEnabled: true, state: 'one' }.
    vi.stubEnv('PASSKEY_BACKUP', 'true')
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({ addEnabled: true, state: 'one' })

    // Add unproven 2nd key, then turn switch OFF -> still visible as 'unproven'!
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
        credentialId: 'cred-backup-2',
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

    // Proven 2nd key with switch OFF -> still visible as 'two'!
    await t.run((ctx) =>
      ctx.db.patch(rule2Id, { lifecycle: 'proven_usable', provenAt: NOW })
    )
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({ addEnabled: false, state: 'two' })

    // Closed removal with switch OFF -> visible with closedMode.
    const guardId = await t.run((ctx) =>
      ctx.db.insert('passkeyAccountGuards', {
        parentId: n.parentId,
        userId: n.userId,
        account: n.account,
        intakeState: 'closed_recovery',
        closedAt: NOW,
        landedRemovalsInRecovery: 1,
        waitKind: 'tab_cut',
        updatedAt: NOW,
      })
    )
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({
      addEnabled: false,
      state: 'closed_removal',
      closedMode: 'wait',
    })

    // Closed outside drift with switch OFF -> visible as closed_outside / act.
    await t.run((ctx) =>
      ctx.db.patch(guardId, {
        intakeState: 'closed_drift',
        waitKind: undefined,
      })
    )
    me = (await n.reader.query(api.users.getCurrentUser, {}))!
    expect(me.passkeyBackup).toEqual({
      addEnabled: false,
      state: 'closed_outside',
      closedMode: 'act',
    })
  })
})
