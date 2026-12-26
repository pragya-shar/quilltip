// @vitest-environment happy-dom
/**
 * The press that asks the wallet, in the two sheets that take a reader's
 * balance back: one request for one press, and never a press lost. A review
 * shown again after the wallet declined is a new one, however soon it is
 * pressed. On the emulated wallet and Stellar testnet of the browser
 * fixture: no network, no keys.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  BALANCE_WITHDRAW_LABEL,
  START_WITHDRAWAL_CONFIRM,
} from '@/components/pocket/copy'
import { act, button, log, open, press, until, type Sheet } from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const SHEETS: (Sheet & { nothing: string })[] = [
  {
    name: BALANCE_WITHDRAW_LABEL,
    search: 'connected&closing',
    confirm: 'Withdraw 4 XLM',
    nothing: 'This request was cancelled, so it was not sent.',
    async element(services, close) {
      const { createElement } = await import('react')
      const { BalanceWithdrawFlow } =
        await import('@/components/pocket/money/BalanceWithdrawFlow')
      return createElement(BalanceWithdrawFlow, { services, close })
    },
  },
  {
    name: START_WITHDRAWAL_CONFIRM,
    search: 'connected',
    confirm: START_WITHDRAWAL_CONFIRM,
    nothing: 'This request was cancelled, so it was not sent.',
    async element(services, close) {
      const { createElement } = await import('react')
      const { StartWithdrawalFlow } =
        await import('@/components/pocket/money/StartWithdrawalFlow')
      return createElement(StartWithdrawalFlow, { services, close })
    },
  },
]

for (const sheet of SHEETS)
  describe(`${sheet.name}: one request for one press`, () => {
    it('declined at once in the wallet: the next press asks it again', async () => {
      let declines = 1
      // The clock stands still: no press is late enough for a rule that
      // counts time.
      const now = Date.now()
      await open(sheet, (emulated) => ({
        now: () => now,
        async approve(prepared, address, consent) {
          log.asked.push(prepared.requestId)
          const { StepError } = await import('@/lib/addMoney/services')
          if (declines-- > 0) throw new StepError({ kind: 'cancelled' })
          return emulated.approve(prepared, address, consent)
        },
      }))
      await press(sheet.confirm)
      await until(() =>
        expect(document.body.textContent).toContain(sheet.nothing)
      )
      expect(log.asked).toEqual(['request 1'])
      expect(log.sent).toEqual([])
      await press(sheet.confirm)
      await until(() => expect(log.sent).toEqual(['request 1']))
      expect(log.asked).toEqual(['request 1', 'request 1'])
    })

    it('pressed twice before the sheet moves on: the wallet is asked once', async () => {
      await open(sheet)
      const target = button(sheet.confirm)!
      await act(async () => {
        target.click()
        target.click()
      })
      await until(() => expect(log.sent).toEqual(['request 1']))
      expect(log.asked).toEqual(['request 1'])
      expect(log.dropped).toBe(0)
    })
  })
