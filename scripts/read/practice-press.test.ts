// The rule for a tip press that sends from practice money through this
// phone's key step, and what the set-up button does for each account.
import { describe, expect, it } from 'vitest'
import {
  devicePressOf,
  sendsFromPracticeHere,
} from '../../components/read/practicePress'
import { ADD_MONEY_LATER } from '../../lib/pocket/addMoneyWay'
import type { BalanceView, Money } from '../../lib/payments/types'

const money = (cents: number): Money => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
})
const DOLLAR = money(100)

/** Signed in, practice money started with $5 left, no live key here. */
const press = {
  signedIn: true,
  started: true,
  keyHere: false,
  practiceCents: 500,
  cents: 100,
}

describe('sendsFromPracticeHere', () => {
  it.each([
    ['no live key here, practice money covers the press', {}, true],
    ['exactly covers it', { practiceCents: 100 }, true],
    ['signed out', { signedIn: false }, false],
    ['practice money never started', { started: false }, false],
    ['a live key here', { keyHere: true }, false],
    ['practice money does not cover the press', { practiceCents: 99 }, false],
    ['practice money not known', { practiceCents: null }, false],
  ] as const)('%s', (_, change, sends) => {
    expect(sendsFromPracticeHere({ ...press, ...change })).toBe(sends)
  })
})

type Balance = Parameters<typeof devicePressOf>[0]
const balance = (change: Partial<BalanceView> = {}): Balance => ({
  status: 'ready',
  deviceKind: 'expired',
  holds: 'practice',
  available: money(500),
  practiceLeft: money(500),
  practice: {
    started: true,
    keyHere: false,
    grantsOn: true,
    grantWaiting: false,
  },
  ...change,
})
const keyHere = {
  practice: {
    started: true,
    keyHere: true,
    grantsOn: true,
    grantWaiting: false,
  },
}

describe('devicePressOf: the set-up button for each account', () => {
  it.each([
    ['passkey, key ended, covered', balance(), true, true],
    [
      'passkey, new phone (no key), covered',
      balance({ deviceKind: 'none' }),
      true,
      true,
    ],
    [
      'passkey, practice money does not cover the press',
      balance({ practiceLeft: money(50), available: money(50) }),
      true,
      ADD_MONEY_LATER,
    ],
    [
      'passkey, practice money not known',
      balance({ practiceLeft: null }),
      true,
      ADD_MONEY_LATER,
    ],
    [
      'passkey, practice money spent',
      balance({ practiceLeft: money(0), available: money(0) }),
      true,
      `Your practice money is spent. ${ADD_MONEY_LATER}`,
    ],
    [
      'passkey, a live key here (the layer still asks for a set-up)',
      balance(keyHere),
      true,
      ADD_MONEY_LATER,
    ],
    [
      'passkey, quick tips turned off here',
      balance({ deviceKind: 'revoked' }),
      true,
      ADD_MONEY_LATER,
    ],
    [
      'passkey, signed out',
      balance({ status: 'signed-out' }),
      true,
      ADD_MONEY_LATER,
    ],
    ['wallet account', balance(), false, null],
    [
      'account kind not known yet: an empty line, never the set-up',
      balance(),
      null,
      '',
    ],
  ] as const)('%s', (_, view, passkey, end) => {
    expect(devicePressOf(view, passkey)(DOLLAR)).toBe(end)
  })

  it('a press with no amount never sends', () => {
    expect(devicePressOf(balance(), true)(null)).not.toBe(true)
  })
})
