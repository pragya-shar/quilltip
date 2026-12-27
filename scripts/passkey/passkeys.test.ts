/// <reference types="vite/client" />
/**
 * Passkey accounts and sign-in (convex/passkeys.ts, the `passkey` provider in
 * convex/auth.ts), with real Convex Auth and a software authenticator.
 */
import {
  bindingIsCurrent,
  insertSessionBinding,
} from '../../convex/lib/liveSession'
import { advanceAccountGeneration } from '../../convex/lib/passkey/accountOf'
import { guardAuthStore, guardSignIn } from '../../convex/lib/authUserWrites'
import { ConvexError } from 'convex/values'
import { action, internalMutation } from '../../convex/_generated/server'
import { withSlowPassword } from '../lib/slowPassword'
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
import {
  accountAddress,
  newAccountSalt,
} from '../../convex/lib/passkey/account'
import { passkeyAccountOf } from '../../convex/lib/passkey/accountOf'
import {
  ACCOUNTS_PER_DAY,
  ACCOUNTS_PER_HOUR,
  LATE_COMMIT_MARGIN_MS,
  LOST_OUTCOME_RETRY_MS,
  ADD_PASSKEY_SESSION_MAX_AGE_MS,
  CHALLENGES_PER_WINDOW,
} from '../../convex/passkeys'
import {
  BACKUP_LOOK_MS,
  DEPLOY_LEASE_MS,
  LOOK_MARGIN_MS,
  LOOK_MS,
  MAX_DEPLOY_ATTEMPTS,
  RETRY_LOST_MS,
  WALLET_LINKED,
  nextLookMs,
} from '../../convex/passkeyAccountStore'
import { NOT_LANDED } from '../../convex/lib/passkey/deploy'
import { hasPasskeyAccount } from '../../convex/lib/passkey/accountOf'
import { readV2Config } from '../../lib/stellar/v2/config'
import { scopeOnThisNetwork } from '../../components/newcomer/live/keyScope'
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

type T = ReturnType<typeof newTest>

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
  process.env.PASSKEY_ADD = 'open'
})

// Scheduled functions (the deploy) wait: each test drives the store itself.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** The attempt that holds the row now (the count its claim returned). */
async function attemptOf(t: T, rowId: Id<'passkeyCredentials'>) {
  return (await t.run((ctx) => ctx.db.get(rowId)))!.account!.attempts
}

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
    // Saved as "Quilltip", never under a generated handle.
    expect(begun.options.user.name).toBe('Quilltip')
    expect(begun.options.user.displayName).toBe('Quilltip')
    expect(begun.options.rp.id).toBe(RP)
    expect(begun.options.authenticatorSelection.residentKey).toBe('required')
    expect(begun.options.pubKeyCredParams).toEqual([
      { type: 'public-key', alg: -7 },
    ])
    const user = await t.run((ctx) => ctx.db.get(userId))
    expect(user?.username).toMatch(/^reader_[a-z2-9]{5}$/)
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
    const name = (await t.run((ctx) =>
      ctx.db.get(r.begun.challengeId as Id<'passkeyChallenges'>)
    ))!.username!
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

  it("names the account's address with its challenge, and makes the account there", async () => {
    const t = newTest()
    const r = await registration(t)
    const stored = (await t.run((ctx) =>
      ctx.db.get(r.begun.challengeId as Id<'passkeyChallenges'>)
    ))!
    expect(stored.accountSalt).toMatch(/^[0-9a-f]{64}$/)
    expect(stored.accountDeployer).toBe(SPONSOR)
    expect(r.begun.account).toEqual({
      contractId: accountAddress(stored.accountSalt!, PASSPHRASE, SPONSOR),
      network: PASSPHRASE,
    })
    // Each challenge its own salt: never two accounts at one address.
    const other = await t.mutation(api.passkeys.beginRegistration, {
      origin: ORIGIN,
    })
    expect(other.account.contractId).not.toBe(r.begun.account.contractId)
    const result = await t.action(api.auth.signIn, {
      provider: 'passkey',
      params: {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
        address: r.begun.account.contractId,
      },
    })
    const { userId } = subject(
      (result as { tokens: { token: string } }).tokens.token
    )
    const row = (await rowOf(t, userId as Id<'users'>))!
    expect(row.account).toMatchObject({
      contractId: r.begun.account.contractId,
      salt: stored.accountSalt,
      deployer: SPONSOR,
      stage: 'pending',
    })
  })

  it('makes no account for an answer that names another address, and uses its challenge up', async () => {
    const t = newTest()
    const r = await registration(t)
    const elsewhere = await t.mutation(api.passkeys.beginRegistration, {
      origin: ORIGIN,
    })
    const send = (address: string) =>
      t.action(api.auth.signIn, {
        provider: 'passkey',
        params: {
          flow: 'register',
          challengeId: r.begun.challengeId,
          response: JSON.stringify(r.response),
          address,
        },
      })
    expect(await errorCode(send(elsewhere.account.contractId))).toBe(
      'PASSKEY_INVALID'
    )
    expect(await counts(t)).toMatchObject({
      users: 0,
      credentials: 0,
      deploys: 0,
    })
    // The challenge is used: not even its own address makes an account now.
    expect(await errorCode(send(r.begun.account.contractId))).toBe(
      'CHALLENGE_USED'
    )
    expect(await counts(t)).toMatchObject({ users: 0, credentials: 0 })
  })

  it('a challenge issued with no salt (before this release) gets a new one at the finish', async () => {
    const t = newTest()
    const r = await registration(t)
    await t.run((ctx) =>
      ctx.db.patch(r.begun.challengeId as Id<'passkeyChallenges'>, {
        accountSalt: undefined,
        accountDeployer: undefined,
      })
    )
    const result = await register(t, r.begun.challengeId, r.response)
    const { userId } = subject(
      (result as { tokens: { token: string } }).tokens.token
    )
    const a = (await rowOf(t, userId as Id<'users'>))!.account!
    expect(a.salt).toMatch(/^[0-9a-f]{64}$/)
    expect(a.contractId).not.toBe(r.begun.account.contractId)
    expect(a.contractId).toBe(accountAddress(a.salt, PASSPHRASE, SPONSOR))
  })

  it('accepts a registration answer once: a resend is refused and makes nothing', async () => {
    const t = newTest()
    const r = await registration(t)
    await register(t, r.begun.challengeId, r.response)
    const before = await counts(t)
    expect(before).toMatchObject({ users: 1, credentials: 1, deploys: 1 })
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'CHALLENGE_USED'
    )
    expect(await counts(t)).toEqual(before)
    const sessions = await t.run((ctx) =>
      ctx.db.query('authSessions').collect()
    )
    expect(sessions).toHaveLength(1)
  })

  it('after a lost answer, the made passkey signs in to its account with a challenge bound to it', async () => {
    const t = newTest()
    const r = await registration(t)
    const made = subject(
      (
        (await register(t, r.begun.challengeId, r.response)) as {
          tokens: { token: string }
        }
      ).tokens.token
    )
    // The reply was lost: the browser signs in with that one passkey.
    const begun = await t.mutation(api.passkeys.beginSignIn, {
      origin: ORIGIN,
      credentialId: r.credential.id,
    })
    const response = await getAssertion(r.credential, {
      challenge: begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
    })
    const out = (await t.action(api.auth.signIn, {
      provider: 'passkey',
      params: {
        flow: 'signIn',
        challengeId: begun.challengeId,
        response: JSON.stringify(response),
      },
    })) as { tokens: { token: string } }
    expect(subject(out.tokens.token).userId).toBe(made.userId)
    expect(await counts(t)).toMatchObject({ users: 1, credentials: 1 })
  })

  it('a sign-in bound to a passkey that made no account says so; any other failure does not', async () => {
    const t = newTest()
    // The answer never arrived: a passkey on the device, no account here.
    const r = await registration(t)
    const signInWith = async (bound: boolean, counter?: number) => {
      const begun = await t.mutation(
        api.passkeys.beginSignIn,
        bound
          ? { origin: ORIGIN, credentialId: r.credential.id }
          : { origin: ORIGIN }
      )
      const response = await getAssertion(r.credential, {
        challenge: begun.options.challenge,
        origin: ORIGIN,
        rpId: RP,
        ...(counter === undefined ? {} : { counter }),
      })
      return errorCode(
        t.action(api.auth.signIn, {
          provider: 'passkey',
          params: {
            flow: 'signIn',
            challengeId: begun.challengeId,
            response: JSON.stringify(response),
          },
        })
      )
    }
    expect(await signInWith(true)).toBe('PASSKEY_NO_ACCOUNT')
    // Unbound, one answer for an unknown passkey and a failed check.
    expect(await signInWith(false)).toBe('PASSKEY_NOT_RECOGNIZED')
    // With an account, a failed check on the bound challenge is not "no
    // account": the screen must never tell the owner to delete it.
    await register(t, r.begun.challengeId, r.response)
    expect(await signInWith(true, 5)).toBeNull()
    // The sign count did not go up: a failed check, on a known passkey.
    expect(await signInWith(true, 5)).toBe('PASSKEY_NOT_RECOGNIZED')
  })

  it('two answers sent at once make one account; the other is refused', async () => {
    const t = newTest()
    const r = await registration(t)
    const codes = await Promise.all([
      errorCode(register(t, r.begun.challengeId, r.response)),
      errorCode(register(t, r.begun.challengeId, r.response)),
    ])
    expect(codes.sort()).toEqual(['CHALLENGE_USED', null].sort())
    expect(await counts(t)).toMatchObject({ users: 1, credentials: 1 })
  })

  it('refuses another passkey on a used registration challenge', async () => {
    const t = newTest()
    const r = await registration(t)
    await register(t, r.begun.challengeId, r.response)
    const other = await createCredential({
      challenge: r.begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
      userHandle: r.begun.options.user.id,
    })
    expect(
      await errorCode(register(t, r.begun.challengeId, other.response))
    ).toBe('CHALLENGE_USED')
    expect((await counts(t)).users).toBe(1)
  })

  it('never registers a known credential id and key again, on a new challenge', async () => {
    const t = newTest()
    const victim = await registration(t)
    await register(t, victim.begun.challengeId, victim.response)
    // Both are public on chain after the deploy; attestation none signs
    // nothing, so the public key alone builds a registration answer.
    const publicOnly = {
      publicKey: victim.credential.keys.publicKey,
    } as CryptoKeyPair
    const forged = await registration(t, {
      credentialId: Buffer.from(victim.credential.id, 'base64url'),
      keys: publicOnly,
    })
    expect(
      await errorCode(register(t, forged.begun.challengeId, forged.response))
    ).toBe('CREDENTIAL_IN_USE')
    expect(await counts(t)).toMatchObject({ users: 1, credentials: 1 })
  })

  it('refuses any answer on a used challenge, even after it has ended', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const r = await registration(t)
    await register(t, r.begun.challengeId, r.response)
    vi.setSystemTime(r.begun.expiresAt + 1)
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'CHALLENGE_USED'
    )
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

  it('pauses new accounts at the global hourly cap, before the ceremony', async () => {
    const t = newTest()
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:hour',
        windowStart: Date.now(),
        count: ACCOUNTS_PER_HOUR,
      })
    )
    expect(
      await errorCode(
        t.mutation(api.passkeys.beginRegistration, { origin: ORIGIN })
      )
    ).toBe('ACCOUNTS_PAUSED')
    // No challenge: the device is never asked to make a passkey.
    expect(
      await t.run((ctx) => ctx.db.query('passkeyChallenges').collect())
    ).toHaveLength(0)
  })

  it('still pauses at the answer when the cap filled during the ceremony', async () => {
    const t = newTest()
    const r = await registration(t)
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:hour',
        windowStart: Date.now(),
        count: ACCOUNTS_PER_HOUR,
      })
    )
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'ACCOUNTS_PAUSED'
    )
    expect((await counts(t)).users).toBe(0)
  })
})

