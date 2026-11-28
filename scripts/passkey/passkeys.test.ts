/// <reference types="vite/client" />
/**
 * Passkey accounts and sign-in (convex/passkeys.ts, the `passkey` provider in
 * convex/auth.ts), with real Convex Auth and a software authenticator.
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
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { verifiedStellarAddress } from '../../convex/lib/walletVerification'
import { ADD_PASSKEY_SESSION_MAX_AGE_MS as ADD_AGE_MS } from '../../convex/passkeys'
import {
  accountAddress,
  newAccountSalt,
} from '../../convex/lib/passkey/account'
import { passkeyAccountOf } from '../../convex/lib/passkey/accountOf'
import {
  ACCOUNTS_PER_HOUR,
  ADD_PASSKEY_SESSION_MAX_AGE_MS,
} from '../../convex/passkeys'
import {
  createCredential,
  getAssertion,
  type CreateOptions,
  type SoftCredential,
} from './authenticator'

const modules = import.meta.glob('../../convex/**/*.ts')
const ORIGIN = 'http://localhost:4510'
const RP = 'localhost'
const PASSPHRASE = 'Test SDF Network ; September 2015'
const PASSWORD = 'Correct-horse-9'

/** The sponsor's public key: the deployer of passkey accounts here. */
const SPONSOR = Keypair.random().publicKey()
/** The account kit's public deployer, which no account may use. */
const KIT_DEPLOYER = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N'

type T = ReturnType<typeof convexTest>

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
})

// Scheduled functions (the deploy) wait: each test drives the store itself.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** Claims the row's deploy, as the deploy action does first. */
function claim(t: T, rowId: Id<'passkeyCredentials'>) {
  return t.mutation(internal.passkeyAccountStore.claimDeploy, { rowId })
}

function rowOf(t: T, userId: Id<'users'>) {
  return t.run((ctx) =>
    ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .unique()
  )
}

const newTest = () => convexTest(schema, modules)

