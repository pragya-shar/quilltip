/**
 * The plan for a further token's balance contract: its address salt, its
 * constructor values, the read-back, the setting it prints, and the
 * command's arguments. Nothing here uses a network or a key store.
 */
import { describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

import {
  activeTokens,
  heldTokens,
  registryFor,
  tokenById,
} from '../../lib/tokens/registry'
import {
  CORE_MIN_TIP,
  TAB_MAX_BALANCE,
  TAB_MIN_DEPOSIT,
} from './deploy-v2/config'
import type { DeployState } from './deploy-v2/state'
import { parseArgs } from './deploy-token-tab'
import {
  TokenTabPlanError,
  balanceContractsValue,
  configCheck,
  constructorArgs,
  planTokenTab,
  tokenContractChecks,
  tokenTabSalt,
  type TokenTabRecord,
} from './token-tab/plan'

const registry = registryFor('TESTNET')
const usdc = tokenById(registry, 'usdc')!
const xlm = tokenById(registry, 'xlm')!
const key = (n: number) =>
  Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(n))
const KEYS = {
  deployer: key(1).publicKey(),
  admin: key(2).publicKey(),
  pauser: key(3).publicKey(),
  upgrader: key(4).publicKey(),
  treasury: key(5).publicKey(),
  settler: key(6).publicKey(),
  acceptor: key(7).publicKey(),
}
const FIRST_TAB = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const NEW_TAB = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const COMMIT = 'a'.repeat(40)
const WASM = 'b'.repeat(64)

function deployed(over: Partial<DeployState> = {}): DeployState {
  return {
    version: 1,
    set: 'v3',
    network: 'TESTNET',
    passphrase: 'Test SDF Network ; September 2015',
    commit: COMMIT,
    keys: KEYS,
    nativeSac: xlm.sac,
    uploads: { tab: { wasmHash: WASM, tx: null } },
    contracts: { tab: { id: FIRST_TAB, salt: 'c'.repeat(64), tx: null } },
    ...over,
  }
}

describe('the plan', () => {
  it('uses the set roles, treasury and acceptor, and the token limits', () => {
    const plan = planTokenTab({ state: deployed(), token: usdc })
    expect(plan).toMatchObject({
      set: 'v3',
      wasmHash: WASM,
      commit: COMMIT,
      first: { contractId: FIRST_TAB, tokenContract: xlm.sac },
      roles: {
        admin: KEYS.admin,
        pauser: KEYS.pauser,
        upgrader: KEYS.upgrader,
        settler: KEYS.settler,
        treasury: KEYS.treasury,
      },
    })
    expect(plan.acceptorKeyHex).toBe(
      Buffer.from(key(7).rawPublicKey()).toString('hex')
    )
    expect(constructorArgs(plan)).toEqual([
      '--admin',
      KEYS.admin,
      '--pauser',
      KEYS.pauser,
      '--upgrader',
      KEYS.upgrader,
      '--settler',
      KEYS.settler,
      '--token',
      usdc.sac,
      '--treasury',
      KEYS.treasury,
      '--max_balance',
      '2000000000',
      '--min_deposit',
      '10000000',
      '--acceptor_key',
      plan.acceptorKeyHex,
    ])
    // No secret can be in the plan: the record holds addresses only.
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      expect(
        JSON.stringify(plan, (_, v) => (typeof v === 'bigint' ? `${v}` : v))
      ).not.toContain(key(n).secret())
    }
  })

  it('gives each token and each commit its own address salt', () => {
    const a = tokenTabSalt('v3', 'usdc', COMMIT)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(tokenTabSalt('v3', 'usdc', COMMIT)).toBe(a)
    expect(tokenTabSalt('v3', 'eurc', COMMIT)).not.toBe(a)
    expect(tokenTabSalt('integration', 'usdc', COMMIT)).not.toBe(a)
    expect(tokenTabSalt('v3', 'usdc', 'd'.repeat(40))).not.toBe(a)
    expect(planTokenTab({ state: deployed(), token: usdc }).salt).toBe(a)
  })

  it('refuses the token the first balance contract already holds', () => {
    expect(() => planTokenTab({ state: deployed(), token: xlm })).toThrow(
      /first balance contract/
    )
  })

  it('refuses a set that is not fully deployed, or another network', () => {
    for (const missing of [
      { keys: undefined },
      { uploads: undefined },
      { contracts: undefined },
      { nativeSac: undefined },
      { commit: undefined },
      { keys: { ...KEYS, settler: '' } },
      { keys: { ...KEYS, acceptor: 'not a key' } },
    ] as Partial<DeployState>[]) {
      expect(() =>
        planTokenTab({ state: deployed(missing), token: usdc })
      ).toThrow(TokenTabPlanError)
    }
    expect(() =>
      planTokenTab({ state: deployed({ network: 'LOCAL' }), token: usdc })
    ).toThrow(/TESTNET token/)
  })
})

