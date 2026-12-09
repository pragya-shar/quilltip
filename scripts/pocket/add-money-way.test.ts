// How an account can add money: one rule for the balance page and the tip
// bar, so the two never say different things.
import { describe, expect, it } from 'vitest'
import { addMoneyWay } from '@/lib/pocket/addMoneyWay'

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