describe('what became of a lost passkey (lostPasskeyOutcome)', () => {
  const outcome = (t: T, challengeId: string, credentialId: string) =>
    t.mutation(api.passkeys.lostPasskeyOutcome, { challengeId, credentialId })

  it('account: the passkey this challenge made has its account here', async () => {
    const t = newTest()
    const r = await registration(t)
    await register(t, r.begun.challengeId, r.response)
    expect(await outcome(t, r.begun.challengeId, r.credential.id)).toEqual({
      outcome: 'account',
    })
    const row = await t.run((ctx) => ctx.db.get(r.begun.challengeId))
    expect(row?.outcome).toBe('account')
  })

  it('wait while the challenge may still be answered; none once it has ended unused', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    try {
      const t = newTest()
      const r = await registration(t)
      expect(LATE_COMMIT_MARGIN_MS).toBe(60_000)
      const ends = r.begun.expiresAt
      vi.setSystemTime(ends - 60_000)
      expect(await outcome(t, r.begun.challengeId, r.credential.id)).toEqual({
        outcome: 'wait',
        retryInMs: 121_000,
      })
      // At the end, and for a minute after it, a use that began before the
      // end may still commit: wait.
      for (const at of [ends, ends + 59_000, ends + LATE_COMMIT_MARGIN_MS]) {
        vi.setSystemTime(at)
        expect(
          (await outcome(t, r.begun.challengeId, r.credential.id)).outcome
        ).toBe('wait')
      }
      vi.setSystemTime(ends + 61_000)
      expect(await outcome(t, r.begun.challengeId, r.credential.id)).toEqual({
        outcome: 'none',
      })
      // And truly none: the answer is refused now.
      expect(
        await errorCode(register(t, r.begun.challengeId, r.response))
      ).toBe('CHALLENGE_EXPIRED')
      expect((await counts(t)).users).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('none once the answer that used the challenge was refused, and recorded so', async () => {
    const t = newTest()
    // The challenge is issued below the cap; the cap is full when it is used.
    const s = await registration(t)
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:hour',
        windowStart: Date.now(),
        count: ACCOUNTS_PER_HOUR,
      })
    )
    expect(await errorCode(register(t, s.begun.challengeId, s.response))).toBe(
      'ACCOUNTS_PAUSED'
    )
    const row = await t.run((ctx) => ctx.db.get(s.begun.challengeId))
    expect(row?.usedAt).toBeDefined()
    expect(row?.outcome).toBe('refused')
    expect(await outcome(t, s.begun.challengeId, s.credential.id)).toEqual({
      outcome: 'none',
    })
  })

  it('wait while a used answer is being handled (no passkey, nothing recorded)', async () => {
    const t = newTest()
    const r = await registration(t)
    await t.run((ctx) =>
      ctx.db.patch(r.begun.challengeId, { usedAt: Date.now() })
    )
    expect(LOST_OUTCOME_RETRY_MS).toBe(10_000)
    expect(await outcome(t, r.begun.challengeId, r.credential.id)).toEqual({
      outcome: 'wait',
      retryInMs: LOST_OUTCOME_RETRY_MS,
    })
  })

  it('a resend refused as used never marks a challenge that made the account', async () => {
    const t = newTest()
    const r = await registration(t)
    await register(t, r.begun.challengeId, r.response)
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'CHALLENGE_USED'
    )
    const row = await t.run((ctx) => ctx.db.get(r.begun.challengeId))
    expect(row?.outcome).toBe('account')
  })

  it("another account's passkey with this challenge is not account", async () => {
    const t = newTest()
    const made = await registration(t)
    await register(t, made.begun.challengeId, made.response)
    // Someone's own unused challenge, paired with a known credential id.
    const mine = await registration(t)
    expect(
      (await outcome(t, mine.begun.challengeId, made.credential.id)).outcome
    ).toBe('wait')
  })

  it('unknown for a challenge that is not a registration here, or is gone; never none', async () => {
    const t = newTest()
    const r = await registration(t)
    const signIn = await t.mutation(api.passkeys.beginSignIn, {
      origin: ORIGIN,
    })
    for (const id of ['not-an-id', signIn.challengeId]) {
      expect(await outcome(t, id, r.credential.id)).toEqual({
        outcome: 'unknown',
      })
    }
    // Pruned a day after it ended.
    await t.run((ctx) => ctx.db.delete(r.begun.challengeId))
    expect(await outcome(t, r.begun.challengeId, r.credential.id)).toEqual({
      outcome: 'unknown',
    })
  })

  it('account when the challenge recorded one, even asked with another passkey', async () => {
    const t = newTest()
    const r = await registration(t)
    await t.run((ctx) =>
      ctx.db.patch(r.begun.challengeId, {
        usedAt: Date.now(),
        outcome: 'account',
      })
    )
    expect(
      await outcome(t, r.begun.challengeId, 'BBBBBBBBBBBBBBBBBBBBBB')
    ).toEqual({ outcome: 'account' })
  })

  it('unknown for a challenge of another purpose, even one with a user handle', async () => {
    const t = newTest()
    const r = await registration(t)
    const add = await t.run((ctx) =>
      ctx.db.insert('passkeyChallenges', {
        purpose: 'add',
        challenge: 'x',
        origin: ORIGIN,
        rpId: RP,
        userHandle: 'h',
        issuedAt: Date.now() - 10 * 60_000,
        expiresAt: Date.now() - 5 * 60_000,
      })
    )
    expect(await outcome(t, add, r.credential.id)).toEqual({
      outcome: 'unknown',
    })
  })

  it('records a refusal only on a used registration challenge, never over an account', async () => {
    const t = newTest()
    const record = (challengeId: string) =>
      t.mutation(internal.passkeys.recordRegistrationRefusal, { challengeId })
    const unused = await registration(t)
    await record(unused.begun.challengeId)
    expect(
      (await t.run((ctx) => ctx.db.get(unused.begun.challengeId)))?.outcome
    ).toBeUndefined()
    const made = await registration(t)
    await register(t, made.begun.challengeId, made.response)
    await record(made.begun.challengeId)
    expect(
      (await t.run((ctx) => ctx.db.get(made.begun.challengeId)))?.outcome
    ).toBe('account')
    const add = await t.run((ctx) =>
      ctx.db.insert('passkeyChallenges', {
        purpose: 'add',
        challenge: 'x',
        origin: ORIGIN,
        rpId: RP,
        issuedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        usedAt: Date.now(),
      })
    )
    await record(add)
    expect((await t.run((ctx) => ctx.db.get(add)))?.outcome).toBeUndefined()
  })

  it('refuses a credential id that is not one, and writes nothing', async () => {
    const t = newTest()
    const r = await registration(t)
    expect(await errorCode(outcome(t, r.begun.challengeId, 'short'))).toBe(
      'PASSKEY_INVALID'
    )
    const before = await t.run((ctx) => ctx.db.get(r.begun.challengeId))
    await outcome(t, r.begun.challengeId, r.credential.id)
    expect(await t.run((ctx) => ctx.db.get(r.begun.challengeId))).toEqual(
      before
    )
  })
})

describe('limits', () => {
  it('pauses new accounts at the global daily cap, before the ceremony', async () => {
    const t = newTest()
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:day',
        windowStart: Date.now(),
        count: ACCOUNTS_PER_DAY,
      })
    )
    expect(
      await errorCode(
        t.mutation(api.passkeys.beginRegistration, { origin: ORIGIN })
      )
    ).toBe('ACCOUNTS_PAUSED')
  })

  it('opens again when the window ends', async () => {
    const t = newTest()
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'passkey-accounts:hour',
        windowStart: Date.now() - 60 * 60_000,
        count: ACCOUNTS_PER_HOUR,
      })
    )
    await createAccount(t)
    expect((await counts(t)).users).toBe(1)
  })

  it('caps registration challenges, never sign-in: a script blocks no sign-in', async () => {
    const t = newTest()
    const made = await createAccount(t)
    // The window as a script leaves it: full.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) => q.eq('key', 'passkey-challenge:all'))
        .unique()
      await ctx.db.patch(row!._id, {
        windowStart: Date.now(),
        count: CHALLENGES_PER_WINDOW,
      })
    })
    expect(
      await errorCode(
        t.mutation(api.passkeys.beginRegistration, { origin: ORIGIN })
      )
    ).toBe('PASSKEY_BUSY')
    const before = await t.run(
      async (ctx) => (await ctx.db.query('passkeyChallenges').collect()).length
    )
    // A script takes sign-in challenges: nothing is stored, nothing refused.
    for (let i = 0; i < 50; i++) {
      await t.mutation(api.passkeys.beginSignIn, { origin: ORIGIN })
    }
    const after = await t.run(
      async (ctx) => (await ctx.db.query('passkeyChallenges').collect()).length
    )
    expect(after).toBe(before)
    const { run } = await signInWith(t, made.credential)
    const out = (await run()) as { tokens?: { token: string } | null }
    expect(subject(out.tokens!.token).userId).toBe(made.userId)
  })

  it('refuses a sign-in challenge that is forged, altered or for another purpose', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const { begun, response } = await signInWith(t, made.credential)
    const [body, mac] = begun.challengeId.split('.')
    const flipped = (mac![0] === 'A' ? 'B' : 'A') + mac!.slice(1)
    for (const challengeId of [`${body}.${flipped}`, 'x.y', 'nonsense']) {
      expect(
        await errorCode(
          t.action(api.auth.signIn, {
            provider: 'passkey',
            params: {
              flow: 'signIn',
              challengeId,
              response: JSON.stringify(response),
            },
          })
        )
      ).toBe('CHALLENGE_NOT_FOUND')
    }
  })

  it('refuses a credential id outside 16 to 1023 bytes, and a malformed salt', async () => {
    const t = newTest()
    const r = await registration(t, { credentialId: new Uint8Array(8) })
    expect(await errorCode(register(t, r.begun.challengeId, r.response))).toBe(
      'PASSKEY_NOT_VERIFIED'
    )
    expect((await counts(t)).users).toBe(0)
    for (const salt of ['zz'.repeat(32), '00'.repeat(32), 'ab']) {
      expect(
        await errorCode(
          t.mutation(internal.passkeys.createAccount, {
            verified: {
              credentialId: 'AAAAAAAAAAAAAAAAAAAAAA',
              publicKey: 'x',
              publicKeyRaw: '04' + 'ab'.repeat(64),
              counter: 0,
              backupEligible: true,
              backedUp: true,
              aaguid: '0',
            },
            userHandle: 'h',
            username: null,
            caller: null,
            challengeId: 'unknown-challenge',
            rpId: RP,
            salt,
          })
        )
      ).toBe('PASSKEY_INVALID')
    }
  })

  it('refuses a sign-in challenge after its five minutes', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const made = await createAccount(t)
    const { run } = await signInWith(t, made.credential)
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1_000)
    expect(await errorCode(run())).toBe('CHALLENGE_EXPIRED')
  })

  it('prunes old challenge rows until none is left, page after page', async () => {
    const t = newTest()
    const old = Date.now() - 3 * 24 * 60 * 60_000
    await t.run(async (ctx) => {
      for (let i = 0; i < 250; i++) {
        await ctx.db.insert('passkeyChallenges', {
          purpose: 'register',
          challenge: `c${i}`,
          origin: ORIGIN,
          rpId: RP,
          issuedAt: old,
          expiresAt: old,
        })
      }
    })
    expect(await t.mutation(internal.passkeys.pruneChallenges, {})).toBe(200)
    const next = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('pruneChallenges')
      )
    )
    expect(next).toHaveLength(1)
    expect(await t.mutation(internal.passkeys.pruneChallenges, {})).toBe(50)
  })

  it('issues sign-in challenges only to an allowed origin', async () => {
    const t = newTest()
    expect(
      await errorCode(
        t.mutation(api.passkeys.beginSignIn, { origin: 'https://evil.example' })
      )
    ).toBe('ORIGIN_NOT_ALLOWED')
  })

  it('refuses a sign count that does not go up, where it is recorded', async () => {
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
    // A second sign-in that passed against an older count loses here.
    expect(await errorCode(record(6, 'n2'))).toBe('PASSKEY_NOT_RECOGNIZED')
    expect((await rowOf(t, made.userId))!.counter).toBe(7)
  })

  it('asks an account with no password and no passkey for proof it cannot give', async () => {
    const t = newTest()
    const userId = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'nopass1',
        usernameLower: 'nopass1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    const sessionId = await t.run((ctx) =>
      ctx.db.insert('authSessions', {
        userId,
        expirationTime: Date.now() + 60 * 60_000,
      })
    )
    const as = t.withIdentity({ subject: `${userId}|${sessionId}` })
    expect(
      await errorCode(
        as.action(api.passkeys.addPasskey, {
          challengeId: 'x',
          response: '{}',
          password: 'anything-1',
        })
      )
    ).toBe('PASSKEY_PROOF_NEEDED')
  })

  it('makes no account without the sponsor key the address is derived from', async () => {
    const t = newTest()
    const saved = process.env.SPONSOR_PUBLIC_KEY
    process.env.SPONSOR_PUBLIC_KEY = ''
    try {
      // Refused before the ceremony: no passkey is left on the device.
      expect(
        await errorCode(
          t.mutation(api.passkeys.beginRegistration, { origin: ORIGIN })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect((await counts(t)).users).toBe(0)
    } finally {
      process.env.SPONSOR_PUBLIC_KEY = saved
    }
  })
})

