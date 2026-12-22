// @vitest-environment happy-dom
import { vi } from 'vitest'
import { oneReaderCases, type Sheet } from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const sheet: Sheet = {
  name: 'set up quick tips',
  search: 'connected&device=none',
  confirm: 'Set up quick tips',
  async element(services, close) {
    const { createElement } = await import('react')
    const { QuickTipsFlow } =
      await import('@/components/pocket/money/QuickTipsFlow')
    return createElement(QuickTipsFlow, {
      services,
      heading: 'Quick tips',
      tip: null,
      limitReached: false,
      close,
    })
  },
}

oneReaderCases(sheet)
