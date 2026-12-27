/// <reference types="vite/client" />
/**
 * The config refresh follows every balance contract (`refreshTokenContracts`
 * in convex/chain/config.ts): one `tabContractStates` row per contract,
 * readiness per token (`chain/tokenReadiness`), and with one contract
 * nothing read twice and today's readiness unchanged.
 */
import { testReader } from './fixtures/liveCaller'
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
import { TAB_STATE_MAX_SILENCE_MS } from '../../convex/lib/chain/tabReadiness'
import { readinessByToken } from '../../convex/lib/chain/tokenTabState'
import shared from '../../contracts/shared/test-vectors.json'
import { fakeRpcFetch } from './fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')

const PASSPHRASE = shared.network.passphrase
const EPOCH = 'testnet-token-refresh'
const CORE = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOLZM'
const TAB_XLM = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const TAB_USDC = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
/** The registry's testnet token contracts. */
const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const ACCEPTOR_SEED = shared.keys.acceptor.seed
const ACCEPTOR_PUBLIC = shared.keys.acceptor.public_key
const SETTLER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(81))
const T0 = Date.UTC(2026, 11, 3, 12)

type ContractView = {
  token: string
  paused: boolean
  failPaused?: boolean
}

/** A network where each balance contract answers its own views. */
function chainFetch(
  views: Record<string, ContractView>,
  opts: {
    failMinTip?: boolean
    failConfigOf?: string
    badTokenOf?: string
  } = {}
) {
  const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })
  const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
  const calls: Array<{ contract: string | null; fn: string | undefined }> = []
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
    const contract =
      [CORE, ...Object.keys(views)].find((id) =>
        bytes.includes(Buffer.from(StrKey.decodeContract(id)))
      ) ?? null
    calls.push({ contract, fn })
    const view = contract ? views[contract] : undefined
    if (fn === 'paused' && view?.failPaused) throw new Error('paused failed')
    if (fn === 'min_tip' && opts.failMinTip) throw new Error('min_tip failed')
    if (fn === 'config' && contract === opts.failConfigOf) {
      throw new Error('config failed')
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
                  // A G address is not a token contract.
                  val: new Address(
                    contract === opts.badTokenOf
                      ? SETTLER.publicKey()
                      : view!.token
                  ).toScVal(),
                }),
              ])
            : fn === 'paused'
              ? xdr.ScVal.scvBool(view?.paused ?? false)
              : fn === 'fee_bps'
                ? u32(250)
                : i128(BigInt(1_000_000))
    return {
      latestLedger: 7_000_000,
      results: [{ xdr: retval.toXdr('base64') }],
    }
  })
  return { fetch, calls }
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    NETWORK_PASSPHRASE: PASSPHRASE,
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    CORE_CONTRACT_ID: CORE,
    TAB_CONTRACT_ID: TAB_XLM,
    TOKEN_CONTRACT_ID: XLM_SAC,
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

const states = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) => ctx.db.query('tabContractStates').collect())
const byToken = async (t: ReturnType<typeof convexTest>) =>
  Object.fromEntries(
    (await t.query(internal.chain.tokenReadiness.read, {})).tokens.map((r) => [
      r.tokenId,
      r.causes,
    ])
  )

describe('the refresh without BALANCE_CONTRACTS', () => {
  it('reads and writes nothing more, and today’s readiness is unchanged', async () => {
    const t = convexTest(schema, modules)
    const net = chainFetch({ [TAB_XLM]: { token: XLM_SAC, paused: false } })
    vi.stubGlobal('fetch', net.fetch)
    const result = await t.action(internal.chain.config.refreshChainConfig, {})
    expect(result).toMatchObject({ refreshed: true, stored: true, errors: [] })
    expect(await states(t)).toEqual([])
    // Each view of the Tab is read once, as before.
    expect(
      net.calls.filter((c) => c.contract === TAB_XLM && c.fn === 'config')
    ).toHaveLength(1)
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
  })
})

