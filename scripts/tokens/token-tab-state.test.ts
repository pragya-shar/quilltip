/**
 * The state of each balance contract and each token's readiness
 * (`convex/lib/chain/tokenTabState.ts`): one contract reads exactly as
 * before tokens; with two, each token is ready on its own contract's state
 * only; a contract that holds another token is never ready; and a failed
 * read never counts as a fresh one.
 */
import { describe, expect, it } from 'vitest'
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk'
import type { Doc } from '../../convex/_generated/dataModel'
import {
  TAB_READINESS_CAUSES,
  TAB_STATE_MAX_AGE_MS,
  acceptorKeyOf,
  evaluateTabReadiness,
} from '../../convex/lib/chain/tabReadiness'
import {
  MAX_LAST_ERROR_LENGTH,
  TOKEN_READINESS_CAUSES,
  contractTokenCheck,
  indexedTabContracts,
  mergeContractRead,
  readinessByToken,
  refreshTargets,
  stateFromChainConfig,
  tokenOfEvent,
  tokenReadiness,
  type TabContractState,
} from '../../convex/lib/chain/tokenTabState'
import {
  defaultToken,
  heldDeploymentTokens,
} from '../../convex/lib/chain/tokens'
import shared from '../../contracts/shared/test-vectors.json'

const TAB_XLM = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const TAB_USDC = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const OTHER_TAB = 'CDBOP4A7OWAYJZ7LTPG6BEDTRFZ5RDPXEEYIOTKSAAGZIJ6JE5Q5OPUW'
const NATIVE = Asset.native().contractId(Networks.TESTNET)
const USDC = new Asset(
  'USDC',
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
).contractId(Networks.TESTNET)

const EPOCH = 'testnet-tokens'
const SETTLER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(71))
const OTHER_SETTLER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(72))
const ACCEPTOR_SEED = shared.keys.acceptor.seed
const acceptor = acceptorKeyOf(ACCEPTOR_SEED)
if (acceptor.status !== 'ok')
  throw new Error('the test acceptor seed is not usable')
const ACCEPTOR_KEY = acceptor.value
const OTHER_KEY = 'ef'.repeat(32)
const NOW = Date.UTC(2026, 10, 28, 12)

const base = {
  STELLAR_NETWORK: 'TESTNET',
  NETWORK_PASSPHRASE: Networks.TESTNET,
  CHAIN_EPOCH: EPOCH,
  SETTLEMENT_ENABLED: 'true',
  TAB_SETTLER_SECRET: SETTLER.secret(),
  TAB_ACCEPTOR_SECRET: ACCEPTOR_SEED,
}
const one = { ...base, TAB_CONTRACT_ID: TAB_XLM, TOKEN_CONTRACT_ID: NATIVE }
const two = { ...one, BALANCE_CONTRACTS: `usdc:${TAB_USDC},xlm:${TAB_XLM}` }
const chain = { network: 'TESTNET' as const, chainEpoch: EPOCH }

/** A contract's state as one clean refresh stores it. */
const stateOf = (
  tabContractId: string,
  tokenContractId: string,
  over: Partial<TabContractState> = {}
): TabContractState => ({
  ...chain,
  tabContractId,
  tokenContractId,
  acceptorKeys: [ACCEPTOR_KEY],
  settlers: [SETTLER.publicKey()],
  paused: false,
  stateReadAt: NOW,
  refreshedAt: NOW,
  ...over,
})
const xlmState = (over: Partial<TabContractState> = {}) =>
  stateOf(TAB_XLM, NATIVE, over)
const usdcState = (over: Partial<TabContractState> = {}) =>
  stateOf(TAB_USDC, USDC, over)
const byToken = (
  env: Record<string, string | undefined>,
  states: TabContractState[]
) =>
  Object.fromEntries(
    readinessByToken(env, states).map((r) => [r.tokenId, r.causes])
  )

