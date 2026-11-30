/**
 * The token a balance tip moves (lib/payments/tokenSetting.ts): the
 * network's native asset contract, committed per network and derived here
 * again from each passphrase; an optional override that must be a contract
 * id; and the build check for a malformed override.
 */
import { Asset, Networks, StrKey } from '@stellar/stellar-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_TOKEN_BY_PASSPHRASE,
  buildTokenContractId,
  checkTokenSetting,
  tokenContractIdFor,
} from '@/lib/payments/tokenSetting'

const OVERRIDE = 'CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ'

afterEach(() => vi.unstubAllEnvs())

describe('the committed native token per network', () => {
  it('is the id the SDK derives from each passphrase, for every network listed', () => {
    for (const passphrase of [
      Networks.TESTNET,
      Networks.PUBLIC,
      Networks.STANDALONE,
    ])
      expect(NATIVE_TOKEN_BY_PASSPHRASE[passphrase]).toBe(
        Asset.native().contractId(passphrase)
      )
    expect(Object.keys(NATIVE_TOKEN_BY_PASSPHRASE)).toHaveLength(3)
  })

  it('applies with no override; an unknown network has none', () => {
    expect(tokenContractIdFor(Networks.TESTNET, undefined)).toBe(
      Asset.native().contractId(Networks.TESTNET)
    )
    expect(tokenContractIdFor(Networks.TESTNET, '  ')).toBe(
      Asset.native().contractId(Networks.TESTNET)
    )
    expect(tokenContractIdFor('Some other network', undefined)).toBeUndefined()
    expect(tokenContractIdFor(undefined, undefined)).toBeUndefined()
  })

  it('is found from the network name when the build names no passphrase', () => {
    vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', '')
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'TESTNET')
    vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
    expect(buildTokenContractId()).toBe(
      Asset.native().contractId(Networks.TESTNET)
    )
  })
})

describe('the override', () => {
  it('replaces the native token when it is a contract id', () => {
    expect(tokenContractIdFor(Networks.TESTNET, OVERRIDE)).toBe(OVERRIDE)
    expect(tokenContractIdFor(Networks.TESTNET, ` ${OVERRIDE} `)).toBe(OVERRIDE)
  })

  it('leaves no token at all when it is malformed: tips are refused', () => {
    for (const bad of [
      'xlm',
      OVERRIDE.toLowerCase(),
      `G${OVERRIDE.slice(1)}`,
      OVERRIDE.slice(0, -1),
    ])
      expect(tokenContractIdFor(Networks.TESTNET, bad)).toBeUndefined()
  })

  it('stops the build for an id that looks right but fails the SDK’s checksum', () => {
    const native = Asset.native().contractId(Networks.TESTNET)
    const bad = native.slice(0, -1) + (native.at(-1) === 'A' ? 'B' : 'A')
    expect(() =>
      checkTokenSetting({ NEXT_PUBLIC_TOKEN_CONTRACT_ID: bad }, (id) =>
        StrKey.isValidContract(id)
      )
    ).toThrow(/NEXT_PUBLIC_TOKEN_CONTRACT_ID/)
    expect(() =>
      checkTokenSetting({ NEXT_PUBLIC_TOKEN_CONTRACT_ID: native }, (id) =>
        StrKey.isValidContract(id)
      )
    ).not.toThrow()
  })

  it('stops the build when set and malformed, and only then', () => {
    expect(() =>
      checkTokenSetting({ NEXT_PUBLIC_TOKEN_CONTRACT_ID: 'xlm' })
    ).toThrow(/NEXT_PUBLIC_TOKEN_CONTRACT_ID/)
    expect(() => checkTokenSetting({})).not.toThrow()
    expect(() =>
      checkTokenSetting({ NEXT_PUBLIC_TOKEN_CONTRACT_ID: '' })
    ).not.toThrow()
    expect(() =>
      checkTokenSetting({ NEXT_PUBLIC_TOKEN_CONTRACT_ID: OVERRIDE })
    ).not.toThrow()
  })
})
