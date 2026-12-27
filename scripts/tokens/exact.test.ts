import { describe, expect, it } from 'vitest'
import { formatTokenAmount } from '../../lib/payments/money'
import {
  formatExactAmount,
  NO_ASSET_NAME,
  type AmountAsset,
} from '../../lib/tokens/exact'
import { registryFor } from '../../lib/tokens/registry'

const AMOUNTS = ['0', '1', '975', '10000000', '28571428', '1234567890123']

describe('an exact amount', () => {
  it('in XLM reads as every other XLM amount', () => {
    for (const base of AMOUNTS)
      expect(formatExactAmount(base, 'XLM')).toBe(formatTokenAmount(base))
    expect(formatExactAmount('28571428', 'XLM')).toBe('2.8571428 XLM')
  })

  it('names every asset of the registry', () => {
    const tokens = registryFor('TESTNET')
    expect(tokens.map((t) => t.code).sort()).toEqual(['USDC', 'XLM'])
    for (const { code, decimals } of tokens) {
      const one = String(BigInt(10) ** BigInt(decimals))
      expect(formatExactAmount(one, code as AmountAsset)).toBe(`1 ${code}`)
    }
    expect(formatExactAmount('5000000', 'USDC')).toBe('0.5 USDC')
    expect(formatExactAmount('1', 'USDC')).toBe('0.0000001 USDC')
  })

  it('has a sentence and no figure for an asset without a name here', () => {
    expect(NO_ASSET_NAME).toBe('Not shown. Quilltip does not know this asset.')
    for (const asset of [null, undefined, 'EURC', '']) {
      const text = formatExactAmount('5000000', asset as AmountAsset)
      expect(text).toBe(NO_ASSET_NAME)
      expect(text).not.toMatch(/[0-9]|XLM|USDC/)
    }
  })
})
