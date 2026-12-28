/// <reference types="vite/client" />
/**
 * Tab tip readiness (#692): tab features are offered only while the keys,
 * settlement and the Tab's state allow them. Each cause alone gives "not
 * ready" with its own code; no return value or log line holds secret
 * material; a corrected secret counts without a redeploy.
 */
import { testReader, signedInFixture } from './fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'
import {
  Address,
  Keypair,
  StrKey,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  TAB_READINESS_CAUSES,
  acceptorKeyOf,
  readinessLogCode,
  TAB_STATE_MAX_AGE_MS,
  TAB_STATE_LATE_LOG_CODE,
  TAB_STATE_MAX_SILENCE_MS,
  TAB_STATE_STALE_LOG_CODE,
  evaluateTabReadiness,
  settlerAddressOf,
  type TabReadinessCause,
} from '../../convex/lib/chain/tabReadiness'
import { insertTabAccount } from '../../convex/lib/chain/tabLedger'
import { loadAcceptor } from '../../convex/lib/chain/voucher'
import { settlerKeypair } from '../../convex/tabSettler'
import shared from '../../contracts/shared/test-vectors.json'
import { fakeRpcFetch } from './fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')

const EPOCH = 'testnet-ready'
const PASSPHRASE = shared.network.passphrase
const TAB = shared.tab_contract
const TOKEN = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const CORE = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOLZM'
const ACCEPTOR_SEED = shared.keys.acceptor.seed
const ACCEPTOR_PUBLIC = shared.keys.acceptor.public_key
const SETTLER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(61))
const OTHER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(62))
const READER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(63))
const LEDGER = 7_000_000
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0)

/** Every secret value the tests set; none may appear in any output. */
const SECRETS = [
  SETTLER.secret(),
  OTHER.secret(),
  ACCEPTOR_SEED,
  'ef'.repeat(32),
  // Malformed values, also never echoed.
  `${SETTLER.secret().slice(0, -1)}A`,
  'not-a-hex-seed-0123456789',
]

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    NETWORK_PASSPHRASE: PASSPHRASE,
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    TAB_CONTRACT_ID: TAB,
    TOKEN_CONTRACT_ID: TOKEN,
    SETTLEMENT_ENABLED: 'true',
    TAB_ACCEPTOR_SECRET: ACCEPTOR_SEED,
    TAB_SETTLER_SECRET: SETTLER.secret(),
  })) {
    vi.stubEnv(k, v)
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type T = ReturnType<typeof convexTest>

async function seed(t: T) {
  return t.run(async (ctx) => {
    await ctx.db.insert('chainConfig', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      minTip: '100000',
      feeBps: 250,
      tabAcceptorKeys: [ACCEPTOR_PUBLIC],
      tabSettlers: [SETTLER.publicKey()],
      tabStateReadAt: T0,
      paused: { core: false, tab: false },
      refreshedAt: T0,
    })
    // A current price: money requests are priced in dollars.
    await ctx.db.insert('xlmPriceCache', {
      priceUsd: 0.12,
      source: 'test',
      fetchedAt: T0,
    })
    await ctx.db.insert('chainCursor', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      lastLedger: LEDGER,
      lastLedgerCloseTime: Math.floor(T0 / 1000),
      latestLedger: LEDGER,
      oldestLedger: LEDGER - 100_000,
      lagLedgers: 0,
      status: 'OK',
      updatedAt: T0,
    })
    const user = (name: string, address: string) =>
      ctx.db.insert('users', {
        username: name,
        email: `${name}@example.test`,
        stellarAddress: address,
        stellarAddressVerifiedAt: T0,
        stellarAddressVerifiedNetwork: PASSPHRASE,
        createdAt: T0,
        updatedAt: T0,
      })
    return {
      readerId: await user('reader', READER.publicKey()),
      opsId: await user('operator', OTHER.publicKey()),
    }
  })
}

const as = (t: T, userId: Id<'users'>) => testReader(t, userId)

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    const data = (error as { data?: unknown }).data
    const parsed = typeof data === 'string' ? JSON.parse(data) : data
    return (parsed as { code?: string })?.code ?? String(error)
  }
  return 'no error'
}

async function patchConfig(
  t: T,
  patch: Record<string, unknown> | null
): Promise<void> {
  await t.run(async (ctx) => {
    const row = (await ctx.db.query('chainConfig').first())!
    if (patch === null) await ctx.db.delete(row._id)
    else await ctx.db.patch(row._id, patch)
  })
}

/** Every read a reader, a watcher or an operator gets, as one string. */
async function everyOutput(t: T, opsId: Id<'users'>) {
  return JSON.stringify([
    await t.query(api.chain.config.getChainConfig, {}),
    await t.query(api.tabActivity.getTabSettlement, {}),
    await t.query(internal.chain.tabReadiness.read, {}),
    await as(t, opsId).query(api.chain.tabReadiness.getTabReadiness, {}),
  ])
}

function expectNoSecret(text: string) {
  for (const secret of SECRETS) expect(text).not.toContain(secret)
}

/** Each cause, set up alone on a ready deployment. */
const CASES: Array<{
  cause: TabReadinessCause
  setUp: (t: T) => Promise<void>
}> = [
  {
    cause: 'settlement_off',
    setUp: async () => void vi.stubEnv('SETTLEMENT_ENABLED', 'false'),
  },
  { cause: 'config_missing', setUp: (t) => patchConfig(t, null) },
  { cause: 'paused', setUp: (t) => patchConfig(t, { paused: { tab: true } }) },
  {
    cause: 'settler_unset',
    setUp: async () => void vi.stubEnv('TAB_SETTLER_SECRET', '  '),
  },
  {
    cause: 'settler_malformed',
    setUp: async () =>
      void vi.stubEnv(
        'TAB_SETTLER_SECRET',
        `${SETTLER.secret().slice(0, -1)}A`
      ),
  },
  {
    cause: 'settler_not_listed',
    setUp: async () => void vi.stubEnv('TAB_SETTLER_SECRET', OTHER.secret()),
  },
  {
    cause: 'acceptor_unset',
    setUp: async () => void vi.stubEnv('TAB_ACCEPTOR_SECRET', ''),
  },
  {
    cause: 'acceptor_malformed',
    setUp: async () =>
      void vi.stubEnv('TAB_ACCEPTOR_SECRET', 'not-a-hex-seed-0123456789'),
  },
  {
    cause: 'acceptor_not_listed',
    setUp: async () => void vi.stubEnv('TAB_ACCEPTOR_SECRET', 'ef'.repeat(32)),
  },
  {
    // The Tab's own config says it holds another token than the settings.
    cause: 'token_mismatch',
    setUp: (t) => patchConfig(t, { tabTokenContractId: CORE }),
  },
]

