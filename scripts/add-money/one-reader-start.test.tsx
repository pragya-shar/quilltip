// @vitest-environment happy-dom
import { vi } from 'vitest'
import {
  SIGN_IN_FOR_WITHDRAWAL,
  START_WITHDRAWAL_CONFIRM,
} from '@/components/pocket/copy'
import { oneReaderCases, type Sheet } from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const sheet: Sheet = {
  name: 'start a withdrawal',
  search: 'connected',
  confirm: START_WITHDRAWAL_CONFIRM,
  signedOut: 'Sign in to withdraw your balance. It is safe.',
  unknown: SIGN_IN_FOR_WITHDRAWAL,
  async element(services, close) {
    const { createElement } = await import('react')
    const { StartWithdrawalFlow } =
      await import('@/components/pocket/money/StartWithdrawalFlow')
    return createElement(StartWithdrawalFlow, { services, close })
  },
}

oneReaderCases(sheet)