describe('the deploy record', () => {
  async function fresh(t: T) {
    const made = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    return { made, row, address: row.account!.contractId }
  }
  const scheduledDeploys = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('passkeyDeploy') && f.state.kind === 'pending'
      )
    )
  const finish = async (
    t: T,
    rowId: Id<'passkeyCredentials'>,
    contractId: string,
    outcome:
      | { kind: 'deployed'; txHash: string; ledger: number }
      | { kind: 'conflict'; reason: string }
      | { kind: 'failed'; error: string; retry: boolean }
      | { kind: 'waiting'; until: number },
    deployer: string | null = SPONSOR
  ) =>
    t.mutation(internal.passkeyAccountStore.finishDeploy, {
      rowId,
      attempt: await attemptOf(t, rowId),
      contractId,
      outcome:
        outcome.kind === 'deployed'
          ? {
              ...outcome,
              birthWasmHash: 'cd'.repeat(32),
              birthConstructorArgsHash: 'ef'.repeat(32),
            }
          : outcome,
      salt: newAccountSalt(),
      deployer,
    })

  it('claims once: never a row another attempt holds, again only after the lease', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const { row, address } = await fresh(t)
    const first = await claim(t, row._id)
    expect(first).toMatchObject({ contractId: address, deployer: SPONSOR })
    expect(await claim(t, row._id)).toBeNull()
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    expect(await claim(t, row._id)).toMatchObject({ attempts: 2 })
  })

  it('sweeps attempts that died while they held the row, and only those', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const a = await fresh(t)
    const b = await fresh(t)
    await claim(t, a.row._id)
    await claim(t, b.row._id)
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    // b's attempt is still alive (it wrote just now).
    await t.run((ctx) =>
      ctx.db.patch(b.row._id, {
        account: {
          ...b.row.account!,
          stage: 'deploying',
          updatedAt: Date.now(),
        },
      })
    )
    const before = (await scheduledDeploys(t)).length
    expect(
      await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
    ).toBe(1)
    const now = await scheduledDeploys(t)
    expect(now.length).toBe(before + 1)
    expect(now.at(-1)!.args[0]).toEqual({ rowId: a.row._id })
  })

  it('restarts an account still pending past the lease, whose one scheduled run was lost, and not a younger one', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    // `a` was made long ago and its run never claimed it; `b` was given
    // back long ago and its run was lost too; `c` is new, its run to come.
    const a = await fresh(t)
    const b = await fresh(t)
    await t.run((ctx) =>
      ctx.db.patch(b.row._id, {
        account: { ...b.row.account!, givenBack: true },
      })
    )
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    const c = await fresh(t)
    const before = (await scheduledDeploys(t)).length
    expect(
      await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
    ).toBe(2)
    const now = await scheduledDeploys(t)
    expect(now.length).toBe(before + 2)
    // The restart is the row's own first run, scheduled again.
    expect(now.slice(-2).map((f) => f.args[0])).toEqual([
      { rowId: a.row._id, firstOnly: true },
      { rowId: b.row._id, firstOnly: true },
    ])
    // It takes attempt 1 through the usual claim, so a run scheduled
    // before it that starts late finds the account taken.
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: b.row._id,
        firstOnly: true,
      })
    ).toMatchObject({ attempts: 1 })
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: b.row._id,
        firstOnly: true,
      })
    ).toBeNull()
    expect((await rowOf(t, b.made.userId))!.account).toMatchObject({
      stage: 'deploying',
      attempts: 1,
      givenBack: true,
    })
    expect((await rowOf(t, c.made.userId))!.account).toMatchObject({
      stage: 'pending',
      attempts: 0,
    })
  })

  it('restarts at most five pending accounts a run, oldest first, one ledger apart, and none pending for over a day', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const start = Date.now()
    const made: Awaited<ReturnType<typeof fresh>>[] = []
    for (let i = 0; i < 8; i++) made.push(await fresh(t))
    // Row 0 has waited over a day; rows 1 to 7 are past the lease, row 7
    // the oldest of them.
    const now = start + 25 * 60 * 60_000
    const age = [
      25 * 60 * 60_000,
      ...[1, 2, 3, 4, 5, 6, 7].map((i) => DEPLOY_LEASE_MS + i * 60_000),
    ]
    for (const [i, m] of made.entries())
      await t.run((ctx) =>
        ctx.db.patch(m.row._id, {
          account: { ...m.row.account!, updatedAt: now - age[i]! - 1_000 },
        })
      )
    vi.setSystemTime(now)
    const before = (await scheduledDeploys(t)).length
    expect(
      await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
    ).toBe(5)
    const runs = (await scheduledDeploys(t)).slice(before)
    expect(runs.map((f) => f.args[0])).toEqual(
      [7, 6, 5, 4, 3].map((i) => ({
        rowId: made[i]!.row._id,
        firstOnly: true,
      }))
    )
    expect(runs.map((f) => f.scheduledTime - runs[0]!.scheduledTime)).toEqual([
      0, 6_000, 12_000, 18_000, 24_000,
    ])
    // The row over a day old stays as it was: pending, with no attempt.
    expect((await rowOf(t, made[0]!.made.userId))!.account).toMatchObject({
      stage: 'pending',
      attempts: 0,
    })
  })

  it("a restart finds a row its own late run took and failed: it claims nothing, and the failure waits for the person's retry", async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const { made, row, address } = await fresh(t)
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
    // The row's own run, late, claims first and fails with no retry.
    await t.mutation(internal.passkeyAccountStore.claimDeploy, {
      rowId: row._id,
      firstOnly: true,
    })
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'SPONSOR_DISABLED',
      retry: false,
    })
    // The restart's run claims as the first run does.
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
        firstOnly: true,
      })
    ).toBeNull()
    expect((await rowOf(t, made.userId))!.account).toMatchObject({
      stage: 'failed',
      error: 'SPONSOR_DISABLED',
      attempts: 1,
    })
  })

  it('records a deploy and makes the address the verified one', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    expect(
      await finish(t, row._id, address, {
        kind: 'deployed',
        txHash: 'ab'.repeat(32),
        ledger: 9,
      })
    ).toBe('deployed')
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBe(address)
  })

  it('a stale attempt changes nothing: another address, or a row no longer deploying', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    const other = accountAddress(newAccountSalt(), PASSPHRASE, SPONSOR)
    expect(
      await finish(t, row._id, other, {
        kind: 'deployed',
        txHash: 'ab'.repeat(32),
        ledger: 9,
      })
    ).toBe('stale')
    expect(
      await finish(t, row._id, other, {
        kind: 'conflict',
        reason: 'other_signer',
      })
    ).toBe('stale')
    expect(
      await t.mutation(internal.passkeyAccountStore.markFailed, {
        rowId: row._id,
        attempt: await attemptOf(t, row._id),
        contractId: other,
        stage: 'failed',
        error: 'x',
        retry: false,
      })
    ).toBe(false)
    expect((await rowOf(t, made.userId))!.account).toMatchObject({
      stage: 'deploying',
      contractId: address,
    })
    // Deployed: nothing can replace it.
    expect(
      await finish(t, row._id, address, {
        kind: 'deployed',
        txHash: 'ab'.repeat(32),
        ledger: 9,
      })
    ).toBe('deployed')
    expect(
      await finish(t, row._id, address, {
        kind: 'conflict',
        reason: 'other_signer',
      })
    ).toBe('stale')
    expect(
      await t.mutation(internal.passkeyAccountStore.replaceAddress, {
        rowId: row._id,
        attempt: await attemptOf(t, row._id),
        contractId: address,
        salt: newAccountSalt(),
        deployer: SPONSOR,
        reason: 'other_signer',
      })
    ).toBe(false)
    expect((await rowOf(t, made.userId))!.account).toMatchObject({
      stage: 'deployed',
      contractId: address,
    })
  })

  it('replaces a proven conflict with a new address, resets the attempts, schedules its deploy', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    const before = (await scheduledDeploys(t)).length
    expect(
      await finish(t, row._id, address, {
        kind: 'conflict',
        reason: 'deployer_changed',
      })
    ).toBe('replaced')
    const a = (await rowOf(t, made.userId))!.account!
    expect(a).toMatchObject({
      stage: 'pending',
      attempts: 0,
      deployer: SPONSOR,
    })
    expect(a.contractId).not.toBe(address)
    expect(a.retired?.map((r) => r.contractId)).toEqual([address])
    const scheduled = await scheduledDeploys(t)
    expect(scheduled.length).toBe(before + 1)
    // The new address's first attempt only, as for a new account.
    expect(scheduled.at(-1)!.args[0]).toEqual({
      rowId: row._id,
      firstOnly: true,
    })
  })

  it('takes over only the attempt a stopped run left deploying, and only that attempt', async () => {
    const t = newTest()
    const { row, address } = await fresh(t)
    const take = (attempt: number, contractId = address) =>
      t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
        takeover: attempt,
        contractId,
      })
    // Not claimed yet: nothing to take over.
    expect(await take(0)).toBeNull()
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
        firstOnly: true,
        inline: true,
      })
    ).toMatchObject({ attempts: 1 })
    expect(await take(2)).toBeNull()
    // The attempt ended (failed, its retry scheduled): its outcome stands.
    expect(
      await finish(t, row._id, address, {
        kind: 'failed',
        error: 'SPONSOR_FAILED',
        retry: true,
      })
    ).toBe('failed')
    expect(await take(1)).toBeNull()
    // Left deploying: taken over as the next attempt.
    await t.run(async (ctx) => {
      const r = (await ctx.db.get(row._id))!
      await ctx.db.patch(row._id, {
        account: { ...r.account!, stage: 'deploying' },
      })
    })
    // Another address (one a replacement gave): not this attempt's.
    expect(
      await take(1, address.slice(0, -1) + (address.endsWith('A') ? 'B' : 'A'))
    ).toBeNull()
    expect(await take(1)).toMatchObject({ attempts: 2 })
    expect(await take(1)).toBeNull()
  })

  it('an attempt that waits for the deploy it sent: held with no run, looked at, never counted, and taken by nothing else', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    const { made, row, address } = await fresh(t)
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
        firstOnly: true,
        inline: true,
      })
    ).toMatchObject({ attempts: 1 })
    const now = Date.now()
    const until = now + 60_000
    expect(await finish(t, row._id, address, { kind: 'waiting', until })).toBe(
      'waiting'
    )
    const account = async () => (await rowOf(t, made.userId))!.account!
    expect(await account()).toMatchObject({
      stage: 'deploying',
      attempts: 1,
      waitingUntil: until,
    })
    const looks = async () =>
      (await scheduledDeploys(t)).filter((f) => f.name.includes('look'))
    const [first, ...more] = await looks()
    expect(more).toEqual([])
    expect(first!.args[0]).toEqual({
      rowId: row._id,
      contractId: address,
      attempt: 1,
    })
    expect(first!.scheduledTime - now).toBeGreaterThanOrEqual(LOOK_MS)
    expect(first!.scheduledTime - now).toBeLessThan(LOOK_MS + 50)
    // Nothing else takes it: a retry, the scheduled run, the takeover
    // check, the person's own retry.
    expect(await claim(t, row._id)).toBeNull()
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
        takeover: 1,
        contractId: address,
      })
    ).toBeNull()
    await t.mutation(internal.passkeyAccountStore.checkInlineDeploy, {
      rowId: row._id,
      contractId: address,
      attempt: 1,
    })
    expect(
      (await scheduledDeploys(t)).filter((f) => f.args[0].takeover)
    ).toEqual([])
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    expect(await as.mutation(api.passkeyAccountStore.retryMyAccount, {})).toBe(
      false
    )
    expect(
      await t.query(internal.passkeyAccountStore.waitingTarget, {
        rowId: row._id,
        contractId: address,
        attempt: 1,
      })
    ).toMatchObject({ contractId: address, attempts: 1, waitingUntil: until })
    // A look that sees it can still land: waits again, still attempt 1.
    expect(await finish(t, row._id, address, { kind: 'waiting', until })).toBe(
      'waiting'
    )
    expect(await account()).toMatchObject({ stage: 'deploying', attempts: 1 })
    // A look that sees it landed: recorded, the wait over.
    expect(
      await finish(t, row._id, address, {
        kind: 'deployed',
        txHash: 'ab'.repeat(32),
        ledger: 1001,
      })
    ).toBe('deployed')
    const done = await account()
    expect(done).toMatchObject({ stage: 'deployed', attempts: 1 })
    expect(done.waitingUntil).toBeUndefined()
  })

  it('a waiting attempt has one backup look, past its last: it starts a look only while the attempt still waits', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    const { row, address } = await fresh(t)
    await t.mutation(internal.passkeyAccountStore.claimDeploy, {
      rowId: row._id,
      firstOnly: true,
      inline: true,
    })
    const pending = (part: string) =>
      t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect()).filter(
          (f) => f.name.includes(part) && f.state.kind === 'pending'
        )
      )
    const now = Date.now()
    const until = now + 60_000
    const at = { rowId: row._id, contractId: address, attempt: 1 }
    // Held by its run, not waiting: a backup starts nothing.
    await t.mutation(internal.passkeyAccountStore.lookAgain, at)
    expect(await pending('passkeyDeploy:look')).toEqual([])
    await finish(t, row._id, address, { kind: 'waiting', until })
    const [backup, ...more] = await pending('lookAgain')
    expect(more).toEqual([])
    expect(backup!.args[0]).toEqual(at)
    // Its last look is due one ledger past the bound; the backup 10 s later.
    expect(BACKUP_LOOK_MS).toBe(10_000)
    const due = until + 6_000 + 10_000
    expect(backup!.scheduledTime).toBeGreaterThanOrEqual(due)
    expect(backup!.scheduledTime).toBeLessThan(due + 50)
    // Later looks that wait again add no backup.
    await finish(t, row._id, address, { kind: 'waiting', until })
    expect(await pending('lookAgain')).toHaveLength(1)
    // Its looks stopped: the backup starts one now.
    const looks = (await pending('passkeyDeploy:look')).length
    await t.mutation(internal.passkeyAccountStore.lookAgain, at)
    const after = await pending('passkeyDeploy:look')
    expect(after).toHaveLength(looks + 1)
    expect(after.at(-1)!.args[0]).toEqual(at)
    expect(after.at(-1)!.scheduledTime - Date.now()).toBeLessThan(50)
    // The wait ended: the backup does nothing.
    await finish(t, row._id, address, {
      kind: 'deployed',
      txHash: 'ab'.repeat(32),
      ledger: 1001,
    })
    await t.mutation(internal.passkeyAccountStore.lookAgain, at)
    expect(await pending('passkeyDeploy:look')).toHaveLength(looks + 1)
  })

  it('every way out of a wait clears its mark: the sweep at the last attempt, and a wallet linked meanwhile', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    const { made, row, address } = await fresh(t)
    await t.mutation(internal.passkeyAccountStore.claimDeploy, {
      rowId: row._id,
      firstOnly: true,
      inline: true,
    })
    await finish(t, row._id, address, {
      kind: 'waiting',
      until: Date.now() + 60_000,
    })
    const account = async () => (await rowOf(t, made.userId))!.account!
    // The last attempt waits, and its looks die: the sweep ends it.
    await t.run(async (ctx) => {
      const r = (await ctx.db.get(row._id))!
      await ctx.db.patch(row._id, {
        account: { ...r.account!, attempts: MAX_DEPLOY_ATTEMPTS },
      })
    })
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
    const swept = await account()
    expect(swept).toMatchObject({ stage: 'failed', error: 'DEPLOY_STUCK' })
    expect(swept.waitingUntil).toBeUndefined()
    // Another waiting row, whose person links a wallet before it is claimed.
    const b = await fresh(t)
    await t.mutation(internal.passkeyAccountStore.claimDeploy, {
      rowId: b.row._id,
      firstOnly: true,
      inline: true,
    })
    await finish(t, b.row._id, b.address, {
      kind: 'waiting',
      until: Date.now() + 60_000,
    })
    await t.run((ctx) =>
      ctx.db.patch(b.made.userId, {
        stellarAddress: Keypair.random().publicKey(),
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    expect(await claim(t, b.row._id)).toBeNull()
    const linked = (await rowOf(t, b.made.userId))!.account!
    expect(linked).toMatchObject({ stage: 'conflict', error: WALLET_LINKED })
    expect(linked.waitingUntil).toBeUndefined()
  })

  it('a waiting attempt whose looks stopped: claimed as stuck after the lease, and the new attempt waits for nothing', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    const { made, row, address } = await fresh(t)
    await t.mutation(internal.passkeyAccountStore.claimDeploy, {
      rowId: row._id,
      firstOnly: true,
      inline: true,
    })
    const until = Date.now() + 60_000
    await finish(t, row._id, address, { kind: 'waiting', until })
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    expect(await claim(t, row._id)).toMatchObject({ attempts: 2 })
    const next = (await rowOf(t, made.userId))!.account!
    expect(next).toMatchObject({ stage: 'deploying', attempts: 2 })
    expect(next.waitingUntil).toBeUndefined()
    // Neither the old attempt's looks nor the new attempt see a wait.
    for (const attempt of [1, 2]) {
      expect(
        await t.query(internal.passkeyAccountStore.waitingTarget, {
          rowId: row._id,
          contractId: address,
          attempt,
        })
      ).toBeNull()
    }
  })

  it('a waited-for deploy past its bound: the attempt fails, and a new one sends at once', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    await finish(t, row._id, address, {
      kind: 'waiting',
      until: Date.now() + 1_000,
    })
    const now = Date.now()
    expect(
      await finish(t, row._id, address, {
        kind: 'failed',
        error: NOT_LANDED,
        retry: true,
      })
    ).toBe('failed')
    const a = (await rowOf(t, made.userId))!.account!
    expect(a).toMatchObject({ stage: 'failed', attempts: 1, retrying: true })
    expect(a.waitingUntil).toBeUndefined()
    const retries = (await scheduledDeploys(t)).filter(
      (f) => f.name.includes(':deploy') && !f.args[0].firstOnly
    )
    expect(retries).toHaveLength(1)
    expect(retries[0]!.scheduledTime - now).toBeLessThan(50)
    // The new attempt starts with no wait.
    const next = await claim(t, row._id)
    expect(next).toMatchObject({ attempts: 2 })
    expect((await rowOf(t, made.userId))!.account!.waitingUntil).toBeUndefined()
  })

  it('the next look: every few seconds, and once just past one ledger after the bound', () => {
    const now = 1_000_000
    expect(LOOK_MS).toBe(2_500)
    expect(LOOK_MARGIN_MS).toBe(6_000)
    expect(nextLookMs(now + 60_000, now)).toBe(2_500)
    // Inside the margin the looks go on; the last one comes as it ends.
    expect(nextLookMs(now - 1, now)).toBe(2_500)
    expect(nextLookMs(now - 5_000, now)).toBe(1_000)
    expect(nextLookMs(now - 6_000, now)).toBe(0)
    expect(nextLookMs(now - 60_000, now)).toBe(0)
  })

  it("schedules a new account's deploy for its first attempt only, and a retry for any attempt", async () => {
    const t = newTest()
    const { row, address } = await fresh(t)
    // The run scheduled with the account claims only its first attempt, so
    // it does nothing once the first grant has claimed that attempt
    // (`practice.grantFirst`), whatever that attempt's outcome.
    expect((await scheduledDeploys(t)).map((f) => f.args[0])).toEqual([
      { rowId: row._id, firstOnly: true },
    ])
    await claim(t, row._id)
    expect(
      await finish(t, row._id, address, {
        kind: 'failed',
        error: 'SPONSOR_FAILED',
        retry: true,
      })
    ).toBe('failed')
    expect((await scheduledDeploys(t)).at(-1)!.args[0]).toEqual({
      rowId: row._id,
    })
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
        firstOnly: true,
      })
    ).toBeNull()
    expect(
      await t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: row._id,
      })
    ).toMatchObject({ attempts: 2 })
  })

  it('refuses a replacement salt that is not 32 random bytes', async () => {
    const t = newTest()
    const { row, address } = await fresh(t)
    await claim(t, row._id)
    for (const salt of ['zz'.repeat(32), '00'.repeat(32), 'ab']) {
      expect(
        await t.mutation(internal.passkeyAccountStore.replaceAddress, {
          rowId: row._id,
          attempt: await attemptOf(t, row._id),
          contractId: address,
          salt,
          deployer: SPONSOR,
          reason: 'other_signer',
        })
      ).toBe(false)
    }
  })

  it('keeps a conflict that is not proof, or with no deployer to replace with', async () => {
    const t = newTest()
    for (const [reason, deployer] of [
      ['address_mismatch', SPONSOR],
      ['other_signer', null],
    ] as const) {
      const { made, row, address } = await fresh(t)
      await claim(t, row._id)
      expect(
        await finish(
          t,
          row._id,
          address,
          { kind: 'conflict', reason },
          deployer
        )
      ).toBe('conflict')
      expect((await rowOf(t, made.userId))!.account).toMatchObject({
        stage: 'conflict',
        contractId: address,
      })
    }
  })

  it('an address held verified by another user is replaced, never shared', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'holder2',
        usernameLower: 'holder2',
        stellarAddress: address,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    await claim(t, row._id)
    expect(
      await finish(t, row._id, address, {
        kind: 'deployed',
        txHash: 'ab'.repeat(32),
        ledger: 9,
      })
    ).toBe('replaced')
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBeNull()
    expect((await rowOf(t, made.userId))!.account!.retired![0]!.reason).toBe(
      'address_in_use'
    )
  })

  it('retries a passing failure until the ceiling, never a fault', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    const before = (await scheduledDeploys(t)).length
    expect(
      await finish(t, row._id, address, {
        kind: 'failed',
        error: 'SPONSOR_FAILED',
        retry: true,
      })
    ).toBe('failed')
    expect((await scheduledDeploys(t)).length).toBe(before + 1)
    // At the ceiling: no further automatic attempt.
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        account: {
          ...row.account!,
          stage: 'deploying',
          attempts: MAX_DEPLOY_ATTEMPTS,
          updatedAt: Date.now(),
        },
      })
    )
    const atCeiling = (await scheduledDeploys(t)).length
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'SPONSOR_FAILED',
      retry: true,
    })
    expect((await scheduledDeploys(t)).length).toBe(atCeiling)
    // A contract with no stored creation of ours: stopped, no retry.
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        account: {
          ...row.account!,
          stage: 'deploying',
          attempts: 1,
          updatedAt: Date.now(),
        },
      })
    )
    const beforeFault = (await scheduledDeploys(t)).length
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'NOT_OUR_CREATION',
      retry: false,
    })
    expect((await scheduledDeploys(t)).length).toBe(beforeFault)
    expect((await rowOf(t, made.userId))!.account).toMatchObject({
      stage: 'failed',
      error: 'NOT_OUR_CREATION',
    })
  })

  it('a wallet linked while the account had failed keeps the address: the deploy ends', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'SPONSOR_FAILED',
      retry: false,
    })
    // The person (or whoever holds the session) links a wallet now.
    const wallet = Keypair.random().publicKey()
    await t.run((ctx) =>
      ctx.db.patch(made.userId, {
        stellarAddress: wallet,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )
    // A retry claims nothing: the row ends, the wallet stays the address.
    expect(await claim(t, row._id)).toBeNull()
    expect((await rowOf(t, made.userId))!.account).toMatchObject({
      stage: 'conflict',
      error: WALLET_LINKED,
    })
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBe(wallet)
    // And the wallet is not locked in: the owner may still change it.
    expect(await t.run((ctx) => hasPasskeyAccount(ctx, made.userId))).toBe(
      false
    )
    // The screens read a passkey for sign-in only: no account, no retry.
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    expect(await as.query(api.passkeys.myPasskey, {})).toMatchObject({
      account: null,
    })
    expect(await as.mutation(api.passkeyAccountStore.retryMyAccount, {})).toBe(
      false
    )
  })

  it('any other conflict still reads as an account that did not open', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'conflict', error: 'other_code' },
      })
    )
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    expect(await as.query(api.passkeys.myPasskey, {})).toMatchObject({
      account: { stage: 'failed', contractId: null, keyScope: null },
    })
    expect(address).toBeTruthy()
  })

  it('never overwrites a verified address at deploy', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    const wallet = Keypair.random().publicKey()
    await t.run((ctx) =>
      ctx.db.patch(made.userId, {
        stellarAddress: wallet,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )
    await finish(t, row._id, address, {
      kind: 'deployed',
      txHash: 'ab'.repeat(32),
      ledger: 9,
    })
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBe(wallet)
  })

  it('guards the address only while it is, or is becoming, the account', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    const guarded = () => t.run((ctx) => hasPasskeyAccount(ctx, made.userId))
    expect(await guarded()).toBe(true) // pending
    await claim(t, row._id)
    expect(await guarded()).toBe(true) // deploying
    await finish(t, row._id, address, {
      kind: 'deployed',
      txHash: 'ab'.repeat(32),
      ledger: 9,
    })
    expect(await guarded()).toBe(true) // deployed at the verified address
    // The verified address is something else: nothing to guard.
    await t.run((ctx) =>
      ctx.db.patch(made.userId, {
        stellarAddress: Keypair.random().publicKey(),
      })
    )
    expect(await guarded()).toBe(false)
  })

  it('an older attempt at the same address is stale once a newer one claimed', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const { made, row, address } = await fresh(t)
    const first = await claim(t, row._id)
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    const second = await claim(t, row._id)
    expect(second!.attempts).toBe(first!.attempts + 1)
    const older = await t.mutation(internal.passkeyAccountStore.finishDeploy, {
      rowId: row._id,
      contractId: address,
      attempt: first!.attempts,
      outcome: { kind: 'failed', error: 'x', retry: false },
      salt: newAccountSalt(),
      deployer: SPONSOR,
    })
    expect(older).toBe('stale')
    expect((await rowOf(t, made.userId))!.account!.stage).toBe('deploying')
  })

  it('holds the lease longer than any action, and to the second', async () => {
    expect(DEPLOY_LEASE_MS).toBeGreaterThan(10 * 60_000)
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const { row } = await fresh(t)
    await claim(t, row._id)
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS - 1_000)
    expect(await claim(t, row._id)).toBeNull()
  })

  it('stops sweeping an account at the attempt ceiling', async () => {
    const t = newTest()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    const { made, row } = await fresh(t)
    await claim(t, row._id)
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        account: {
          ...row.account!,
          stage: 'deploying',
          attempts: MAX_DEPLOY_ATTEMPTS,
          updatedAt: Date.now(),
        },
      })
    )
    vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
    expect(
      await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
    ).toBe(0)
    expect((await rowOf(t, made.userId))!.account).toMatchObject({
      stage: 'failed',
      error: 'DEPLOY_STUCK',
    })
  })

  it('says where the deploy stands and when the account was written, for the grant to judge', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    const of = () =>
      t.run((ctx) => passkeyAccountOf(ctx, made.userId, PASSPHRASE))
    expect(await of()).toEqual({
      contractId: address,
      network: PASSPHRASE,
      deployed: false,
      stage: 'pending',
      willRetry: false,
      createdAt: row.createdAt,
    })
    await claim(t, row._id)
    expect((await of())?.stage).toBe('deploying')
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'SPONSOR_FAILED',
      retry: false,
    })
    expect(await of()).toMatchObject({
      stage: 'failed',
      deployed: false,
      willRetry: false,
    })
  })

  it('a retry whose last attempt dies is failed with no retry left, never waiting for ever', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    try {
      const t = newTest()
      const { made, row, address } = await fresh(t)
      const of = () =>
        t.run((ctx) => passkeyAccountOf(ctx, made.userId, PASSPHRASE))
      // The fourth attempt fails with a retry to come.
      await t.run(async (ctx) => {
        const r = await ctx.db.get(row._id)
        await ctx.db.patch(row._id, {
          account: {
            ...r!.account!,
            stage: 'deploying',
            attempts: MAX_DEPLOY_ATTEMPTS - 1,
            updatedAt: Date.now(),
          },
        })
      })
      await finish(t, row._id, address, {
        kind: 'failed',
        error: 'RPC_UNREACHABLE',
        retry: true,
      })
      expect((await of())?.willRetry).toBe(true)
      // The fifth, last attempt starts, and dies with no outcome.
      await claim(t, row._id)
      expect(
        (await t.run((ctx) => ctx.db.get(row._id)))?.account?.retrying
      ).toBe(false)
      vi.setSystemTime(Date.now() + DEPLOY_LEASE_MS + 1_000)
      await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
      expect(await of()).toMatchObject({ stage: 'failed', willRetry: false })
      expect(
        (await t.run((ctx) => ctx.db.get(row._id)))?.account?.retrying
      ).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when a failed deploy still has an automatic retry to come, and not once none is left', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    const of = () =>
      t.run((ctx) => passkeyAccountOf(ctx, made.userId, PASSPHRASE))
    await claim(t, row._id)
    expect((await of())?.willRetry).toBe(false)
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'RPC_UNREACHABLE',
      retry: true,
    })
    expect(await of()).toMatchObject({ stage: 'failed', willRetry: true })
    // The retry starts: under way again, no longer a failure.
    await claim(t, row._id)
    expect(await of()).toMatchObject({ stage: 'deploying', willRetry: false })
    // At the ceiling: no retry is left.
    await t.run(async (ctx) => {
      const r = await ctx.db.get(row._id)
      await ctx.db.patch(row._id, {
        account: {
          ...r!.account!,
          stage: 'deploying',
          attempts: MAX_DEPLOY_ATTEMPTS,
          updatedAt: Date.now(),
        },
      })
    })
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'RPC_UNREACHABLE',
      retry: true,
    })
    expect(await of()).toMatchObject({ stage: 'failed', willRetry: false })
  })

  it('pays no grant to an address the sponsor records do not explain, and keeps the deployer of a retired one', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    await claim(t, row._id)
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'NOT_OUR_CREATION',
      retry: false,
    })
    expect(
      await t.run((ctx) => passkeyAccountOf(ctx, made.userId, PASSPHRASE))
    ).toBeNull()
    const b = await fresh(t)
    await claim(t, b.row._id)
    await finish(t, b.row._id, b.address, {
      kind: 'conflict',
      reason: 'deployer_changed',
    })
    expect((await rowOf(t, b.made.userId))!.account!.retired![0]).toMatchObject(
      {
        contractId: b.address,
        deployer: SPONSOR,
      }
    )
  })

  it('retries an attempt that met a network error', async () => {
    const t = newTest()
    const { made, row } = await fresh(t)
    const saved = { ...process.env }
    process.env.STELLAR_RPC_URL = 'http://127.0.0.1:9'
    process.env.SPONSOR_ACCOUNT_WASM_HASH = 'ab'.repeat(32)
    process.env.SPONSOR_ACCOUNT_VERIFIER = StrKey.encodeContract(
      Buffer.alloc(32, 3)
    )
    try {
      const before = (await scheduledDeploys(t)).length
      await t.action(internal.passkeyDeploy.deploy, { rowId: row._id })
      expect((await rowOf(t, made.userId))!.account).toMatchObject({
        stage: 'failed',
        error: 'DEPLOY_FAILED',
      })
      expect((await scheduledDeploys(t)).length).toBe(before + 1)
    } finally {
      for (const k of [
        'STELLAR_RPC_URL',
        'SPONSOR_ACCOUNT_WASM_HASH',
        'SPONSOR_ACCOUNT_VERIFIER',
      ]) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
      }
    }
  })

  it.each(['pending', 'sent'] as const)(
    'defers new and outstanding wallet proofs during a retry with a %s first gift',
    async (status) => {
      const t = newTest()
      const { made, row, address } = await fresh(t)
      const { userId, sessionId } = made
      const me = t.withIdentity({ subject: `${userId}|${sessionId}` })
      const wallet = Keypair.random()
      const challenge = () =>
        me.mutation(api.walletLink.createWalletChallenge, {
          address: wallet.publicKey(),
          origin: ORIGIN,
        })
      const fail = () =>
        finish(t, row._id, address, {
          kind: 'failed',
          error: 'SPONSOR_TX_FAILED',
          retry: true,
        })

      // A retry without a gift allows a challenge. Its valid signature
      // arrives only after another attempt and the first gift reservation.
      await claim(t, row._id)
      await fail()
      const ch = await challenge()
      const proof = {
        kind: 'message' as const,
        signature: Buffer.from(wallet.signMessage(ch.message)).toString(
          'base64'
        ),
      }
      const verify = () =>
        me.mutation(api.walletLink.verifyWalletChallenge, {
          challengeId: ch.challengeId,
          origin: ORIGIN,
          proof,
        })
      await claim(t, row._id)
      const now = Date.now()
      await t.run((ctx) =>
        ctx.db.insert('xlmPriceCache', {
          priceUsd: 0.1273,
          source: 'test',
          fetchedAt: now,
        })
      )
      const request = {
        userId,
        sessionId: sessionId as Id<'authSessions'>,
        kind: 'session' as const,
        cents: 500,
        marginPct: 0,
        minGrantStroops: '10000000',
        devicePublicKey: 'ab'.repeat(32),
        passphrase: PASSPHRASE,
        tabContractId: StrKey.encodeContract(Buffer.alloc(32, 8)),
        chainEpoch: 'testnet-epoch',
        dailyBudgetStroops: '50000000000',
        totalBudgetStroops: '500000000000',
        readerDailyStroops: '5000000000',
        readerTotalStroops: '50000000000',
        dailyFeeBudgetStroops: '50000000000',
        keyDays: 7,
        now,
      }
      const grant = await t.mutation(internal.practiceStore.reserve, request)
      if (!('grantId' in grant)) throw Error('missing first gift')
      const confirm = () =>
        t.mutation(internal.practiceStore.finish, {
          grantId: grant.grantId,
          txHash: 'aa'.repeat(32),
          keyId: 0,
          ledger: 1000,
          now,
        })
      if (status === 'sent') await confirm()
      await fail()
      const books = () =>
        t.run(async ({ db }) => ({
          gifts: await db.query('practiceGrants').collect(),
          day: await db.query('practiceDays').collect(),
          totals: await db.query('practiceTotals').collect(),
          credits: await db.query('practiceCents').collect(),
        }))
      const before = await books()
      expect(before.gifts).toMatchObject([{ reader: address, status }])
      expect(await t.run((ctx) => hasPasskeyAccount(ctx, userId))).toBe(false)
      expect(await errorCode(challenge())).toBe('PRACTICE_ACCOUNT_OPENING')
      expect(
        await t.run((ctx) => ctx.db.query('walletChallenges').collect())
      ).toHaveLength(1)
      expect(await verify()).toEqual({
        ok: false,
        reason: 'PRACTICE_ACCOUNT_OPENING',
      })
      expect(await verify()).toEqual({ ok: false, reason: 'CHALLENGE_USED' })
      expect(await me.query(api.walletLink.getMyWalletLink, {})).toMatchObject({
        state: 'none',
      })
      expect(await books()).toEqual(before)

      // The same deploy opens the original reader. Replaying confirmation
      // and asking from the same device cannot award a second gift.
      expect(await claim(t, row._id)).toMatchObject({ contractId: address })
      await finish(t, row._id, address, {
        kind: 'deployed',
        txHash: 'cc'.repeat(32),
        ledger: 1001,
      })
      await confirm()
      expect(
        await t.mutation(internal.practiceStore.reserve, request)
      ).toMatchObject({
        replay: { status: 'sent', account: 'open' },
      })
      expect(await books()).toMatchObject({
        gifts: [{ reader: address, status: 'sent' }],
        day: before.day,
        totals: before.totals,
        credits: [{ userId, grantedCents: 500, spentCents: 0 }],
      })
      expect(await errorCode(challenge())).toBe('ADDRESS_IS_ACCOUNT')
    }
  )

  it('only the retrying reader’s own pending or sent first gift defers a link', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    const other = await fresh(t)
    const me = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    const challenge = () =>
      me.mutation(api.walletLink.createWalletChallenge, {
        address: Keypair.random().publicKey(),
        origin: ORIGIN,
      })
    await claim(t, row._id)
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'SPONSOR_TX_FAILED',
      retry: true,
    })
    const now = Date.now()
    const gift = {
      userId: made.userId,
      reader: address,
      kind: 'session' as const,
      amount: '10000000',
      day: new Date(now).toISOString().slice(0, 10),
      status: 'sent' as const,
      createdAt: now,
      updatedAt: now,
    }
    await t.run(async ({ db }) => {
      await db.insert('practiceGrants', { ...gift, reader: other.address })
      await db.insert('practiceGrants', { ...gift, userId: other.made.userId })
      await db.insert('practiceGrants', { ...gift, status: 'failed' })
      await db.insert('practiceGrants', { ...gift, kind: 'gift' })
      await db.insert('practiceGrants', { ...gift, kind: 'key' })
    })
    expect((await challenge()).challengeId).toBeTruthy()
    await t.run(async ({ db }) => {
      await db.insert('practiceGrants', gift)
      // A later failed row cannot make the earlier first gift disappear.
      await db.insert('practiceGrants', { ...gift, status: 'failed' })
    })
    expect(await errorCode(challenge())).toBe('PRACTICE_ACCOUNT_OPENING')
    await claim(t, row._id)
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'SPONSOR_TX_FAILED',
      retry: false,
    })
    expect((await challenge()).challengeId).toBeTruthy()
  })

  it('a first gift closed with an unknown outcome defers a link while the account retries, at both steps; a failed one does not', async () => {
    const t = newTest()
    const { made, row, address } = await fresh(t)
    const me = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    const wallet = Keypair.random()
    const challenge = () =>
      me.mutation(api.walletLink.createWalletChallenge, {
        address: wallet.publicKey(),
        origin: ORIGIN,
      })
    await claim(t, row._id)
    await finish(t, row._id, address, {
      kind: 'failed',
      error: 'SPONSOR_TX_FAILED',
      retry: true,
    })
    const now = Date.now()
    const gift = await t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: made.userId,
        reader: address,
        kind: 'session',
        amount: '10000000',
        day: new Date(now).toISOString().slice(0, 10),
        status: 'failed',
        createdAt: now,
        updatedAt: now,
      })
    )
    // Refused by the network: no money is at the address.
    const ch = await challenge()
    expect(ch.challengeId).toBeTruthy()
    // As `practiceStore.closeStuckGrant` leaves it: it may have landed.
    await t.run((ctx) =>
      ctx.db.patch(gift, {
        error: 'PRACTICE_CLOSED_UNKNOWN',
        closedUnknownAt: now,
      })
    )
    expect(await errorCode(challenge())).toBe('PRACTICE_ACCOUNT_OPENING')
    expect(
      await me.mutation(api.walletLink.verifyWalletChallenge, {
        challengeId: ch.challengeId,
        origin: ORIGIN,
        proof: {
          kind: 'message',
          signature: Buffer.from(wallet.signMessage(ch.message)).toString(
            'base64'
          ),
        },
      })
    ).toEqual({ ok: false, reason: 'PRACTICE_ACCOUNT_OPENING' })
  })

  it('a retry that never started stops deferring a link past its limit, at both steps, and not before', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    try {
      const t = newTest()
      const { made, row, address } = await fresh(t)
      const me = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      const wallet = Keypair.random()
      const challenge = () =>
        me.mutation(api.walletLink.createWalletChallenge, {
          address: wallet.publicKey(),
          origin: ORIGIN,
        })
      await claim(t, row._id)
      await finish(t, row._id, address, {
        kind: 'failed',
        error: 'SPONSOR_TX_FAILED',
        retry: true,
      })
      const now = Date.now()
      await t.run((ctx) =>
        ctx.db.insert('practiceGrants', {
          userId: made.userId,
          reader: address,
          kind: 'session',
          amount: '10000000',
          day: new Date(now).toISOString().slice(0, 10),
          status: 'sent',
          createdAt: now,
          updatedAt: now,
        })
      )
      // The clock stands still: only the failure's own time moves, as the
      // sign-in must stay fresh.
      const failedAt = (at: number) =>
        t.run(async (ctx) => {
          const r = await ctx.db.get(row._id)
          await ctx.db.patch(row._id, {
            account: { ...r!.account!, updatedAt: at },
          })
        })
      const verify = (ch: {
        challengeId: Id<'walletChallenges'>
        message: string
      }) =>
        me.mutation(api.walletLink.verifyWalletChallenge, {
          challengeId: ch.challengeId,
          origin: ORIGIN,
          proof: {
            kind: 'message',
            signature: Buffer.from(wallet.signMessage(ch.message)).toString(
              'base64'
            ),
          },
        })

      // A second to each side: the test backend moves its clock by a
      // millisecond a call.
      const within = now - RETRY_LOST_MS + 1_000
      const past = now - RETRY_LOST_MS - 1_000
      // The longest wait before a retry is over, and it may still start.
      await failedAt(within)
      expect(await errorCode(challenge())).toBe('PRACTICE_ACCOUNT_OPENING')

      await failedAt(past)
      const early = await challenge()
      const late = await challenge()
      await failedAt(within)
      expect(await verify(early)).toEqual({
        ok: false,
        reason: 'PRACTICE_ACCOUNT_OPENING',
      })
      await failedAt(past)
      expect(await verify(late)).toMatchObject({
        ok: true,
        address: wallet.publicKey(),
      })
      // The longest wait before a retry (10 minutes), and 10 for a late
      // start.
      expect(RETRY_LOST_MS).toBe(20 * 60_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('an account that ended failed or in conflict blocks no wallet link', async () => {
    const t = newTest()
    for (const stage of ['failed', 'conflict'] as const) {
      const { made, row, address } = await fresh(t)
      expect(await t.run((ctx) => hasPasskeyAccount(ctx, made.userId))).toBe(
        true
      )
      await claim(t, row._id)
      await t.mutation(internal.passkeyAccountStore.markFailed, {
        rowId: row._id,
        attempt: await attemptOf(t, row._id),
        contractId: address,
        stage,
        error: 'x',
        retry: false,
      })
      expect(await t.run((ctx) => hasPasskeyAccount(ctx, made.userId))).toBe(
        false
      )
      const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      const ch = await as.mutation(api.walletLink.createWalletChallenge, {
        address: Keypair.random().publicKey(),
        origin: ORIGIN,
      })
      expect(ch.challengeId).toBeTruthy()
    }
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
      attempt: await attemptOf(t, row!._id),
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
      keyScope: { contractId: address, network: PASSPHRASE },
    })
    const after = await t.run((ctx) => ctx.db.get(row!._id))
    expect(after?.account?.creationTransactionHash).toBe('ab'.repeat(32))
    expect(after?.account?.creationLedger).toBe(100)
  })

  it("gives the signer's key only to its owner: never to another user or a signed-out call", async () => {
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
      attempt: await attemptOf(t, row!._id),
      contractId: row!.account!.contractId,
      txHash: 'ab'.repeat(32),
      ledger: 100,
      birthWasmHash: 'cd'.repeat(32),
      birthConstructorArgsHash: 'ef'.repeat(32),
    })
    const mine = await t
      .withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      .query(api.passkeys.myPasskey, {})
    // What a writer's page signs with: the credential id (base64url) and
    // the uncompressed P-256 key (65 bytes, hex).
    expect(mine?.account?.birth?.credentialId).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(mine?.account?.birth?.publicKey).toMatch(/^04[0-9a-f]{128}$/)

    const other = await createAccount(t)
    const theirs = await t
      .withIdentity({ subject: `${other.userId}|${other.sessionId}` })
      .query(api.passkeys.myPasskey, {})
    expect(theirs?.account?.birth ?? null).toBeNull()
    expect(JSON.stringify(theirs)).not.toContain(made.credential.id)
    expect(JSON.stringify(theirs)).not.toContain(row!.publicKeyRaw)

    expect(await t.query(api.passkeys.myPasskey, {})).toBeNull()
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
    expect(await of()).toMatchObject({
      contractId: address,
      network: PASSPHRASE,
      deployed: false,
      stage: 'pending',
    })
    expect(await of('Public Global Stellar Network ; September 2015')).toBe(
      null
    )
    await claim(t, row!._id)
    await t.mutation(internal.passkeyAccountStore.markDeployed, {
      rowId: row!._id,
      attempt: await attemptOf(t, row!._id),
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
        attempt: await attemptOf(t, row!._id),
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
        attempt: await attemptOf(t, row!._id),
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
        attempt: await attemptOf(t, row0._id),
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
      attempt: await attemptOf(t, row0._id),
      contractId: first,
      stage: 'failed',
      error: 'x',
      retry: false,
    })
    expect(await replace('deployer_changed')).toBe(true)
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
    ).toMatchObject({
      contractId: second.contractId,
      network: PASSPHRASE,
      deployed: false,
      stage: 'pending',
    })
    // A retired salt is never used again.
    expect(await replace('address_in_use', row0.account!.salt)).toBe(false)
    // Three addresses in all; after that the conflict stays.
    expect(await replace('address_in_use')).toBe(true)
    expect(await replace('address_in_use')).toBe(false)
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

  describe("the device key's scope before the deploy", () => {
    const rowFor = (t: T, userId: Id<'users'>) =>
      t.run((ctx) =>
        ctx.db
          .query('passkeyCredentials')
          .withIndex('by_user', (q) => q.eq('userId', userId))
          .unique()
      )

    it('gives the account address from the moment it is written, never as the address', async () => {
      const t = newTest()
      const made = await createAccount(t)
      const row = await rowFor(t, made.userId)
      const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      const mine = await as.query(api.passkeys.myPasskey, {})
      expect(mine?.account?.contractId).toBeNull()
      expect(mine?.account?.keyScope).toEqual({
        contractId: row!.account!.contractId,
        network: PASSPHRASE,
      })
      // Not a receiving address: the user has none yet.
      const user = await t.run((ctx) => ctx.db.get(made.userId))
      expect(user?.stellarAddress).toBeUndefined()
    })

    it("is the first tip's scope on a testnet build, and no scope on another network's build", async () => {
      const t = newTest()
      const made = await createAccount(t)
      const row = await rowFor(t, made.userId)
      const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      const served = (await as.query(api.passkeys.myPasskey, {}))?.account
        ?.keyScope
      // The passphrase each build signs with, from its own settings.
      const testnet = readV2Config({
        network: 'TESTNET',
        convexUrl: 'https://quiet-fox-123.convex.cloud',
      }).passphrase
      const local = readV2Config({
        network: 'LOCAL',
        rpcUrl: 'http://127.0.0.1:8000/soroban/rpc',
        convexUrl: 'http://127.0.0.1:3210',
      }).passphrase
      expect(scopeOnThisNetwork(served, testnet)).toEqual({
        contractId: row!.account!.contractId,
        network: PASSPHRASE,
      })
      expect(scopeOnThisNetwork(served, local)).toBeNull()
    })

    it('follows the address when the account is given a new one', async () => {
      const t = newTest()
      const made = await createAccount(t)
      const row = await rowFor(t, made.userId)
      const next = StrKey.encodeContract(Buffer.alloc(32, 7))
      await t.run((ctx) =>
        ctx.db.patch(row!._id, {
          account: { ...row!.account!, contractId: next },
        })
      )
      const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      expect(
        (await as.query(api.passkeys.myPasskey, {}))?.account?.keyScope
      ).toEqual({ contractId: next, network: PASSPHRASE })
    })

    it('is null for an account on another network, or a contract the records do not explain', async () => {
      const t = newTest()
      const made = await createAccount(t)
      const row = await rowFor(t, made.userId)
      const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      await t.run((ctx) =>
        ctx.db.patch(row!._id, {
          account: { ...row!.account!, network: 'Another network' },
        })
      )
      expect(
        (await as.query(api.passkeys.myPasskey, {}))?.account?.keyScope
      ).toBeNull()
      await t.run((ctx) =>
        ctx.db.patch(row!._id, {
          account: {
            ...row!.account!,
            stage: 'failed',
            error: 'NOT_OUR_CREATION',
          },
        })
      )
      expect(
        (await as.query(api.passkeys.myPasskey, {}))?.account?.keyScope
      ).toBeNull()
    })

    it('is null, and the query still answers, when the network setting is refused', async () => {
      const t = newTest()
      const made = await createAccount(t)
      const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
      const saved = process.env.STELLAR_NETWORK
      process.env.STELLAR_NETWORK = 'PUBLIC'
      try {
        const mine = await as.query(api.passkeys.myPasskey, {})
        expect(mine?.account).toMatchObject({
          stage: 'setting-up',
          keyScope: null,
        })
      } finally {
        if (saved === undefined) delete process.env.STELLAR_NETWORK
        else process.env.STELLAR_NETWORK = saved
      }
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
      attempt: await attemptOf(t, row!._id),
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

  /**
   * When the session was made. Rows written in one (faked) millisecond get
   * strictly later creation times, so a sign-up that writes more rows makes
   * its session after `Date.now()`: age boundaries count from this.
   */
  async function sessionBorn(t: T, who: { sessionId: string }) {
    const session = await t.run((ctx) =>
      ctx.db.get(who.sessionId as Id<'authSessions'>)
    )
    return session!._creationTime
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

  it('names an added passkey "{handle} on Quilltip" for a chosen handle, never a generated one', async () => {
    for (const [username, name] of [
      ['ana_writes', 'ana_writes on Quilltip'],
      ['reader_k7m2p', 'Quilltip'],
    ] as const) {
      const t = newTest()
      const who = await emailAccount(t)
      await t.run((ctx) =>
        ctx.db.patch(who.userId, {
          username,
          usernameLower: username.toLowerCase(),
        })
      )
      const { begun } = await add(t, who)
      expect(begun.options.user.name).toBe(name)
      expect(begun.options.user.displayName).toBe(name)
    }
  })

  it('slow password work completes before attaching a passkey', async () => {
    vi.useRealTimers()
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
    expect(
      await withSlowPassword('verify', () =>
        as.action(api.passkeys.addPasskey, {
          challengeId: begun.challengeId,
          response: JSON.stringify(made.response),
          password: PASSWORD,
        })
      )
    ).toEqual({ withAccount: false })
  }, 15000)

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
    vi.setSystemTime(
      (await sessionBorn(t, who)) + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1
    )
    const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
    expect(
      await errorCode(
        as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
      )
    ).toBe('SIGN_IN_AGAIN')
  })

  describe('a session confirmed with the password (convex/confirm.ts)', () => {
    async function signInAgain(t: T) {
      const result = (await t.action(api.auth.signIn, {
        provider: 'password',
        params: {
          email: 'reader@example.test',
          password: PASSWORD,
          flow: 'signIn',
        },
      })) as { tokens: { token: string } }
      return subject(result.tokens.token)
    }
    const proof = (t: T, who: { userId: string; sessionId: string }) =>
      t.query(internal.passkeys.addProof, {
        userId: who.userId as Id<'users'>,
        sessionId: who.sessionId as Id<'authSessions'>,
      })

    it('may add a passkey: the challenge is answered, and the proof reads fresh', async () => {
      const t = newTest()
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
      const who = await emailAccount(t)
      vi.setSystemTime(
        (await sessionBorn(t, who)) + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1
      )
      const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
      expect((await proof(t, who)).sessionFresh).toBe(false)
      expect(
        await as.action(api.confirm.confirmPassword, { password: PASSWORD })
      ).toEqual({ fresh: true })
      const { begun } = await add(t, who)
      expect(begun.challengeId).toBeTruthy()
      expect((await proof(t, who)).sessionFresh).toBe(true)
    })

    it("another session's confirmation does not count", async () => {
      const t = newTest()
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
      const who = await emailAccount(t)
      const other = await signInAgain(t)
      vi.setSystemTime(
        Math.max(await sessionBorn(t, who), await sessionBorn(t, other)) +
          ADD_PASSKEY_SESSION_MAX_AGE_MS +
          1
      )
      await t
        .withIdentity({ subject: `${other.userId}|${other.sessionId}` })
        .action(api.confirm.confirmPassword, { password: PASSWORD })
      const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
      expect(
        await errorCode(
          as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('SIGN_IN_AGAIN')
      expect((await proof(t, who)).sessionFresh).toBe(false)
      expect((await proof(t, other)).sessionFresh).toBe(true)
    })

    it('a confirmation older than ten minutes does not count', async () => {
      const t = newTest()
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
      const who = await emailAccount(t)
      const confirmedAt =
        (await sessionBorn(t, who)) + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1
      vi.setSystemTime(confirmedAt)
      const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
      await as.action(api.confirm.confirmPassword, { password: PASSWORD })
      vi.setSystemTime(confirmedAt + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1)
      expect(
        await errorCode(
          as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('SIGN_IN_AGAIN')
      expect((await proof(t, who)).sessionFresh).toBe(false)
    })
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
    const born = await sessionBorn(t, who)
    // Begun a minute before the session turns ten minutes old; completed
    // just after, while the request itself is still young.
    vi.setSystemTime(born + ADD_PASSKEY_SESSION_MAX_AGE_MS - 60_000)
    const { as, begun, made } = await add(t, who)
    vi.setSystemTime(born + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1)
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
    expect(code).toBe('SESSION_RETIRED')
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
          sessionId: made.sessionId as Id<'authSessions'>,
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
          caller: null,
          rpId: RP,
          salt: newAccountSalt(),
        })
      )
    ).toBe('PASSKEY_EXISTS')
  })

  it('refuses at verify a wallet challenge issued before the passkey was added', async () => {
    const t = newTest()
    const who = await emailAccount(t)
    const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
    const kp = Keypair.random()
    const ch = await as.mutation(api.walletLink.createWalletChallenge, {
      address: kp.publicKey(),
      origin: ORIGIN,
    })
    const { begun, made } = await add(t, who)
    await as.action(api.passkeys.addPasskey, {
      challengeId: begun.challengeId,
      response: JSON.stringify(made.response),
      password: PASSWORD,
    })
    const signature = Buffer.from(
      kp.signMessage(Buffer.from(ch.message))
    ).toString('base64')
    const out = await as.mutation(api.walletLink.verifyWalletChallenge, {
      challengeId: ch.challengeId,
      origin: ORIGIN,
      proof: { kind: 'message', signature },
    })
    expect(out).toEqual({ ok: false, reason: 'ADDRESS_IS_ACCOUNT' })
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

describe('adding a passkey', () => {
  it('adding a passkey with a payment account needs the sponsor key before the ceremony', async () => {
    const t = newTest()
    const result = (await t.action(api.auth.signIn, {
      provider: 'password',
      params: {
        email: 'nosponsor@example.test',
        password: PASSWORD,
        flow: 'signUp',
      },
    })) as { tokens: { token: string } }
    const who = subject(result.tokens.token)
    const as = t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })
    const saved = process.env.SPONSOR_PUBLIC_KEY
    process.env.SPONSOR_PUBLIC_KEY = ''
    try {
      expect(
        await errorCode(
          as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
    } finally {
      process.env.SPONSOR_PUBLIC_KEY = saved
    }
  })
})

describe('sign in with the passkey just made', () => {
  async function signInOnly(t: T, only: string, credential: SoftCredential) {
    const begun = await t.mutation(api.passkeys.beginSignIn, {
      origin: ORIGIN,
      credentialId: only,
    })
    const response = await getAssertion(credential, {
      challenge: begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
    })
    return {
      begun,
      run: () =>
        t.action(api.auth.signIn, {
          provider: 'passkey',
          params: {
            flow: 'signIn',
            challengeId: begun.challengeId,
            response: JSON.stringify(response),
          },
        }),
    }
  }

  it('offers only that passkey, and it signs in', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const { begun, run } = await signInOnly(
      t,
      made.credential.id,
      made.credential
    )
    expect(begun.options.allowCredentials).toEqual([
      { id: made.credential.id, type: 'public-key' },
    ])
    const out = (await run()) as { tokens: { token: string } }
    expect(subject(out.tokens.token).userId).toBe(made.userId)
  })

  it('refuses any other passkey with that challenge, and writes nothing', async () => {
    const t = newTest()
    const first = await createAccount(t)
    const other = await createAccount(t)
    const { run } = await signInOnly(t, first.credential.id, other.credential)
    expect(await errorCode(run())).toBe('PASSKEY_NOT_RECOGNIZED')
    const rows = await t.run((ctx) =>
      ctx.db
        .query('passkeyChallenges')
        .filter((q) => q.eq(q.field('purpose'), 'signIn'))
        .collect()
    )
    expect(rows).toHaveLength(0)
  })

  it('looks nothing up: an unknown id gets a challenge like a known one', async () => {
    const t = newTest()
    const begun = await t.mutation(api.passkeys.beginSignIn, {
      origin: ORIGIN,
      credentialId: Buffer.alloc(16, 9).toString('base64url'),
    })
    expect(begun.options.allowCredentials).toHaveLength(1)
  })

  it('refuses an id that is not a credential id', async () => {
    const t = newTest()
    for (const id of [
      '',
      'short',
      'not base64url!!'.repeat(3),
      'A'.repeat(1400),
    ]) {
      expect(
        await errorCode(
          t.mutation(api.passkeys.beginSignIn, {
            origin: ORIGIN,
            credentialId: id,
          })
        )
      ).toBe('PASSKEY_INVALID')
    }
  })
})

describe('a change of the receiving address needs a fresh session, for every kind of account', () => {
  const as = (t: T, who: { userId: string; sessionId: string }) =>
    t.withIdentity({ subject: `${who.userId}|${who.sessionId}` })

  /** The session's own creation time: ages count from it. */
  async function born(t: T, who: { sessionId: string }) {
    const session = await t.run((ctx) =>
      ctx.db.get(who.sessionId as Id<'authSessions'>)
    )
    return session!._creationTime
  }

  async function passwordAccount(t: T) {
    const result = (await t.action(api.auth.signIn, {
      provider: 'password',
      params: {
        email: 'writer@example.test',
        password: PASSWORD,
        flow: 'signUp',
      },
    })) as { tokens: { token: string } }
    return subject(result.tokens.token)
  }

  const link = (t: T, who: { userId: string; sessionId: string }) =>
    errorCode(
      as(t, who).mutation(api.walletLink.createWalletChallenge, {
        address: Keypair.random().publicKey(),
        origin: ORIGIN,
      })
    )
  const clear = (t: T, who: { userId: string; sessionId: string }) =>
    errorCode(
      as(t, who).mutation(api.users.updateProfile, { stellarAddress: null })
    )

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
  })

  // One ms either side of ten minutes: a session's _creationTime is a
  // fraction of a ms and the test backend's clock moves by up to a ms per
  // write, so the exact edge cannot be pinned.
  it('a password account: a ms under ten minutes after sign-in yes, a ms over SIGN_IN_AGAIN', async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    vi.setSystemTime((await born(t, who)) + ADD_PASSKEY_SESSION_MAX_AGE_MS - 1)
    expect(await link(t, who)).toBeNull()
    expect(await clear(t, who)).toBeNull()
    vi.setSystemTime((await born(t, who)) + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1)
    expect(await link(t, who)).toBe('SIGN_IN_AGAIN')
    expect(await clear(t, who)).toBe('SIGN_IN_AGAIN')
  })

  it('a passkey account: told its address never changes, before any sign-in-again', async () => {
    const t = newTest()
    const made = await createAccount(t)
    vi.setSystemTime((await born(t, made)) + ADD_PASSKEY_SESSION_MAX_AGE_MS + 1)
    expect(await link(t, made)).toBe('ADDRESS_IS_ACCOUNT')
    expect(await clear(t, made)).toMatch(/cannot be removed/)
    // A new passkey sign-in is fresh; the address is still the account's own.
    const { run } = await signInWith(t, made.credential)
    const again = subject(
      ((await run()) as { tokens: { token: string } }).tokens.token
    )
    expect(again.sessionId).not.toBe(made.sessionId)
    expect(await link(t, again)).toBe('ADDRESS_IS_ACCOUNT')
  })

  it('a passkey account whose deploy failed: an older session cannot link a wallet', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    await claim(t, row._id)
    await t.mutation(internal.passkeyAccountStore.markFailed, {
      rowId: row._id,
      attempt: await attemptOf(t, row._id),
      contractId: row.account!.contractId,
      stage: 'failed',
      error: 'x',
      retry: false,
    })
    // Two hours later, the session left signed in on some device.
    vi.setSystemTime((await born(t, made)) + 2 * 60 * 60_000)
    expect(await link(t, made)).toBe('SIGN_IN_AGAIN')
    expect(await clear(t, made)).toBe('SIGN_IN_AGAIN')
    const user = await t.run((ctx) => ctx.db.get(made.userId))
    expect(verifiedStellarAddress(user, PASSPHRASE)).toBeNull()
    expect((await rowOf(t, made.userId))!.account).toMatchObject({
      stage: 'failed',
    })
    // The owner signs in with the passkey and may link one.
    const { run } = await signInWith(t, made.credential)
    const again = subject(
      ((await run()) as { tokens: { token: string } }).tokens.token
    )
    expect(await link(t, again)).toBeNull()
  })
})

