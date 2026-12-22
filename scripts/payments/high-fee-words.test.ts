/**
 * The words for a network fee far above normal (lib/payments/highFee.ts):
 * the amount at most two decimals, rounded up, with no trailing zeros, and
 * one sentence for each request it names.
 */
import { describe, expect, it } from 'vitest'
import {
  HIGH_FEE_TITLE,
  feeAmount,
  highFeeDetail,
  highFeeWords,
  keyOffFeeWords,
} from '@/lib/payments/highFee'

describe('the fee amount', () => {
  it.each([
    ['334912345', '33.5 XLM'],
    ['520710000', '52.08 XLM'],
    ['10000001', '1.01 XLM'],
    ['75200000', '7.52 XLM'],
    ['75100001', '7.52 XLM'],
    ['10000000', '1 XLM'],
    ['335000000', '33.5 XLM'],
    ['1', '0.01 XLM'],
    ['0', '0 XLM'],
    ['9990000000', '999 XLM'],
    ['9999999999', '1,000 XLM'],
    ['12345678900000', '1,234,567.89 XLM'],
  ])('%s stroops is %s', (stroops, words) => {
    expect(feeAmount(stroops)).toBe(words)
  })
})

describe('the sentence', () => {
  it.each([
    'this tip',
    'these tips',
    'turning on tips for this article',
    'moving this article’s tips',
    'collecting this article',
    'this request',
  ])('names %s', (what) => {
    expect(highFeeWords(what, '334912345')).toBe(
      `The Stellar testnet fee for ${what} is 33.5 XLM right now, far above normal. Nothing was sent. Try again later.`
    )
    expect(highFeeDetail(what, '334912345')).toBe(
      `The Stellar testnet fee for ${what} is 33.5 XLM right now. Nothing was sent. Try again later.`
    )
  })

  it('uses the network name it is given', () => {
    expect(highFeeWords('this tip', '10000001', 'Stellar mainnet')).toBe(
      'The Stellar mainnet fee for this tip is 1.01 XLM right now, far above normal. Nothing was sent. Try again later.'
    )
  })

  it('has one title for a place with a title and a detail', () => {
    expect(HIGH_FEE_TITLE).toBe('The network fee is far above normal')
  })

  it('says a key turned off in Quilltip is not yet recorded by the network', () => {
    expect(keyOffFeeWords('75200000')).toBe(
      'Quick tips are off for this device in Quilltip. Stellar testnet has not recorded it yet, because the fee is 7.52 XLM right now, far above normal. Try again later.'
    )
    expect(keyOffFeeWords('75200000', 'that')).toBe(
      'Quick tips are off for that device in Quilltip. Stellar testnet has not recorded it yet, because the fee is 7.52 XLM right now, far above normal. Try again later.'
    )
    expect(keyOffFeeWords('75200000')).not.toContain('Nothing was sent')
  })
})
