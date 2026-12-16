/**
 * The deployment's tokens as the ledger reads them
 * (`convex/lib/chain/tokens.ts`): one balance contract reads as before
 * tokens, a list gives each token its contract, a row's token is its
 * contract's, and a tip request without a token keeps its meaning.
 */
import { describe, expect, it } from 'vitest'
import { Asset, Networks } from '@stellar/stellar-sdk'
import {
  balanceContractIds,
  defaultToken,
  deploymentTokens,
  heldDeploymentTokens,
  requireTipToken,
  tokenOfRow,
} from '../../convex/lib/chain/tokens'

const TAB_XLM = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const TAB_USDC = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const OTHER = 'CDBOP4A7OWAYJZ7LTPG6BEDTRFZ5RDPXEEYIOTKSAAGZIJ6JE5Q5OPUW'
const NATIVE = Asset.native().contractId(Networks.TESTNET)
const USDC = new Asset(
  'USDC',
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
).contractId(Networks.TESTNET)

const base = {
  STELLAR_NETWORK: 'TESTNET',
  NETWORK_PASSPHRASE: Networks.TESTNET,
  CHAIN_EPOCH: 'testnet-tokens',
}
const one = { ...base, TAB_CONTRACT_ID: TAB_XLM, TOKEN_CONTRACT_ID: NATIVE }
const two = { ...one, BALANCE_CONTRACTS: `usdc:${TAB_USDC},xlm:${TAB_XLM}` }

function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    const data = (error as { data?: { code?: string } }).data
    return data?.code ?? String(error)
  }
  return 'no error'
}

describe('a deployment with one balance contract', () => {
  it('holds one token, the native asset, with no new setting', () => {
    expect(
      heldDeploymentTokens(one).map((t) => [t.id, t.balanceContract])
    ).toEqual([['xlm', TAB_XLM]])
    expect(balanceContractIds(one)).toEqual([TAB_XLM])
    expect(defaultToken(one)).toMatchObject({ id: 'xlm', sac: NATIVE })
    // The registry still lists the dollar token; nobody holds it here.
    expect(deploymentTokens(one).map((t) => [t.id, t.balanceContract])).toEqual(
      [
        ['usdc', null],
        ['xlm', TAB_XLM],
      ]
    )
  })

  it('reads a token contract the registry does not know as the native asset, as before tokens', () => {
    // Test kits and local networks use their own token contract.
    const tokens = deploymentTokens({ ...one, TOKEN_CONTRACT_ID: TAB_USDC })
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({
      id: 'xlm',
      sac: TAB_USDC,
      balanceContract: TAB_XLM,
      price: { kind: 'oracle', feed: 'xlm-usd' },
      issuer: null,
    })
    expect(
      defaultToken({ ...one, TOKEN_CONTRACT_ID: TAB_USDC })!.balanceContract
    ).toBe(TAB_XLM)
  })

  it('reads a registered dollar token contract as that token', () => {
    const env = { ...base, TAB_CONTRACT_ID: TAB_USDC, TOKEN_CONTRACT_ID: USDC }
    expect(heldDeploymentTokens(env).map((t) => t.id)).toEqual(['usdc'])
    expect(defaultToken(env)).toMatchObject({
      id: 'usdc',
      price: { kind: 'peg', usd: 1 },
    })
  })

  it('holds nothing when no contract is set', () => {
    expect(heldDeploymentTokens(base)).toEqual([])
    expect(balanceContractIds(base)).toEqual([])
    expect(defaultToken(base)).toBe(null)
  })
})

