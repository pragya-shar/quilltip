// How an account can add money: one rule for the balance page and the tip
// bar, so the two never say different things.
import { describe, expect, it } from 'vitest'
import { addMoneyWay, dockAddMoney } from '@/lib/pocket/addMoneyWay'

const practice = (grantWaiting = false) => ({
  holds: 'practice' as const,
  practice: { started: true, keyHere: true, grantsOn: true, grantWaiting },
})

describe('addMoneyWay', () => {
  it('only practice money: later, whatever the account kind', () => {
    for (const passkey of [true, false, null])
      expect(addMoneyWay(practice(), passkey)).toBe('later')
  })

  it('practice money on its way: said so', () => {
    expect(addMoneyWay(practice(true), true)).toBe('on-its-way')
  })

  it('a passkey account, which no wallet can fund: later', () => {
    for (const holds of ['own', 'both', null, undefined] as const)
      expect(addMoneyWay({ holds }, true)).toBe('later')
  })

  it('a wallet account: the add-money sheet', () => {
    for (const holds of ['own', 'both', null, undefined] as const)
      expect(addMoneyWay({ holds }, false)).toBe('add')
  })

  it('the account kind not known, and not only practice money: not known', () => {
    for (const holds of ['own', 'both', null, undefined] as const)
      expect(addMoneyWay({ holds }, null)).toBeNull()
  })
})

describe('dockAddMoney: the tip bar when no amount fits', () => {
  const left = (cents: number) => ({
    ...practice(),
    available: { cents, display: `$${(cents / 100).toFixed(2)}` },
  })

  it('practice money with none left: spent, and adding comes later', () => {
    expect(dockAddMoney(left(0), true)).toEqual({
      line: 'Your practice money is spent. Adding your own money comes later.',
    })
  })

  it('a few cents of practice money left: not spent, only the later line', () => {
    expect(dockAddMoney(left(40), true)).toEqual({
      line: 'Adding your own money comes later.',
    })
  })

  it('no amount known: not called spent', () => {
    expect(dockAddMoney({ ...practice(), available: null }, true)).toEqual({
      line: 'Adding your own money comes later.',
    })
  })

  it('a passkey account that never had practice money: the later line', () => {
    expect(
      dockAddMoney(
        { holds: 'own', available: { cents: 0, display: '$0.00' } },
        true
      )
    ).toEqual({ line: 'Adding your own money comes later.' })
  })

  it('practice money on its way: said so', () => {
    expect(dockAddMoney({ ...practice(true), available: null }, true)).toEqual({
      line: 'Your practice money is on its way.',
    })
  })

  it('no balance: nothing was spent from it, so it is not called spent', () => {
    expect(dockAddMoney({ ...left(0), status: 'none' }, true)).toEqual({
      line: 'Adding your own money comes later.',
    })
    for (const status of ['ready', 'closing'] as const)
      expect(dockAddMoney({ ...left(0), status }, true)).toEqual({
        line: 'Your practice money is spent. Adding your own money comes later.',
      })
  })

  it('a wallet account: the add-money sheet; the kind not known: nothing yet', () => {
    expect(dockAddMoney({ holds: 'own', available: null }, false)).toBe('add')
    expect(dockAddMoney({ holds: 'own', available: null }, null)).toBeNull()
  })
})