function subject(token: string): { userId: Id<'users'>; sessionId: string } {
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

async function counts(t: T) {
  return t.run(async (ctx) => ({
    users: (await ctx.db.query('users').collect()).length,
    credentials: (await ctx.db.query('passkeyCredentials').collect()).length,
    authAccounts: (await ctx.db.query('authAccounts').collect()).length,
    deploys: (
      await ctx.db.system.query('_scheduled_functions').collect()
    ).filter((f) => f.name.includes('passkeyDeploy')).length,
  }))
}

async function registration(t: T, overrides: Partial<CreateOptions> = {}) {
  const begun = await t.mutation(api.passkeys.beginRegistration, {
    origin: ORIGIN,
  })
  const made = await createCredential({
    challenge: begun.options.challenge,
    origin: ORIGIN,
    rpId: RP,
    userHandle: begun.options.user.id,
    ...overrides,
  })
  return { begun, ...made }
}

function register(t: T, challengeId: string, response: unknown) {
  return t.action(api.auth.signIn, {
    provider: 'passkey',
    params: {
      flow: 'register',
      challengeId,
      response: JSON.stringify(response),
    },
  })
}

async function createAccount(t: T) {
  const r = await registration(t)
  const result = await register(t, r.begun.challengeId, r.response)
  const token = (result as { tokens: { token: string } }).tokens.token
  return { ...r, token, ...subject(token) }
}

async function signInWith(
  t: T,
  credential: SoftCredential,
  overrides: Parameters<typeof getAssertion>[1] extends infer O
    ? Partial<O>
    : never = {}
) {
  const begun = await t.mutation(api.passkeys.beginSignIn, { origin: ORIGIN })
  const response = await getAssertion(credential, {
    challenge: begun.options.challenge,
    origin: ORIGIN,
    rpId: RP,
    ...overrides,
  })
  const run = () =>
    t.action(api.auth.signIn, {
      provider: 'passkey',
      params: {
        flow: 'signIn',
        challengeId: begun.challengeId,
        response: JSON.stringify(response),
      },
    })
  return { begun, response, run }
}

describe('create a passkey account', () => {
  it('creates one signed-in account with no email and schedules one deploy', async () => {
    const t = newTest()
    const { userId, sessionId, credential, begun } = await createAccount(t)
    // Saved under the handle the account gets, which You shows.
    expect(begun.options.user.name).toMatch(/^reader_[a-z2-9]{5}$/)
    expect(begun.options.user.displayName).toBe(begun.options.user.name)
    expect(begun.options.rp.id).toBe(RP)
    expect(begun.options.authenticatorSelection.residentKey).toBe('required')
    expect(begun.options.pubKeyCredParams).toEqual([
      { type: 'public-key', alg: -7 },
    ])
    const user = await t.run((ctx) => ctx.db.get(userId))
    expect(user?.username).toBe(begun.options.user.name)
    expect(user?.email).toBeUndefined()
    // Not yet: the address counts once the deploy is confirmed.
    expect(user?.stellarAddress).toBeUndefined()
    const session = await t.run((ctx) =>
      ctx.db.get(sessionId as Id<'authSessions'>)
    )
    expect(session?.userId).toBe(userId)
    const row = await t.run((ctx) =>
      ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', userId))
        .unique()
    )
    expect(row?.credentialId).toBe(credential.id)
    expect(row?.backupEligible).toBe(true)
    expect(row?.backedUp).toBe(true)
    expect(row?.account?.stage).toBe('pending')
    expect(row?.account?.salt).toMatch(/^[0-9a-f]{64}$/)
    // Derived from the sponsor's key, which only the sponsor can create with.
    expect(row?.account?.deployer).toBe(SPONSOR)
    expect(row?.account?.contractId).toBe(
      accountAddress(row!.account!.salt, PASSPHRASE, SPONSOR)
    )
    expect(row?.account?.contractId).not.toBe(
      accountAddress(row!.account!.salt, PASSPHRASE, KIT_DEPLOYER)
    )
    expect(StrKey.isValidContract(row!.account!.contractId)).toBe(true)
    expect(await counts(t)).toEqual({
      users: 1,
      credentials: 1,
      authAccounts: 1,
      deploys: 1,
    })
  })

  it('gives the account another handle when its own was taken in between', async () => {
    const t = newTest()
    const r = await registration(t)
    const name = r.begun.options.user.name
    await t.run((ctx) =>
      ctx.db.insert('users', {
        username: name,
        usernameLower: name,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    await register(t, r.begun.challengeId, r.response)
    const users = await t.run((ctx) => ctx.db.query('users').collect())
    const mine = users.find((u) => u.username !== name)
    expect(mine?.username).toMatch(/^reader_[a-z2-9]{5}$/)
  })

  it('refuses a replayed registration and creates nothing more', async () => {
    const t = newTest()
    const r = await registration(t)
    await register(t, r.begun.challengeId, r.response)
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'CHALLENGE_USED'
    )
    expect((await counts(t)).users).toBe(1)
    expect((await counts(t)).deploys).toBe(1)
  })

  const refused: [string, Partial<CreateOptions>, string][] = [
    [
      'another origin',
      { clientOrigin: 'https://evil.example' },
      'PASSKEY_NOT_VERIFIED',
    ],
    [
      'another relying party',
      { clientRpId: 'quilltip.me' },
      'PASSKEY_NOT_VERIFIED',
    ],
    [
      'another challenge',
      { clientChallenge: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      'PASSKEY_NOT_VERIFIED',
    ],
    ['no user verification', { userVerified: false }, 'PASSKEY_NOT_VERIFIED'],
    [
      'a sign-in response type',
      { type: 'webauthn.get' },
      'PASSKEY_NOT_VERIFIED',
    ],
  ]
  for (const [name, overrides, code] of refused) {
    it(`refuses ${name}: no user, no credential, no deploy`, async () => {
      const t = newTest()
      const r = await registration(t, overrides)
      expect(
        await errorCode(register(t, r.begun.challengeId, r.response))
      ).toBe(code)
      expect(await counts(t)).toEqual({
        users: 0,
        credentials: 0,
        authAccounts: 0,
        deploys: 0,
      })
      // The challenge is spent by the failed attempt.
      const fixed = await createCredential({
        challenge: r.begun.options.challenge,
        origin: ORIGIN,
        rpId: RP,
        userHandle: r.begun.options.user.id,
      })
      expect(
        await errorCode(register(t, r.begun.challengeId, fixed.response))
      ).toBe('CHALLENGE_USED')
    })
  }

  it('refuses a tampered registration', async () => {
    const t = newTest()
    const r = await registration(t)
    const att = Buffer.from(r.response.response.attestationObject, 'base64url')
    att[att.length - 3]! ^= 0xff
    const tampered = {
      ...r.response,
      response: {
        ...r.response.response,
        attestationObject: att.toString('base64url'),
      },
    }
    expect(await errorCode(register(t, r.begun.challengeId, tampered))).toMatch(
      /PASSKEY_(NOT_VERIFIED|INVALID)/
    )
    expect((await counts(t)).users).toBe(0)
  })

  it('tells the caller a code and a fixed sentence, never the library text', async () => {
    const t = newTest()
    const lines: string[] = []
    for (const level of ['error', 'warn', 'log', 'info'] as const) {
      vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
        lines.push(a.map(String).join(' '))
      })
    }
    try {
      const r = await registration(t, {
        clientOrigin: 'https://MARKER-origin.example',
      })
      const data = await register(t, r.begun.challengeId, r.response).then(
        () => null,
        (e: unknown) => (e as { data?: unknown }).data
      )
      expect(data).toEqual({
        code: 'PASSKEY_NOT_VERIFIED',
        message: 'That passkey could not be checked. Nothing was created.',
      })
      expect(lines.join('\n')).not.toContain('MARKER')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('refuses a key that is not on the curve: an account nobody could sign for', async () => {
    const t = newTest()
    const r = await registration(t, { offCurve: true })
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'PASSKEY_NOT_VERIFIED'
    )
    expect(await counts(t)).toMatchObject({
      users: 0,
      credentials: 0,
      deploys: 0,
    })
  })

  it('refuses an expired challenge', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const r = await registration(t)
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1)
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'CHALLENGE_EXPIRED'
    )
    expect((await counts(t)).users).toBe(0)
  })

  it('refuses a sign-in challenge for a registration', async () => {
    const t = newTest()
    const begun = await t.mutation(api.passkeys.beginSignIn, { origin: ORIGIN })
    const made = await createCredential({
      challenge: begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
      userHandle: 'AAAAAAAAAAAAAAAAAAAAAA',
    })
    expect(await errorCode(register(t, begun.challengeId, made.response))).toBe(
      'CHALLENGE_NOT_FOUND'
    )
  })

  it('never signs in as the owner of a credential id someone registers again', async () => {
    const t = newTest()
    const victim = await createAccount(t)
    // The attacker's own key, under the victim's credential id.
    const r = await registration(t, {
      credentialId: Buffer.from(victim.credential.id, 'base64url'),
    })
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'CREDENTIAL_IN_USE'
    )
    expect(await counts(t)).toEqual({
      users: 1,
      credentials: 1,
      authAccounts: 1,
      deploys: 1,
    })
  })

  it('refuses challenges for an origin that is not allowed', async () => {
    const t = newTest()
    expect(
      await errorCode(
        t.mutation(api.passkeys.beginRegistration, {
          origin: 'https://preview-123.vercel.app',
        })
      )
    ).toBe('ORIGIN_NOT_ALLOWED')
  })

  it('pauses new accounts at the global hourly cap', async () => {
    const t = newTest()
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:hour',
        windowStart: Date.now(),
        count: ACCOUNTS_PER_HOUR,
      })
    )
    const r = await registration(t)
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'ACCOUNTS_PAUSED'
    )
    expect((await counts(t)).users).toBe(0)
  })
})