describe('a deployment with a contract per token', () => {
  it('gives each token its contract, dollar token first', () => {
    expect(
      heldDeploymentTokens(two).map((t) => [t.id, t.balanceContract])
    ).toEqual([
      ['usdc', TAB_USDC],
      ['xlm', TAB_XLM],
    ])
    expect(balanceContractIds(two)).toEqual([TAB_USDC, TAB_XLM])
  })

  it('keeps the meaning of a request with no token: the first contract’s token', () => {
    expect(defaultToken(two)!.id).toBe('xlm')
    expect(requireTipToken(undefined, two).id).toBe('xlm')
    expect(requireTipToken('xlm', two).balanceContract).toBe(TAB_XLM)
    expect(requireTipToken('usdc', two).balanceContract).toBe(TAB_USDC)
  })

  it('refuses settings that disagree or are malformed, and names no value', () => {
    const typo = `${TAB_USDC.slice(0, 55)}A`
    for (const env of [
      { ...one, BALANCE_CONTRACTS: `xlm:${TAB_USDC}` },
      { ...two, BALANCE_CONTRACTS: `usdc:${typo},xlm:${TAB_XLM}` },
      { ...two, BALANCE_CONTRACTS: `eurc:${TAB_USDC},xlm:${TAB_XLM}` },
      { ...two, BALANCE_CONTRACTS: `usdc:${TAB_XLM},xlm:${TAB_XLM}` },
    ]) {
      expect(codeOf(() => deploymentTokens(env))).toBe('CHAIN_CONFIG_INVALID')
    }
    try {
      deploymentTokens({ ...two, BALANCE_CONTRACTS: `usdc:${typo}` })
    } catch (error) {
      expect(JSON.stringify((error as { data: unknown }).data)).not.toContain(
        typo
      )
    }
  })
})

describe('the token of a ledger row', () => {
  it('is the token of the contract the row names', () => {
    const tokens = deploymentTokens(two)
    expect(tokenOfRow(tokens, { tabContractId: TAB_XLM })!.id).toBe('xlm')
    expect(tokenOfRow(tokens, { tabContractId: TAB_USDC })!.id).toBe('usdc')
    // A row of a contract no longer listed is of no token.
    expect(tokenOfRow(tokens, { tabContractId: OTHER })).toBe(null)
  })

  it('reads every row from before tokens as the first contract’s token, with no data step', () => {
    const before = deploymentTokens(one)
    const after = deploymentTokens(two)
    const row = { tabContractId: TAB_XLM }
    expect(tokenOfRow(before, row)!.id).toBe('xlm')
    expect(tokenOfRow(after, row)).toEqual(tokenOfRow(before, row))
  })
})

describe('the token of a tip request', () => {
  it('refuses a token the registry does not know, and one not held here', () => {
    expect(codeOf(() => requireTipToken('eurc', two))).toBe('TAB_TOKEN_UNKNOWN')
    expect(codeOf(() => requireTipToken('usdc', one))).toBe(
      'TAB_TOKEN_UNAVAILABLE'
    )
    expect(codeOf(() => requireTipToken(undefined, base))).toBe(
      'CHAIN_CONFIG_MISSING'
    )
  })

  it('refuses every id that is not one of the registry’s, whatever its shape', () => {
    for (const id of [
      '',
      'XLM',
      ' xlm',
      'xlm ',
      'usdc\n',
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      '0',
      TAB_USDC,
      USDC,
      'x'.repeat(5_000),
    ]) {
      expect(
        codeOf(() => requireTipToken(id, two)),
        JSON.stringify(id.slice(0, 20))
      ).toBe('TAB_TOKEN_UNKNOWN')
    }
    // Also where no balance contract is set at all: the id is judged first.
    expect(codeOf(() => requireTipToken('eurc', base))).toBe(
      'TAB_TOKEN_UNKNOWN'
    )
    // A contract address is not a token id: a client cannot name a contract.
    expect(codeOf(() => requireTipToken(TAB_XLM, two))).toBe(
      'TAB_TOKEN_UNKNOWN'
    )
  })

  it('runs the network guard first: no token is read for another network', () => {
    const mainnet = {
      ...two,
      STELLAR_NETWORK: 'PUBLIC',
      NETWORK_PASSPHRASE: Networks.PUBLIC,
    }
    for (const fn of [
      () => deploymentTokens(mainnet),
      () => requireTipToken('usdc', mainnet),
      () => defaultToken(mainnet),
    ]) {
      expect(String(codeOf(fn))).toMatch(/network|TESTNET|PUBLIC|mainnet/i)
    }
  })
})
