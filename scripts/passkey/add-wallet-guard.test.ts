/// <reference types="vite/client" />
/**
 * Adding a first passkey and the writer's linked wallet
 * (convex/passkeys.ts `walletAllowsAdd`, lib/chain/payoutWallet.ts).
 *
 * No linked wallet: the add makes a payment account, as before. A verified
 * wallet: a sign-in passkey, as before. A linked wallet that is not
 * verified, classic and held by this user alone on testnet: refused with
 * one code before the challenge, before the finish uses it, and in the
 * transaction that writes the credential. A refusal writes no challenge,
 * no credential, no account and no count, and schedules no deploy.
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
import { Keypair, Networks } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import { newAccountSalt } from '../../convex/lib/passkey/account'
import { payoutWallet } from '../../convex/lib/chain/payoutWallet'
import { createCredential } from './authenticator'

/** Runs between the registration check and the attach, when set. */
const between = vi.hoisted(() => ({
  hook: null as null | (() => Promise<void>),
}))
vi.mock('../../convex/lib/passkey/webauthn', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../convex/lib/passkey/webauthn')>()
  return {
    ...real,
    checkRegistration: async (
      ...args: Parameters<typeof real.checkRegistration>
    ) => {
      const verified = await real.checkRegistration(...args)
      await between.hook?.()
      return verified
    },
  }
})

const modules = import.meta.glob('../../convex/**/*.ts')
const ORIGIN = 'http://localhost:4510'
const RP = 'localhost'
const PASSWORD = 'Correct-horse-9'
const SPONSOR = Keypair.random().publicKey()
const CONTRACT = 'CC7Q3HDXQHMSI2WUE6C2KC35TRLPL22T3WEGZ67AB7KK5PDDJHQPZMZY'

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
})

const KEYS = [
  'SPONSOR_PUBLIC_KEY',
  'PASSKEY_REGISTRATION',
  'PASSKEY_ADD',
  'NETWORK_PASSPHRASE',
]
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  // Scheduled deploys wait: nothing here deploys.
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  process.env.SPONSOR_PUBLIC_KEY = SPONSOR
  process.env.PASSKEY_REGISTRATION = 'open'
  process.env.PASSKEY_ADD = 'open'
  delete process.env.NETWORK_PASSPHRASE
  between.hook = null
})
afterEach(() => {
  between.hook = null
  vi.useRealTimers()
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

async function refusal(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => (e as { data?: unknown }).data ?? (e as Error).message
  )
}
async function code(p: Promise<unknown>): Promise<string | null> {
  const data = await refusal(p)
  if (data === null) return null
  return data && typeof data === 'object' && 'code' in data
    ? String((data as { code: unknown }).code)
    : `UNEXPECTED: ${String(data)}`
}

/** Everything an add can write or spend. */
async function footprint(t: T) {
  return t.run(async (ctx) => ({
    challenges: (await ctx.db.query('passkeyChallenges').collect()).map(
      (row) => ({ id: row._id, usedAt: row.usedAt ?? null })
    ),
    credentials: (await ctx.db.query('passkeyCredentials').collect()).length,
    passkeyLogins: (await ctx.db.query('authAccounts').collect()).filter(
      (row) => row.provider === 'passkey'
    ).length,
    limits: (await ctx.db.query('rateLimits').collect())
      .map((row) => `${row.key}=${row.count}`)
      .sort(),
    deploys: (await ctx.db.system.query('_scheduled_functions').collect())
      .filter((f) => f.name.includes('passkeyDeploy'))
      .map((f) => f._id),
  }))
}

async function passwordAccount(t: T, email = 'writer@example.test') {
  const result = (await t.action(api.auth.signIn, {
    provider: 'password',
    params: { email, password: PASSWORD, flow: 'signUp' },
  })) as { tokens: { token: string } }
  const payload = JSON.parse(
    Buffer.from(result.tokens.token.split('.')[1]!, 'base64url').toString()
  ) as { sub: string }
  const [userId] = payload.sub.split('|')
  return {
    userId: userId as Id<'users'>,
    as: t.withIdentity({ subject: payload.sub }),
  }
}

type Wallet = Pick<
  Doc<'users'>,
  | 'stellarAddress'
  | 'stellarAddressVerifiedAt'
  | 'stellarAddressVerifiedNetwork'
>
const NO_WALLET: Wallet = {
  stellarAddress: undefined,
  stellarAddressVerifiedAt: undefined,
  stellarAddressVerifiedNetwork: undefined,
}
const verifiedWallet = (address: string): Wallet => ({
  stellarAddress: address,
  stellarAddressVerifiedAt: Date.now(),
  stellarAddressVerifiedNetwork: Networks.TESTNET,
})

/** Each cause of a linked wallet that is not verified for this user. */
const CAUSES: Array<{
  name: string
  wallet: (t: T, address: string) => Promise<Wallet>
}> = [
  {
    name: 'never proven',
    wallet: async (_t, address) => ({
      ...NO_WALLET,
      stellarAddress: address,
    }),
  },
  {
    name: 'proven on another network',
    wallet: async (_t, address) => ({
      ...verifiedWallet(address),
      stellarAddressVerifiedNetwork: Networks.PUBLIC,
    }),
  },
  {
    name: 'not a classic address',
    wallet: async () => verifiedWallet(CONTRACT),
  },
  {
    name: 'held verified by another user too',
    wallet: async (t, address) => {
      await t.run((ctx) =>
        ctx.db.insert('users', {
          username: 'someone_else',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          ...verifiedWallet(address),
        })
      )
      return verifiedWallet(address)
    },
  },
]

async function setWallet(t: T, userId: Id<'users'>, wallet: Wallet) {
  await t.run((ctx) => ctx.db.patch(userId, wallet))
}

/** Begins an add and makes the device's answer. */
async function begin(t: T, who: Awaited<ReturnType<typeof passwordAccount>>) {
  const begun = await who.as.mutation(api.passkeys.beginAddPasskey, {
    origin: ORIGIN,
  })
  const made = await createCredential({
    challenge: begun.options.challenge,
    origin: ORIGIN,
    rpId: RP,
    userHandle: begun.options.user.id,
  })
  const finish = (password = PASSWORD) =>
    who.as.action(api.passkeys.addPasskey, {
      challengeId: begun.challengeId,
      response: JSON.stringify(made.response),
      password,
    })
  return { begun, finish }
}

const verified = (credentialId: string) => ({
  credentialId,
  publicKey: 'x',
  publicKeyRaw: '04' + 'ab'.repeat(64),
  counter: 0,
  backupEligible: true,
  backedUp: true,
  aaguid: '0',
})

describe('the shared rule (payoutWallet)', () => {
  it('reads a wallet verified on a network that is not testnet as unverified', async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    const address = Keypair.random().publicKey()
    await setWallet(t, who.userId, verifiedWallet(address))
    const read = (network: string) =>
      t.run(async (ctx) =>
        payoutWallet(ctx, who.userId, await ctx.db.get(who.userId), {
          network: network as 'TESTNET',
          passphrase: Networks.TESTNET,
        })
      )
    expect(await read('TESTNET')).toEqual({ ok: true, address })
    expect(await read('MAINNET')).toEqual({ ok: false, cause: 'unverified' })
  })

  it("never reads another user's record as this user's", async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    const other = await passwordAccount(t, 'other@example.test')
    await setWallet(
      t,
      other.userId,
      verifiedWallet(Keypair.random().publicKey())
    )
    expect(
      await t.run(async (ctx) =>
        payoutWallet(ctx, who.userId, await ctx.db.get(other.userId), {
          network: 'TESTNET',
          passphrase: Networks.TESTNET,
        })
      )
    ).toEqual({ ok: false, cause: 'missing' })
  })
})