describe('sign in with a passkey', () => {
  it('signs in the same account with a new session', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const { run } = await signInWith(t, made.credential)
    const result = (await run()) as { tokens: { token: string } }
    const again = subject(result.tokens.token)
    expect(again.userId).toBe(made.userId)
    expect(again.sessionId).not.toBe(made.sessionId)
    expect((await counts(t)).users).toBe(1)
  })

  it('answers a wrong key, a tampered assertion and an unknown passkey alike', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const other = (await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    )) as CryptoKeyPair
    const wrongKey = await signInWith(t, made.credential, { signWith: other })
    expect(await errorCode(wrongKey.run())).toBe('PASSKEY_NOT_RECOGNIZED')
    const tampered = await signInWith(t, made.credential, { tamper: true })
    expect(await errorCode(tampered.run())).toBe('PASSKEY_NOT_RECOGNIZED')
    const unknown = await signInWith(t, {
      ...made.credential,
      id: Buffer.alloc(16, 3).toString('base64url'),
    })
    expect(await errorCode(unknown.run())).toBe('PASSKEY_NOT_RECOGNIZED')
    const otherUser = await signInWith(t, made.credential, {
      userHandle: 'AAAAAAAAAAAAAAAAAAAAAA',
    })
    expect(await errorCode(otherUser.run())).toBe('PASSKEY_NOT_RECOGNIZED')
  })

  it('refuses a wrong origin, relying party, challenge or no verification', async () => {
    const t = newTest()
    const made = await createAccount(t)
    for (const o of [
      { clientOrigin: 'https://evil.example' },
      { clientRpId: 'evil.example' },
      { clientChallenge: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      { userVerified: false },
    ]) {
      const attempt = await signInWith(t, made.credential, o)
      expect(await errorCode(attempt.run())).toBe('PASSKEY_NOT_RECOGNIZED')
    }
  })

  it('refuses a replayed assertion', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const attempt = await signInWith(t, made.credential)
    await attempt.run()
    expect(await errorCode(attempt.run())).toBe('CHALLENGE_USED')
  })

  it('refuses a sign count that goes back (a cloned authenticator)', async () => {
    const t = newTest()
    const made = await createAccount(t)
    await (await signInWith(t, made.credential, { counter: 5 })).run()
    const clone = await signInWith(t, made.credential, { counter: 5 })
    expect(await errorCode(clone.run())).toBe('PASSKEY_NOT_RECOGNIZED')
    await (await signInWith(t, made.credential, { counter: 6 })).run()
  })

  it('signs out, then signs in again', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const as = t.withIdentity({
      subject: `${made.userId}|${made.sessionId}`,
    })
    await as.action(api.auth.signOut, {})
    const session = await t.run((ctx) =>
      ctx.db.get(made.sessionId as Id<'authSessions'>)
    )
    expect(session).toBeNull()
    const again = (await (await signInWith(t, made.credential)).run()) as {
      tokens: { token: string }
    }
    expect(subject(again.tokens.token).userId).toBe(made.userId)
  })
})