describe('a passkey account is made signed out only', () => {
  const challenges = (t: T) =>
    t.run(
      async (ctx) => (await ctx.db.query('passkeyChallenges').collect()).length
    )

  it('refuses a signed-in caller a registration challenge, and writes nothing', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    const before = { ...(await counts(t)), challenges: await challenges(t) }
    expect(
      await errorCode(
        as.mutation(api.passkeys.beginRegistration, { origin: ORIGIN })
      )
    ).toBe('ALREADY_SIGNED_IN')
    expect({ ...(await counts(t)), challenges: await challenges(t) }).toEqual(
      before
    )
  })

  it('refuses a signed-in caller the account, also with a challenge asked for signed out', async () => {
    const t = newTest()
    const made = await createAccount(t)
    // Asked for signed out, answered with a passkey, finished signed in.
    const r = await registration(t)
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    const before = await counts(t)
    expect(
      await errorCode(
        as.action(api.auth.signIn, {
          provider: 'passkey',
          params: {
            flow: 'register',
            challengeId: r.begun.challengeId,
            response: JSON.stringify(r.response),
          },
        })
      )
    ).toBe('ALREADY_SIGNED_IN')
    // No user, no credential, no deploy, and the challenge is not used.
    expect(await counts(t)).toEqual(before)
    const row = await t.run((ctx) =>
      ctx.db.get(r.begun.challengeId as Id<'passkeyChallenges'>)
    )
    expect(row?.usedAt).toBeUndefined()
  })

  it('takes a token whose session was signed out as signed out: the account is made', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const as = t.withIdentity({ subject: `${made.userId}|${made.sessionId}` })
    // Sign-out ends the session's row; the token itself lasts to its end.
    await as.action(api.auth.signOut, {})
    const begun = await as.mutation(api.passkeys.beginRegistration, {
      origin: ORIGIN,
    })
    const r = await registration(t)
    expect(begun.challengeId).toBeTruthy()
    // Finished with the same ended token: a new account, as signed out.
    const result = (await as.action(api.auth.signIn, {
      provider: 'passkey',
      params: {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
      },
    })) as { tokens: { token: string } | null }
    expect(result.tokens?.token).toBeTruthy()
    expect(await counts(t)).toMatchObject({ users: 2, credentials: 2 })
  })

  it('makes the account signed out, as before: one user, signed in as it', async () => {
    const t = newTest()
    const made = await createAccount(t)
    expect(await counts(t)).toMatchObject({
      users: 1,
      credentials: 1,
      authAccounts: 1,
    })
    const row = await rowOf(t, made.userId)
    expect(row?.userId).toBe(made.userId)
  })

  it('still adds a passkey to the signed-in account itself, with no new user', async () => {
    const t = newTest()
    const signedUp = (await t.action(api.auth.signIn, {
      provider: 'password',
      params: {
        email: 'reader@example.test',
        password: PASSWORD,
        flow: 'signUp',
      },
    })) as { tokens: { token: string } }
    const who = subject(signedUp.tokens.token)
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
    const result = await as.action(api.passkeys.addPasskey, {
      challengeId: begun.challengeId,
      response: JSON.stringify(made.response),
      password: PASSWORD,
    })
    expect(result).toEqual({ withAccount: true })
    expect(await counts(t)).toMatchObject({ users: 1, credentials: 1 })
    expect((await rowOf(t, who.userId))?.userId).toBe(who.userId)
  })
})

