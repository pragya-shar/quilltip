// @vitest-environment happy-dom
import { vi } from 'vitest'
import { oneReaderCases, type Sheet } from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const sheet: Sheet = {
  name: 'add money',
  search: 'connected',
  first: 'Review $10',
  confirm: 'Add $10',
  async element(services, close) {
    const { createElement } = await import('react')
    const { AddMoneyFlow } =
      await import('@/components/pocket/money/AddMoneyFlow')
    return createElement(AddMoneyFlow, { services, need: null, close })
  },
}

oneReaderCases(sheet)