describe('the account address', () => {
  it('is recorded as verified when the deploy is confirmed', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = await t.run((ctx) =>
      ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', made.userId))
        .unique()
    )
    await claim(t, row!._id)
    await t.mutation(internal.passkeyAccountStore.markDeployed, {
      rowId: row!._id,
      contractId: row!.account!.contractId,
      txHash: 'ab'.repeat(32),
      ledger: 100,
      birthWasmHash: 'cd'.repeat(32),
      birthConstructorArgsHash: 'ef'.repeat(32),
    })
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    const address = row!.account!.contractId
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBe(address)
    const mine = await t
      .withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      .query(api.passkeys.myPasskey, {})
    expect(mine?.account).toEqual({
      contractId: address,
      stage: 'ready',
      birth: {
        credentialId: made.credential.id,
        publicKey: row!.publicKeyRaw,
        contractId: address,
        birthWasmHash: 'cd'.repeat(32),
        birthConstructorArgsHash: 'ef'.repeat(32),
        creationTransactionHash: 'ab'.repeat(32),
        creationLedger: 100,
      },
    })
    const after = await t.run((ctx) => ctx.db.get(row!._id))
    expect(after?.account?.creationTransactionHash).toBe('ab'.repeat(32))
    expect(after?.account?.creationLedger).toBe(100)
  })

  it('cannot be replaced by a wallet link or cleared from the profile', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    expect(
      await errorCode(
        as.mutation(api.walletLink.createWalletChallenge, {
          address: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
          origin: ORIGIN,
        })
      )
    ).toBe('ADDRESS_IS_ACCOUNT')
    expect(
      await errorCode(
        as.mutation(api.users.updateProfile, { stellarAddress: null })
      )
    ).toMatch(/cannot be removed/)
  })

  it('is the passkey account to pay from creation on, before the deploy lands', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = await t.run((ctx) =>
      ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', made.userId))
        .unique()
    )
    const address = row!.account!.contractId
    const of = (network = PASSPHRASE) =>
      t.run((ctx) => passkeyAccountOf(ctx, made.userId, network))
    expect(await of()).toEqual({
      contractId: address,
      network: PASSPHRASE,
      deployed: false,
    })
    expect(await of('Public Global Stellar Network ; September 2015')).toBe(
      null
    )
    await claim(t, row!._id)
    await t.mutation(internal.passkeyAccountStore.markDeployed, {
      rowId: row!._id,
      contractId: address,
      txHash: 'ab'.repeat(32),
      ledger: 100,
    })
    expect((await of())?.deployed).toBe(true)
  })

  it('is given to one user only: never verified for a second holder', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = await t.run((ctx) =>
      ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', made.userId))
        .unique()
    )
    const address = row!.account!.contractId
    await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'holder1',
        usernameLower: 'holder1',
        stellarAddress: address,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    await claim(t, row!._id)
    expect(
      await t.mutation(internal.passkeyAccountStore.markDeployed, {
        rowId: row!._id,
        contractId: address,
        txHash: 'ab'.repeat(32),
        ledger: 100,
      })
    ).toBe('address_in_use')
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBeNull()
    // Nothing recorded: the attempt still holds the row, to replace it.
    const after = await t.run((ctx) => ctx.db.get(row!._id))
    expect(after?.account?.stage).toBe('deploying')
    expect(after?.account?.creationTransactionHash).toBeUndefined()
    expect(
      await t.mutation(internal.passkeyAccountStore.replaceAddress, {
        rowId: row!._id,
        contractId: address,
        salt: newAccountSalt(),
        deployer: SPONSOR,
        reason: 'address_in_use',
      })
    ).toBe(true)
    const replaced = (await rowOf(t, made.userId))!.account!
    expect(replaced.contractId).not.toBe(address)
    expect(replaced.stage).toBe('pending')
  })

  it('a proven conflict gives the same passkey a new address, never an old one', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const rowOf = () =>
      t.run((ctx) =>
        ctx.db
          .query('passkeyCredentials')
          .withIndex('by_user', (q) => q.eq('userId', made.userId))
          .unique()
      )
    const row0 = (await rowOf())!
    const first = row0.account!.contractId
    // Each replacement acts for the attempt holding the row at its address.
    const replace = async (reason: string, salt = newAccountSalt()) => {
      const held = await claim(t, row0._id)
      const at = held?.contractId ?? (await rowOf())!.account!.contractId
      return t.mutation(internal.passkeyAccountStore.replaceAddress, {
        rowId: row0._id,
        contractId: at,
        salt,
        deployer: SPONSOR,
        reason,
      })
    }
    // Not proof that the address is someone else's: no new address.
    expect(await replace('address_mismatch')).toBe(false)
    // The row is still held by that attempt; give it back as failed.
    await t.mutation(internal.passkeyAccountStore.markFailed, {
      rowId: row0._id,
      contractId: first,
      stage: 'failed',
      error: 'x',
      retry: false,
    })
    expect(await replace('other_signer')).toBe(true)
    const second = (await rowOf())!.account!
    expect(second.contractId).not.toBe(first)
    expect(second.stage).toBe('pending')
    expect(second.attempts).toBe(0)
    expect(second.retired?.map((r) => r.contractId)).toEqual([first])
    expect(second.contractId).toBe(
      accountAddress(second.salt, PASSPHRASE, SPONSOR)
    )
    expect(
      await t.run((ctx) => passkeyAccountOf(ctx, made.userId, PASSPHRASE))
    ).toEqual({
      contractId: second.contractId,
      network: PASSPHRASE,
      deployed: false,
    })
    // A retired salt is never used again.
    expect(await replace('other_code', row0.account!.salt)).toBe(false)
    // Three addresses in all; after that the conflict stays.
    expect(await replace('other_code')).toBe(true)
    expect(await replace('other_code')).toBe(false)
    expect((await rowOf())!.account!.retired).toHaveLength(2)
  })

  it('shows no address until the account is deployed', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    const mine = await as.query(api.passkeys.myPasskey, {})
    expect(mine?.account).toMatchObject({
      contractId: null,
      stage: 'setting-up',
      birth: null,
    })
  })

  it('stays unverified after a conflict', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = await t.run((ctx) =>
      ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', made.userId))
        .unique()
    )
    await claim(t, row!._id)
    await t.mutation(internal.passkeyAccountStore.markFailed, {
      rowId: row!._id,
      contractId: row!.account!.contractId,
      stage: 'conflict',
      error: 'other_signer',
      retry: false,
    })
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBeNull()
  })
})