describe('sessions established by a verified passkey', () => {
  const bindingFor = (t: T, id: string) =>
    t.run((ctx) =>
      ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) =>
          q.eq('sessionId', id as Id<'authSessions'>)
        )
        .unique()
    )

  it('keeps registration consent out of a second fresh session for the same user', async () => {
    const t = newTest()
    const first = await createAccount(t)
    const original = (await bindingFor(t, first.sessionId))!
    const second = await t.run((ctx) =>
      ctx.db.insert('authSessions', {
        userId: first.userId,
        expirationTime: original.expiresAt,
      })
    )
    const now = Date.now()
    const deployRow = (sessionId: Id<'authSessions'>) =>
      t.query(internal.practiceStore.firstGrantDeployRow, {
        userId: first.userId,
        sessionId,
        passphrase: PASSPHRASE,
        now,
      })
    expect(await deployRow(original.sessionId)).toBe(original.parentId)
    expect(await bindingFor(t, second)).toBeNull()
    expect(await deployRow(second)).toBeNull()
    expect(await deployRow(original.sessionId)).toBe(original.parentId)
  })

  it('refuses a second binding for the same session', async () => {
    const t = newTest()
    const first = await createAccount(t)
    const original = (await bindingFor(t, first.sessionId))!
    const {
      sessionId,
      userId,
      parentId,
      credentialId,
      generation,
      verifiedAt,
      expiresAt,
    } = original
    await expect(
      t.run((ctx) =>
        insertSessionBinding(ctx, {
          sessionId,
          userId,
          parentId,
          credentialId,
          generation,
          verifiedAt,
          expiresAt,
        })
      )
    ).rejects.toThrow('SIGN_IN_AGAIN')
    expect(await bindingFor(t, first.sessionId)).toEqual(original)
  })

  it('does not bind an account with two original passkey rows', async () => {
    const t = newTest()
    const first = await createAccount(t)
    const other = await createAccount(t)
    const row = (await rowOf(t, other.userId))!
    await t.run((ctx) => ctx.db.patch(row._id, { userId: first.userId }))
    const { run } = await signInWith(t, first.credential)
    expect(await errorCode(run())).toBe('PASSKEY_NOT_RECOGNIZED')
  })

  it('reserves a first grant with the session returned by passkey sign-in', async () => {
    const t = newTest()
    const first = await createAccount(t)
    const { run } = await signInWith(t, first.credential)
    const result = (await run()) as { tokens: { token: string } }
    const { userId, sessionId } = subject(result.tokens.token)
    const now = Date.now()
    await t.run((ctx) =>
      ctx.db.insert('xlmPriceCache', {
        priceUsd: 1,
        source: 'test',
        fetchedAt: now,
      })
    )
    const budget = '50000000000'
    const reservation = await t.mutation(internal.practiceStore.reserve, {
      userId,
      sessionId: sessionId as Id<'authSessions'>,
      kind: 'session',
      cents: 500,
      marginPct: 0,
      minGrantStroops: '10000000',
      devicePublicKey: 'ab'.repeat(32),
      passphrase: PASSPHRASE,
      tabContractId: StrKey.encodeContract(Buffer.alloc(32, 7)),
      chainEpoch: 'testnet-epoch',
      dailyBudgetStroops: budget,
      totalBudgetStroops: budget,
      readerDailyStroops: budget,
      readerTotalStroops: budget,
      dailyFeeBudgetStroops: budget,
      keyDays: 7,
      now,
    })
    if (!('grantId' in reservation)) throw new Error('Expected a first grant')
    expect(await t.run((ctx) => ctx.db.get(reservation.grantId))).toMatchObject(
      {
        userId: first.userId,
        sessionId,
        credentialId: first.credential.id,
        status: 'pending',
      }
    )
  })

  it('binds at registration and replaces only the calling browser on sign-in', async () => {
    const t = newTest()
    const first = await createAccount(t)
    const original = (await bindingFor(t, first.sessionId))!
    expect(original.credentialId).toBe(first.credential.id)
    expect(original.generation).toBe(0)
    expect(original.expiresAt).toBe(
      (await t.run((ctx) => ctx.db.get(original.sessionId)))!.expirationTime
    )
    const other = await createAccount(t)
    const { begun, response } = await signInWith(t, first.credential)
    const browser = t.withIdentity({
      subject: `${first.userId}|${first.sessionId}`,
    })
    const result = await browser.action(api.auth.signIn, {
      provider: 'passkey',
      params: {
        flow: 'signIn',
        challengeId: begun.challengeId,
        response: JSON.stringify(response),
      },
    })
    const { tokens } = result as {
      tokens: { token: string; refreshToken: string }
    }
    const next = subject(tokens.token)
    expect(next.sessionId).not.toBe(first.sessionId)
    const binding = (await bindingFor(t, next.sessionId))!
    expect(binding.credentialId).toBe(first.credential.id)
    await t.run(async (ctx) => {
      expect(await ctx.db.get(original.sessionId)).toBeNull()
      expect(
        await ctx.db
          .query('authRefreshTokens')
          .withIndex('sessionId', (q) => q.eq('sessionId', original.sessionId))
          .collect()
      ).toHaveLength(0)
      expect(
        await ctx.db.get(other.sessionId as Id<'authSessions'>)
      ).toBeTruthy()
      expect(
        await ctx.db.query('passkeySessionIssuances').collect()
      ).toHaveLength(0)
    })
    const refreshed = await t.action(api.auth.signIn, {
      refreshToken: tokens.refreshToken,
    })
    expect(
      subject((refreshed as { tokens: { token: string } }).tokens.token)
    ).toEqual(next)
    expect(await bindingFor(t, next.sessionId)).toEqual(binding)
    await t
      .withIdentity({ subject: `${next.userId}|${next.sessionId}` })
      .action(api.auth.signOut, {})
    expect(await t.run((ctx) => bindingIsCurrent(ctx, binding))).toBe(false)
  })

  it('keeps the public SDK sign-in action and all five argument validators', async () => {
    const { convexAuth } = await import('@convex-dev/auth/server')
    const exported = await import('../../convex/auth')
    const sdk = convexAuth({ providers: [] }).signIn
    type Registration = {
      isPublic: boolean
      isAction: boolean
      exportArgs(): string
      exportReturns(): string
    }
    const original = sdk as unknown as Registration
    const actual = exported.signIn as unknown as Registration
    expect(actual.isPublic).toBe(true)
    expect(actual.isAction).toBe(true)
    expect(Object.keys(JSON.parse(original.exportArgs()).value).sort()).toEqual(
      ['calledBy', 'params', 'provider', 'refreshToken', 'verifier']
    )
    expect(actual.exportArgs()).toEqual(original.exportArgs())
    expect(actual.exportReturns()).toEqual(original.exportReturns())
  })

  it.each(['signer', 'lower generation', 'expired binding'] as const)(
    'rejects an invalid %s without rotating any grants',
    async (reason) => {
      const t = newTest()
      const made = await createAccount(t)
      const { run } = await signInWith(t, made.credential, { counter: 0 })
      const { tokens } = (await run()) as {
        tokens: { token: string; refreshToken: string }
      }
      const binding = (await bindingFor(t, subject(tokens.token).sessionId))!
      const patch =
        reason === 'signer'
          ? { credentialId: 'different' }
          : reason === 'lower generation'
            ? { generation: binding.generation + 1 }
            : { expiresAt: Date.now() - 1 }
      await t.run((ctx) => ctx.db.patch(binding._id, patch))
      const grants = () =>
        t.run((ctx) => ctx.db.query('authRefreshTokens').collect())
      const before = await grants()
      expect(before.length).toBeGreaterThan(0)
      const refreshToken = tokens.refreshToken
      expect(
        await errorCode(
          t.mutation(internal.auth.store, {
            args: { type: 'refreshSession', refreshToken },
          })
        )
      ).toBe('SIGN_IN_AGAIN')
      expect(await grants()).toEqual(before)
      expect(await errorCode(t.action(api.auth.signIn, { refreshToken }))).toBe(
        'SIGN_IN_AGAIN'
      )
      expect(await grants()).toEqual(before)
    }
  )

  it('refuses ambiguous conversion and clears a pending issuance only on commit', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    const issued = await t.mutation(internal.passkeys.recordSignIn, {
      rowId: row._id,
      counter: row.counter + 1,
      backedUp: true,
      nonce: 'pending-conversion',
      origin: ORIGIN,
      rpId: RP,
      expiresAt: Date.now() + 120_000,
    })
    const permit = () =>
      t.run((ctx) =>
        ctx.db
          .query('passkeySessionIssuances')
          .withIndex('by_session', (q) => q.eq('sessionId', issued.sessionId))
          .unique()
      )
    const before = await permit()
    expect(before).toBeTruthy()
    const { _id, _creationTime, ...copy } = row
    const duplicate = await t.run((ctx) =>
      ctx.db.insert('passkeyCredentials', {
        ...copy,
        credentialId: 'ambiguous',
      })
    )
    await expect(
      t.run((ctx) => advanceAccountGeneration(ctx, _id))
    ).rejects.toThrow('Expected a unique passkey account')
    expect(await permit()).toEqual(before)
    await t.run((ctx) => ctx.db.delete(duplicate))
    await t.run((ctx) => advanceAccountGeneration(ctx, _id))
    expect(await permit()).toBeNull()
  })

  it('keeps concurrent browser bindings independent and refuses refresh after generation changes', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const attempts = await Promise.all([
      signInWith(t, made.credential, { counter: 0 }),
      signInWith(t, made.credential, { counter: 0 }),
    ])
    const sessions = await Promise.all(
      attempts.map(async ({ run }) => {
        const { tokens } = (await run()) as {
          tokens: { token: string; refreshToken: string }
        }
        return { ...subject(tokens.token), refreshToken: tokens.refreshToken }
      })
    )
    expect(new Set(sessions.map((s) => s.sessionId)).size).toBe(2)
    for (const session of sessions) {
      const binding = await bindingFor(t, session.sessionId)
      expect(binding?.userId).toBe(made.userId)
      expect(binding?.credentialId).toBe(made.credential.id)
    }
    const row = (await rowOf(t, made.userId))!
    await t.run((ctx) => ctx.db.patch(row._id, { convertedGeneration: 1 }))
    const refreshToken = sessions[0]!.refreshToken
    const grants = () =>
      t.run((ctx) => ctx.db.query('authRefreshTokens').collect())
    const before = await grants()
    expect(
      await errorCode(
        t.mutation(internal.auth.store, {
          args: { type: 'refreshSession', refreshToken },
        })
      )
    ).toBe('SESSION_RETIRED')
    expect(await grants()).toEqual(before)
    await expect(t.action(api.auth.signIn, { refreshToken })).resolves.toEqual({
      tokens: null,
    })
    expect(await grants()).toEqual(before)
  })

  it('retires all sessions on conversion atomically and leaves another account usable', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const other = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    const device = async (credential: SoftCredential) => {
      const { run } = await signInWith(t, credential, { counter: 0 })
      const { tokens } = (await run()) as {
        tokens: { token: string; refreshToken: string }
      }
      const { userId, sessionId } = subject(tokens.token)
      return {
        sessionId: sessionId as Id<'authSessions'>,
        refreshToken: tokens.refreshToken,
        client: t.withIdentity({ subject: `${userId}|${sessionId}` }),
      }
    }
    const first = await device(made.credential)
    const second = await device(made.credential)
    const peer = await device(other.credential)
    const rotate = (refreshToken: string) =>
      t.action(api.auth.signIn, { refreshToken })
    const rotated = await rotate(first.refreshToken)
    expect(rotated.tokens).toBeTruthy()
    await expect(
      t.run(async (ctx) => {
        await advanceAccountGeneration(ctx, row._id)
        throw new Error('abort conversion')
      })
    ).rejects.toThrow('abort conversion')
    expect((await rowOf(t, made.userId))!.convertedGeneration).toBeUndefined()
    for (const d of [first, second, peer])
      expect(await d.client.query(api.confirm.sessionIsFresh, {})).toBe(true)
    await t.run((ctx) => advanceAccountGeneration(ctx, row._id))
    expect((await rowOf(t, made.userId))!.convertedGeneration).toBe(1)
    for (const d of [first, second]) {
      await expect(
        d.client.query(api.confirm.sessionIsFresh, {})
      ).rejects.toThrow('SESSION_RETIRED')
      expect(
        await errorCode(
          d.client.action(api.confirm.confirmPassword, { password: 'fixture' })
        )
      ).toBe('SESSION_RETIRED')
      expect(await bindingFor(t, d.sessionId)).toBeNull()
      expect(
        await t.run((ctx) =>
          ctx.db
            .query('authRefreshTokens')
            .withIndex('sessionId', (q) => q.eq('sessionId', d.sessionId))
            .collect()
        )
      ).toHaveLength(0)
    }
    for (const refreshToken of [
      rotated.tokens!.refreshToken,
      second.refreshToken,
    ]) {
      expect(
        await t.mutation(internal.auth.store, {
          args: { type: 'refreshSession', refreshToken },
        })
      ).toBeNull()
      expect(await rotate(refreshToken)).toEqual({ tokens: null })
    }
    expect(await peer.client.query(api.confirm.sessionIsFresh, {})).toBe(true)
    expect((await rotate(peer.refreshToken)).tokens).toBeTruthy()
  })

  it('preserves SDK null and rejects malformed refresh results as ordinary errors', async () => {
    const t = newTest()
    let result: unknown = null
    const original = internalMutation(async () => result)
    const store = guardAuthStore(original) as unknown as {
      _handler: (ctx: unknown, input: object) => Promise<unknown>
    }
    const run = () =>
      t.run((ctx) => store._handler(ctx, { args: { type: 'refreshSession' } }))
    expect(await run()).toBeNull()
    for (result of [
      {},
      { refreshToken: 123 },
      { refreshToken: 'fixture|invalid' },
    ]) {
      expect(await errorCode(run())).toBe('SIGN_IN_AGAIN')
    }
  })

  it('only translates an exact retirement from a providerless refresh', async () => {
    const retired = new ConvexError('SESSION_RETIRED')
    let failure: Error = retired
    const original = action(async () => {
      throw failure
    })
    const wrapped = guardSignIn(original)
    type Runtime = {
      _handler: (ctx: unknown, input: object) => Promise<unknown>
      exportArgs: () => string
      exportReturns: () => string
    }
    const runtime = wrapped as unknown as Runtime
    for (const field of ['exportArgs', 'exportReturns'] as const)
      expect(runtime[field]()).toBe((original as unknown as Runtime)[field]())
    const call = (args: object) => runtime._handler({}, args)
    const refresh = { refreshToken: 'fixture' }
    expect(await call(refresh)).toEqual({ tokens: null })
    for (const args of [
      { ...refresh, provider: 'password' },
      { params: { code: 'fixture' } },
      { refreshToken: '' },
    ]) {
      await expect(call(args)).rejects.toBe(retired)
    }
    for (failure of [
      new Error('SESSION_RETIRED'),
      new ConvexError('SIGN_IN_AGAIN'),
      new ConvexError({ code: 'SESSION_RETIRED' }),
      new TypeError('Network error'),
      new ConvexError('RATE_LIMITED'),
      new Error('Server error'),
    ]) {
      await expect(call(refresh)).rejects.toBe(failure)
    }
  })

  it('caps issuance at one minute and keeps the minted session through hourly cleanup', async () => {
    const t = newTest()
    const made = await createAccount(t)
    const row = (await rowOf(t, made.userId))!
    const now = Date.now() + 1000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const issued = await t.mutation(internal.passkeys.recordSignIn, {
        rowId: row._id,
        counter: row.counter + 1,
        backedUp: true,
        nonce: 'fresh-assertion',
        origin: ORIGIN,
        rpId: RP,
        expiresAt: now + 120_000,
      })
      const binding = (await bindingFor(t, issued.sessionId))!
      expect(binding.verifiedAt).toBe(now)
      expect(binding.expiresAt).toBeGreaterThan(now + 3_600_000)
      const permit = () =>
        t.run((ctx) => ctx.db.query('passkeySessionIssuances').unique())
      expect(await permit()).toMatchObject({
        sessionId: issued.sessionId,
        bindingId: binding._id,
        expiresAt: now + 60_000,
      })
      const minted = await t.mutation(internal.auth.store, {
        args: { type: 'signIn', ...issued, generateTokens: true },
      })
      expect(minted).toMatchObject({
        sessionId: issued.sessionId,
        tokens: { token: expect.any(String), refreshToken: expect.any(String) },
      })
      expect(await permit()).toBeNull()
      clock.mockReturnValue(now + 3_600_000)
      await t.mutation(internal.passkeys.pruneSessionBindings, {})
      expect(await bindingFor(t, issued.sessionId)).toEqual(binding)
      expect(await t.run((ctx) => bindingIsCurrent(ctx, binding))).toBe(true)
    } finally {
      clock.mockRestore()
    }
  })

  it.each(['expired', 'retired', 'deleted', 'consumed'])(
    'refuses an %s issuance at mint',
    async (reason) => {
      const t = newTest()
      const made = await createAccount(t)
      const row = (await rowOf(t, made.userId))!
      const issued = await t.mutation(internal.passkeys.recordSignIn, {
        rowId: row._id,
        counter: row.counter + 1,
        backedUp: true,
        nonce: 'new-assertion',
        origin: ORIGIN,
        rpId: RP,
        expiresAt: Date.now() + 60000,
      })
      const mint = () =>
        t.mutation(internal.auth.store, {
          args: { type: 'signIn', ...issued, generateTokens: true },
        })
      if (reason === 'consumed') await mint()
      else
        await t.run(async (ctx) => {
          if (reason === 'deleted') await ctx.db.delete(issued.sessionId)
          if (reason === 'retired')
            await ctx.db.patch(row._id, { convertedGeneration: 1 })
          if (reason === 'expired') {
            const permit = await ctx.db
              .query('passkeySessionIssuances')
              .unique()
            await ctx.db.patch(permit!._id, { expiresAt: Date.now() - 1 })
          }
        })
      await expect(mint()).rejects.toThrow(/SIGN_IN_AGAIN/)
      if (reason === 'expired') {
        await t.mutation(internal.passkeys.pruneSessionBindings, {})
        expect(await bindingFor(t, issued.sessionId)).toBeNull()
        expect(await t.run((ctx) => ctx.db.get(issued.sessionId))).toBeNull()
        await expect(mint()).rejects.toThrow(/SIGN_IN_AGAIN/)
      }
    }
  )
})
