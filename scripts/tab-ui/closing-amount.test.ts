// @vitest-environment happy-dom
/**
 * The withdrawal on the older tab page: the amount on its button is what
 * the contract pays, the balance less the practice money, and no sentence
 * sends the practice money to the wallet.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TabBalance } from '../../components/tab/TabBalance'
import { TabCloseSection } from '../../components/tab/TabCloseSection'
import { tabWithdrawal } from '../../lib/tab-ui/tab-status'

vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/tab/tab.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))

const XLM = 10_000_000
const units = (xlm: number) => String(xlm * XLM)

const words = (html: string) => {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

const section = (withdrawal: ReturnType<typeof tabWithdrawal>, ready = true) =>
  words(
    renderToStaticMarkup(
      createElement(TabCloseSection, {
        status: {
          kind: 'closing',
          unlockLedger: 1,
          ready,
          unlocksAround: ready ? null : 'Monday 30 November',
          unlocksAt: null,
          overdue: false,
        },
        withdrawal,
        clock: null,
        busy: false,
        onClose: () => {},
        onWithdraw: () => {},
      })
    )
  )

const buttons = (el: HTMLElement) =>
  [...el.querySelectorAll('button')].map((b) => b.textContent)

describe('what a withdrawal pays', () => {
  it('is the balance less the practice money, which stays', () => {
    expect(tabWithdrawal({ confirmedBalance: '120', gift: '0' })).toEqual({
      amount: '120',
      stays: '0',
    })
    expect(tabWithdrawal({ confirmedBalance: '120', gift: '50' })).toEqual({
      amount: '70',
      stays: '50',
    })
    expect(tabWithdrawal({ confirmedBalance: '50', gift: '50' })).toEqual({
      amount: '0',
      stays: '50',
    })
  })

  it('is not known when the server does not say what is practice money', () => {
    expect(tabWithdrawal({ confirmedBalance: '120' })).toBeNull()
    // An empty tab pays nothing, whatever the server says.
    expect(tabWithdrawal({ confirmedBalance: '0' })).toEqual({
      amount: '0',
      stays: '0',
    })
  })
})

describe('an unlocked withdrawal', () => {
  it('offers the reader’s own money, never the practice money with it', () => {
    const both = section(
      tabWithdrawal({ confirmedBalance: units(12), gift: units(5) })
    )
    expect(buttons(both)).toEqual(['Withdraw 7 XLM'])
    expect(both.textContent).toContain('Ready to withdraw')
    const own = section(
      tabWithdrawal({ confirmedBalance: units(12), gift: '0' })
    )
    expect(buttons(own)).toEqual(['Withdraw 12 XLM'])
  })

  it('names no amount when the practice money is not known', () => {
    const el = section(tabWithdrawal({ confirmedBalance: units(12) }))
    expect(buttons(el)).toEqual(['Withdraw'])
    expect(el.textContent).not.toContain('12')
  })

  it('with practice money alone, offers nothing here and names Pocket', () => {
    const el = section(
      tabWithdrawal({ confirmedBalance: units(5), gift: units(5) })
    )
    expect(buttons(el)).toEqual([])
    expect(el.textContent).toContain(
      'Nothing of your own is left to withdraw, only practice money. You can end the withdrawal in Pocket.'
    )
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/pocket')
    expect(el.textContent).not.toContain('Ready to withdraw')
  })

  it('with nothing at all, says so', () => {
    const el = section(tabWithdrawal({ confirmedBalance: '0', gift: '0' }))
    expect(buttons(el)).toEqual([])
    expect(el.textContent).toContain('Nothing is left to withdraw.')
  })

  it('before the unlock, offers nothing', () => {
    const el = section(
      tabWithdrawal({ confirmedBalance: units(5), gift: units(5) }),
      false
    )
    expect(buttons(el)).toEqual([])
    expect(el.textContent).not.toContain('Nothing of your own')
  })
})

describe('the figure of a closing tab', () => {
  const figure = (practiceStays: boolean, nothingOwn = false) =>
    words(
      renderToStaticMarkup(
        createElement(TabBalance, {
          balances: { confirmed: units(12), committed: '0', free: units(12) },
          closing: {
            unlocksAround: null,
            ready: true,
            overdue: false,
            practiceStays,
            nothingOwn,
          },
        })
      )
    ).textContent

  it('comes back only when all of it is the reader’s own', () => {
    expect(figure(false)).toContain('Comes back to you')
    expect(figure(true)).not.toContain('Comes back to you')
    expect(figure(true)).toContain('In your balance')
  })

  it('names Withdraw only when there is something to withdraw', () => {
    expect(figure(true)).toContain('Choose Withdraw')
    expect(figure(true, true)).not.toContain('Withdraw')
  })
})