describe('which balance contracts a refresh reads', () => {
  it('is the one contract of a deployment from before tokens', () => {
    expect(refreshTargets(one)).toEqual([
      { tokenId: 'xlm', tabContractId: TAB_XLM, tokenContractId: NATIVE },
    ])
  })

  it('is every listed contract, each with the token it must hold', () => {
    expect(refreshTargets(two)).toEqual([
      { tokenId: 'usdc', tabContractId: TAB_USDC, tokenContractId: USDC },
      { tokenId: 'xlm', tabContractId: TAB_XLM, tokenContractId: NATIVE },
    ])
  })

  it('is nothing when no balance contract is set', () => {
    expect(refreshTargets(base)).toEqual([])
    expect(indexedTabContracts(base)).toEqual([])
  })
})

describe('what a refresh stores for one contract', () => {
  const target = { tabContractId: TAB_USDC }
  const full = {
    tabContractId: TAB_USDC,
    tokenContractId: USDC,
    acceptorKeys: [ACCEPTOR_KEY],
    settlers: [SETTLER.publicKey()],
    paused: false,
  }

  it('a clean read is stored whole and counts as read now', () => {
    expect(mergeContractRead(null, target, chain, full, NOW)).toEqual(
      usdcState()
    )
  })

  it('a read that failed keeps the previous value and does not count as read now', () => {
    const earlier = usdcState({
      stateReadAt: NOW - 60_000,
      refreshedAt: NOW - 60_000,
    })
    const next = mergeContractRead(
      earlier,
      target,
      chain,
      { ...full, paused: undefined, lastError: 'paused: timed out' },
      NOW
    )
    expect(next).toEqual({
      ...earlier,
      refreshedAt: NOW,
      lastError: 'paused: timed out',
    })
    // The kept pause value is the earlier read's, and its time says so.
    expect(next.stateReadAt).toBe(NOW - 60_000)
  })

  it('a part that was read replaces the previous one, also when another part failed', () => {
    const earlier = usdcState({ stateReadAt: NOW - 60_000 })
    const next = mergeContractRead(
      earlier,
      target,
      chain,
      { ...full, paused: true, settlers: undefined },
      NOW
    )
    expect(next.paused).toBe(true)
    expect(next.settlers).toEqual([SETTLER.publicKey()])
    expect(next.stateReadAt).toBe(NOW - 60_000)
  })

  it('a first refresh with a failed read has no read time at all', () => {
    const next = mergeContractRead(
      null,
      target,
      chain,
      { ...full, acceptorKeys: undefined },
      NOW
    )
    expect(next).not.toHaveProperty('stateReadAt')
    expect(next).not.toHaveProperty('acceptorKeys')
    expect(next.settlers).toEqual([SETTLER.publicKey()])
  })

  it('drops what was read for another epoch, network or contract', () => {
    const failed = { ...full, settlers: undefined }
    for (const previous of [
      usdcState({ chainEpoch: 'testnet-earlier' }),
      usdcState({ network: 'MAINNET' }),
      stateOf(OTHER_TAB, USDC),
    ]) {
      const next = mergeContractRead(previous, target, chain, failed, NOW)
      expect(next).not.toHaveProperty('settlers')
      expect(next).not.toHaveProperty('stateReadAt')
      expect(next).toMatchObject({ ...chain, tabContractId: TAB_USDC })
    }
  })

  it('a clean read clears the last error', () => {
    const next = mergeContractRead(
      usdcState({ lastError: 'paused: timed out' }),
      target,
      chain,
      full,
      NOW
    )
    expect(next).not.toHaveProperty('lastError')
  })

  it('a read whose token part failed does not move the read time', () => {
    const earlier = usdcState({
      stateReadAt: NOW - 60_000,
      refreshedAt: NOW - 60_000,
    })
    const next = mergeContractRead(
      earlier,
      target,
      chain,
      { ...full, tokenContractId: undefined },
      NOW
    )
    expect(next.stateReadAt).toBe(NOW - 60_000)
    expect(next.tokenContractId).toBe(USDC)
    // From nothing, the token is unread and no read time is set.
    const first = mergeContractRead(
      null,
      target,
      chain,
      { ...full, tokenContractId: undefined },
      NOW
    )
    expect(first).not.toHaveProperty('stateReadAt')
    expect(first).not.toHaveProperty('tokenContractId')
  })

  it('keeps an error text to a fixed length', () => {
    const next = mergeContractRead(
      null,
      target,
      chain,
      { ...full, paused: undefined, lastError: 'x'.repeat(2_000_000) },
      NOW
    )
    expect(MAX_LAST_ERROR_LENGTH).toBe(500)
    expect(next.lastError).toHaveLength(500)
    const short = mergeContractRead(
      null,
      target,
      chain,
      { ...full, paused: undefined, lastError: 'paused: timed out' },
      NOW
    )
    expect(short.lastError).toBe('paused: timed out')
  })

  it('refuses a read that was made against another contract', () => {
    // Another contract that holds the same token: every part would pass.
    for (const previous of [null, usdcState()]) {
      expect(() =>
        mergeContractRead(
          previous,
          target,
          chain,
          { ...full, tabContractId: OTHER_TAB },
          NOW
        )
      ).toThrow('A contract read is stored only for its own contract.')
    }
    expect(() =>
      mergeContractRead(
        null,
        target,
        chain,
        { ...full, tabContractId: TAB_XLM },
        NOW
      )
    ).toThrow()
    // The refusal text holds no value from the read.
    try {
      mergeContractRead(
        null,
        target,
        chain,
        { ...full, tabContractId: OTHER_TAB },
        NOW
      )
    } catch (error) {
      expect(String(error)).not.toContain(OTHER_TAB)
      expect(String(error)).not.toContain(ACCEPTOR_KEY)
    }
  })
})

