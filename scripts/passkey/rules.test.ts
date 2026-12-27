/// <reference types="vite/client" />
/**
 * Rules of the passkey server with no other test: the sign count where it
 * is recorded, the grant lookup's faults, which conflicts replace an
 * address, and a settings fault in the deploy action.
 */
import { convexTest } from 'convex-test'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import { verifiedStellarAddress } from '../../convex/lib/walletVerification'
import { newAccountSalt } from '../../convex/lib/passkey/account'
import {
  accountGeneration,
  hasPasskeyAccount,
  soleSigner,
  passkeyAccountOf,
} from '../../convex/lib/passkey/accountOf'
import { createCredential } from './authenticator'
import { consumeFixedWindow } from '../../convex/lib/fixedWindowLimit'

const modules = import.meta.glob('../../convex/**/*.ts')
const ORIGIN = 'http://localhost:4510'
const RP = 'localhost'
const PASSPHRASE = 'Test SDF Network ; September 2015'
const SPONSOR = Keypair.random().publicKey()

beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { extractable: true })
  process.env.JWT_PRIVATE_KEY = (await exportPKCS8(keys.privateKey))
    .trimEnd()
    .replace(/\n/g, ' ')
  process.env.JWKS = JSON.stringify({
    keys: [{ use: 'sig', ...(await exportJWK(keys.publicKey)) }],
  })
  process.env.CONVEX_SITE_URL = 'https://backend.example.test'
  process.env.SITE_URL = ORIGIN
  process.env.SPONSOR_PUBLIC_KEY = SPONSOR
  process.env.PASSKEY_REGISTRATION = 'open'
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

function subject(token: string) {
  const payload = JSON.parse(
    Buffer.from(token.split('.')[1]!, 'base64url').toString()
  ) as { sub: string }
  const [userId, sessionId] = payload.sub.split('|')
  return { userId: userId as Id<'users'>, sessionId: sessionId! }
}

async function errorCode(p: Promise<unknown>): Promise<string | null> {
  return p.then(
    () => null,
    (e: unknown) => {
      const data = (e as { data?: unknown }).data
      if (data && typeof data === 'object' && 'code' in data) {
        return String((data as { code: unknown }).code)
      }
      if (typeof data === 'string') return data
      return `UNEXPECTED: ${(e as Error).message}`
    }
  )
}

async function createAccount(t: T) {
  const begun = await t.mutation(api.passkeys.beginRegistration, {
    origin: ORIGIN,
  })
  const made = await createCredential({
    challenge: begun.options.challenge,
    origin: ORIGIN,
    rpId: RP,
    userHandle: begun.options.user.id,
  })
  const result = await t.action(api.auth.signIn, {
    provider: 'passkey',
    params: {
      flow: 'register',
      challengeId: begun.challengeId,
      response: JSON.stringify(made.response),
    },
  })
  const token = (result as { tokens: { token: string } }).tokens.token
  return { ...made, ...subject(token) }
}

function rowOf(t: T, userId: Id<'users'>) {
  return t.run((ctx) =>
    ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .unique()
  )
}

async function finish(
  t: T,
  rowId: Id<'passkeyCredentials'>,
  outcome:
    | { kind: 'conflict'; reason: string }
    | { kind: 'failed'; error: string; retry: boolean }
) {
  const row = (await t.run((ctx) => ctx.db.get(rowId)))!
  return t.mutation(internal.passkeyAccountStore.finishDeploy, {
    rowId,
    attempt: row.account!.attempts,
    contractId: row.account!.contractId,
    outcome,
    salt: newAccountSalt(),
    deployer: SPONSOR,
  })
}

function convertFixture(
  t: T,
  row: Doc<'passkeyCredentials'>,
  parentId = row._id
) {
  return t.run(async (ctx) => {
    await ctx.db.patch(parentId, { convertedGeneration: 1 })
    return ctx.db.insert('passkeySigners', {
      parentId,
      credentialId: row.credentialId,
      publicKey: row.publicKey,
      publicKeyRaw: row.publicKeyRaw,
      userHandle: row.userHandle,
      rpId: row.rpId,
      counter: row.counter,
      backupEligible: row.backupEligible,
      backedUp: row.backedUp,
      aaguid: row.aaguid,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      state: 'active',
    })
  })
}

