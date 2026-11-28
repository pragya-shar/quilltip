import { describe, expect, it } from 'vitest'
import { Asset, Networks, StrKey } from '@stellar/stellar-sdk'
import {
  TokenConfigError,
  activeTokens,
  heldTokens,
  looksLikeContractId,
  nativeEntry,
  parseBalanceContracts,
  registryFor,
  tokenByBalanceContract,
  tokenById,
  tokenBySac,
} from '../../lib/tokens/registry'

const TAB_XLM = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const TAB_USDC = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const testnet = registryFor('TESTNET')
const xlm = tokenById(testnet, 'xlm')!
const usdc = tokenById(testnet, 'usdc')!

describe('registry entries', () => {
  it('names each token contract the network derives for its asset', () => {
    for (const t of testnet) {
      const asset = t.issuer ? new Asset(t.code, t.issuer) : Asset.native()
      expect(t.sac).toBe(asset.contractId(Networks.TESTNET))
      expect(StrKey.isValidContract(t.sac)).toBe(true)
      if (t.issuer) {
        expect(StrKey.isValidEd25519PublicKey(t.issuer)).toBe(true)
      }
    }
  })

  it('has unique ids and token contracts, lowercase ids, and seven decimals', () => {
    expect(new Set(testnet.map((t) => t.id)).size).toBe(testnet.length)
    expect(new Set(testnet.map((t) => t.sac)).size).toBe(testnet.length)
    for (const t of testnet) {
      expect(t.id).toMatch(/^[a-z][a-z0-9-]*$/)
      expect(t.decimals).toBe(7)
      expect(t.network).toBe('TESTNET')
      expect(t.balance.minDeposit > BigInt(0)).toBe(true)
      expect(t.balance.maxBalance > t.balance.minDeposit).toBe(true)
      expect(t.minTip > BigInt(0)).toBe(true)
    }
  })

  it('lists the dollar token first and marks only it as pegged', () => {
    expect(testnet.map((t) => t.id)).toEqual(['usdc', 'xlm'])
    expect(usdc.price).toEqual({ kind: 'peg', usd: 1 })
    expect(xlm.price).toEqual({ kind: 'oracle', feed: 'xlm-usd' })
    expect(xlm.issuer).toBe(null)
    expect(xlm.homeDomain).toBe(null)
    expect(usdc.homeDomain).toBe('centre.io')
  })

  it('keeps the native limits the balance contract is deployed with', () => {
    expect(xlm.balance).toEqual({
      maxBalance: BigInt(10_000_000_000),
      minDeposit: BigInt(10_000_000),
    })
    expect(xlm.minTip).toBe(BigInt(1_000_000))
  })

  it('has no entries of its own for a local network', () => {
    expect(registryFor('LOCAL')).toEqual([])
    expect(nativeEntry('LOCAL', TAB_USDC)).toMatchObject({
      id: 'xlm',
      network: 'LOCAL',
      sac: TAB_USDC,
      issuer: null,
    })
  })
})

describe('BALANCE_CONTRACTS', () => {
  it('parses pairs in any order, with spaces and a trailing comma', () => {
    expect(parseBalanceContracts(undefined).size).toBe(0)
    expect(parseBalanceContracts('  ').size).toBe(0)
    expect([
      ...parseBalanceContracts(` xlm : ${TAB_XLM} ,usdc:${TAB_USDC},`),
    ]).toEqual([
      ['xlm', TAB_XLM],
      ['usdc', TAB_USDC],
    ])
  })

  it('refuses a malformed item, a repeated token and a shared contract', () => {
    const bad = [
      TAB_XLM,
      `XLM:${TAB_XLM}`,
      `xlm=${TAB_XLM}`,
      'xlm:',
      'xlm:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      `xlm:${TAB_XLM.slice(0, 55)}`,
      `xlm:${TAB_XLM},xlm:${TAB_USDC}`,
      `xlm:${TAB_XLM},usdc:${TAB_XLM}`,
    ]
    for (const raw of bad) {
      expect(() => parseBalanceContracts(raw), raw).toThrow(TokenConfigError)
    }
  })

  it('never echoes a rejected value', () => {
    const secretLike = 'SB' + 'A'.repeat(54)
    try {
      parseBalanceContracts(`xlm:${secretLike}`)
      throw new Error('accepted')
    } catch (error) {
      expect(String(error)).not.toContain(secretLike)
      expect(String(error)).toContain('xlm')
    }
  })

  it('takes a stricter check from the caller', () => {
    const typo = `${TAB_XLM.slice(0, 55)}A`
    expect(looksLikeContractId(typo)).toBe(true)
    expect(StrKey.isValidContract(typo)).toBe(false)
    expect(() =>
      parseBalanceContracts(`xlm:${typo}`, {
        isContractId: StrKey.isValidContract,
      })
    ).toThrow(/xlm is not a contract address/)
  })
})

