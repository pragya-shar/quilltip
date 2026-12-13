import { describe, expect, it } from 'vitest'
import {
  collectiblePercent,
  collectibleWords,
  type CollectibleProgress,
} from '@/lib/drafts/collectible'

const OWN = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const OTHER = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
const GOAL = '1000000000'

const ok = <T>(data: T) => ({ status: 'success' as const, data })
const pending = { status: 'pending' as const }
const error = { status: 'error' as const }
const notMinted = ok({ state: 'NOT_MINTED', ownerAddress: null })
const minted = (ownerAddress: string | null) =>
  ok({ state: 'MINTED', ownerAddress })

const at = (
  state: CollectibleProgress['state'],
  counted: string | null = null,
  threshold: string | null = null
) => ok({ state, counted, threshold })

const row = (
  progress: Parameters<typeof collectibleWords>[0]['progress'],
  record: Parameters<typeof collectibleWords>[0]['record'] = notMinted,
  holderName: string | null = null
) => collectibleWords({ progress, record, ownAddress: OWN, holderName })

const today = { figure: null, lines: ['No collectible yet.'], holder: null }
const zero = {
  figure: null,
  lines: ['No collectible yet.', 'It creates itself when tips reach its goal.'],
  holder: null,
}

describe('the percentage', () => {
  it('rounds down in whole numbers', () => {
    expect(collectiblePercent('420000000', GOAL)).toBe(42)
    expect(collectiblePercent('429999999', GOAL)).toBe(42)
    expect(collectiblePercent('9999999', GOAL)).toBe(0)
    expect(collectiblePercent('10000000', GOAL)).toBe(1)
  })

  it('is 100 only from the threshold up', () => {
    expect(collectiblePercent('999999999', GOAL)).toBe(99)
    expect(collectiblePercent(GOAL, GOAL)).toBe(100)
    expect(collectiblePercent('5000000000', GOAL)).toBe(100)
  })

  it('stays exact where a floating-point number would not', () => {
    // As numbers, both totals equal the goal.
    const goal = '170141183460469231731687303715884105727'
    const oneShort = '170141183460469231731687303715884105726'
    expect(Number(oneShort)).toBe(Number(goal))
    expect(collectiblePercent(oneShort, goal)).toBe(99)
    expect(collectiblePercent(goal, goal)).toBe(100)
  })

  it.each([
    ['0', GOAL],
    [null, GOAL],
    ['420000000', null],
    [null, null],
    ['420000000', '0'],
    ['-5', GOAL],
    ['4.2', GOAL],
    ['1e9', GOAL],
    ['', GOAL],
    [' 42', GOAL],
    ['0x10', GOAL],
    ['420000000', 'NaN'],
    ['420000000', '-1'],
  ])('is no number for %j of %j, and the row says the zero words', (c, t) => {
    expect(collectiblePercent(c, t)).toBeNull()
    expect(row(at('counting', c, t))).toEqual(zero)
  })
})

describe('the collectible row', () => {
  it('counts', () => {
    expect(row(at('counting', '420000000', GOAL))).toEqual({
      figure: '42% of the tips it needs',
      lines: ['It creates itself at 100%.'],
      holder: null,
    })
    expect(row(at('counting', '1', GOAL))).toEqual({
      figure: 'Less than 1% of the tips it needs',
      lines: ['It creates itself at 100%.'],
      holder: null,
    })
    expect(row(at('counting', GOAL, GOAL))).toEqual({
      figure: '100% of the tips it needs',
      lines: ['It will be created soon.'],
      holder: null,
    })
  })

  it('says the same live lines for two percentages', () => {
    const lines = (counted: string) => {
      const words = row(at('counting', counted, GOAL))
      return words && words !== 'pending' ? words.lines : null
    }
    expect(lines('10')).toEqual(lines('420000000'))
    expect(lines('420000000')).toEqual(lines('999999999'))
    expect(lines('999999999')).not.toEqual(lines(GOAL))
    expect(lines('0')).not.toEqual(lines('10'))
  })

  it('is being created, or waits on a check, with no figure', () => {
    expect(row(at('creating', GOAL, GOAL))).toEqual({
      figure: null,
      lines: [
        'It is being created on Stellar testnet.',
        'There is nothing for you to do.',
      ],
      holder: null,
    })
    expect(row(at('held', '420000000', GOAL))).toEqual({
      figure: null,
      lines: [
        'Waiting on a check by the Quilltip team.',
        'Your tips are not affected.',
      ],
      holder: null,
    })
  })

  it('names the holder, whatever the progress answers', () => {
    for (const progress of [at('created'), at('creating'), error, pending]) {
      expect(row(progress, minted(OWN))).toEqual({
        figure: null,
        lines: ['Held by you', 'on Stellar testnet'],
        holder: OWN,
      })
    }
    expect(row(at('created'), minted(OTHER), ' Ama Mensah ')).toMatchObject({
      lines: ['Held by Ama Mensah', 'on Stellar testnet'],
      holder: OTHER,
    })
    expect(row(at('created'), minted(OTHER), '  ')).toMatchObject({
      lines: ['Held by CAAA…BSC4', 'on Stellar testnet'],
    })
    expect(row(at('created'), minted(null))).toMatchObject({
      lines: ['Holder not recorded yet.'],
      holder: null,
    })
  })

  it('created, before the record names the holder', () => {
    expect(row(at('created'), pending)).toBe('pending')
    expect(row(at('created'))).toEqual(row(at('creating')))
    expect(row(at('created'), error)).toMatchObject({
      lines: ['Created', 'on Stellar testnet'],
    })
  })

  it('reads as it does without progress when that is off, late, refused or not yours', () => {
    for (const progress of [at('off'), pending, error, ok(null)]) {
      expect(row(progress)).toEqual(today)
      expect(
        row(progress, ok({ state: 'NOT_REGISTERED', ownerAddress: null }))
      ).toEqual(today)
      expect(row(progress, pending)).toBe('pending')
      expect(row(progress, error)).toBeNull()
      expect(
        row(progress, ok({ state: 'DISABLED', ownerAddress: null }))
      ).toBeNull()
    }
  })
})