describe('add a passkey to an email account', () => {
  async function emailAccount(t: T) {
    const result = (await t.action(api.auth.signIn, {
      provider: 'password',
      params: {
        email: 'reader@example.test',
        password: PASSWORD,
        flow: 'signUp',
      },
    })) as { tokens: { token: string } }
    return subject(result.tokens.token)
  }

  async function add(t: T, who: { userId: string; sessionId: string }) {
    const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
    const begun = await as.mutation(api.passkeys.beginAddPasskey, {
      origin: ORIGIN,
    })
    const made = await createCredential({
      challenge: begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
      userHandle: begun.options.user.id,
    })
    return { as, begun, made }
  }

  it('adds the passkey as sign-in and payment account, then signs in with it', async () => {
    const t = newTest()
    const who = await emailAccount(t)
    const { as, begun, made } = await add(t, who)
    // The email account never chose a handle: no email in the passkey name.
    expect(begun.options.user.name).toBe('Quilltip')
    const result = await as.action(api.passkeys.addPasskey, {
      challengeId: begun.challengeId,
      response: JSON.stringify(made.response),
      password: PASSWORD,
    })
    expect(result).toEqual({ withAccount: true })
    expect(await counts(t)).toMatchObject({
      users: 1,
      credentials: 1,
      deploys: 1,
    })
    const signedIn = (await (await signInWith(t, made.credential)).run()) as {
      tokens: { token: string }
    }
    expect(subject(signedIn.tokens.token).userId).toBe(who.userId)
  })

  it('adds a sign-in-only passkey when a wallet is already verified', async () => {
    const t = newTest()
    const who = await emailAccount(t)
    await t.run((ctx) =>
      ctx.db.patch(who.userId, {
        stellarAddress:
          'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )
    const { as, begun, made } = await add(t, who)
    const result = await as.action(api.passkeys.addPasskey, {
      challengeId: begun.challengeId,
      response: JSON.stringify(made.response),
      password: PASSWORD,
    })
    expect(result).toEqual({ withAccount: false })
    expect((await counts(t)).deploys).toBe(0)
  })

  it('asks a session older than ten minutes to sign in again', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const who = await emailAccount(t)
    vi.setSystemTime(Date.now() + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1)
    const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
    expect(
      await errorCode(
        as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
      )
    ).toBe('SIGN_IN_AGAIN')
  })

  it("refuses another session's or another account's challenge", async () => {
    const t = newTest()
    const who = await emailAccount(t)
    const { begun, made } = await add(t, who)
    // The same person in another session.
    const otherSession = await t.run((ctx) =>
      ctx.db.insert('authSessions', {
        userId: who.userId as Id<'users'>,
        expirationTime: Date.now() + 60_000,
      })
    )
    const elsewhere = t.withIdentity({
      subject: `${who.userId}|${otherSession}`,
    })
    expect(
      await errorCode(
        elsewhere.action(api.passkeys.addPasskey, {
          challengeId: begun.challengeId,
          response: JSON.stringify(made.response),
          password: PASSWORD,
        })
      )
    ).toBe('CHALLENGE_NOT_FOUND')
    expect((await counts(t)).credentials).toBe(0)
  })

  it('needs the password at the moment of adding: a wrong one adds nothing', async () => {
    const t = newTest()
    const who = await emailAccount(t)
    const { as, begun, made } = await add(t, who)
    expect(
      await errorCode(
        as.action(api.passkeys.addPasskey, {
          challengeId: begun.challengeId,
          response: JSON.stringify(made.response),
          password: 'not-the-password-1',
        })
      )
    ).toBe('PASSWORD_NOT_ACCEPTED')
    expect((await counts(t)).credentials).toBe(0)
  })

  it('checks the session when the add completes, not only when it starts', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const who = await emailAccount(t)
    const { as, begun, made } = await add(t, who)
    // Begun at once; completed when the session is past ten minutes.
    vi.setSystemTime(Date.now() + ADD_AGE_MS + 1)
    expect(
      await errorCode(
        as.action(api.passkeys.addPasskey, {
          challengeId: begun.challengeId,
          response: JSON.stringify(made.response),
          password: PASSWORD,
        })
      )
    ).toBe('SIGN_IN_AGAIN')
    expect((await counts(t)).credentials).toBe(0)
  })

  it('refuses an add from a session that was signed out after it began', async () => {
    const t = newTest()
    const who = await emailAccount(t)
    const { as, begun, made } = await add(t, who)
    await t.run((ctx) => ctx.db.delete(who.sessionId as Id<'authSessions'>))
    const code = await errorCode(
      as.action(api.passkeys.addPasskey, {
        challengeId: begun.challengeId,
        response: JSON.stringify(made.response),
        password: PASSWORD,
      })
    )
    expect(code === 'SIGN_IN_AGAIN' || code === 'NOT_SIGNED_IN').toBe(true)
    expect((await counts(t)).credentials).toBe(0)
  })

  it('refuses a second passkey, at the start and at the end', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    expect(
      await errorCode(
        as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
      )
    ).toBe('PASSKEY_EXISTS')
    const r = await registration(t)
    expect(
      await errorCode(
        t.mutation(internal.passkeys.attachPasskey, {
          userId: made.userId,
          verified: {
            credentialId: r.credential.id,
            publicKey: 'x',
            publicKeyRaw: '04' + 'ab'.repeat(64),
            counter: 0,
            backupEligible: true,
            backedUp: true,
            aaguid: '0',
          },
          userHandle: 'h',
          rpId: RP,
          salt: newAccountSalt(),
        })
      )
    ).toBe('PASSKEY_EXISTS')
  })

  it('refuses a signed-out caller', async () => {
    const t = newTest()
    expect(
      await errorCode(
        t.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
      )
    ).toBe('NOT_SIGNED_IN')
  })
})
