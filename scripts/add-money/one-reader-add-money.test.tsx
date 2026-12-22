// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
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

it('a wallet confirmation answered after another reader signed in: their own confirmation goes on', async () => {
  const waiting: ((address: string) => void)[] = []
  const wallet = /Albedo/
  await open(
    { ...sheet, search: 'linked=no', first: undefined, confirm: wallet },
    () => ({
      link: () =>
        new Promise((answer) => {
          waiting.push(answer)
        }),
    })
  )
  const confirm = async () => {
    await press(wallet)
    await press('Confirm wallet')
  }
  await confirm()
  await until(() => expect(waiting).toHaveLength(1))
  await read({ userId: 'another', address: null })
  // Past the time in which a second press counts as the first one.
  await run(1_000)
  await confirm()
  await until(() => expect(waiting).toHaveLength(2))
  const before = document.body.innerHTML
  waiting[0]!('GABC')
  await run(50)
  expect(document.body.innerHTML).toBe(before)
})