describe('no linked wallet: the add makes a payment account, as before', () => {
  it('one credential with an account, its salt, one deploy, and the counts', async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    const { finish } = await begin(t, who)
    expect(await finish()).toEqual({ withAccount: true })
    const after = await footprint(t)
    expect(after.credentials).toBe(1)
    expect(after.passkeyLogins).toBe(1)
    expect(after.deploys).toHaveLength(1)
    expect(after.limits).toEqual(
      expect.arrayContaining([
        'passkey-accounts:day=1',
        'passkey-accounts:hour=1',
      ])
    )
    const row = await t.run((ctx) => ctx.db.query('passkeyCredentials').first())
    expect(row?.account).toMatchObject({
      deployer: SPONSOR,
      network: Networks.TESTNET,
      stage: 'pending',
    })
    expect(row?.account?.salt).toMatch(/^[0-9a-f]{64}$/)
  })

  it('attach with no linked wallet counts the account and keeps the salt', async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    const salt = newAccountSalt()
    expect(
      await t.mutation(internal.passkeys.attachPasskey, {
        userId: who.userId,
        verified: verified('FFFFFFFFFFFFFFFFFFFFFF'),
        userHandle: 'h',
        caller: null,
        rpId: RP,
        salt,
      })
    ).toEqual({ withAccount: true })
    const row = await t.run((ctx) => ctx.db.query('passkeyCredentials').first())
    expect(row?.account?.salt).toBe(salt)
    expect((await footprint(t)).deploys).toHaveLength(1)
  })
})

describe('a verified wallet: a sign-in passkey, as before', () => {
  it('adds the credential with no account, no count and no deploy', async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    await setWallet(t, who.userId, verifiedWallet(Keypair.random().publicKey()))
    const { finish } = await begin(t, who)
    expect(await finish()).toEqual({ withAccount: false })
    const after = await footprint(t)
    expect(after.credentials).toBe(1)
    expect(after.deploys).toHaveLength(0)
    expect(
      after.limits.filter((l) => l.startsWith('passkey-accounts'))
    ).toEqual([])
  })
})