describe('the refresh with one listed balance contract', () => {
  it('stores its state once, from the reads it already made', async () => {
    vi.stubEnv('BALANCE_CONTRACTS', `xlm:${TAB_XLM}`)
    const t = convexTest(schema, modules)
    const net = chainFetch({ [TAB_XLM]: { token: XLM_SAC, paused: false } })
    vi.stubGlobal('fetch', net.fetch)
    await t.action(internal.chain.config.refreshChainConfig, {})
    const rows = await states(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB_XLM,
      tokenContractId: XLM_SAC,
      acceptorKeys: [ACCEPTOR_PUBLIC],
      settlers: [SETTLER.publicKey()],
      paused: false,
      stateReadAt: T0,
      refreshedAt: T0,
    })
    expect(rows[0]!.lastError).toBeUndefined()
    expect(
      net.calls.filter((c) => c.contract === TAB_XLM && c.fn === 'config')
    ).toHaveLength(1)
    expect(await byToken(t)).toEqual({ xlm: [] })
  })

  it('keeps on the Tab contract’s row only the errors of its own reads', async () => {
    vi.stubEnv('BALANCE_CONTRACTS', `xlm:${TAB_XLM}`)
    const t = convexTest(schema, modules)
    // A Core read fails: not the Tab's error.
    vi.stubGlobal(
      'fetch',
      chainFetch(
        { [TAB_XLM]: { token: XLM_SAC, paused: false } },
        { failMinTip: true }
      ).fetch
    )
    const result = await t.action(internal.chain.config.refreshChainConfig, {})
    expect((result.errors ?? []).join(' ')).toContain('min_tip failed')
    expect((await states(t))[0]!.lastError).toBeUndefined()
    // The Tab's own config read fails: on its row.
    vi.stubGlobal(
      'fetch',
      chainFetch(
        { [TAB_XLM]: { token: XLM_SAC, paused: false } },
        { failConfigOf: TAB_XLM }
      ).fetch
    )
    vi.setSystemTime(T0 + 60_000)
    await t.action(internal.chain.config.refreshChainConfig, {})
    const row = (await states(t))[0]!
    expect(row.lastError).toContain('config failed')
    expect(row.lastError).not.toContain('min_tip')
    expect(row.stateReadAt).toBe(T0)
  })
})

