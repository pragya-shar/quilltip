// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { SIGN_IN_FOR_WITHDRAWAL } from '@/components/pocket/copy'
import {
  button,
  click,
  log,
  oneReaderCases,
  open,
  press,
  read,
  run,
  until,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const sheet: Sheet = {
  name: 'withdraw',
  search: 'connected&closing',
  confirm: 'Withdraw 4 XLM',
  signedOut: 'Sign in to withdraw your balance. It is safe.',
  unknown: SIGN_IN_FOR_WITHDRAWAL,
  async element(services, close) {
    const { createElement } = await import('react')
    const { BalanceWithdrawFlow } =
      await import('@/components/pocket/money/BalanceWithdrawFlow')
    return createElement(BalanceWithdrawFlow, { services, close })
  },
}

oneReaderCases(sheet)

describe('withdraw, with the wallet chosen after the review', () => {
  it('asks a new review when the amount changed while the wallets were listed', async () => {
    await open({ ...sheet, search: 'closing' }, (emulated) => ({
      // An extension answers in the page, so its press signs at once.
      wallets: async () =>
        (await emulated.wallets()).map((w) => ({
          ...w,
          access: 'installed' as const,
        })),
    }))
    await press('Withdraw 4 XLM')
    const row = () => button(/Albedo/)
    await until(() => expect(row()).toBeDefined())
    await read({ confirmed: '30000000', available: '30000000' })
    await click(row()!)
    await until(() => expect(button('Withdraw 3 XLM')).toBeDefined())
    expect(log.asked).toEqual([])
    // Past the time in which a second press counts as the first one.
    await run(1_000)
    await press('Withdraw 3 XLM')
    await until(() => expect(log.asked).toEqual(['request 1']))
  })
})
