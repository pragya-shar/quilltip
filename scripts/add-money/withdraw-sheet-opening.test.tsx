// @vitest-environment happy-dom
/**
 * The withdraw sheet as it opens: from the review of Add money ("Withdraw
 * first") it opens under the finger, and holds pointer clicks for a second;
 * from Pocket, for the usual time. And as it ends: on the balance read back,
 * not on a session that ended.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BalanceWithdrawProps } from '@/components/pocket/sheetIds'
import type { AddMoneyServices } from '@/lib/addMoney/services'
import { SETTLE_MS } from '@/hooks/addMoney/useSettlingPresses'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

/** The page's clock, as the guard reads it. */
let clock = 0
let host: HTMLDivElement
let act: typeof import('react').act
let leave = () => {}

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  leave()
  host.remove()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

const step = () =>
  host.querySelector<HTMLElement>('[data-sheet="balance-withdraw"]')?.dataset
    .step

/** What the balance reads instead of the reader's own: with no session it
 * reads as none; an account with another wallet has a balance of its own. */
const INSTEAD = {
  none: { userId: null, address: null, status: 'none' },
  other: {
    userId: 'another-reader',
    address: 'GOTHER' + 'X'.repeat(46) + 'WXYZ',
    status: 'open',
  },
} as const
const session = {
  reads: 'own' as 'own' | keyof typeof INSTEAD,
  listeners: new Set<() => void>(),
  set(reads: 'own' | keyof typeof INSTEAD) {
    this.reads = reads
    this.listeners.forEach((l) => l())
  },
}

/** Opens the sheet at `at`, 20 ms after a press, up to its review. The
 * clock stands still while the request is made. Each sheet gets its own copy
 * of the modules: the fixture reads the address as it loads. */
async function open(props: BalanceWithdrawProps, at: number) {
  vi.resetModules()
  history.replaceState(null, '', '/?connected&closing')
  const react = await import('react')
  const { createRoot } = await import('react-dom/client')
  act = react.act
  const { createElement, useSyncExternalStore } = react
  const { emulatedServices } =
    await import('../../e2e/fixtures/add-money/emulated')
  session.reads = 'own'
  const services: AddMoneyServices = {
    ...emulatedServices,
    useReading() {
      const reading = emulatedServices.useReading()
      const reads = useSyncExternalStore(
        (changed) => {
          session.listeners.add(changed)
          return () => session.listeners.delete(changed)
        },
        () => session.reads
      )
      return reading && reads !== 'own'
        ? { ...reading, ...INSTEAD[reads] }
        : reading
    },
  }
  const { AddMoneyServicesProvider } =
    await import('@/components/pocket/money/services')
  const { default: BalanceWithdrawSheet } =
    await import('@/components/pocket/sheets/BalanceWithdraw')
  const { watchPointer } = await import('@/hooks/addMoney/useSettlingPresses')
  // As the page before it does, whose press opened this sheet.
  watchPointer()
  clock = at - 20
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  document.body.dispatchEvent(new Event('pointerup', { bubbles: true }))
  clock = at
  const root = createRoot(host)
  leave = () => act(() => root.unmount())
  await act(async () => {
    root.render(
      createElement(AddMoneyServicesProvider, {
        services,
        children: createElement(BalanceWithdrawSheet, {
          props,
          close: () => {},
        } as Parameters<typeof BalanceWithdrawSheet>[0]),
      })
    )
  })
  await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((done) => setTimeout(done, 20))
      })
      expect(step()).toBe('review')
    },
    { timeout: 4_000, interval: 5 }
  )
}

/** A pointer's click on "Withdraw 4 XLM" at `at`. */
async function tap(at: number) {
  clock = at
  const button = [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Withdraw 4 XLM'
  )!
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  })
}

describe('the withdraw sheet', () => {
  it('opened in the review’s place, asks the wallet nothing for a second', async () => {
    await open({ inPlace: true }, 10_000)
    await tap(10_000 + SETTLE_MS + 50)
    await tap(10_000 + SELF_CLOSE_HOLD_MS - 1)
    expect(step()).toBe('review')
    await tap(10_000 + SELF_CLOSE_HOLD_MS)
    expect(step()).toBe('signing')
  })

  it('opened from Pocket, holds only for the usual time', async () => {
    await open(undefined, 20_000)
    await tap(20_000 + SETTLE_MS - 1)
    expect(step()).toBe('review')
    await tap(20_000 + SETTLE_MS)
    expect(step()).toBe('signing')
  })
})

describe('a session that ends while a withdrawal is followed', () => {
  it('is not a balance read back, nor is another wallet’s balance: Withdrawn waits for the same one', async () => {
    await open(undefined, 30_000)
    const until = (test: () => void) =>
      vi.waitFor(
        async () => {
          await act(async () => {
            await new Promise((done) => setTimeout(done, 20))
          })
          test()
        },
        { timeout: 4_000, interval: 5 }
      )
    window.__chain.withhold = true
    await tap(30_000 + SETTLE_MS)
    const confirmed = 'Stellar testnet confirmed it.'
    await until(() => expect(host.textContent).toContain(confirmed))
    const note = () => sessionStorage.getItem('quilltip-balance-withdraw-sent')
    const sent = note()
    expect(sent).not.toBeNull()

    for (const reads of ['none', 'other', 'own'] as const) {
      await act(async () => session.set(reads))
      await act(async () => {
        await new Promise((done) => setTimeout(done, 100))
      })
      expect(step(), reads).toBe('sending')
      expect(host.textContent, reads).not.toContain('Withdrawn.')
      expect(note(), reads).toBe(sent)
    }

    await act(async () => window.__chain.release())
    await until(() => expect(host.textContent).toContain('Withdrawn.'))
    expect(note()).toBeNull()
  })
})