describe('two refreshes that overlap', () => {
  // The time given to the merge is when a refresh began its reads. The one
  // that began first can be stored last.
  const target = { tabContractId: TAB_USDC }
  const MIN = 60_000
  const read = (
    over: Partial<Parameters<typeof mergeContractRead>[3]> = {}
  ) => ({
    tabContractId: TAB_USDC,
    tokenContractId: USDC,
    acceptorKeys: [ACCEPTOR_KEY],
    settlers: [SETTLER.publicKey()],
    paused: false,
    ...over,
  })
  const usdc = () => heldDeploymentTokens(two)[0]!

  it('an older complete read stored after a newer one does not undo it', () => {
    // The newer refresh read the contract after it was paused.
    const newer = mergeContractRead(
      null,
      target,
      chain,
      read({ paused: true }),
      NOW
    )
    const afterOlder = mergeContractRead(
      newer,
      target,
      chain,
      read({ paused: false }),
      NOW - 10 * MIN
    )
    expect(afterOlder).toEqual(newer)
    expect(afterOlder.paused).toBe(true)
    expect(tokenReadiness(two, usdc(), afterOlder).causes).toEqual(['paused'])
  })

  it('the refresh time never moves backwards', () => {
    const newer = usdcState({ stateReadAt: NOW, refreshedAt: NOW })
    for (const earlier of [NOW - 1, NOW - 30 * MIN, 0]) {
      const next = mergeContractRead(
        newer,
        target,
        chain,
        { tabContractId: TAB_USDC, lastError: 'paused: timed out' },
        earlier
      )
      expect(next.refreshedAt).toBe(NOW)
      expect(next).toEqual(newer)
    }
  })

  it('an older partial read does not carry a newer read time', () => {
    // The newer refresh read everything: our settler's role was removed.
    const newer = mergeContractRead(
      null,
      target,
      chain,
      read({ settlers: [OTHER_SETTLER.publicKey()] }),
      NOW
    )
    // The older one read only the settlers, while ours still held the role.
    const afterOlder = mergeContractRead(
      newer,
      target,
      chain,
      {
        tabContractId: TAB_USDC,
        settlers: [SETTLER.publicKey()],
      },
      NOW - 10 * MIN
    )
    expect(afterOlder.settlers).toEqual([OTHER_SETTLER.publicKey()])
    expect(afterOlder.stateReadAt).toBe(NOW)
    expect(tokenReadiness(two, usdc(), afterOlder).causes).toEqual([
      'settler_not_listed',
    ])
  })

  it('a refresh that began at the same moment or later is stored', () => {
    const first = mergeContractRead(null, target, chain, read(), NOW)
    for (const later of [NOW, NOW + 1, NOW + 10 * MIN]) {
      const next = mergeContractRead(
        first,
        target,
        chain,
        read({ paused: true }),
        later
      )
      expect(next.paused).toBe(true)
      expect(next.refreshedAt).toBe(later)
      expect(next.stateReadAt).toBe(later)
    }
  })

  it('an older refresh of another epoch does not hold back the present one', () => {
    // The stored state is of an earlier epoch and newer by the clock: it is
    // dropped, not kept, because it is not this contract set's state.
    const stale = usdcState({ chainEpoch: 'testnet-earlier', refreshedAt: NOW })
    const next = mergeContractRead(stale, target, chain, read(), NOW - MIN)
    expect(next.chainEpoch).toBe(EPOCH)
    expect(next.refreshedAt).toBe(NOW - MIN)
  })
})

