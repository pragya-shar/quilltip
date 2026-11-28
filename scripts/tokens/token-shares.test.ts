import { describe, expect, it } from 'vitest'
import {
  addTokenAmount,
  feeOf,
  shareOf,
  tokenAmount,
} from '../../convex/lib/chain/tokenShares'
import { netOf } from '../../convex/lib/chain/tabLedger'
import { toBaseUnits } from '../../lib/tokens/amounts'
import { registryFor, tokenById } from '../../lib/tokens/registry'

const usdc = tokenById(registryFor('TESTNET'), 'usdc')!
const A = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const B = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
/** A contract address no figure is kept under. */
const OTHER = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

describe('the split inside a token', () => {
  it('is the ledger’s rule: the writer’s part of a cumulative amount', () => {
    for (const x of [
      0, 1, 39, 40, 399, 1_000_000, 9_999_999, 123_456_789_012,
    ]) {
      const big = BigInt(x)
      expect(big - feeOf(big)).toBe(netOf(big))
    }
  })

  it('pays 97.5 and 2.5 exactly for every whole-cent tip in a dollar token', () => {
    for (let cents = 1; cents <= 2_000; cents++) {
      const gross = toBaseUnits(cents, usdc)
      const s = shareOf(BigInt(0), gross)
      expect(s.fee * BigInt(40)).toBe(gross)
      expect(s.net + s.fee).toBe(gross)
    }
  })

  it('never drifts over a pair’s settlements, however the amount is cut', () => {
    const total = BigInt(1_234_567_891)
    for (const steps of [1, 2, 7, 64, 256]) {
      let paid = BigInt(0)
      let fee = BigInt(0)
      let net = BigInt(0)
      for (let i = 1; i <= steps; i++) {
        const after = (total * BigInt(i)) / BigInt(steps)
        const s = shareOf(paid, after)
        expect(s.gross).toBe(after - paid)
        fee += s.fee
        net += s.net
        paid = after
      }
      expect(fee).toBe(feeOf(total))
      expect(net).toBe(netOf(total))
    }
  })

  it('refuses a paid amount that falls', () => {
    expect(() => shareOf(BigInt(5), BigInt(4))).toThrow(RangeError)
    expect(() => shareOf(BigInt(-1), BigInt(4))).toThrow(RangeError)
  })
})

describe('tokens are never added in base units', () => {
  it('because adding first would change the fee', () => {
    // 399 units in each of two tokens: a fee of 9 in each. Added first, the
    // fee would be 19: one unit taken from a writer by rounding alone.
    const each = BigInt(399)
    expect(feeOf(each) + feeOf(each)).toBe(BigInt(18))
    expect(feeOf(each + each)).toBe(BigInt(19))
  })

  it('keeps one figure per token contract and touches no other', () => {
    let totals = addTokenAmount(undefined, A, BigInt(399))
    totals = addTokenAmount(totals, B, BigInt(399))
    totals = addTokenAmount(totals, A, BigInt(1))
    expect(totals).toEqual({ [A]: '400', [B]: '399' })
    expect(tokenAmount(totals, A)).toBe(BigInt(400))
    expect(tokenAmount(totals, OTHER)).toBe(BigInt(0))
    expect(tokenAmount(undefined, A)).toBe(BigInt(0))
    // The input is not changed.
    const frozen = Object.freeze({ [A]: '5' })
    expect(addTokenAmount(frozen, B, BigInt(2))).toEqual({ [A]: '5', [B]: '2' })
    expect(frozen).toEqual({ [A]: '5' })
  })

  it('keeps a figure only under a contract address, never under a name every object has', () => {
    const totals = { [A]: '7' }
    for (const key of [
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
      'valueOf',
      '',
      'xlm',
      'C-unknown',
      A.toLowerCase(),
      `${A} `,
      A.slice(0, 55),
    ]) {
      for (const from of [totals, {}, undefined]) {
        expect(() => tokenAmount(from, key), key).toThrow(RangeError)
        expect(() => addTokenAmount(from, key, BigInt(1)), key).toThrow(
          RangeError
        )
      }
    }
    for (const key of [null, undefined, 7, {}, ['x']]) {
      expect(() => tokenAmount(totals, key as never)).toThrow(RangeError)
      expect(() => addTokenAmount(totals, key as never, BigInt(1))).toThrow(
        RangeError
      )
    }
    // Nothing was written to the record or to every object.
    expect(totals).toEqual({ [A]: '7' })
    expect(({} as Record<string, unknown>).xlm).toBe(undefined)
    expect(Object.getPrototypeOf(totals)).toBe(Object.prototype)
  })

  it('reads only the record’s own entries', () => {
    // A figure on the prototype is not this record's figure.
    const inherited = Object.create({ [A]: '99' }) as Record<string, string>
    expect(tokenAmount(inherited, A)).toBe(BigInt(0))
    expect(addTokenAmount(inherited, A, BigInt(1))).toEqual({ [A]: '1' })
  })

  it('lets a figure fall, and never below zero', () => {
    const totals = addTokenAmount({ [A]: '10' }, A, BigInt(-10))
    expect(totals).toEqual({ [A]: '0' })
    expect(() => addTokenAmount(totals, A, BigInt(-1))).toThrow(RangeError)
  })
})
