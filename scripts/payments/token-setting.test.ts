/**
 * The build's token setting (lib/payments/tokenSetting.ts): with tips on, a
 * missing or malformed token contract id stops the build; in the browser it
 * reads as none, and the signer then refuses every balance tip.
 */
import { describe, expect, it } from 'vitest'
import {
  checkTokenSetting,
  tokenContractIdOf,
} from '@/lib/payments/tokenSetting'

const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const TAB = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'

describe('the token setting', () => {
  it('is a contract id, or none', () => {
    expect(tokenContractIdOf(TOKEN)).toBe(TOKEN)
    expect(tokenContractIdOf(` ${TOKEN} `)).toBe(TOKEN)
    for (const bad of [
      undefined,
      '',
      'xlm',
      TOKEN.toLowerCase(),
      `G${TOKEN.slice(1)}`,
      TOKEN.slice(0, -1),
    ])
      expect(tokenContractIdOf(bad)).toBeUndefined()
  })

  it('stops a build with tips on and no valid token', () => {
    expect(() =>
      checkTokenSetting({ NEXT_PUBLIC_TAB_CONTRACT_ID: TAB })
    ).toThrow(/NEXT_PUBLIC_TOKEN_CONTRACT_ID/)
    expect(() =>
      checkTokenSetting({
        NEXT_PUBLIC_TAB_CONTRACT_ID: TAB,
        NEXT_PUBLIC_TOKEN_CONTRACT_ID: 'xlm',
      })
    ).toThrow(/NEXT_PUBLIC_TOKEN_CONTRACT_ID/)
  })

  it('lets a build with tips on and a valid token, or with tips off, through', () => {
    expect(() =>
      checkTokenSetting({
        NEXT_PUBLIC_TAB_CONTRACT_ID: TAB,
        NEXT_PUBLIC_TOKEN_CONTRACT_ID: TOKEN,
      })
    ).not.toThrow()
    expect(() => checkTokenSetting({})).not.toThrow()
  })
})