describe('tab tip readiness (#692)', () => {
  it('covers every cause once', () => {
    expect(CASES.map((c) => c.cause)).toEqual([...TAB_READINESS_CAUSES])
    expect(TAB_READINESS_CAUSES.map(readinessLogCode)).toContain(
      'TAB_NOT_READY_SETTLER_MALFORMED'
    )
  })

  it('is ready when every check passes; the public reads carry one boolean', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    vi.stubEnv('OPS_USER_IDS', String(s.opsId))
    expect(await t.query(internal.chain.tabReadiness.read, {})).toMatchObject({
      ready: true,
      causes: [],
      v2Enabled: true,
    })
    const config = await t.query(api.chain.config.getChainConfig, {})
    expect(config.tabReady).toBe(true)
    expect(await t.query(api.tabActivity.getTabSettlement, {})).toEqual({
      settlementEnabled: true,
      tabReady: true,
    })
    // Operators only see the causes.
    expect(await t.query(api.chain.tabReadiness.getTabReadiness, {})).toBeNull()
    expect(
      await as(t, s.readerId).query(api.chain.tabReadiness.getTabReadiness, {})
    ).toBeNull()
    expect(
      await as(t, s.opsId).query(api.chain.tabReadiness.getTabReadiness, {})
    ).toMatchObject({ ready: true, causes: [] })
    // Readiness does not include CHAIN_V2_ENABLED: it can be read before
    // the switch-on.
    vi.stubEnv('CHAIN_V2_ENABLED', 'false')
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
    expectNoSecret(await everyOutput(t, s.opsId))
  })

  for (const { cause, setUp } of CASES) {
    it(`${cause} alone: not ready, with its own code and no secret`, async () => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      vi.stubEnv('OPS_USER_IDS', String(s.opsId))
      await setUp(t)
      expect(await t.query(internal.chain.tabReadiness.read, {})).toMatchObject(
        { ready: false, causes: [cause] }
      )
      expect(
        (await t.query(api.chain.config.getChainConfig, {})).tabReady
      ).toBe(false)
      expect(
        (await t.query(api.tabActivity.getTabSettlement, {})).tabReady
      ).toBe(false)
      // The server refuses opening and top-ups with one code; the public
      // reads never say which check failed.
      expect(
        await errorCode(
          as(t, s.readerId).mutation(api.tabs.prepareOpen, {
            amount: '50000000',
            publicKey: 'ab'.repeat(32),
            validUntil: LEDGER + 1000,
            spendLimit: '50000000',
            extractable: false,
          })
        )
      ).toBe('TAB_NOT_READY')
      const text = await everyOutput(t, s.opsId)
      expectNoSecret(text)
      const publicText = JSON.stringify([
        await t.query(api.chain.config.getChainConfig, {}),
        await t.query(api.tabActivity.getTabSettlement, {}),
      ])
      expect(publicText).not.toContain('"causes"')
      // The pause state is public already (`getChainConfig.paused`).
      for (const c of TAB_READINESS_CAUSES.filter((c) => c !== 'paused')) {
        expect(publicText).not.toContain(`"${c}"`)
      }
      expect(
        Object.keys(await t.query(api.tabActivity.getTabSettlement, {}))
      ).toEqual(['settlementEnabled', 'tabReady'])
    })
  }

  it('other config gaps are config_missing: another Tab, another epoch, no role holders, no pause state', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const causes = async () =>
      (await t.query(internal.chain.tabReadiness.read, {})).causes
    for (const patch of [
      { tabContractId: TOKEN },
      { chainEpoch: 'testnet-other' },
      { tabSettlers: undefined },
      { tabAcceptorKeys: undefined },
      { paused: { core: false } },
    ]) {
      const before = await t.run(
        async (ctx) => (await ctx.db.query('chainConfig').first())!
      )
      await patchConfig(t, patch)
      expect(await causes(), JSON.stringify(patch)).toEqual(['config_missing'])
      await t.run(async (ctx) => {
        const { _id, _creationTime, ...fields } = before
        void _creationTime
        await ctx.db.replace(_id, fields)
      })
      expect(await causes()).toEqual([])
    }
  })

  it('a secret corrected in the environment counts at once, without a redeploy', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    vi.stubEnv('TAB_SETTLER_SECRET', `${SETTLER.secret().slice(0, -1)}A`)
    vi.stubEnv('TAB_ACCEPTOR_SECRET', 'not-a-hex-seed-0123456789')
    expect(
      (await t.query(internal.chain.tabReadiness.read, {})).causes
    ).toEqual(['settler_malformed', 'acceptor_malformed'])
    // Saved again in the dashboard: the next read sees it. No refresh and
    // no deploy in between.
    vi.stubEnv('TAB_SETTLER_SECRET', ` ${SETTLER.secret()} `)
    vi.stubEnv('TAB_ACCEPTOR_SECRET', ACCEPTOR_SEED)
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
    expect(
      await errorCode(
        as(t, s.readerId).mutation(api.tabs.prepareOpen, {
          amount: '50000000',
          publicKey: 'ab'.repeat(32),
          validUntil: LEDGER + 1000,
          spendLimit: '50000000',
          extractable: false,
        })
      )
    ).toBe('no error')
  })

  it('a top-up is refused while not ready and accepted once ready', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      await insertTabAccount(ctx, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        userId: s.readerId,
        readerAddress: READER.publicKey(),
        tabContractId: TAB,
        now: T0,
      })
    })
    const topUp = () =>
      errorCode(
        as(t, s.readerId).mutation(api.tabs.prepareDeposit, {
          amount: '10000000',
        })
      )
    vi.stubEnv('TAB_ACCEPTOR_SECRET', 'ef'.repeat(32))
    expect(await topUp()).toBe('TAB_NOT_READY')
    vi.stubEnv('TAB_ACCEPTOR_SECRET', ACCEPTOR_SEED)
    expect(await topUp()).toBe('no error')
  })

  it('leaving is never gated: a withdrawal start is not refused for readiness', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    vi.stubEnv('TAB_SETTLER_SECRET', '')
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    const code = await errorCode(
      as(t, s.readerId).mutation(api.tabs.prepareWithdrawStart, {})
    )
    expect(code).not.toBe('TAB_NOT_READY')
  })

  it('parses the settler secret as settlerKeypair does and the acceptor secret as acceptance does', () => {
    const seed = SETTLER.secret()
    const hostile = [
      seed,
      ` ${seed}\n`,
      `\t${seed}\r\n`,
      `\u00a0${seed}\ufeff`,
      `${seed}\u200b`,
      `"${seed}"`,
      `'${seed}'`,
      seed.toLowerCase(),
      `${seed.slice(0, -1)}${seed.endsWith('A') ? 'B' : 'A'}`,
      seed.slice(0, 55),
      `${seed}A`,
      SETTLER.publicKey(),
      Buffer.from(SETTLER.rawSecretKey()).toString('hex'),
      `0x${Buffer.from(SETTLER.rawSecretKey()).toString('hex')}`,
      'SABC',
      '   ',
      '',
      ACCEPTOR_SEED,
    ]
    for (const value of hostile) {
      let node: string | null
      try {
        node = settlerKeypair({ TAB_SETTLER_SECRET: value }).publicKey()
      } catch {
        node = null
      }
      const ours = settlerAddressOf(value)
      expect(ours.status === 'ok' ? ours.value : null, value).toBe(node)
    }
    // The acceptor: readiness and acceptance (`loadAcceptor`) agree on every
    // value, through the one derivation they share.
    // The vector's acceptor seed is 64 hex characters; also try its `S…` form.
    const acceptorHex = ACCEPTOR_SEED.toLowerCase()
    const acceptorS = StrKey.encodeEd25519SecretSeed(
      Buffer.from(acceptorHex, 'hex')
    )
    for (const value of [
      ...hostile,
      acceptorS,
      ` ${acceptorS}\n`,
      acceptorS.toLowerCase(),
      acceptorHex,
      acceptorHex.toUpperCase(),
      ` ${acceptorHex} `,
      `0x${acceptorHex}`,
      acceptorHex.slice(0, 63),
    ]) {
      let accepted: string | null
      try {
        accepted = loadAcceptor({
          ...process.env,
          SETTLEMENT_ENABLED: 'true',
          TAB_ACCEPTOR_SECRET: value,
        }).publicKey
      } catch {
        accepted = null
      }
      const ours = acceptorKeyOf(value)
      expect(ours.status === 'ok' ? ours.value : null, value).toBe(accepted)
    }
    expect(acceptorKeyOf(ACCEPTOR_SEED)).toEqual({
      status: 'ok',
      value: ACCEPTOR_PUBLIC,
    })
    expect(acceptorKeyOf(` ${ACCEPTOR_SEED} `).status).toBe('ok')
    expect(acceptorKeyOf('zz'.repeat(32)).status).toBe('malformed')
    expect(acceptorKeyOf(undefined).status).toBe('unset')
  })

  /** A refresh as the store sees it: `tab` false when a Tab read failed. */
  async function store(t: T, o: { tab: boolean; tabContractId?: string }) {
    await t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: o.tabContractId ?? TAB,
      tokenContractId: TOKEN,
      ...(o.tab
        ? {
            tabAcceptorKeys: [ACCEPTOR_PUBLIC],
            tabSettlers: [SETTLER.publicKey()],
            tabStateReadAt: Date.now(),
          }
        : { lastError: 'simulateTransaction failed' }),
      paused: o.tab ? { core: false, tab: false } : {},
    })
  }

  const isReady = async (t: T) =>
    (await t.query(api.chain.config.getChainConfig, {})).tabReady

  it('a failed Tab read keeps the last state for one hourly refresh; a second one in a row fails closed', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    expect(await isReady(t)).toBe(true)
    // One refresh whose Tab reads fail: the last state still counts.
    vi.setSystemTime(T0 + 60 * 60_000)
    await store(t, { tab: false })
    const row = await t.run(
      async (ctx) => (await ctx.db.query('chainConfig').first())!
    )
    expect(row.tabSettlers).toEqual([SETTLER.publicKey()])
    expect(await isReady(t)).toBe(true)
    // A second one: the state is older than TAB_STATE_MAX_AGE_MS.
    vi.setSystemTime(T0 + 120 * 60_000)
    await store(t, { tab: false })
    expect(await isReady(t)).toBe(false)
    expect(
      (await t.query(internal.chain.tabReadiness.read, {})).causes
    ).toEqual(['config_missing'])
    // The next refresh that reads it makes it ready again.
    vi.setSystemTime(T0 + 180 * 60_000)
    await store(t, { tab: true })
    expect(await isReady(t)).toBe(true)
    expect(TAB_STATE_MAX_AGE_MS).toBe(90 * 60_000)
  })

  it('a new Tab contract drops the previous Tab state even when its reads fail', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    // TOKEN stands in for the new Tab's contract address.
    vi.stubEnv('TAB_CONTRACT_ID', TOKEN)
    await store(t, { tab: false, tabContractId: TOKEN })
    const row = await t.run(
      async (ctx) => (await ctx.db.query('chainConfig').first())!
    )
    expect(row.tabContractId).toBe(TOKEN)
    expect(row.tabSettlers).toBeUndefined()
    expect(row.tabAcceptorKeys).toBeUndefined()
    expect(await isReady(t)).toBe(false)
    expect(
      (await t.query(internal.chain.tabReadiness.read, {})).causes
    ).toEqual(['config_missing'])
  })

  it('the hourly refresh stores the settler role holders and logs one code per cause, with no secret', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv('CORE_CONTRACT_ID', CORE)
    const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })
    const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
    let rolesDown = false
    /** The Tab's `config().token`: an address, or null for a malformed value. */
    let tabToken: string | null = TOKEN
    let configDown = false
    const fetch = fakeRpcFetch((method, params) => {
      if (method !== 'simulateTransaction') throw new Error(method)
      const bytes = Buffer.from(
        (params as { transaction: string }).transaction,
        'base64'
      )
      const fn = [
        'get_role_member_count',
        'get_role_member',
        'config',
        'paused',
        'fee_bps',
        'min_tip',
      ].find((name) => bytes.includes(Buffer.from(name)))
      if (rolesDown && fn === 'get_role_member_count') {
        throw new Error('role read failed')
      }
      if (configDown && fn === 'config') {
        throw new Error('config read failed')
      }
      const retval =
        fn === 'get_role_member_count'
          ? u32(1)
          : fn === 'get_role_member'
            ? new Address(SETTLER.publicKey()).toScVal()
            : fn === 'config'
              ? xdr.ScVal.scvMap([
                  new xdr.ScMapEntry({
                    key: xdr.ScVal.scvSymbol('acceptor_keys'),
                    val: xdr.ScVal.scvVec([
                      xdr.ScVal.scvBytes(Buffer.from(ACCEPTOR_PUBLIC, 'hex')),
                    ]),
                  }),
                  new xdr.ScMapEntry({
                    key: xdr.ScVal.scvSymbol('token'),
                    val:
                      tabToken === null
                        ? xdr.ScVal.scvSymbol('not_an_address')
                        : new Address(tabToken).toScVal(),
                  }),
                ])
              : fn === 'paused'
                ? xdr.ScVal.scvBool(false)
                : fn === 'fee_bps'
                  ? u32(250)
                  : i128(BigInt(1_000_000))
      return {
        latestLedger: LEDGER,
        results: [{ xdr: retval.toXdr('base64') }],
      }
    })
    vi.stubGlobal('fetch', fetch)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    const row = await t.run(
      async (ctx) => (await ctx.db.query('chainConfig').first())!
    )
    expect(row.tabSettlers).toEqual([SETTLER.publicKey()])
    // What the Tab itself holds, beside the settings' word.
    expect(row.tabTokenContractId).toBe(TOKEN)
    expect(row.tokenContractId).toBe(TOKEN)
    expect(row.tabStateReadAt).toBe(T0)
    expect(row.lastError ?? null).toBeNull()
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
    const codes = () =>
      errors.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.includes('TAB_NOT_READY_'))
    expect(codes()).toEqual([])

    // A refresh whose role read fails keeps the holders and the time of the
    // last full read; the next failed one makes the state too old.
    rolesDown = true
    vi.setSystemTime(T0 + 60 * 60_000)
    await t.action(internal.chain.config.refreshChainConfig, {})
    const kept = await t.run(
      async (ctx) => (await ctx.db.query('chainConfig').first())!
    )
    expect(kept.tabSettlers).toEqual([SETTLER.publicKey()])
    expect(kept.tabStateReadAt).toBe(T0)
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
    vi.setSystemTime(T0 + 120 * 60_000)
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      false
    )
    rolesDown = false
    vi.setSystemTime(T0 + 180 * 60_000)
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
    errors.mockClear()

    vi.stubEnv('TAB_SETTLER_SECRET', `${SETTLER.secret().slice(0, -1)}A`)
    vi.stubEnv('TAB_ACCEPTOR_SECRET', 'ef'.repeat(32))
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(codes().map((l) => JSON.parse(l).code)).toEqual([
      'TAB_NOT_READY_SETTLER_MALFORMED',
      'TAB_NOT_READY_ACCEPTOR_NOT_LISTED',
    ])
    expectNoSecret(errors.mock.calls.flat().map(String).join('\n'))

    // A Tab that holds another token than the settings name: not ready, and
    // the refresh logs the cause; the row keeps what the Tab holds.
    vi.stubEnv('TAB_SETTLER_SECRET', SETTLER.secret())
    vi.stubEnv('TAB_ACCEPTOR_SECRET', ACCEPTOR_SEED)
    tabToken = CORE
    errors.mockClear()
    await t.action(internal.chain.config.refreshChainConfig, {})
    const mismatch = () =>
      codes().filter((l) => l.includes('TAB_NOT_READY_TOKEN_MISMATCH'))
    expect(mismatch().map((l) => JSON.parse(l))).toEqual([
      { code: 'TAB_NOT_READY_TOKEN_MISMATCH', source: 'refresh' },
    ])
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      false
    )
    expect(
      (await t.query(internal.chain.tabReadiness.read, {})).causes
    ).toEqual(['token_mismatch'])
    const other = await t.run(
      async (ctx) => (await ctx.db.query('chainConfig').first())!
    )
    expect(other.tabTokenContractId).toBe(CORE)
    // A token that is not an address: the stored token stays and the Tab
    // does not count as read whole, so a kept mismatch keeps refusing (it
    // never turns back to ready on a bad read) and a kept good token ages
    // out with the rest of the Tab state. The refresh says why.
    const before = other.tabStateReadAt
    for (const bad of [null, SETTLER.publicKey()]) {
      // null: not an address at all; a G address: not a contract.
      tabToken = bad
      vi.advanceTimersByTime(60_000)
      errors.mockClear()
      await t.action(internal.chain.config.refreshChainConfig, {})
      const kept2 = await t.run(
        async (ctx) => (await ctx.db.query('chainConfig').first())!
      )
      expect(kept2.tabTokenContractId, String(bad)).toBe(CORE)
      expect(kept2.tabStateReadAt, String(bad)).toBe(before)
      expect(kept2.tabAcceptorKeys).toEqual([ACCEPTOR_PUBLIC])
      expect(kept2.lastError).toContain(
        'config: token is not a contract address'
      )
      expect(mismatch(), String(bad)).toHaveLength(1)
      expect(
        (await t.query(api.chain.config.getChainConfig, {})).tabReady
      ).toBe(false)
    }
    // A whole-view failure keeps the last token too.
    configDown = true
    await t.action(internal.chain.config.refreshChainConfig, {})
    const viewDown = await t.run(
      async (ctx) => (await ctx.db.query('chainConfig').first())!
    )
    expect(viewDown.tabTokenContractId).toBe(CORE)
    expect(viewDown.tabStateReadAt).toBe(before)
    configDown = false
    tabToken = TOKEN
    errors.mockClear()
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(mismatch()).toEqual([])
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
  })
})

