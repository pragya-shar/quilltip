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
import { TabHome } from '../../components/tab/TabHome'
import { TabOperationProgress } from '../../components/tab/TabOperationProgress'
import { FLOW_COPY } from '../../lib/copy/payment-states'
import { tabStatusView, tabWithdrawal } from '../../lib/tab-ui/tab-status'
import type { ChainConfigView, MyTab } from '../../lib/tab-ui/types'

vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/tab/tab.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))

/** What the page reads: set by each case, with no server and no wallet. */
const page = vi.hoisted(() => ({ reader: {} as Record<string, unknown> }))
vi.mock('@/hooks/tab/TabServicesContext', () => ({
  useTabServices: () => ({}),
}))
vi.mock('@/hooks/tab/useReaderTab', () => ({ useReaderTab: () => page.reader }))
vi.mock('@/hooks/tab/useTabOperation', () => ({
  useTabOperation: () => ({ view: { kind: 'idle' }, active: false }),
}))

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
    expect(both.textContent).toContain('Your withdrawal is ready')
    expect(both.textContent).toContain(
      'The waiting period is over. The money you added can now go to your wallet.'
    )
    const own = section(
      tabWithdrawal({ confirmedBalance: units(12), gift: '0' })
    )
    expect(buttons(own)).toEqual(['Withdraw 12 XLM'])
  })

  it('names no amount when the practice money is not known', () => {
    const el = section(tabWithdrawal({ confirmedBalance: units(12) }))
    expect(buttons(el)).toEqual(['Withdraw'])
    expect(el.textContent).not.toContain('12')
    expect(el.textContent).toContain('The waiting period is over.')
    expect(el.textContent).not.toContain('money you added')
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

describe('after a withdrawal', () => {
  it('names no amount and no money that came back: a late tip may have used it', () => {
    expect(FLOW_COPY['tab-withdraw']).toEqual({
      title: 'Withdrawal complete',
      detail: 'Your wallet shows what was sent to it.',
    })
    const el = words(
      renderToStaticMarkup(
        createElement(TabOperationProgress, {
          view: {
            kind: 'progress',
            flow: 'tab-withdraw',
            source: {
              tabOperation: { flow: 'tab-withdraw', succeeded: true },
              tab: { status: 'OPEN', confirmedBalance: units(5), keys: [] },
              sent: true,
              poll: 'SUCCESS',
            },
            failure: null,
            txHash: 'ab'.repeat(32),
            amount: null,
            cancelledWithdrawal: false,
            startedByUser: false,
            retryAllowed: false,
          },
          onRetry: () => {},
          onDone: () => {},
        })
      )
    )
    expect(el.textContent).toContain('Withdrawal complete')
    expect(el.textContent).toContain('Your wallet shows what was sent to it.')
    expect(el.textContent).not.toContain('XLM')
    expect(el.textContent).not.toContain('back in your wallet')
  })
})

describe('the figure of a closing tab', () => {
  const figure = (practiceStays: boolean, own = true) =>
    words(
      renderToStaticMarkup(
        createElement(TabBalance, {
          balances: { confirmed: units(12), committed: '0', free: units(12) },
          closing: {
            unlocksAround: null,
            ready: true,
            overdue: false,
            practiceStays,
            own,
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
    expect(figure(true, false)).not.toContain('Withdraw')
  })
})

describe('the page of a closing tab', () => {
  /** The page for a tab the server sends, unlocked. */
  const home = (tab: { confirmedBalance: string; gift?: string }) => {
    const clock = { sequence: 100, closedAt: 0 }
    const mine = {
      status: 'CLOSING',
      onChain: true,
      outstanding: '0',
      available: tab.confirmedBalance,
      withdrawUnlockLedger: 90,
      keys: [],
      pairs: [],
      ...tab,
    } as unknown as MyTab
    page.reader = {
      access: { address: 'G', gate: { kind: 'ready' } },
      tab: mine,
      status: tabStatusView({
        tab: mine,
        chainConfig: {
          v2Enabled: true,
          tabContractId: 'C',
        } as unknown as ChainConfigView,
        clock,
        now: 0,
      }),
      device: { view: { kind: 'none' }, protection: 'supported' },
      clock,
      activity: null,
      paused: true,
      settlement: { kind: 'ok' },
      tabSettlement: {},
    }
    return words(renderToStaticMarkup(createElement(TabHome)))
  }

  it('shows the reader’s own money on the button, and where the rest is', () => {
    const el = home({ confirmedBalance: units(12), gift: units(5) })
    expect(buttons(el)).toContain('Withdraw 7 XLM')
    expect(el.textContent).toContain('In your balance')
    expect(el.textContent).toContain('Choose Withdraw')
    expect(el.textContent).not.toContain('Comes back to you')
  })

  it('without practice money, all of it comes back', () => {
    const el = home({ confirmedBalance: units(12), gift: '0' })
    expect(buttons(el)).toContain('Withdraw 12 XLM')
    expect(el.textContent).toContain('Comes back to you')
  })

  it('from a server that does not say, promises neither amount nor return', () => {
    const el = home({ confirmedBalance: units(12) })
    expect(buttons(el)).toContain('Withdraw')
    expect(el.textContent).toContain('In your balance')
    expect(el.textContent).not.toContain('Comes back to you')
    expect(el.textContent).not.toContain('money you added')
  })

  it('with practice money alone, never names a Withdraw to choose', () => {
    const el = home({ confirmedBalance: units(5), gift: units(5) })
    expect(buttons(el)).toEqual([])
    expect(el.textContent).not.toContain('Choose Withdraw')
    expect(el.textContent).toContain('You can end the withdrawal in Pocket.')
  })
})