describe('what the sheet says once another reader, or nobody, is signed in', () => {
  const until = (test: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise((done) => setTimeout(done, 20))
        })
        test()
      },
      { timeout: 4_000, interval: 5 }
    )

  it('names no wallet and no amount while the withdrawal is approved and sent', async () => {
    await open(undefined, 40_000)
    window.__chain.holdPoll = true
    await tap(40_000 + SETTLE_MS)
    expect(host.textContent).toContain('goes to GABC…WXYZ on')
    for (const reads of ['none', 'other', 'own'] as const) {
      await act(async () => session.set(reads))
      expect(step(), reads).toBe('signing')
      expect(host.textContent, reads).toContain(
        reads === 'own' ? 'goes to GABC…WXYZ on' : 'goes to your wallet on'
      )
    }
    await until(() => expect(host.textContent).toContain('Withdrawing 4 XLM.'))
    for (const reads of ['none', 'other'] as const) {
      await act(async () => session.set(reads))
      expect(step(), reads).toBe('sending')
      expect(host.textContent, reads).toContain('Withdrawing the money you')
      expect(host.textContent, reads).not.toContain('4 XLM')
    }
    await act(async () => session.set('own'))
    expect(host.textContent).toContain('Withdrawing 4 XLM.')
    await act(async () => window.__chain.release())
    await until(() => expect(host.textContent).toContain('Withdrawn.'))
  })

  it('once withdrawn, names no wallet and states no balance', async () => {
    await open(undefined, 50_000)
    await tap(50_000 + SETTLE_MS)
    const own = () => {
      expect(host.textContent).toContain('It went to your wallet')
      expect(host.textContent).toContain('Your Quilltip balance is empty now.')
    }
    await until(own)
    for (const reads of ['none', 'other'] as const) {
      await act(async () => session.set(reads))
      expect(step(), reads).toBe('done')
      expect(host.textContent, reads).toContain('Withdrawn.')
      expect(host.textContent, reads).not.toContain('went to your wallet')
      expect(host.textContent, reads).not.toContain('Your Quilltip balance')
      expect(host.textContent, reads).not.toContain('practice money')
    }
    await act(async () => session.set('own'))
    own()
  })
})

describe('the practice money the balance page states', () => {
  it('goes from the Add money sheet to the withdraw sheet, which names it beside the lumens', async () => {
    vi.resetModules()
    history.replaceState(null, '', '/?connected&closing&gift=1')
    const react = await import('react')
    const { createRoot } = await import('react-dom/client')
    act = react.act
    const { createElement } = react
    const { emulatedServices } =
      await import('../../e2e/fixtures/add-money/emulated')
    const { AddMoneyServicesProvider } =
      await import('@/components/pocket/money/services')
    const { default: AddMoneySheet } =
      await import('@/components/pocket/sheets/AddMoney')
    const { default: BalanceWithdrawSheet } =
      await import('@/components/pocket/sheets/BalanceWithdraw')
    const { sheetStack } = await import('@/shell/sheetStack')
    const root = createRoot(host)
    leave = () => act(() => root.unmount())
    const show = (body: ReturnType<typeof createElement>) =>
      act(async () =>
        root.render(
          createElement(AddMoneyServicesProvider, {
            services: emulatedServices,
            children: body,
          })
        )
      )
    const until = (test: () => void) =>
      vi.waitFor(
        async () => {
          await act(async () => {
            await new Promise((done) => setTimeout(done, 20))
          })
          test()
        },
        { timeout: 4_000, interval: 5 }
      )
    /** As a keyboard does: a click with no pointer is never held. */
    const press = async (name: string) => {
      const button = () =>
        [...host.querySelectorAll('button')].find(
          (b) => b.textContent?.trim() === name
        )
      await until(() => expect(button()).toBeDefined())
      await act(async () => button()!.click())
    }

    await show(
      createElement(AddMoneySheet, {
        props: { practice: '$0.12' },
        close: () => {},
      } as Parameters<typeof AddMoneySheet>[0])
    )
    await press('Review $10')
    await press('Withdraw first')
    const [opened] = sheetStack.get()
    expect(opened!.id).toBe('balance-withdraw')

    await show(
      createElement(BalanceWithdrawSheet, {
        props: opened!.props,
        close: () => {},
      } as Parameters<typeof BalanceWithdrawSheet>[0])
    )
    await until(() =>
      expect(host.textContent).toContain(
        '$0.12 of practice money (1 XLM) stays in your balance. It can only be tipped.'
      )
    )
  })
})
