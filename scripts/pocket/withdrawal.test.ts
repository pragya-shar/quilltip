import { describe, expect, it } from 'vitest'
import { fakePayments } from '../../lib/payments/fake'
import {
  shortenWithdrawalAddress,
  withdrawalAccount,
  withdrawalMoney,
  withdrawalView,
  type WithdrawalStatus,
} from '../../lib/pocket/withdrawal'

const address = 'GABC' + 'X'.repeat(48) + 'WXYZ'

function status(
  state: WithdrawalStatus['state'],
  extra: Partial<WithdrawalStatus> = {}
): WithdrawalStatus {
  return {
    state,
    address,
    amountBaseUnits: null,
    reason: null,
    jobId: null,
    canRequest: false,
    ...extra,
  }
}

describe('the withdrawal view', () => {
  it.each([
    [
      'off',
      'Withdrawing is not available right now. Your earnings stay here.',
      null,
    ],
    [
      'not_eligible',
      'Withdrawing is not available right now. Your earnings stay here.',
      null,
    ],
    ['nothing_ready', 'Nothing is ready to withdraw yet.', null],
    ['ready', 'Ready to withdraw', null],
    ['sending', 'Sending…', null],
    ['checking', 'Checking…', null],
    ['received', 'Received.', 'Done'],
    [
      'claimed_elsewhere',
      'These earnings were already collected to your wallet.',
      null,
    ],
    [
      'held',
      'Withdrawing is not available right now. Your earnings stay here.',
      null,
    ],
    ['failed', 'Not sent. Your earnings are still here.', null],
  ] as const)('maps %s to its message and action', (name, message, action) => {
    expect(withdrawalView(status(name))).toEqual({ message, action })
  })

  it('shows the passkey wording for a contract account', () => {
    expect(
      withdrawalView(
        status('not_eligible', {
          address: 'C' + address.slice(1),
          reason: 'classic_wallet_required',
        })
      )
    ).toEqual({
      message:
        'Withdrawing to a passkey account comes later. Your earnings stay yours here.',
      action: null,
    })
  })

  it('keeps checking without another action when confirmation takes longer', () => {
    const view = {
      message: 'Still checking. Your earnings are safe either way.',
      action: null,
    }
    expect(withdrawalView(status('checking'), true)).toEqual(view)
    expect(
      withdrawalView(status('held', { reason: 'fee_unverified' }))
    ).toEqual(view)
  })

  it('offers Withdraw or Try again only with permission and an address', () => {
    expect(withdrawalView(status('ready', { canRequest: true })).action).toBe(
      'Withdraw'
    )
    expect(withdrawalView(status('failed', { canRequest: true })).action).toBe(
      'Try again'
    )
    expect(withdrawalView(status('failed')).action).toBeNull()
    expect(
      withdrawalView(status('failed', { canRequest: true, address: null }))
        .action
    ).toBeNull()
    expect(
      withdrawalView(status('held', { canRequest: true })).action
    ).toBeNull()
  })
})

it('shows only the first and last four characters of the address', () => {
  expect(shortenWithdrawalAddress(address)).toBe('GABC…WXYZ')
})

it('permits only the stored account already bound to this active page', () => {
  expect(withdrawalAccount({ bound: 'writer' }, 'writer')).toBe('writer')
  expect(withdrawalAccount({ bound: 'writer' }, 'other-writer')).toBeNull()
  expect(
    withdrawalAccount({ bound: 'writer', retired: true }, 'writer')
  ).toBeNull()
  expect(withdrawalAccount({ bound: 'writer' }, null)).toBeNull()
  expect(withdrawalAccount({}, 'writer')).toBeNull()
  expect(withdrawalAccount({}, null)).toBeNull()
})

it('uses the balance figure only for the same exact token amount', () => {
  const { earnings } = fakePayments('ready')
  expect(withdrawalMoney(earnings, earnings.exact!.available)).toBe(
    earnings.available
  )
  expect(withdrawalMoney(earnings, '1')).toBeNull()
  expect(withdrawalMoney(earnings, null)).toBeNull()
})
