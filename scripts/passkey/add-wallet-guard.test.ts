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
import { readFileSync } from 'node:fs'
import {
  payoutWallet,
  walletNetwork,
} from '../../convex/lib/chain/payoutWallet'
import { readChainEnv } from '../../convex/lib/chain/env'
import { assertBackendTestnet } from '../../convex/lib/networkGuard'
import { ADD_PASSKEY_SESSION_MAX_AGE_MS } from '../../convex/passkeys'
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
  'TAB_CONTRACT_ID',
  'HORIZON_URL',
  'STELLAR_RPC_URL',
  'STELLAR_NETWORK',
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
  delete process.env.TAB_CONTRACT_ID
  delete process.env.HORIZON_URL
  delete process.env.STELLAR_RPC_URL
  delete process.env.STELLAR_NETWORK
  between.hook = null
})
afterEach(() => {
  between.hook = null
  vi.useRealTimers()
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
  const [userId, sessionId] = payload.sub.split('|')
  return {
    userId: userId as Id<'users'>,
    sessionId: sessionId as Id<'authSessions'>,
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

  it('counts the wallet only when the one verified holder is this user', async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    const other = await passwordAccount(t, 'other@example.test')
    const address = Keypair.random().publicKey()
    await setWallet(t, who.userId, verifiedWallet(address))
    const held = await t.run(async (ctx) => ctx.db.get(who.userId))
    await setWallet(t, who.userId, {
      stellarAddress: undefined,
      stellarAddressVerifiedAt: undefined,
      stellarAddressVerifiedNetwork: undefined,
    })
    await setWallet(t, other.userId, verifiedWallet(address))
    expect(
      await t.run(async (ctx) =>
        payoutWallet(ctx, who.userId, held, {
          network: 'TESTNET',
          passphrase: Networks.TESTNET,
        })
      )
    ).toEqual({ ok: false, cause: 'not_unique' })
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
        sessionId: who.sessionId,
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
            sessionId: who.sessionId,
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
            sessionId: who.sessionId,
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

describe('the verified holders of an address', () => {
  /** Rows that link `address` and were never verified, in creation order. */
  async function unverifiedLinks(
    t: T,
    address: string,
    n: number,
    extra: Partial<Wallet> = {}
  ) {
    await t.run(async (ctx) => {
      for (let i = 0; i < n; i++)
        await ctx.db.insert('users', {
          username: `link_${i}`,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          stellarAddress: address,
          ...extra,
        })
    })
  }

  for (const [name, extra] of [
    [
      'verified on another network',
      {
        stellarAddressVerifiedAt: 1,
        stellarAddressVerifiedNetwork: Networks.PUBLIC,
      },
    ],
    [
      'naming testnet with no proof time',
      { stellarAddressVerifiedNetwork: Networks.TESTNET },
    ],
  ] as const) {
    it(`links ${name}, made before the verified owner, do not count: allowed`, async () => {
      const t = newTest()
      const address = Keypair.random().publicKey()
      await unverifiedLinks(t, address, 2, extra)
      const who = await passwordAccount(t)
      await setWallet(t, who.userId, verifiedWallet(address))
      const { finish } = await begin(t, who)
      expect(await finish()).toEqual({ withAccount: false })
    })
  }

  it('51 unverified links made before the verified owner: allowed', async () => {
    const t = newTest()
    const address = Keypair.random().publicKey()
    await unverifiedLinks(t, address, 51)
    const who = await passwordAccount(t)
    await setWallet(t, who.userId, verifiedWallet(address))
    const { finish } = await begin(t, who)
    expect(await finish()).toEqual({ withAccount: false })
  })

  it('two verified holders, the second past row 50: refused for both', async () => {
    const t = newTest()
    const address = Keypair.random().publicKey()
    const first = await passwordAccount(t)
    await setWallet(t, first.userId, verifiedWallet(address))
    await unverifiedLinks(t, address, 50)
    const second = await passwordAccount(t, 'second@example.test')
    await setWallet(t, second.userId, verifiedWallet(address))
    for (const who of [first, second])
      expect(
        await code(
          who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('WALLET_NOT_VERIFIED')
    expect(
      await code(
        t.mutation(internal.passkeys.attachPasskey, {
          userId: first.userId,
          sessionId: first.sessionId,
          verified: verified('JJJJJJJJJJJJJJJJJJJJJJ'),
          userHandle: 'h',
          caller: null,
          rpId: RP,
          salt: newAccountSalt(),
        })
      )
    ).toBe('WALLET_NOT_VERIFIED')
  })

  it('the three gates decide through the one helper', () => {
    const source = readFileSync('convex/passkeys.ts', 'utf8')
    // One definition, three calls: begin, the finish's proof, the attach.
    expect(source.match(/walletAllowsAdd\(/g)).toHaveLength(4)
    expect(source.match(/payoutWallet\(/g)).toHaveLength(1)
    expect(source).toMatch(
      /async function walletAllowsAdd[\s\S]{0,200}payoutWallet\(ctx, userId, user, walletNetwork\(\)\)/
    )
  })
})

describe('the guard reads the network identity only', () => {
  it('gives the network and passphrase readChainEnv gives, and reads no payment setting', () => {
    for (const env of [
      {},
      { NETWORK_PASSPHRASE: Networks.TESTNET },
      { NETWORK_PASSPHRASE: ` ${Networks.TESTNET} ` },
    ]) {
      const chain = readChainEnv(env)
      expect(walletNetwork(env)).toEqual({
        network: chain.network,
        passphrase: chain.passphrase,
      })
    }
    const malformed = { TAB_CONTRACT_ID: 'not-a-contract' }
    expect(() => readChainEnv(malformed)).toThrow()
    expect(walletNetwork(malformed).network).toBe('TESTNET')
  })

  it('a malformed payment setting: a wrong password at finish is refused as on the base', async () => {
    for (const wallet of [
      () => NO_WALLET,
      () => verifiedWallet(Keypair.random().publicKey()),
    ]) {
      const t = newTest()
      const who = await passwordAccount(t)
      await setWallet(t, who.userId, wallet())
      const { finish } = await begin(t, who)
      process.env.TAB_CONTRACT_ID = 'not-a-contract'
      expect(await code(finish('Not-the-password-1'))).toBe(
        'PASSWORD_NOT_ACCEPTED'
      )
      delete process.env.TAB_CONTRACT_ID
    }
  })

  it('a malformed payment setting: the begin refusals keep their order', async () => {
    const t = newTest()
    // A passkey already added: PASSKEY_EXISTS, before any setting is read.
    const has = await passwordAccount(t, 'has@example.test')
    const { finish } = await begin(t, has)
    expect(await finish()).toEqual({ withAccount: true })
    const none = await passwordAccount(t, 'none@example.test')
    const linked = await passwordAccount(t, 'linked@example.test')
    await setWallet(t, linked.userId, {
      ...NO_WALLET,
      stellarAddress: Keypair.random().publicKey(),
    })
    process.env.TAB_CONTRACT_ID = 'not-a-contract'
    const beginAs = (who: { as: typeof has.as }) =>
      code(who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN }))
    expect(await beginAs(has)).toBe('PASSKEY_EXISTS')
    // The payment settings are read where the base reads them.
    expect(await beginAs(none)).toBe('CHAIN_CONFIG_INVALID')
    expect(await beginAs(linked)).toBe('WALLET_NOT_VERIFIED')
    // An old session: SIGN_IN_AGAIN first, for each of them.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    vi.setSystemTime(Date.now() + ADD_PASSKEY_SESSION_MAX_AGE_MS + 60_000)
    for (const who of [has, none, linked])
      expect(await beginAs(who)).toBe('SIGN_IN_AGAIN')
  })
})

const ENDPOINTS = ['HORIZON_URL', 'STELLAR_RPC_URL'] as const
const MALFORMED = 'not a url'
const unverifiedLink = (): Wallet => ({
  ...NO_WALLET,
  stellarAddress: Keypair.random().publicKey(),
})
const attachAs = (
  t: T,
  { userId, sessionId }: Awaited<ReturnType<typeof passwordAccount>>
) =>
  code(
    t.mutation(internal.passkeys.attachPasskey, {
      userId,
      sessionId,
      verified: verified('GGGGGGGGGGGGGGGGGGGGGG'),
      userHandle: 'h',
      caller: null,
      rpId: RP,
      salt: newAccountSalt(),
    })
  )

describe('the guard never reads the endpoint settings', () => {
  for (const key of ENDPOINTS) {
    it(`${key} malformed: the network guard refuses it, the wallet read does not`, () => {
      const env = { [key]: MALFORMED }
      expect(() => assertBackendTestnet(env)).toThrow()
      expect(walletNetwork(env)).toEqual({
        network: 'TESTNET',
        passphrase: Networks.TESTNET,
      })
    })

    it(`${key} malformed after a valid challenge: a wrong password is refused as on the base`, async () => {
      for (const wallet of [
        () => NO_WALLET,
        () => verifiedWallet(Keypair.random().publicKey()),
      ]) {
        const t = newTest()
        const who = await passwordAccount(t)
        await setWallet(t, who.userId, wallet())
        const { finish } = await begin(t, who)
        process.env[key] = MALFORMED
        expect(await code(finish('Not-the-password-1'))).toBe(
          'PASSWORD_NOT_ACCEPTED'
        )
        delete process.env[key]
      }
    })

    it(`${key} malformed: an unverified link is refused at begin, finish and attach`, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      const { finish } = await begin(t, who)
      await setWallet(t, who.userId, unverifiedLink())
      process.env[key] = MALFORMED
      expect(
        await code(
          who.as.mutation(api.passkeys.beginAddPasskey, { origin: ORIGIN })
        )
      ).toBe('WALLET_NOT_VERIFIED')
      expect(await code(finish())).toBe('WALLET_NOT_VERIFIED')
      expect(await attachAs(t, who)).toBe('WALLET_NOT_VERIFIED')
    })
  }
})

describe('the refusals before the wallet keep their place', () => {
  // A malformed endpoint, and a network identity the guard refuses: the
  // wallet answer is not read before the session and the password account.
  const settings: Array<[string, Record<string, string>]> = [
    ...ENDPOINTS.map((key): [string, Record<string, string>] => [
      `${key} malformed`,
      { [key]: MALFORMED },
    ]),
    ['a network the guard refuses', { STELLAR_NETWORK: 'LOCAL' }],
  ]
  for (const [name, env] of settings) {
    it(`${name}, an unverified link and an old session: SIGN_IN_AGAIN`, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      const { finish } = await begin(t, who)
      await setWallet(t, who.userId, unverifiedLink())
      Object.assign(process.env, env)
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
      vi.setSystemTime(Date.now() + ADD_PASSKEY_SESSION_MAX_AGE_MS + 60_000)
      expect(await code(finish())).toBe('SIGN_IN_AGAIN')
    })

    it(`${name}, an unverified link and no password account: PASSKEY_PROOF_NEEDED`, async () => {
      const t = newTest()
      const who = await passwordAccount(t)
      const { finish } = await begin(t, who)
      await setWallet(t, who.userId, unverifiedLink())
      await t.run(async (ctx) => {
        for (const row of await ctx.db.query('authAccounts').collect())
          if (row.provider === 'password') await ctx.db.delete(row._id)
      })
      Object.assign(process.env, env)
      expect(await code(finish())).toBe('PASSKEY_PROOF_NEEDED')
    })
  }
})

describe('the attach decides the wallet before it reads the payment settings', () => {
  it('a malformed payment setting: an unverified link answers WALLET_NOT_VERIFIED', async () => {
    const t = newTest()
    const linked = await passwordAccount(t, 'linked@example.test')
    const none = await passwordAccount(t, 'none@example.test')
    await setWallet(t, linked.userId, unverifiedLink())
    process.env.TAB_CONTRACT_ID = 'not-a-contract'
    expect(await attachAs(t, linked)).toBe('WALLET_NOT_VERIFIED')
    // The setting is still read there, after the wallet.
    expect(await attachAs(t, none)).toBe('CHAIN_CONFIG_INVALID')
  })
})

describe("the password's attempt count", () => {
  it('a wallet refusal with a wrong password leaves the auth attempt table unchanged', async () => {
    const t = newTest()
    const who = await passwordAccount(t)
    const { finish } = await begin(t, who)
    // One failed attempt on record, made before the wallet changed.
    expect(await code(finish('Not-the-password-1'))).toBe(
      'PASSWORD_NOT_ACCEPTED'
    )
    const attempts = () =>
      t.run(async (ctx) =>
        (await ctx.db.query('authRateLimits').collect()).map((row) => ({
          id: row._id,
          attemptsLeft: row.attemptsLeft,
          lastAttemptTime: row.lastAttemptTime,
        }))
      )
    const before = await attempts()
    expect(before).toHaveLength(1)
    await setWallet(t, who.userId, {
      ...NO_WALLET,
      stellarAddress: Keypair.random().publicKey(),
    })
    expect(await code(finish('Not-the-password-2'))).toBe('WALLET_NOT_VERIFIED')
    expect(await attempts()).toEqual(before)
  })
})
