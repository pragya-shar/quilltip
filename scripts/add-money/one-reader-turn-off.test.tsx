// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  log,
  oneReaderCases,
  open,
  press,
  reader,
  until,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const sheet: Sheet = {
  name: 'turn off quick tips',
  search: 'connected&device=ready',
  confirm: 'Turn off quick tips',
  ends: true,
  confirmed: 'Quick tips are off for this device.',
  async element(services, close) {
    const { createElement } = await import('react')
    const { TurnOffFlow } =
      await import('@/components/pocket/money/TurnOffFlow')
    return createElement(TurnOffFlow, { services, keyId: 0, close })
  },
}

oneReaderCases(sheet)

describe('turn off quick tips', () => {
  it('stops the key of the wallet it was opened for', async () => {
    await open(sheet)
    const { address } = await reader()
    await press(sheet.confirm)
    await until(() => expect(log.asked).toEqual(['request 1']))
    expect(log.stopped[0]).toEqual([0, address])
    expect(log.stopped.every(([, of]) => of === address)).toBe(true)
  })

  it('ends when the server has another wallet linked: no wallet is asked', async () => {
    await open(sheet, () => ({
      async stopKey() {
        const { ReaderChanged } = await import('@/lib/addMoney/requestReader')
        throw new ReaderChanged()
      },
    }))
    await press(sheet.confirm)
    await until(() => expect(log.closed).toBe(1))
    expect(log.asked).toEqual([])
    expect(log.sent).toEqual([])
  })
})