describe('passkey rules', () => {
  it('keeps one account and deploy target when the signer is projected', async () => {
    const t = newTest()
    const { userId, sessionId } = await createAccount(t)
    const row = (await rowOf(t, userId))!
    const as = t.withIdentity({ subject: `${userId}|${sessionId}` })
    const read = async (grantSession = sessionId) => ({
      mine: await as.query(api.passkeys.myPasskey, {}),
      address: await t.run((ctx) => passkeyAccountOf(ctx, userId, PASSPHRASE)),
      protected: await t.run((ctx) => hasPasskeyAccount(ctx, userId)),
      deploy: await t.query(internal.practiceStore.firstGrantDeployRow, {
        userId,
        sessionId: grantSession as Id<'authSessions'>,
        passphrase: PASSPHRASE,
        now: Date.now(),
      }),
      retry: await as.mutation(api.passkeyAccountStore.retryMyAccount, {}),
    })
    const before = await read()
    expect(accountGeneration(row)).toBe(0)
    expect(before.mine?.account?.birth).toBeNull()
    expect(before.mine?.signer).toBeNull()
    expect(await t.run((ctx) => soleSigner(ctx, row))).toEqual(row)
    expect(before.address?.contractId).toBe(row.account!.contractId)
    expect(before.protected).toBe(true)
    expect(before.deploy).toBe(row._id)
    expect(before.retry).toBe(false)

    const id = await convertFixture(t, row)
    // Conversion invalidates the original session's consent. Model a new
    // binding separately, without upgrading or replacing the old one.
    expect(await read()).toEqual({ ...before, deploy: null })
    const fresh = await t.run(async (ctx) => {
      const expiresAt = Date.now() + 60_000
      const sessionId = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: expiresAt,
      })
      await ctx.db.insert('passkeySessionBindings', {
        sessionId,
        userId,
        parentId: row._id,
        credentialId: row.credentialId,
        generation: 1,
        verifiedAt: row.lastUsedAt,
        expiresAt,
      })
      return sessionId
    })
    expect(await read(fresh)).toEqual(before)
    expect(accountGeneration((await rowOf(t, userId))!)).toBe(1)
    await t.mutation(internal.passkeyAccountStore.claimDeploy, {
      rowId: row._id,
    })
    await t.mutation(internal.passkeyAccountStore.markDeployed, {
      rowId: row._id,
      attempt: (await rowOf(t, userId))!.account!.attempts,
      contractId: row.account!.contractId,
      txHash: 'ab'.repeat(32),
      ledger: 100,
      birthWasmHash: 'cd'.repeat(32),
      birthConstructorArgsHash: 'ef'.repeat(32),
    })
    const ready = await as.query(api.passkeys.myPasskey, {})
    expect(ready?.account?.birth).toEqual({
      credentialId: row.credentialId,
      publicKey: row.publicKeyRaw,
      contractId: row.account!.contractId,
      birthWasmHash: 'cd'.repeat(32),
      birthConstructorArgsHash: 'ef'.repeat(32),
      creationTransactionHash: 'ab'.repeat(32),
      creationLedger: 100,
    })
    expect(ready?.signer).toEqual({
      credentialId: row.credentialId,
      publicKey: row.publicKeyRaw,
    })
    // Source a distinct synthetic key from an independent fixture. No
    // second original or second account is added to this database.
    const separate = newTest()
    const next = (await rowOf(
      separate,
      (await createAccount(separate)).userId
    ))!
    expect(next.credentialId).not.toBe(row.credentialId)
    const replacement = await convertFixture(t, next, row._id)
    const ambiguous = await as.query(api.passkeys.myPasskey, {})
    expect(ambiguous?.signer).toBeNull()
    expect(ambiguous?.account?.birth).toEqual(ready?.account?.birth)
    await t.run((ctx) => ctx.db.patch(id, { state: 'retired' }))
    const changed = await as.query(api.passkeys.myPasskey, {})
    expect(changed?.signer).toEqual({
      credentialId: next.credentialId,
      publicKey: next.publicKeyRaw,
    })
    expect(changed?.account).toEqual(ready?.account)
    await t.run((ctx) => ctx.db.patch(replacement, { state: 'retired' }))
    const retired = await as.query(api.passkeys.myPasskey, {})
    expect(retired?.signer).toBeNull()
    expect(retired?.account).toEqual(ready?.account)
  })

  it('never selects between two originals or opens a wallet link', async () => {
    const t = newTest()
    const { userId, sessionId } = await createAccount(t)
    const row = (await rowOf(t, userId))!
    const other = await createAccount(t)
    const duplicate = (await rowOf(t, other.userId))!
    await t.run(async (ctx) => {
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'failed' },
      })
      await ctx.db.patch(duplicate._id, { userId, account: null })
    })
    const as = t.withIdentity({ subject: `${userId}|${sessionId}` })
    expect(await as.query(api.passkeys.myPasskey, {})).toBeNull()
    expect(await as.mutation(api.passkeyAccountStore.retryMyAccount, {})).toBe(
      false
    )
    expect(await t.run((ctx) => hasPasskeyAccount(ctx, userId))).toBe(true)
    expect(
      await t.run((ctx) => passkeyAccountOf(ctx, userId, PASSPHRASE))
    ).toBeNull()
  })

  it('refuses a sign count equal to the stored one, or back to 0, where it is recorded', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    const record = (counter: number, nonce: string) =>
      t.mutation(internal.passkeys.recordSignIn, {
        rowId: row._id,
        counter,
        backedUp: true,
        nonce,
        origin: ORIGIN,
        rpId: RP,
        expiresAt: Date.now() + 60_000,
      })
    await record(7, 'n1')
    const equal = await errorCode(record(7, 'n2'))
    const zero = await errorCode(record(0, 'n3'))
    const stored = (await rowOf(t, made.userId))!.counter
    expect(equal).toBe('PASSKEY_NOT_RECOGNIZED')
    expect(zero).toBe('PASSKEY_NOT_RECOGNIZED')
    expect(stored).toBe(7)
  })

  it.each([false, true])(
    'retries a single failed account on its original row (converted %s)',
    async (converted) => {
      const t = newTest()
      const { userId, sessionId } = await createAccount(t)
      const row = (await rowOf(t, userId))!
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
      })
      await finish(t, row._id, {
        kind: 'failed',
        error: 'PASSKEY_CONFIG_INVALID',
        retry: false,
      })
      expect((await rowOf(t, userId))?.account?.stage).toBe('failed')
      if (converted) await convertFixture(t, row)
      const scheduled = () =>
        t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())
      const before = new Set((await scheduled()).map((job) => job._id))
      const as = t.withIdentity({ subject: `${userId}|${sessionId}` })
      expect(
        await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
      ).toBe(true)
      const added = (await scheduled()).filter((job) => !before.has(job._id))
      expect(added).toHaveLength(1)
      expect(added[0]).toMatchObject({
        name: 'passkeyDeploy:deploy',
        state: { kind: 'pending' },
        args: [{ rowId: row._id }],
      })
    }
  )

  it('the grant lookup skips an account whose own creation differs', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    await t.mutation(internal.passkeyAccountStore.claimDeploy, {
      rowId: row._id,
    })
    await finish(t, row._id, {
      kind: 'failed',
      error: 'OUR_CREATION_DIFFERS',
      retry: false,
    })
    const of = await t.run((ctx) =>
      passkeyAccountOf(ctx, made.userId, PASSPHRASE)
    )
    expect(of).toBeNull()
  })

  it('a conflict about our own creation never replaces the address', async () => {
    const t = newTest()
    const out: Record<string, string> = {}
    for (const reason of [
      'other_signer',
      'other_code',
      'other_address',
      'not_a_creation',
    ]) {
      const made = await createAccount(t)
      const row = (await rowOf(t, made.userId))!
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
      })
      out[reason] = await finish(t, row._id, { kind: 'conflict', reason })
    }
    for (const v of Object.values(out)) expect(v).toBe('conflict')
  })

  it('a settings fault in the deploy is not tried again', async () => {
    // No account code is set in this test (SPONSOR_ACCOUNT_WASM_HASH): the
    // deploy action meets a settings fault, which no retry can fix.
    const t = newTest()
    const made = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    const deploysPending = () =>
      t.run(
        async (ctx) =>
          (
            await ctx.db.system
              .query('_scheduled_functions')
              .filter((q) => q.eq(q.field('state.kind'), 'pending'))
              .collect()
          ).filter((f) => f.name.includes('passkeyDeploy')).length
      )
    const before = await deploysPending()
    await t.action(internal.passkeyDeploy.deploy, { rowId: row._id })
    const after = (await rowOf(t, made.userId))!.account!
    expect(after.stage).toBe('failed')
    expect(after.error).toBe('PASSKEY_CONFIG_INVALID')
    expect(after.attempts).toBe(1)
    // Nothing new was scheduled to try it again.
    expect(await deploysPending()).toBe(before)
  })
})
