import { describe, expect, it } from 'vitest'
import { fakePayments } from '../../lib/payments/fake'
import {
  shortenWithdrawalAddress,
  walletCollect,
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
  it('says Loading on the first read and Checking only after a status answers', () => {
    expect(withdrawalView(undefined).message).toBe('Loading withdrawal…')
    expect(withdrawalView(status('checking')).message).toBe('Checking…')
  })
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
      'Done',
    ],
    [
      'unconfirmed',
      'This withdrawal could not be confirmed. Your balance shows what is still here.',
      'Done',
    ],
    ['not_sent', 'Not sent. Your earnings are still here.', 'Done'],
  ] as const)('maps %s to its message and action', (name, message, action) => {
    expect(withdrawalView(status(name))).toEqual({ message, action })
  })

  it('keeps diagnostics out of the state message and its actions', () => {
    expect(
      withdrawalView(
        status('unconfirmed', {
          reason: 'credit_unverified',
          canRequest: true,
        })
      )
    ).toEqual({
      message:
        'This withdrawal could not be confirmed. Your balance shows what is still here.',
      action: 'Done',
    })
    expect(
      withdrawalView(status('unconfirmed', { reason: 'new_backend_detail' }))
    ).toEqual(withdrawalView(status('unconfirmed')))
  })

  it('keeps checking without another action when confirmation takes longer', () => {
    const view = {
      message: 'Still checking. Your earnings are safe either way.',
      action: null,
    }
    expect(withdrawalView(status('checking'), true)).toEqual(view)
    expect(withdrawalView({ state: 'still_checking', jobId: null })).toEqual(
      view
    )
  })

  it('offers Withdraw or Try again only with permission and an address', () => {
    expect(withdrawalView(status('ready', { canRequest: true })).action).toBe(
      'Withdraw'
    )
    expect(
      withdrawalView(status('not_sent', { canRequest: true })).action
    ).toBe('Try again')
    expect(withdrawalView(status('not_sent')).action).toBe('Done')
    expect(
      withdrawalView(status('not_sent', { canRequest: true, address: null }))
        .action
    ).toBe('Done')
    expect(
      withdrawalView(status('unconfirmed', { canRequest: true })).action
    ).toBe('Done')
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

it('has no dollars for a withdrawal while they also count another asset', () => {
  const { earnings } = fakePayments('ready')
  const amount = earnings.exact!.available
  const mixed = { ...earnings, availableMixed: true }
  expect(withdrawalMoney(mixed, amount)).toBeNull()
  expect(withdrawalMoney({ ...earnings, availableMixed: false }, amount)).toBe(
    earnings.available
  )
  // It can still be withdrawn: only the dollars beside it are left out.
  const offered = (e: typeof earnings) =>
    walletCollect({
      latest: { state: 'off' },
      walletAddress: address,
      passkey: false,
      earnings: e,
    })
  expect(offered(mixed)).toBe('collect')
  expect(offered(mixed)).toBe(offered(earnings))
})