describe('the read-back', () => {
  const plan = planTokenTab({ state: deployed(), token: usdc })
  const config = {
    acceptor_keys: [plan.acceptorKeyHex],
    max_balance: '2000000000',
    min_deposit: '10000000',
    token: usdc.sac,
    treasury: KEYS.treasury,
  }

  it('passes on the planned config, in any key order', () => {
    expect(configCheck(plan, config).ok).toBe(true)
    expect(
      configCheck(plan, Object.fromEntries(Object.entries(config).reverse())).ok
    ).toBe(true)
  })

  it('fails on another token, treasury, limit or acceptor key', () => {
    for (const wrong of [
      { token: xlm.sac },
      { treasury: KEYS.admin },
      { max_balance: '10000000000' },
      { min_deposit: '1' },
      { acceptor_keys: [] },
      { acceptor_keys: [plan.acceptorKeyHex, 'e'.repeat(64)] },
    ]) {
      expect(configCheck(plan, { ...config, ...wrong }).ok).toBe(false)
    }
    expect(configCheck(plan, null).ok).toBe(false)
  })

  it('checks the token contract is the registered asset', () => {
    const ok = tokenContractChecks(usdc, {
      decimals: 7,
      name: `USDC:${usdc.issuer}`,
    })
    expect(ok.every((c) => c.ok)).toBe(true)
    expect(
      tokenContractChecks(usdc, { decimals: 6, name: `USDC:${usdc.issuer}` })
        .filter((c) => !c.ok)
        .map((c) => c.name)
    ).toEqual(['usdc.decimals'])
    // The same code from another issuer is another asset.
    expect(
      tokenContractChecks(usdc, {
        decimals: 7,
        name: `USDC:${KEYS.admin}`,
      }).every((c) => c.ok)
    ).toBe(false)
    expect(
      tokenContractChecks(xlm, { decimals: 7, name: 'native' }).every(
        (c) => c.ok
      )
    ).toBe(true)
  })
})

describe('the setting it prints', () => {
  const rec = (over: Partial<TokenTabRecord> = {}): TokenTabRecord => ({
    tokenId: 'usdc',
    tokenContract: usdc.sac,
    id: NEW_TAB,
    salt: 'f'.repeat(64),
    wasmHash: WASM,
    commit: COMMIT,
    tx: null,
    verify: { at: '2026-01-01T00:00:00.000Z', checks: [], ok: true },
    ...over,
  })
  const first = { contractId: FIRST_TAB, tokenContract: xlm.sac }

  it('lists the first contract and each checked token, and the app reads it back', () => {
    const value = balanceContractsValue({
      registry,
      first,
      recorded: { usdc: rec() },
    })
    expect(value).toBe(`usdc:${NEW_TAB},xlm:${FIRST_TAB}`)
    expect(
      heldTokens(
        activeTokens({ network: 'TESTNET', balanceContracts: value })
      ).map((t) => [t.id, t.balanceContract])
    ).toEqual([
      ['usdc', NEW_TAB],
      ['xlm', FIRST_TAB],
    ])
    // It agrees with the single settings the set already has.
    expect(() =>
      activeTokens({
        network: 'TESTNET',
        balanceContracts: value,
        tabContractId: FIRST_TAB,
        tokenContractId: xlm.sac,
      })
    ).not.toThrow()
  })

  it('leaves out a contract whose read-back failed or whose token changed', () => {
    const cases: Array<Record<string, TokenTabRecord>> = [
      {},
      { usdc: rec({ verify: { at: '', checks: [], ok: false } }) },
      { usdc: rec({ tokenContract: xlm.sac }) },
    ]
    for (const recorded of cases) {
      expect(balanceContractsValue({ registry, first, recorded })).toBe(
        `xlm:${FIRST_TAB}`
      )
    }
  })
})

describe('registry and deployment values', () => {
  it('keeps the native limits equal to the main deployment values', () => {
    expect(xlm.balance.maxBalance).toBe(TAB_MAX_BALANCE)
    expect(xlm.balance.minDeposit).toBe(TAB_MIN_DEPOSIT)
    expect(xlm.minTip).toBe(CORE_MIN_TIP)
  })
})

describe('arguments', () => {
  it('sends nothing unless --submit is given', () => {
    expect(
      parseArgs(['--set', 'v3', '--token', 'usdc', '--keys-dir', '/k'])
    ).toEqual({
      set: 'v3',
      token: 'usdc',
      keysDir: '/k',
      submit: false,
      stateFile: undefined,
    })
    expect(
      parseArgs(['--submit', '--set=v3', '--token=usdc', '--keys-dir=/k'])
        .submit
    ).toBe(true)
  })

  it('refuses an unknown set, a malformed token id and stray arguments', () => {
    for (const argv of [
      ['--token', 'usdc', '--keys-dir', '/k'],
      ['--set', 'mainnet', '--token', 'usdc', '--keys-dir', '/k'],
      ['--set', 'v3', '--keys-dir', '/k'],
      ['--set', 'v3', '--token', 'USDC', '--keys-dir', '/k'],
      ['--set', 'v3', '--token', 'usdc'],
      ['--set', 'v3', '--token', 'usdc', '--keys-dir', '/k', 'extra'],
      ['--set', 'v3', '--token', 'usdc', '--keys-dir', '/k', '--commit', 'x'],
      ['--set', 'v3', '--token', '--submit', '--keys-dir', '/k'],
    ]) {
      expect(() => parseArgs(argv), argv.join(' ')).toThrow(/Usage/)
    }
  })
})