describe('the token a balance contract holds', () => {
  it('must be the registry’s token contract for that token', () => {
    const usdc = { sac: USDC }
    expect(contractTokenCheck(usdcState(), usdc)).toBe('ok')
    expect(contractTokenCheck(xlmState(), usdc)).toBe('mismatch')
    expect(
      contractTokenCheck(usdcState({ tokenContractId: undefined }), usdc)
    ).toBe('unread')
    expect(contractTokenCheck(null, usdc)).toBe('unread')
  })
})

describe('one balance contract reads as before tokens', () => {
  const config = (over: Partial<Doc<'chainConfig'>> = {}) =>
    ({
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB_XLM,
      tokenContractId: NATIVE,
      tabAcceptorKeys: [ACCEPTOR_KEY],
      tabSettlers: [SETTLER.publicKey()],
      tabStateReadAt: NOW,
      paused: { tab: false },
      refreshedAt: NOW,
      ...over,
    }) as Doc<'chainConfig'>

  const configs: Array<[string, Doc<'chainConfig'> | null]> = [
    ['fresh', config()],
    ['no row', null],
    ['paused', config({ paused: { tab: true } })],
    ['pause never read', config({ paused: {} })],
    ['no acceptor keys', config({ tabAcceptorKeys: undefined })],
    ['no settlers', config({ tabSettlers: undefined })],
    ['never read whole', config({ tabStateReadAt: undefined })],
    [
      'read too long before the last refresh',
      config({ tabStateReadAt: NOW - TAB_STATE_MAX_AGE_MS - 1 }),
    ],
    [
      'read just inside the allowed age',
      config({ tabStateReadAt: NOW - TAB_STATE_MAX_AGE_MS }),
    ],
    ['another epoch', config({ chainEpoch: 'testnet-earlier' })],
    ['another balance contract', config({ tabContractId: OTHER_TAB })],
    ['no balance contract', config({ tabContractId: undefined })],
    ['no token contract on the row', config({ tokenContractId: undefined })],
    [
      'another settler listed',
      config({ tabSettlers: [OTHER_SETTLER.publicKey()] }),
    ],
    ['another acceptor key listed', config({ tabAcceptorKeys: [OTHER_KEY] })],
    ['the Tab holds another token', config({ tabTokenContractId: USDC })],
  ]
  const envs: Array<[string, Record<string, string | undefined>]> = [
    ['all set', one],
    ['settlement off', { ...one, SETTLEMENT_ENABLED: 'false' }],
    ['settlement unset', { ...one, SETTLEMENT_ENABLED: undefined }],
    ['no settler secret', { ...one, TAB_SETTLER_SECRET: undefined }],
    ['a malformed settler secret', { ...one, TAB_SETTLER_SECRET: 'SABC' }],
    ['another settler', { ...one, TAB_SETTLER_SECRET: OTHER_SETTLER.secret() }],
    ['no acceptor secret', { ...one, TAB_ACCEPTOR_SECRET: ' ' }],
    ['a malformed acceptor secret', { ...one, TAB_ACCEPTOR_SECRET: 'zz' }],
    ['another acceptor', { ...one, TAB_ACCEPTOR_SECRET: 'cd'.repeat(32) }],
    // A token contract the registry does not know: the native asset there.
    ['a test token contract', { ...one, TOKEN_CONTRACT_ID: OTHER_TAB }],
    ['no token contract set', { ...one, TOKEN_CONTRACT_ID: undefined }],
  ]

  it.each(envs)(
    'with %s, every state of the cached row gives the same answer',
    (_, env) => {
      const token = defaultToken(env)!
      expect(token.balanceContract).toBe(TAB_XLM)
      let notReady = 0
      for (const [name, configRow] of configs) {
        // The refresh read the Tab's own token, and it is the one the
        // settings name: then nothing differs from before tokens.
        const row = configRow && {
          tabTokenContractId: token.sac,
          ...configRow,
        }
        const before = evaluateTabReadiness(env, row)
        const now = tokenReadiness(env, token, stateFromChainConfig(row))
        // One difference, toward not ready: with no TOKEN_CONTRACT_ID the
        // rule for one contract has nothing to compare the Tab's token
        // with, while the per-token rule compares it with the token the
        // settings fall back to.
        const comparable =
          env.TOKEN_CONTRACT_ID !== undefined ||
          !row ||
          row.tabTokenContractId === token.sac
        const expected = comparable
          ? before
          : {
              ready: false,
              causes: [...before.causes, 'token_mismatch'],
            }
        expect({ ready: now.ready, causes: now.causes }, name).toEqual(expected)
        if (!before.ready) notReady++
        // The list form of the same deployment gives the same again.
        expect(
          readinessByToken(
            env,
            [stateFromChainConfig(row)].flatMap((s) => (s ? [s] : []))
          ),
          name
        ).toEqual([now])
      }
      expect(notReady).toBeGreaterThan(8)
    }
  )

  it('a row of another network is not ready, where the rule before did not look', () => {
    // The cached row is read by network, so such a row does not reach the
    // rule. If one did, it is no state of this deployment.
    const token = defaultToken(one)!
    const row = config({ network: 'MAINNET', tabTokenContractId: NATIVE })
    expect(evaluateTabReadiness(one, row).ready).toBe(true)
    expect(
      tokenReadiness(one, token, stateFromChainConfig(row)).causes
    ).toEqual(['config_missing'])
  })

  it('a row on which the Tab’s own token was never read does not pass the token check', () => {
    const token = defaultToken(one)!
    const row = config()
    expect(row.tabTokenContractId).toBeUndefined()
    // The rule for today's single contract keeps its meaning on a row from
    // before the token was read: ready.
    expect(evaluateTabReadiness(one, row).ready).toBe(true)
    expect(contractTokenCheck(stateFromChainConfig(row), token)).toBe('unread')
    expect(tokenReadiness(one, token, stateFromChainConfig(row))).toMatchObject(
      { ready: false, causes: ['config_missing'] }
    )
    // The settings' token on the row is not a read of the Tab.
    expect(row.tokenContractId).toBe(token.sac)
    expect(stateFromChainConfig(row)?.tokenContractId).toBeUndefined()
  })

  it('a Tab that holds another token than the settings name is never ready', () => {
    const token = defaultToken(one)!
    const row = config({ tabTokenContractId: USDC })
    // Tab tips, opening and top-ups stop too: amounts would be priced in
    // one token and paid in another.
    expect(evaluateTabReadiness(one, row)).toEqual({
      ready: false,
      causes: ['token_mismatch'],
    })
    expect(
      tokenReadiness(one, token, stateFromChainConfig(row)).causes
    ).toEqual(['token_mismatch'])
  })

  it('with two contracts listed, the first contract’s row passes only on a read of its token', () => {
    const xlm = heldDeploymentTokens(two).find((t) => t.id === 'xlm')!
    expect(xlm.balanceContract).toBe(TAB_XLM)
    const unread = stateFromChainConfig(config())!
    // Before the fix both tokens read ready here, the first on no read.
    expect(byToken(two, [usdcState(), unread])).toEqual({
      usdc: [],
      xlm: ['config_missing'],
    })
    const read = stateFromChainConfig(config({ tabTokenContractId: NATIVE }))!
    expect(byToken(two, [usdcState(), read])).toEqual({ usdc: [], xlm: [] })
    // The first contract holding USDC is refused for XLM.
    const wrong = stateFromChainConfig(config({ tabTokenContractId: USDC }))!
    expect(byToken(two, [usdcState(), wrong])).toEqual({
      usdc: [],
      xlm: ['token_mismatch'],
    })
  })

  it('the comparison covers every cause of the existing rule', () => {
    const seen = new Set<string>()
    for (const [, env] of envs) {
      for (const [, row] of configs) {
        for (const cause of evaluateTabReadiness(env, row).causes)
          seen.add(cause)
      }
    }
    expect([...seen].sort()).toEqual([...TAB_READINESS_CAUSES].sort())
  })
})