describe('a linked wallet that is not verified is refused', () => {
  for (const cause of CAUSES) {
    it(`before the challenge: ${cause.name}`, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      await setWallet(
        t,
        who.userId,
        await cause.wallet(t, Keypair.random().publicKey())
      )
      const before = await footprint(t)
      expect(
        await code(
          who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('WALLET_NOT_VERIFIED')
      const after = await footprint(t)
      expect(after).toEqual(before)
      expect(after.challenges).toEqual([])
    })

    it(`before the finish uses the challenge, when the wallet changed after the begin: ${cause.name}`, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      const { begun, finish } = await begin(t, who)
      await setWallet(
        t,
        who.userId,
        await cause.wallet(t, Keypair.random().publicKey())
      )
      const before = await footprint(t)
      // Before the password is checked: a wrong one gets the same answer.
      expect(await code(finish('Not-the-password-1'))).toBe(
        'WALLET_NOT_VERIFIED'
      )
      expect(await code(finish())).toBe('WALLET_NOT_VERIFIED')
      const after = await footprint(t)
      expect(after).toEqual(before)
      expect(after.challenges).toEqual([
        { id: begun.challengeId, usedAt: null },
      ])
      expect(after.credentials).toBe(0)
      expect(after.deploys).toEqual([])
    })

    it(`in the attach transaction: ${cause.name}`, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      await setWallet(
        t,
        who.userId,
        await cause.wallet(t, Keypair.random().publicKey())
      )
      const before = await footprint(t)
      expect(
        await code(
          t.mutation(internal.passkeys.attachPasskey, {
            userId: who.userId,
            verified: verified('GGGGGGGGGGGGGGGGGGGGGG'),
            userHandle: 'h',
            caller: null,
            rpId: RP,
            salt: newAccountSalt(),
          })
        )
      ).toBe('WALLET_NOT_VERIFIED')
      expect(await footprint(t)).toEqual(before)
    })
  }

  for (const [from, start] of [
    ['no linked wallet', async () => NO_WALLET],
    [
      'a verified wallet',
      async () => verifiedWallet(Keypair.random().publicKey()),
    ],
  ] as const) {
    it(`in the attach transaction, when the wallet changed after the finish check: from ${from}`, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      await setWallet(t, who.userId, await start())
      const { begun, finish } = await begin(t, who)
      // After the finish's own check and the challenge's use, before the
      // attach: a new address is linked and not verified.
      between.hook = () =>
        setWallet(t, who.userId, {
          ...NO_WALLET,
          stellarAddress: Keypair.random().publicKey(),
        })
      const before = await footprint(t)
      expect(await code(finish())).toBe('WALLET_NOT_VERIFIED')
      const after = await footprint(t)
      // The challenge was used by the finish; nothing else was written.
      expect(after.challenges).toHaveLength(1)
      expect(after.challenges[0]!.id).toBe(begun.challengeId)
      expect(after.challenges[0]!.usedAt).not.toBeNull()
      expect({ ...after, challenges: [] }).toEqual({
        ...before,
        challenges: [],
      })
      expect(after.credentials).toBe(0)
      expect(after.passkeyLogins).toBe(0)
      expect(after.deploys).toEqual([])
    })
  }

  it('tells every cause the same: one code and one sentence', async () => {
    const answers = new Set<string>()
    for (const cause of CAUSES) {
      const t = newTest()
      const who = await passwordAccount(t)
      await setWallet(
        t,
        who.userId,
        await cause.wallet(t, Keypair.random().publicKey())
      )
      answers.add(
        JSON.stringify(
          await refusal(
            who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
          )
        )
      )
    }
    expect([...answers]).toEqual([
      JSON.stringify({
        code: 'WALLET_NOT_VERIFIED',
        message:
          'This account has a linked wallet that is not verified, so a passkey cannot be added.',
      }),
    ])
  })
})

describe('with PASSKEY_ADD absent, every add path refuses as before', () => {
  for (const [name, wallet] of [
    ['no linked wallet', () => NO_WALLET],
    [
      'a linked wallet that is not verified',
      () => ({ ...NO_WALLET, stellarAddress: Keypair.random().publicKey() }),
    ],
    ['a verified wallet', () => verifiedWallet(Keypair.random().publicKey())],
  ] as const) {
    it(name, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      await setWallet(t, who.userId, NO_WALLET)
      const { finish } = await begin(t, who)
      await setWallet(t, who.userId, wallet())
      delete process.env.PASSKEY_ADD
      const before = await footprint(t)
      expect(
        await code(
          who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect(await code(finish())).toBe('PASSKEY_UNAVAILABLE')
      expect(
        await code(
          t.mutation(internal.passkeys.attachPasskey, {
            userId: who.userId,
            verified: verified('HHHHHHHHHHHHHHHHHHHHHH'),
            userHandle: 'h',
            caller: null,
            rpId: RP,
            salt: newAccountSalt(),
          })
        )
      ).toBe('PASSKEY_UNAVAILABLE')
      expect(await footprint(t)).toEqual(before)
    })
  }
})