describe('the token the Tab holds', () => {
  const store = (
    t: T,
    o: {
      tab: string
      token?: string
      startedAt: number
    }
  ) =>
    t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      coreContractId: CORE,
      tabContractId: o.tab,
      tokenContractId: TOKEN,
      tabAcceptorKeys: [ACCEPTOR_PUBLIC],
      tabSettlers: [SETTLER.publicKey()],
      ...(o.token === undefined ? {} : { tabTokenContractId: o.token }),
      tabStateReadAt: o.startedAt,
      paused: { core: false, tab: false },
      startedAt: o.startedAt,
    })
  const row = (t: T) =>
    t.run(async (ctx) => (await ctx.db.query('chainConfig').first())!)

  it('a new Tab whose token read failed has no token, never the previous Tab’s', async () => {
    const t = convexTest(schema, modules)
    await store(t, { tab: TAB, token: CORE, startedAt: T0 })
    expect((await row(t)).tabTokenContractId).toBe(CORE)
    vi.setSystemTime(T0 + 1_000)
    await store(t, { tab: TOKEN, startedAt: T0 + 1_000 })
    expect((await row(t)).tabContractId).toBe(TOKEN)
    expect((await row(t)).tabTokenContractId).toBeUndefined()
  })

  it('the same Tab keeps its token when no token was read', async () => {
    const t = convexTest(schema, modules)
    await store(t, { tab: TAB, token: CORE, startedAt: T0 })
    vi.setSystemTime(T0 + 1_000)
    await store(t, { tab: TAB, startedAt: T0 + 1_000 })
    expect((await row(t)).tabTokenContractId).toBe(CORE)
  })
})

