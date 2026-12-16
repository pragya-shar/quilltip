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
import type { Id } from '../../convex/_generated/dataModel'
import { verifiedStellarAddress } from '../../convex/lib/walletVerification'
import { newAccountSalt } from '../../convex/lib/passkey/account'
import {
  hasPasskeyAccount,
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

describe('passkey rules', () => {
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
