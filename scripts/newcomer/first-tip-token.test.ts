import { describe, expect, it, vi } from 'vitest'
import {
  FIRST_TIP_TOKEN_MESSAGE,
  NATIVE_TOKEN_BY_PASSPHRASE,
  checkFirstTipToken,
} from '@/lib/payments/tokenSetting'

/**
 * The first tip is priced in XLM (its press price is XLM's), so its switch
 * is on only with the network's native token: next.config.ts stops the
 * build, the dev server and `next start` otherwise.
 */

const TESTNET = 'Test SDF Network ; September 2015'
const NATIVE = NATIVE_TOKEN_BY_PASSPHRASE[TESTNET]!
const OTHER = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'

describe('the first-tip switch and the build token', () => {
  it('on with another token: the build stops with a clear error', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const network of [
      { NEXT_PUBLIC_NETWORK_PASSPHRASE: TESTNET },
      { NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET' },
    ])
      expect(() =>
        checkFirstTipToken({
          NEXT_PUBLIC_FIRST_TIP: 'passkey',
          NEXT_PUBLIC_TOKEN_CONTRACT_ID: OTHER,
          ...network,
        })
      ).toThrow(FIRST_TIP_TOKEN_MESSAGE)
    vi.restoreAllMocks()
  })

  it('on with the native token, named or not: the build goes on', () => {
    for (const token of [undefined, '', NATIVE])
      expect(() =>
        checkFirstTipToken({
          NEXT_PUBLIC_FIRST_TIP: 'passkey',
          NEXT_PUBLIC_TOKEN_CONTRACT_ID: token,
          NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
        })
      ).not.toThrow()
  })

  it('off: any token goes', () => {
    for (const on of [undefined, ''])
      expect(() =>
        checkFirstTipToken({
          NEXT_PUBLIC_FIRST_TIP: on,
          NEXT_PUBLIC_TOKEN_CONTRACT_ID: OTHER,
          NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
        })
      ).not.toThrow()
  })
})