describe('two refreshes that overlap', () => {
  const MIN = 60_000
  /**
   * A refresh as the store sees it, begun at `startedAt` and arriving a
   * second later, or now if the clock is already past that. Complete unless
   * `tab` is false: then its Tab reads failed.
   */
  const refresh = (
    t: T,
    startedAt: number,
    o: {
      paused?: boolean
      settler?: string
      settlers?: string[]
      keys?: string[]
      tab?: boolean
      core?: string
    } = {}
  ) => {
    if (Date.now() < startedAt + 1_000) vi.setSystemTime(startedAt + 1_000)
    return t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      ...(o.core ? { coreContractId: o.core } : {}),
      tabContractId: TAB,
      tokenContractId: TOKEN,
      ...(o.tab === false
        ? { lastError: 'simulateTransaction failed' }
        : {
            tabAcceptorKeys: o.keys ?? [ACCEPTOR_PUBLIC],
            tabSettlers: o.settlers ?? [o.settler ?? SETTLER.publicKey()],
            tabStateReadAt: startedAt,
          }),
      paused: o.tab === false ? {} : { core: false, tab: o.paused ?? false },
      startedAt,
    })
  }
  /** A stand-in network for the refresh: every read answers, and may take time. */
  const chainFetch = (o: { paused: () => boolean; onRead?: () => void }) => {
    const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })
    const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
    return fakeRpcFetch((method, params) => {
      if (method !== 'simulateTransaction') throw new Error(method)
      o.onRead?.()
      const bytes = Buffer.from(
        (params as { transaction: string }).transaction,
        'base64'
      )
      const fn = [
        'get_role_member_count',
        'get_role_member',
        'config',
        'paused',
        'fee_bps',
        'min_tip',
      ].find((name) => bytes.includes(Buffer.from(name)))
      const retval =
        fn === 'get_role_member_count'
          ? u32(1)
          : fn === 'get_role_member'
            ? new Address(SETTLER.publicKey()).toScVal()
            : fn === 'config'
              ? xdr.ScVal.scvMap([
                  new xdr.ScMapEntry({
                    key: xdr.ScVal.scvSymbol('acceptor_keys'),
                    val: xdr.ScVal.scvVec([
                      xdr.ScVal.scvBytes(Buffer.from(ACCEPTOR_PUBLIC, 'hex')),
                    ]),
                  }),
                  new xdr.ScMapEntry({
                    key: xdr.ScVal.scvSymbol('token'),
                    val: new Address(TOKEN).toScVal(),
                  }),
                ])
              : fn === 'paused'
                ? xdr.ScVal.scvBool(o.paused())
                : fn === 'fee_bps'
                  ? u32(250)
                  : i128(BigInt(1_000_000))
      return {
        latestLedger: LEDGER,
        results: [{ xdr: retval.toXdr('base64') }],
      }
    })
  }
  const row = (t: T) =>
    t.run(async (ctx) => (await ctx.db.query('chainConfig').first())!)
  const causes = async (t: T) =>
    (await t.query(internal.chain.tabReadiness.read, {})).causes

  it('an older refresh that arrives after a newer one does not replace it', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    // The newer refresh read the Tab after it was paused; it arrives first.
    await refresh(t, T0 + 10 * MIN, { paused: true })
    expect(await causes(t)).toEqual(['paused'])
    // The older one read it before the pause and arrives second.
    await refresh(t, T0 + 5 * MIN, { paused: false })
    const kept = await row(t)
    expect(kept.paused.tab).toBe(true)
    expect(kept.refreshedAt).toBe(T0 + 10 * MIN)
    expect(kept.tabStateReadAt).toBe(T0 + 10 * MIN)
    expect(await causes(t)).toEqual(['paused'])
  })

  it('an older refresh does not bring back a settler that was removed since', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await refresh(t, T0 + 10 * MIN, { settler: OTHER.publicKey() })
    expect(await causes(t)).toEqual(['settler_not_listed'])
    await refresh(t, T0 + 5 * MIN)
    expect((await row(t)).tabSettlers).toEqual([OTHER.publicKey()])
    expect(await causes(t)).toEqual(['settler_not_listed'])
  })

  it('an older refresh whose reads failed does not move the refresh time back or leave its error', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await refresh(t, T0 + 10 * MIN)
    await refresh(t, T0 + 5 * MIN, { tab: false })
    const kept = await row(t)
    expect(kept.refreshedAt).toBe(T0 + 10 * MIN)
    expect(kept.lastError ?? null).toBeNull()
  })

  it('a refresh that began at the same moment or later is stored', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await refresh(t, T0 + 10 * MIN)
    for (const later of [T0 + 10 * MIN, T0 + 10 * MIN + 1, T0 + 70 * MIN]) {
      await refresh(t, later, { paused: true })
      expect((await row(t)).refreshedAt).toBe(later)
      expect((await row(t)).paused.tab).toBe(true)
      await refresh(t, later, { paused: false })
      expect((await row(t)).paused.tab).toBe(false)
    }
  })

  it('an older refresh of an earlier contract set does not replace the present one', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    // TOKEN stands in for a new Tab's contract address.
    vi.setSystemTime(T0 + 10 * MIN + 1_000)
    await t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TOKEN,
      tokenContractId: TOKEN,
      tabAcceptorKeys: [ACCEPTOR_PUBLIC],
      tabSettlers: [SETTLER.publicKey()],
      tabStateReadAt: T0 + 10 * MIN,
      paused: { core: false, tab: false },
      startedAt: T0 + 10 * MIN,
    })
    await refresh(t, T0 + 5 * MIN)
    expect((await row(t)).tabContractId).toBe(TOKEN)
  })

  it('the refresh itself stores the time it began, however long its reads take', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv('CORE_CONTRACT_ID', CORE)
    let calls = 0
    let paused = false
    const fetch = chainFetch({
      paused: () => paused,
      // Each read takes a second of the clock.
      onRead: () => {
        calls++
        vi.setSystemTime(Date.now() + 1_000)
      },
    })
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const began = T0 + 30 * MIN
    vi.setSystemTime(began)
    expect(
      await t.action(internal.chain.config.refreshChainConfig, {})
    ).toEqual({
      refreshed: true,
      stored: true,
      tabStateMerged: false,
      errors: [],
    })
    expect(calls).toBeGreaterThan(3)
    expect(Date.now()).toBeGreaterThan(began + 3_000)
    const stored = await row(t)
    expect(stored.refreshedAt).toBe(began)
    expect(stored.tabStateReadAt).toBe(began)
    // A refresh begun by hand a little later saw the pause. It is stored
    // before a slower hourly one that began earlier and saw no pause.
    paused = true
    const second = began + 60 * MIN
    vi.setSystemTime(second)
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect((await row(t)).paused.tab).toBe(true)
    expect(
      await refresh(t, second - 30_000, { paused: false, core: CORE })
    ).toEqual({ stored: false, tabStateMerged: false })
    expect((await row(t)).paused.tab).toBe(true)
    expect((await row(t)).refreshedAt).toBe(second)
  })

  it('keeps a whole Tab read that began earlier when a later refresh was stored first without the Tab state', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    // The later refresh fails its Tab reads quickly and is stored first: the
    // row keeps the Tab state of the last whole read, at T0, not paused.
    expect(await refresh(t, T0 + 61 * MIN, { tab: false })).toEqual({
      stored: true,
      tabStateMerged: false,
    })
    expect(await causes(t)).toEqual([])
    // The earlier one read the Tab whole and saw it paused; it arrives second.
    expect(await refresh(t, T0 + 60 * MIN, { paused: true })).toEqual({
      stored: false,
      tabStateMerged: true,
    })
    const kept = await row(t)
    expect(kept.paused.tab).toBe(true)
    expect(kept.tabStateReadAt).toBe(T0 + 60 * MIN)
    // The row is still the later refresh's: its time and its error stand.
    expect(kept.refreshedAt).toBe(T0 + 61 * MIN)
    expect(kept.lastError).toBe('simulateTransaction failed')
    expect(await causes(t)).toEqual(['paused'])
  })

  it('the same through the refresh itself, which says its result was not stored', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // Both refreshes read the same contract set, Core included.
    await t.run(async (ctx) => {
      const r = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(r._id, { coreContractId: CORE })
    })
    vi.stubEnv('CORE_CONTRACT_ID', CORE)
    // The refresh begun at T0 + 61 min failed its Tab reads fast and is
    // stored first.
    await refresh(t, T0 + 61 * MIN, { tab: false, core: CORE })
    // The slower one began a minute earlier and read the Tab as paused.
    vi.stubGlobal('fetch', chainFetch({ paused: () => true }))
    vi.setSystemTime(T0 + 60 * MIN)
    expect(
      await t.action(internal.chain.config.refreshChainConfig, {})
    ).toEqual({
      refreshed: true,
      stored: false,
      tabStateMerged: true,
      errors: [],
    })
    expect((await row(t)).refreshedAt).toBe(T0 + 61 * MIN)
    expect(await causes(t)).toEqual(['paused'])
  })

  it('combines such a read toward not ready, never toward ready', async () => {
    const t = convexTest(schema, modules)
    // The last whole read, at T0, saw the Tab paused.
    await seed(t)
    await t.run(async (ctx) => {
      const r = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(r._id, { paused: { core: false, tab: true } })
    })
    await refresh(t, T0 + 61 * MIN, { tab: false })
    // An earlier-started whole read says not paused. A part of the stored
    // state may be newer than it, so the pause stands until a later refresh.
    expect(await refresh(t, T0 + 60 * MIN, { paused: false })).toEqual({
      stored: false,
      tabStateMerged: true,
    })
    expect((await row(t)).paused.tab).toBe(true)
    expect(await causes(t)).toEqual(['paused'])
    // The next refresh that reads the Tab whole decides.
    await refresh(t, T0 + 120 * MIN, { paused: false })
    expect(await causes(t)).toEqual([])
  })

  it('keeps only the keys and role holders that both list', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await refresh(t, T0 + 61 * MIN, { tab: false })
    // The earlier whole read lists another settler beside ours, and another
    // acceptor key only.
    await refresh(t, T0 + 60 * MIN, {
      settlers: [OTHER.publicKey(), SETTLER.publicKey()],
      keys: ['ef'.repeat(32)],
    })
    const kept = await row(t)
    expect(kept.tabSettlers).toEqual([SETTLER.publicKey()])
    expect(kept.tabAcceptorKeys).toEqual([])
    expect(await causes(t)).toEqual(['acceptor_not_listed'])
  })

  it('does not combine a read that is not newer than the stored Tab state, is not whole, or is of another contract set', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    // The stored Tab state was read whole at T0 + 60 min.
    await refresh(t, T0 + 60 * MIN)
    await refresh(t, T0 + 90 * MIN, { tab: false })
    const before = await row(t)
    const dropped = { stored: false, tabStateMerged: false }
    // Whole, and older than the stored Tab state.
    expect(await refresh(t, T0 + 30 * MIN, { paused: true })).toEqual(dropped)
    // Read at the same moment as the stored Tab state.
    expect(await refresh(t, T0 + 60 * MIN, { paused: true })).toEqual(dropped)
    // Newer than it, and not whole.
    expect(await refresh(t, T0 + 75 * MIN, { tab: false })).toEqual(dropped)
    // Newer, with a read time, and missing one part: not a whole read.
    for (const missing of ['tabAcceptorKeys', 'tabSettlers', 'paused']) {
      expect(
        await t.mutation(internal.chain.config.storeChainConfig, {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tabContractId: TAB,
          tokenContractId: TOKEN,
          ...(missing === 'tabAcceptorKeys'
            ? {}
            : { tabAcceptorKeys: [ACCEPTOR_PUBLIC] }),
          ...(missing === 'tabSettlers'
            ? {}
            : { tabSettlers: [SETTLER.publicKey()] }),
          tabStateReadAt: T0 + 75 * MIN,
          paused: missing === 'paused' ? {} : { core: false, tab: true },
          startedAt: T0 + 75 * MIN,
        }),
        missing
      ).toEqual(dropped)
    }
    // Newer and whole, of another Core contract.
    expect(
      await refresh(t, T0 + 75 * MIN, { paused: true, core: CORE })
    ).toEqual(dropped)
    expect(await row(t)).toEqual(before)
    expect(await causes(t)).toEqual([])
  })

  it('a combined read counts by the clock from when it began', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await refresh(t, T0 + 61 * MIN, { tab: false })
    await refresh(t, T0 + 60 * MIN)
    const kept = await row(t)
    const at = (minutes: number) =>
      evaluateTabReadiness(process.env, kept, T0 + minutes * MIN).ready
    // 135 minutes from T0 + 60 min, not from T0.
    expect([at(136), at(195), at(196)]).toEqual([true, true, false])
  })

  // One test per value, not one loop. In a loop, each pass needs a fresh
  // test database with the clock set back, and the test library then gives
  // the next mutation the later time it saw before, so the stored time is
  // not the one this test sets.
  it.each([
    ['a day in the future', T0 + 24 * 60 * 60_000],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['not a number', Number.NaN],
  ])(
    'a start time of %s counts as now, so it never holds off later refreshes',
    async (_, bad) => {
      const t = convexTest(schema, modules)
      await seed(t)
      vi.setSystemTime(T0 + 30 * MIN)
      await t.mutation(internal.chain.config.storeChainConfig, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
        tokenContractId: TOKEN,
        tabAcceptorKeys: [ACCEPTOR_PUBLIC],
        tabSettlers: [SETTLER.publicKey()],
        tabStateReadAt: bad,
        paused: { core: false, tab: false },
        startedAt: bad,
      })
      const stored = await row(t)
      expect(stored.refreshedAt).toBe(T0 + 30 * MIN)
      // A read time in the future is cut to now; one that is not a number
      // is not a read time, and the earlier one stands.
      expect(stored.tabStateReadAt).toBe(
        Number.isFinite(bad) ? T0 + 30 * MIN : T0
      )
      // A refresh an hour later that saw the pause is stored.
      expect(await refresh(t, T0 + 90 * MIN, { paused: true })).toEqual({
        stored: true,
        tabStateMerged: false,
      })
      expect(await causes(t)).toEqual(['paused'])
    }
  )
})