describe('the refresh with two balance contracts', () => {
  beforeEach(() => {
    vi.stubEnv('BALANCE_CONTRACTS', `usdc:${TAB_USDC},xlm:${TAB_XLM}`)
  })

  it('stores a state per contract, and each token is ready on its own', async () => {
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      chainFetch({
        [TAB_XLM]: { token: XLM_SAC, paused: false },
        [TAB_USDC]: { token: USDC_SAC, paused: false },
      }).fetch
    )
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    const rows = await states(t)
    expect(
      rows.map((r) => [r.tabContractId, r.tokenContractId]).sort()
    ).toEqual(
      [
        [TAB_USDC, USDC_SAC],
        [TAB_XLM, XLM_SAC],
      ].sort()
    )
    expect(await byToken(t)).toEqual({ usdc: [], xlm: [] })
    expect(
      errors.mock.calls.filter((c) => String(c[0]).includes('TAB_NOT_READY_'))
    ).toEqual([])
  })

  it('a contract that holds another token stops only its own token, and says so', async () => {
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      chainFetch({
        [TAB_XLM]: { token: XLM_SAC, paused: false },
        // The USDC contract was built with the XLM token.
        [TAB_USDC]: { token: XLM_SAC, paused: false },
      }).fetch
    )
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(await byToken(t)).toEqual({ usdc: ['token_mismatch'], xlm: [] })
    const lines = errors.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes('TAB_NOT_READY_'))
      .map((l) => JSON.parse(l))
    expect(lines).toEqual([
      {
        code: 'TAB_NOT_READY_TOKEN_MISMATCH',
        source: 'refresh',
        tokenId: 'usdc',
      },
    ])
    // Today's single contract is untouched by the other one.
    expect((await t.query(api.chain.config.getChainConfig, {})).tabReady).toBe(
      true
    )
  })

  it('a failed read keeps the previous value, and the state ages out after two', async () => {
    const t = convexTest(schema, modules)
    const views: Record<string, ContractView> = {
      [TAB_XLM]: { token: XLM_SAC, paused: false },
      [TAB_USDC]: { token: USDC_SAC, paused: false },
    }
    vi.stubGlobal('fetch', chainFetch(views).fetch)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    views[TAB_USDC]!.failPaused = true
    vi.setSystemTime(T0 + 60 * 60_000)
    await t.action(internal.chain.config.refreshChainConfig, {})
    const usdc = (await states(t)).find((r) => r.tabContractId === TAB_USDC)!
    expect(usdc).toMatchObject({ paused: false, stateReadAt: T0 })
    expect(usdc.lastError).toContain('paused failed')
    expect(await byToken(t)).toEqual({ usdc: [], xlm: [] })
    vi.setSystemTime(T0 + 120 * 60_000)
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(await byToken(t)).toEqual({ usdc: ['config_missing'], xlm: [] })
  })

  it('an older refresh stored after a newer one leaves the newer state', async () => {
    const t = convexTest(schema, modules)
    const store = (startedAt: number, paused: boolean) =>
      t.mutation(internal.chain.config.storeTabContractStates, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        startedAt,
        reads: [
          {
            tabContractId: TAB_USDC,
            tokenContractId: USDC_SAC,
            acceptorKeys: [ACCEPTOR_PUBLIC],
            settlers: [SETTLER.publicKey()],
            paused,
          },
        ],
      })
    vi.setSystemTime(T0 + 10_000)
    expect(await store(T0 + 10_000, true)).toEqual({ stored: 1 })
    expect(await store(T0, false)).toEqual({ stored: 0 })
    const [row] = await states(t)
    expect(row).toMatchObject({ paused: true, refreshedAt: T0 + 10_000 })
    // A start time in the future counts as now.
    expect(await store(T0 + 10 * 60_000, false)).toEqual({ stored: 1 })
    const at = (await states(t))[0]!.refreshedAt
    expect(at).toBeGreaterThanOrEqual(T0 + 10_000)
    expect(at).toBeLessThan(T0 + 10 * 60_000)
  })

  it('settings that disagree store no contract state, and the single contract still refreshes', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv('BALANCE_CONTRACTS', `usdc:${TAB_USDC},xlm:${TAB_USDC}`)
    vi.stubGlobal(
      'fetch',
      chainFetch({ [TAB_XLM]: { token: XLM_SAC, paused: false } }).fetch
    )
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await t.action(internal.chain.config.refreshChainConfig, {})
    expect(result).toMatchObject({ refreshed: true, stored: true })
    expect(await states(t)).toEqual([])
    const invalid = errors.mock.calls
      .map((c) => JSON.parse(String(c[0])))
      .find((l) => l.code === 'CHAIN_BALANCE_CONTRACTS_INVALID')
    // The cause names the setting, never a value from it.
    expect(invalid?.cause).toEqual(expect.any(String))
    expect(invalid?.cause).not.toContain(TAB_USDC)
    expect(await t.query(internal.chain.tokenReadiness.read, {})).toEqual({
      tokens: [],
      settingsValid: false,
    })
  })

  it('a list with no contract of the own stores no contract state, as a malformed one', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv('BALANCE_CONTRACTS', `usdc:${TAB_USDC},xlm:${TAB_XLM}`)
    vi.stubEnv('TAB_CONTRACT_ID', '')
    vi.stubGlobal('fetch', chainFetch({}).fetch)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(await states(t)).toEqual([])
    expect(
      errors.mock.calls
        .map((c) => JSON.parse(String(c[0])))
        .filter((l) => l.code === 'CHAIN_BALANCE_CONTRACTS_INVALID')
    ).toEqual([
      {
        code: 'CHAIN_BALANCE_CONTRACTS_INVALID',
        message: 'The balance contract settings disagree; nothing stored.',
        cause: 'BALANCE_CONTRACTS is set and TAB_CONTRACT_ID is not.',
      },
    ])
    expect(await t.query(internal.chain.tokenReadiness.read, {})).toEqual({
      tokens: [],
      settingsValid: false,
    })
  })

  it('a paused contract after the first reads paused, and stays paused when its next pause read fails', async () => {
    const t = convexTest(schema, modules)
    const views: Record<string, ContractView> = {
      [TAB_XLM]: { token: XLM_SAC, paused: false },
      [TAB_USDC]: { token: USDC_SAC, paused: true },
    }
    vi.stubGlobal('fetch', chainFetch(views).fetch)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(await byToken(t)).toEqual({ usdc: ['paused'], xlm: [] })
    views[TAB_USDC]!.failPaused = true
    vi.setSystemTime(T0 + 60 * 60_000)
    await t.action(internal.chain.config.refreshChainConfig, {})
    const usdc = (await states(t)).find((r) => r.tabContractId === TAB_USDC)!
    expect(usdc.paused).toBe(true)
    expect(await byToken(t)).toEqual({ usdc: ['paused'], xlm: [] })
  })

  it('a token that is not a contract address on a contract after the first is not stored, and its row says why', async () => {
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      chainFetch(
        {
          [TAB_XLM]: { token: XLM_SAC, paused: false },
          [TAB_USDC]: { token: USDC_SAC, paused: false },
        },
        { badTokenOf: TAB_USDC }
      ).fetch
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    const usdc = (await states(t)).find((r) => r.tabContractId === TAB_USDC)!
    expect(usdc.tokenContractId).toBeUndefined()
    expect(usdc.stateReadAt).toBeUndefined()
    expect(usdc.lastError).toContain('config: token is not a contract address')
    expect(await byToken(t)).toEqual({ usdc: ['config_missing'], xlm: [] })
  })

  it('logs no per-token line while CHAIN_V2_ENABLED is off', async () => {
    vi.stubEnv('CHAIN_V2_ENABLED', 'false')
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      chainFetch({
        [TAB_XLM]: { token: XLM_SAC, paused: false },
        [TAB_USDC]: { token: XLM_SAC, paused: false },
      }).fetch
    )
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(await byToken(t)).toEqual({ usdc: ['token_mismatch'], xlm: [] })
    expect(
      errors.mock.calls.filter((c) => String(c[0]).includes('TAB_NOT_READY_'))
    ).toEqual([])
  })

  it('a fault in the per-contract store is contained: the refresh ends, and today’s lines are logged', async () => {
    vi.stubEnv('TAB_SETTLER_SECRET', '')
    const t = convexTest(schema, modules)
    // Two rows for one contract make the store's unique lookup throw.
    await t.run(async (ctx) => {
      for (let i = 0; i < 2; i++)
        await ctx.db.insert('tabContractStates', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tabContractId: TAB_XLM,
          refreshedAt: 1,
        })
    })
    vi.stubGlobal(
      'fetch',
      chainFetch({
        [TAB_XLM]: { token: XLM_SAC, paused: false },
        [TAB_USDC]: { token: USDC_SAC, paused: false },
      }).fetch
    )
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await t.action(internal.chain.config.refreshChainConfig, {})
    expect(result).toMatchObject({ refreshed: true, stored: true })
    const codes = errors.mock.calls.map((c) => JSON.parse(String(c[0])).code)
    expect(codes).toContain('TAB_NOT_READY_SETTLER_UNSET')
    expect(codes).toContain('CHAIN_CONTRACT_STATES_FAILED')
    expect(
      (await t.query(api.chain.config.getChainConfig, {})).refreshedAt
    ).toBe(T0)
  })

  it('an older refresh is skipped whatever epoch it was read for', async () => {
    const t = convexTest(schema, modules)
    const store = (chainEpoch: string, startedAt: number) =>
      t.mutation(internal.chain.config.storeTabContractStates, {
        network: 'TESTNET',
        chainEpoch,
        startedAt,
        reads: [{ tabContractId: TAB_USDC, paused: false }],
      })
    vi.setSystemTime(T0 + 10_000)
    expect(await store('epoch-2', T0 + 10_000)).toEqual({ stored: 1 })
    expect(await store('epoch-1', T0)).toEqual({ stored: 0 })
    expect((await states(t))[0]).toMatchObject({
      chainEpoch: 'epoch-2',
      refreshedAt: T0 + 10_000,
    })
  })

  it('rows of contracts no longer listed never hide the current ones', async () => {
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      chainFetch({
        [TAB_XLM]: { token: XLM_SAC, paused: false },
        [TAB_USDC]: { token: USDC_SAC, paused: false },
      }).fetch
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    await t.run(async (ctx) => {
      for (let i = 0; i < 60; i++)
        await ctx.db.insert('tabContractStates', {
          network: 'TESTNET',
          chainEpoch: 'old-epoch',
          tabContractId: `CAAA${String(i).padStart(3, '0')}`,
          refreshedAt: 1,
        })
    })
    expect(await byToken(t)).toEqual({ usdc: [], xlm: [] })
  })

  it('gives each token its read times, and with a time the clock limit applies', async () => {
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      chainFetch({
        [TAB_XLM]: { token: XLM_SAC, paused: false },
        [TAB_USDC]: { token: USDC_SAC, paused: false },
      }).fetch
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    const read = await t.query(internal.chain.tokenReadiness.read, {})
    expect(
      read.tokens.map((r) => [r.tokenId, r.stateReadAt, r.refreshedAt])
    ).toEqual([
      ['usdc', T0, T0],
      ['xlm', T0, T0],
    ])
    // The read has no clock: ten days later it says the same.
    vi.setSystemTime(T0 + 10 * 24 * 60 * 60_000)
    expect(await t.query(internal.chain.tokenReadiness.read, {})).toEqual(read)
    // An operation gives the time: 1 ms past the limit, not ready.
    const rows = await states(t)
    const at = (ms: number) =>
      readinessByToken(
        process.env,
        rows,
        T0 + TAB_STATE_MAX_SILENCE_MS + ms
      ).map((r) => r.causes)
    expect(at(0)).toEqual([[], []])
    expect(at(1)).toEqual([['config_missing'], ['config_missing']])
  })

  it('shows per-token readiness to operators only', async () => {
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      chainFetch({
        [TAB_XLM]: { token: XLM_SAC, paused: false },
        [TAB_USDC]: { token: USDC_SAC, paused: false },
      }).fetch
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    const user = (username: string) =>
      t.run((ctx) =>
        ctx.db.insert('users', { username, createdAt: T0, updatedAt: T0 })
      )
    const opsId = await user('operator')
    const readerId = await user('reader')
    vi.stubEnv('OPS_USER_IDS', String(opsId))
    const as = (id: Id<'users'>) => testReader(t, id)
    expect(
      await t.query(api.chain.tokenReadiness.getTokenReadiness, {})
    ).toBeNull()
    expect(
      await as(readerId).query(api.chain.tokenReadiness.getTokenReadiness, {})
    ).toBeNull()
    expect(
      await as(opsId).query(api.chain.tokenReadiness.getTokenReadiness, {})
    ).toEqual(await t.query(internal.chain.tokenReadiness.read, {}))
  })
})