describe('tokens of a deployment', () => {
  it('gives each listed token its balance contract', () => {
    const tokens = activeTokens({
      network: 'TESTNET',
      balanceContracts: `xlm:${TAB_XLM},usdc:${TAB_USDC}`,
    })
    expect(tokens.map((t) => [t.id, t.balanceContract])).toEqual([
      ['usdc', TAB_USDC],
      ['xlm', TAB_XLM],
    ])
    expect(tokenByBalanceContract(tokens, TAB_USDC)!.id).toBe('usdc')
    expect(tokenByBalanceContract(tokens, TAB_XLM)!.id).toBe('xlm')
    expect(tokenByBalanceContract(tokens, xlm.sac)).toBe(null)
    expect(tokenBySac(tokens, usdc.sac)!.id).toBe('usdc')
    expect(tokenById(tokens, 'eurc')).toBe(null)
  })

  it('keeps a registry token without a contract, and holds no balance in it', () => {
    const tokens = activeTokens({
      network: 'TESTNET',
      balanceContracts: `xlm:${TAB_XLM}`,
    })
    expect(tokens.map((t) => [t.id, t.balanceContract])).toEqual([
      ['usdc', null],
      ['xlm', TAB_XLM],
    ])
    expect(heldTokens(tokens).map((t) => t.id)).toEqual(['xlm'])
  })

  it('reads a one-contract deployment from the single settings', () => {
    const byToken = activeTokens({
      network: 'TESTNET',
      tabContractId: TAB_XLM,
      tokenContractId: xlm.sac,
    })
    const byDefault = activeTokens({
      network: 'TESTNET',
      tabContractId: TAB_XLM,
    })
    for (const tokens of [byToken, byDefault]) {
      expect(heldTokens(tokens).map((t) => [t.id, t.balanceContract])).toEqual([
        ['xlm', TAB_XLM],
      ])
    }
    // The one contract may hold the dollar token instead.
    expect(
      heldTokens(
        activeTokens({
          network: 'TESTNET',
          tabContractId: TAB_USDC,
          tokenContractId: usdc.sac,
        })
      ).map((t) => t.id)
    ).toEqual(['usdc'])
    // Nothing configured: the registry, and no balance anywhere.
    expect(heldTokens(activeTokens({ network: 'TESTNET' }))).toEqual([])
  })

  it('refuses settings that disagree', () => {
    expect(() =>
      activeTokens({
        network: 'TESTNET',
        balanceContracts: `xlm:${TAB_XLM},usdc:${TAB_USDC}`,
        tabContractId: TAB_USDC,
        tokenContractId: xlm.sac,
      })
    ).toThrow(/different contracts/)
    expect(() =>
      activeTokens({
        network: 'TESTNET',
        balanceContracts: `eurc:${TAB_USDC}`,
      })
    ).toThrow(/eurc is not a token of this network/)
    expect(() =>
      activeTokens({
        network: 'TESTNET',
        tabContractId: TAB_XLM,
        tokenContractId: TAB_USDC,
      })
    ).toThrow(/TOKEN_CONTRACT_ID/)
    // The list and the single settings may both be present when they agree.
    expect(
      heldTokens(
        activeTokens({
          network: 'TESTNET',
          balanceContracts: `xlm:${TAB_XLM},usdc:${TAB_USDC}`,
          tabContractId: TAB_XLM,
          tokenContractId: xlm.sac,
        })
      )
    ).toHaveLength(2)
  })

  it('gives a local network its native asset from the single settings', () => {
    const sac = Asset.native().contractId(Networks.STANDALONE)
    const tokens = activeTokens({
      network: 'LOCAL',
      tabContractId: TAB_XLM,
      tokenContractId: sac,
    })
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({
      id: 'xlm',
      network: 'LOCAL',
      sac,
      balanceContract: TAB_XLM,
    })
    expect(activeTokens({ network: 'LOCAL' })).toEqual([])
  })
})