describe('a Tab state that is no longer refreshed', () => {
  const MIN = 60_000
  const config = (over: Record<string, unknown> = {}) =>
    ({
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      tabAcceptorKeys: [ACCEPTOR_PUBLIC],
      tabSettlers: [SETTLER.publicKey()],
      tabStateReadAt: T0,
      paused: { core: false, tab: false },
      refreshedAt: T0,
      ...over,
    }) as never

  it('counts for two refreshes and a quarter of an hour by the clock, for an operation that gives the time', () => {
    expect(TAB_STATE_MAX_SILENCE_MS).toBe(135 * MIN)
    const at = (minutes: number) =>
      evaluateTabReadiness(process.env, config(), T0 + minutes * MIN)
    expect(at(0)).toEqual({ ready: true, causes: [] })
    expect(at(60).ready).toBe(true)
    expect(at(120).ready).toBe(true)
    expect(at(135).ready).toBe(true)
    // The boundary: 1 ms inside the limit, at it, and 1 ms past it.
    const edge = (ms: number) =>
      evaluateTabReadiness(
        process.env,
        config(),
        T0 + TAB_STATE_MAX_SILENCE_MS + ms
      ).ready
    expect([edge(-1), edge(0), edge(1)]).toEqual([true, true, false])
    expect(
      evaluateTabReadiness(process.env, config(), T0 + 135 * MIN + 1)
    ).toEqual({ ready: false, causes: ['config_missing'] })
    expect(at(7 * 24 * 60)).toEqual({
      ready: false,
      causes: ['config_missing'],
    })
  })

  it('with the time given, a read time that is not a number or is later than now never counts', () => {
    for (const readAt of [Infinity, NaN, T0 + 1]) {
      expect(
        evaluateTabReadiness(
          process.env,
          config({ tabStateReadAt: readAt, refreshedAt: T0 + 1 }),
          T0
        ),
        String(readAt)
      ).toEqual({ ready: false, causes: ['config_missing'] })
    }
    expect(
      evaluateTabReadiness(process.env, config({ tabStateReadAt: T0 }), T0)
        .ready
    ).toBe(true)
  })

  it('a read gives no time, and its answer does not move with the clock', () => {
    for (const minutes of [0, 136, 7 * 24 * 60]) {
      vi.setSystemTime(T0 + minutes * MIN)
      expect(evaluateTabReadiness(process.env, config())).toEqual({
        ready: true,
        causes: [],
      })
    }
  })

  it('the clock limit adds to the stored-time limit, and never replaces it', () => {
    // Read too long before the last refresh: missing, whatever the clock.
    const stale = config({
      tabStateReadAt: T0 - TAB_STATE_MAX_AGE_MS - 1,
      refreshedAt: T0,
    })
    expect(evaluateTabReadiness(process.env, stale, T0).ready).toBe(false)
    expect(evaluateTabReadiness(process.env, stale).ready).toBe(false)
    // One failed hourly refresh is still tolerated by both limits.
    const oneFailed = config({ tabStateReadAt: T0, refreshedAt: T0 + 60 * MIN })
    expect(
      evaluateTabReadiness(process.env, oneFailed, T0 + 119 * MIN).ready
    ).toBe(true)
    // The clock runs from the last whole read, not from the last refresh:
    // a failed refresh an hour later does not buy the state another hour.
    expect(
      evaluateTabReadiness(process.env, oneFailed, T0 + 135 * MIN).ready
    ).toBe(true)
    expect(
      evaluateTabReadiness(process.env, oneFailed, T0 + 136 * MIN)
    ).toEqual({ ready: false, causes: ['config_missing'] })
    // Never read whole: missing with or without the clock.
    const never = config({ tabStateReadAt: undefined })
    expect(evaluateTabReadiness(process.env, never, T0).ready).toBe(false)
  })

  async function topUpWithFreshPrice(t: T, readerId: Id<'users'>) {
    // Only the Tab refresh is delayed in these tests. The price feed is healthy.
    await t.mutation(internal.xlmPrice.upsertXlmPriceCache, {
      priceUsd: 1,
      source: 'test',
    })
    return errorCode(
      as(t, readerId).mutation(api.tabs.prepareDeposit, { amount: '10000000' })
    )
  }

  it('a top-up is refused once refreshes have stopped, while the reads still say ready; a refresh brings it back', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      await insertTabAccount(ctx, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        userId: s.readerId,
        readerAddress: READER.publicKey(),
        tabContractId: TAB,
        now: T0,
      })
    })
    const reads = async () =>
      (await t.query(api.chain.config.getChainConfig, {})).tabReady
    await signedInFixture(t, s.readerId)
    // The state was read at T0 and no refresh has been stored since.
    vi.setSystemTime(T0 + 135 * MIN)
    expect(await topUpWithFreshPrice(t, s.readerId)).toBe('no error')
    vi.setSystemTime(T0 + 135 * MIN + 1)
    expect(await topUpWithFreshPrice(t, s.readerId)).toBe('TAB_NOT_READY')
    expect(await reads()).toBe(true)
    vi.setSystemTime(T0 + 7 * 24 * 60 * MIN)
    expect(await topUpWithFreshPrice(t, s.readerId)).toBe('TAB_NOT_READY')
    // A refresh that reads the Tab whole makes it ready again.
    await t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      tabAcceptorKeys: [ACCEPTOR_PUBLIC],
      tabSettlers: [SETTLER.publicKey()],
      tabStateReadAt: Date.now(),
      paused: { core: false, tab: false },
      startedAt: Date.now(),
    })
    expect(await topUpWithFreshPrice(t, s.readerId)).toBe('no error')
  })

  it('one missed hourly refresh still reads ready, for reads and for a top-up', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      await insertTabAccount(ctx, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        userId: s.readerId,
        readerAddress: READER.publicKey(),
        tabContractId: TAB,
        now: T0,
      })
    })
    const reads = async () =>
      (await t.query(api.chain.config.getChainConfig, {})).tabReady
    // The refresh an hour after the last whole read fails on the Tab.
    vi.setSystemTime(T0 + 60 * MIN + 1_000)
    await t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      lastError: 'simulateTransaction failed',
      paused: {},
      startedAt: T0 + 60 * MIN,
    })
    // Up to the next hourly refresh, and a little past it, all is ready.
    for (const minutes of [61, 119, 120, 134]) {
      vi.setSystemTime(T0 + minutes * MIN)
      expect(await reads(), `${minutes} min`).toBe(true)
      expect(await topUpWithFreshPrice(t, s.readerId), `${minutes} min`).toBe(
        'no error'
      )
    }
  })

  it('logs one line with a fixed code when the clock limit alone refuses, and none otherwise', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      await insertTabAccount(ctx, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        userId: s.readerId,
        readerAddress: READER.publicKey(),
        tabContractId: TAB,
        now: T0,
      })
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stale = () =>
      errors.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.includes(TAB_STATE_STALE_LOG_CODE))
    const topUp = () =>
      errorCode(
        as(t, s.readerId).mutation(api.tabs.prepareDeposit, {
          amount: '10000000',
        })
      )
    // Ready: nothing logged.
    expect(await topUp()).toBe('no error')
    expect(stale()).toEqual([])
    // Refused for another cause, with a recent state: nothing logged.
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await topUp()).toBe('TAB_NOT_READY')
    expect(stale()).toEqual([])
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    // Refused by the clock alone: one line, with the times and no secret.
    vi.setSystemTime(T0 + 136 * MIN)
    expect(await topUp()).toBe('TAB_NOT_READY')
    expect(stale()).toHaveLength(1)
    expect(JSON.parse(stale()[0]!)).toEqual({
      code: 'TAB_NOT_READY_STATE_STALE',
      tabStateReadAt: T0,
      refreshedAt: T0,
      ageMs: 136 * MIN,
      limitMs: 135 * MIN,
    })
    // With a failed refresh an hour after the last whole read, the two
    // times differ: the line names each, and the age runs from the read.
    await t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      lastError: 'simulateTransaction failed',
      paused: {},
      startedAt: T0 + 60 * MIN,
    })
    errors.mockClear()
    vi.setSystemTime(T0 + 140 * MIN)
    expect(await topUp()).toBe('TAB_NOT_READY')
    expect(stale()).toEqual([
      `{"code":"TAB_NOT_READY_STATE_STALE","tabStateReadAt":${T0},"refreshedAt":${
        T0 + 60 * MIN
      },"ageMs":${140 * MIN},"limitMs":${135 * MIN}}`,
    ])
    vi.setSystemTime(T0 + 136 * MIN)
    expectNoSecret(errors.mock.calls.flat().map(String).join('\n'))
    // Stale and refused for another cause too: the other cause is the
    // reason, and the reads already show it.
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await topUp()).toBe('TAB_NOT_READY')
    expect(stale()).toHaveLength(1)
  })

  it('never refuses what a reader needs to leave: starting a withdrawal, withdrawing, turning off a key', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      await insertTabAccount(ctx, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        userId: s.readerId,
        readerAddress: READER.publicKey(),
        tabContractId: TAB,
        now: T0,
      })
      const account = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.insert('tabSessionKeys', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabAccountId: account._id,
        keyId: 7,
        publicKey: 'ab'.repeat(32),
        validUntilLedger: LEDGER + 1000,
        spendLimit: '10000000',
        spentOnChain: '0',
        acceptedTotal: '0',
        revoked: false,
        extractable: false,
        createdAt: T0,
        updatedAt: T0,
      })
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reader = as(t, s.readerId)
    // Refreshes stopped a week ago.
    vi.setSystemTime(T0 + 7 * 24 * 60 * MIN)
    expect(
      await errorCode(
        reader.mutation(api.tabs.prepareDeposit, { amount: '10000000' })
      )
    ).toBe('TAB_NOT_READY')
    errors.mockClear()
    expect(
      await errorCode(reader.mutation(api.tabs.prepareWithdrawStart, {}))
    ).toBe('no error')
    expect(
      await errorCode(reader.mutation(api.tabs.prepareRevokeKey, { keyId: 7 }))
    ).toBe('no error')
    // No withdrawal is pending yet, so this one answers that, not readiness.
    expect(await errorCode(reader.mutation(api.tabs.prepareWithdraw, {}))).toBe(
      'TAB_NO_WITHDRAWAL'
    )
    await t.run(async (ctx) => {
      const account = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(account._id, {
        status: 'CLOSING',
        withdrawUnlockLedger: LEDGER + 10,
      })
    })
    expect(await errorCode(reader.mutation(api.tabs.prepareWithdraw, {}))).toBe(
      'no error'
    )
    // None of them reads the clock limit, so none logs its line.
    expect(
      errors.mock.calls.filter((c) =>
        String(c[0]).includes(TAB_STATE_STALE_LOG_CODE)
      )
    ).toEqual([])
  })

  it('with a Tab that holds another token, refuses a top-up and never what a reader needs to leave', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      await insertTabAccount(ctx, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        userId: s.readerId,
        readerAddress: READER.publicKey(),
        tabContractId: TAB,
        now: T0,
      })
      const account = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.insert('tabSessionKeys', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabAccountId: account._id,
        keyId: 7,
        publicKey: 'ab'.repeat(32),
        validUntilLedger: LEDGER + 1000,
        spendLimit: '10000000',
        spentOnChain: '0',
        acceptedTotal: '0',
        revoked: false,
        extractable: false,
        createdAt: T0,
        updatedAt: T0,
      })
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reader = as(t, s.readerId)
    // The Tab's own config says it holds another token than the settings.
    await patchConfig(t, { tabTokenContractId: CORE })
    expect(
      await errorCode(
        reader.mutation(api.tabs.prepareDeposit, { amount: '10000000' })
      )
    ).toBe('TAB_NOT_READY')
    errors.mockClear()
    expect(
      await errorCode(reader.mutation(api.tabs.prepareWithdrawStart, {}))
    ).toBe('no error')
    expect(
      await errorCode(reader.mutation(api.tabs.prepareRevokeKey, { keyId: 7 }))
    ).toBe('no error')
    // No withdrawal is pending yet, so this one answers that, not readiness.
    expect(await errorCode(reader.mutation(api.tabs.prepareWithdraw, {}))).toBe(
      'TAB_NO_WITHDRAWAL'
    )
    await t.run(async (ctx) => {
      const account = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(account._id, {
        status: 'CLOSING',
        withdrawUnlockLedger: LEDGER + 10,
      })
    })
    expect(await errorCode(reader.mutation(api.tabs.prepareWithdraw, {}))).toBe(
      'no error'
    )
  })

  it('no read moves with the clock: the public ones, the operator one and the command line one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    vi.stubEnv('OPS_USER_IDS', String(s.opsId))
    const reads = async () => ({
      config: (await t.query(api.chain.config.getChainConfig, {})).tabReady,
      settlement: await t.query(api.tabActivity.getTabSettlement, {}),
      internal: await t.query(internal.chain.tabReadiness.read, {}),
      operator: await as(t, s.opsId).query(
        api.chain.tabReadiness.getTabReadiness,
        {}
      ),
    })
    const atStart = await reads()
    expect(atStart.config).toBe(true)
    expect(atStart.settlement.tabReady).toBe(true)
    expect(atStart.internal.ready).toBe(true)
    expect(atStart.operator?.ready).toBe(true)
    for (const minutes of [135, 136, 7 * 24 * 60]) {
      vi.setSystemTime(T0 + minutes * MIN)
      expect(await reads(), `${minutes} min`).toEqual(atStart)
    }
  })

  it('the operator read shows when the Tab state was last read whole, beside the last refresh', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    vi.stubEnv('OPS_USER_IDS', String(s.opsId))
    vi.setSystemTime(T0 + 60 * MIN + 1_000)
    await t.mutation(internal.chain.config.storeChainConfig, {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      lastError: 'simulateTransaction failed',
      paused: {},
      startedAt: T0 + 60 * MIN,
    })
    const expected = { tabStateReadAt: T0, refreshedAt: T0 + 60 * MIN }
    expect(await t.query(internal.chain.tabReadiness.read, {})).toMatchObject(
      expected
    )
    expect(
      await as(t, s.opsId).query(api.chain.tabReadiness.getTabReadiness, {})
    ).toMatchObject(expected)
    // With no row there is no time to show.
    await patchConfig(t, null)
    expect(await t.query(internal.chain.tabReadiness.read, {})).toMatchObject({
      tabStateReadAt: null,
      refreshedAt: null,
    })
  })

  it('the operator read says when tab tips stop by the clock, with no clock of its own', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    vi.stubEnv('OPS_USER_IDS', String(s.opsId))
    const expected = {
      tabStateReadAt: T0,
      tabStateMaxSilenceMs: 135 * MIN,
      tabStateStopsAt: T0 + 135 * MIN,
    }
    for (const minutes of [0, 136]) {
      vi.setSystemTime(T0 + minutes * MIN)
      expect(await t.query(internal.chain.tabReadiness.read, {})).toMatchObject(
        expected
      )
      expect(
        await as(t, s.opsId).query(api.chain.tabReadiness.getTabReadiness, {})
      ).toMatchObject(expected)
    }
    await patchConfig(t, null)
    expect(await t.query(internal.chain.tabReadiness.read, {})).toMatchObject({
      tabStateReadAt: null,
      tabStateStopsAt: null,
    })
  })

  it('the balance read gives the screens the read time and the limit, and does not move with the clock', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const settlement = async () =>
      (await as(t, s.readerId).query(api.balance.session, {}))?.settlement
    const atStart = await settlement()
    expect(atStart).toMatchObject({
      enabled: true,
      tabReady: true,
      tabStateReadAt: T0,
      tabStateMaxSilenceMs: TAB_STATE_MAX_SILENCE_MS,
    })
    for (const minutes of [135, 136, 7 * 24 * 60]) {
      vi.setSystemTime(T0 + minutes * MIN)
      expect(await settlement(), `${minutes} min`).toEqual(atStart)
    }
    // Not ready by a stored value: the read says so without the clock.
    await patchConfig(t, { paused: { core: false, tab: true } })
    expect(await settlement()).toMatchObject({ tabReady: false })
  })

  it('the scheduled check alerts when refreshes run but their Tab reads fail, before the clock limit', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const codes = () =>
      errors.mock.calls.map((c) => JSON.parse(String(c[0])).code as string)
    // The hourly refreshes keep being stored, each failing its Tab reads.
    const failedRefresh = (minutes: number) => {
      vi.setSystemTime(T0 + minutes * MIN)
      return t.mutation(internal.chain.config.storeChainConfig, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
        tokenContractId: TOKEN,
        lastError: 'simulateTransaction failed',
        paused: {},
        startedAt: T0 + minutes * MIN,
      })
    }
    const check = async (minutes: number) => {
      errors.mockClear()
      vi.setSystemTime(T0 + minutes * MIN)
      return t.mutation(internal.chain.tabStateWatch.check, {})
    }
    await failedRefresh(60)
    expect(await check(75)).toBe('ok')
    expect(await check(105)).toBe('late')
    expect(codes()).toEqual([TAB_STATE_LATE_LOG_CODE])
    // The second failed refresh: tips stop by the stored-time rule, well
    // before the clock limit, and the watch says so with the shared prefix.
    await failedRefresh(120)
    expect(await check(120)).toBe('not_ready')
    expect(codes()).toEqual(['TAB_NOT_READY_CONFIG_MISSING'])
    expect(codes().every((c) => c.startsWith('TAB_NOT_READY_'))).toBe(true)
    expect(120 * MIN).toBeLessThan(TAB_STATE_MAX_SILENCE_MS)
  })

  it('the scheduled check warns while refreshes fail, alerts once tab tips stop, and writes nothing', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lines = () => errors.mock.calls.map((c) => String(c[0]))
    const check = async (minutes: number, ms = 0) => {
      errors.mockClear()
      vi.setSystemTime(T0 + minutes * MIN + ms)
      return t.mutation(internal.chain.tabStateWatch.check, {})
    }
    const before = await t.run(async (ctx) =>
      ctx.db.query('chainConfig').collect()
    )
    // Within the stored-time limit: nothing to say.
    expect(await check(90)).toBe('ok')
    expect(lines()).toEqual([])
    // Past it, tips still go through, and the operator hears it now.
    expect(await check(90, 1)).toBe('late')
    expect(lines().map((l) => JSON.parse(l))).toEqual([
      {
        code: TAB_STATE_LATE_LOG_CODE,
        tabStateReadAt: T0,
        refreshedAt: T0,
        ageMs: 90 * MIN + 1,
        stopsAt: T0 + 135 * MIN,
      },
    ])
    expect(await check(135)).toBe('late')
    // 1 ms past the limit: the alert, with the refusal's code.
    expect(await check(135, 1)).toBe('stale')
    expect(lines().map((l) => JSON.parse(l))).toEqual([
      {
        code: TAB_STATE_STALE_LOG_CODE,
        source: 'watch',
        tabStateReadAt: T0,
        refreshedAt: T0,
        ageMs: 135 * MIN + 1,
        limitMs: 135 * MIN,
      },
    ])
    expect(await check(7 * 24 * 60)).toBe('stale')
    expect(lines()).toHaveLength(1)
    // Not ready for another cause: one line per cause, with the prefix
    // every stop shares.
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await check(7 * 24 * 60)).toBe('not_ready')
    expect(lines().map((l) => JSON.parse(l))).toEqual([
      { code: 'TAB_NOT_READY_SETTLEMENT_OFF', source: 'watch' },
    ])
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    // With v2 off nothing is offered and nothing is logged.
    vi.stubEnv('CHAIN_V2_ENABLED', 'false')
    expect(await check(7 * 24 * 60)).toBe('off')
    expect(lines()).toEqual([])
    vi.stubEnv('CHAIN_V2_ENABLED', 'true')
    expectNoSecret(errors.mock.calls.flat().map(String).join('\n'))
    // It wrote nothing.
    expect(
      await t.run(async (ctx) => ctx.db.query('chainConfig').collect())
    ).toEqual(before)
    // A refresh that reads the Tab whole quiets it.
    await patchConfig(t, {
      tabStateReadAt: Date.now(),
      refreshedAt: Date.now(),
    })
    expect(await check(7 * 24 * 60)).toBe('ok')
    expect(lines()).toEqual([])
  })

  it('opening a tab is refused the same way', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const open = () =>
      errorCode(
        as(t, s.readerId).mutation(api.tabs.prepareOpen, {
          amount: '10000000',
          publicKey: 'ab'.repeat(32),
          validUntil: LEDGER + 1000,
          spendLimit: '10000000',
          extractable: false,
        })
      )
    // While the state is recent, readiness does not refuse it.
    vi.setSystemTime(T0 + 135 * MIN)
    expect(await open()).not.toBe('TAB_NOT_READY')
    vi.setSystemTime(T0 + 136 * MIN)
    expect(await open()).toBe('TAB_NOT_READY')
  })
})