describe('with two balance contracts, each token is ready on its own', () => {
  it('both are ready when both contracts are', () => {
    expect(readinessByToken(two, [usdcState(), xlmState()])).toEqual([
      {
        tokenId: 'usdc',
        tabContractId: TAB_USDC,
        ready: true,
        causes: [],
        stateReadAt: NOW,
        refreshedAt: NOW,
      },
      {
        tokenId: 'xlm',
        tabContractId: TAB_XLM,
        ready: true,
        causes: [],
        stateReadAt: NOW,
        refreshedAt: NOW,
      },
    ])
  })

  it('one contract’s fault stops only its own token', () => {
    const faults: Array<[Partial<TabContractState>, string[]]> = [
      [{ paused: true }, ['paused']],
      [{ settlers: [OTHER_SETTLER.publicKey()] }, ['settler_not_listed']],
      [{ acceptorKeys: [OTHER_KEY] }, ['acceptor_not_listed']],
      [{ stateReadAt: NOW - TAB_STATE_MAX_AGE_MS - 1 }, ['config_missing']],
      [{ chainEpoch: 'testnet-earlier' }, ['config_missing']],
      [{ tokenContractId: undefined }, ['config_missing']],
      [{ tokenContractId: NATIVE }, ['token_mismatch']],
      [
        { paused: true, tokenContractId: undefined },
        ['config_missing', 'paused'],
      ],
      [{ paused: true, tokenContractId: NATIVE }, ['paused', 'token_mismatch']],
    ]
    for (const [fault, causes] of faults) {
      expect(
        byToken(two, [usdcState(fault), xlmState()]),
        JSON.stringify(fault)
      ).toEqual({
        usdc: causes,
        xlm: [],
      })
    }
    // And the other way round.
    expect(byToken(two, [usdcState(), xlmState({ paused: true })])).toEqual({
      usdc: [],
      xlm: ['paused'],
    })
  })

  it('a token whose contract has no cached state is not ready', () => {
    expect(byToken(two, [xlmState()])).toEqual({
      usdc: ['config_missing'],
      xlm: [],
    })
    expect(byToken(two, [])).toEqual({
      usdc: ['config_missing'],
      xlm: ['config_missing'],
    })
  })

  it('one contract’s state never counts for another token', () => {
    // Only the XLM contract was read; a row of it is not the USDC contract's.
    const [usdc] = heldDeploymentTokens(two)
    expect(tokenReadiness(two, usdc!, xlmState()).causes).toEqual([
      'config_missing',
    ])
  })

  it('settings that point each token at the other’s contract leave no token ready', () => {
    // The contracts say truthfully what they hold; the settings are swapped.
    const swapped = {
      ...one,
      TAB_CONTRACT_ID: TAB_USDC,
      BALANCE_CONTRACTS: `usdc:${TAB_XLM},xlm:${TAB_USDC}`,
    }
    expect(byToken(swapped, [usdcState(), xlmState()])).toEqual({
      usdc: ['token_mismatch'],
      xlm: ['token_mismatch'],
    })
  })

  it('a list with no contract of the deployment’s own gives no readiness', () => {
    const listOnly = {
      ...base,
      BALANCE_CONTRACTS: `usdc:${TAB_XLM},xlm:${TAB_USDC}`,
    }
    expect(() =>
      readinessByToken(listOnly, [usdcState(), xlmState()])
    ).toThrowError(
      expect.objectContaining({
        data: expect.objectContaining({ code: 'CHAIN_CONFIG_INVALID' }),
      })
    )
  })

  it('what stops every token stops each one', () => {
    expect(
      byToken({ ...two, SETTLEMENT_ENABLED: 'false' }, [
        usdcState(),
        xlmState(),
      ])
    ).toEqual({ usdc: ['settlement_off'], xlm: ['settlement_off'] })
    expect(
      byToken({ ...two, TAB_SETTLER_SECRET: undefined }, [
        usdcState(),
        xlmState(),
      ])
    ).toEqual({ usdc: ['settler_unset'], xlm: ['settler_unset'] })
  })

  it('a USDC contract is ready while TOKEN_CONTRACT_ID names the XLM token', () => {
    // The rule for today's single contract compares a row's token with
    // TOKEN_CONTRACT_ID; a second contract's state is never compared with
    // it, only with its own registry entry.
    expect(two.TOKEN_CONTRACT_ID).toBe(NATIVE)
    const usdc = heldDeploymentTokens(two).find((t) => t.id === 'usdc')!
    expect(tokenReadiness(two, usdc, usdcState())).toMatchObject({
      ready: true,
      causes: [],
    })
  })

  it('lists causes in one fixed order, the token check last', () => {
    expect(TOKEN_READINESS_CAUSES).toEqual(TAB_READINESS_CAUSES)
    expect(TOKEN_READINESS_CAUSES.at(-1)).toBe('token_mismatch')
    const all = tokenReadiness(
      { ...two, SETTLEMENT_ENABLED: 'false', TAB_ACCEPTOR_SECRET: undefined },
      heldDeploymentTokens(two)[0]!,
      usdcState({ paused: true, tokenContractId: NATIVE })
    ).causes
    expect(all).toEqual([
      'settlement_off',
      'paused',
      'acceptor_unset',
      'token_mismatch',
    ])
  })

  it('a state of another network never counts, alone or in a list', () => {
    const other = usdcState({ network: 'MAINNET' })
    const [usdc] = heldDeploymentTokens(two)
    expect(tokenReadiness(two, usdc!, other).causes).toEqual(['config_missing'])
    expect(byToken(two, [other, xlmState()])).toEqual({
      usdc: ['config_missing'],
      xlm: [],
    })
  })

  it('takes the row of this network and epoch when a contract has more than one row', () => {
    // The table can hold a row of an earlier epoch, or of another network,
    // for the same contract. Whatever the order, the present one decides.
    const present = usdcState()
    const strays = [
      usdcState({ chainEpoch: 'testnet-earlier', paused: true }),
      usdcState({ network: 'MAINNET', paused: true }),
    ]
    for (const stray of strays) {
      for (const states of [
        [stray, present, xlmState()],
        [present, stray, xlmState()],
        [xlmState(), stray, present],
      ]) {
        expect(byToken(two, states)).toEqual({ usdc: [], xlm: [] })
      }
      // Alone, the stray row is no state for this deployment.
      expect(byToken(two, [stray, xlmState()])).toEqual({
        usdc: ['config_missing'],
        xlm: [],
      })
    }
  })

  it('never returns secret material', () => {
    const out = JSON.stringify([
      readinessByToken(two, [usdcState(), xlmState({ paused: true })]),
      readinessByToken({ ...two, TAB_SETTLER_SECRET: 'SABC' }, []),
      refreshTargets(two),
      indexedTabContracts(two),
    ])
    for (const secret of [SETTLER.secret(), ACCEPTOR_SEED, 'SABC']) {
      expect(out).not.toContain(secret)
    }
  })
})

describe('the contracts the indexer follows', () => {
  it('are every balance contract, and an event is of its contract’s token', () => {
    const contracts = indexedTabContracts(two)
    expect(contracts).toEqual([
      { tokenId: 'usdc', contractId: TAB_USDC },
      { tokenId: 'xlm', contractId: TAB_XLM },
    ])
    expect(tokenOfEvent(contracts, TAB_USDC)).toBe('usdc')
    expect(tokenOfEvent(contracts, TAB_XLM)).toBe('xlm')
    expect(indexedTabContracts(one)).toEqual([
      { tokenId: 'xlm', contractId: TAB_XLM },
    ])
  })

  it('an event of any other contract is of no token', () => {
    const contracts = indexedTabContracts(two)
    for (const other of [
      OTHER_TAB,
      NATIVE,
      USDC,
      '',
      'constructor',
      '__proto__',
      TAB_XLM.toLowerCase(),
      `${TAB_XLM} `,
    ]) {
      expect(tokenOfEvent(contracts, other), other).toBe(null)
    }
    expect(tokenOfEvent([], TAB_XLM)).toBe(null)
  })
})
