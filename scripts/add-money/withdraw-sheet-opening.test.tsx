// @vitest-environment happy-dom
/**
 * The withdraw sheet as it opens: from the review of Add money ("Withdraw
 * first") it opens under the finger, and holds pointer clicks for a second;
 * from Pocket, for the usual time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BalanceWithdrawProps } from '@/components/pocket/sheetIds'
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

/** Opens the sheet at `at`, 20 ms after a press, up to its review. The
 * clock stands still while the request is made. Each sheet gets its own copy
 * of the modules: the fixture reads the address as it loads. */
async function open(props: BalanceWithdrawProps, at: number) {
  vi.resetModules()
  history.replaceState(null, '', '/?connected&closing')
  const react = await import('react')
  const { createRoot } = await import('react-dom/client')
  act = react.act
  const { createElement } = react
  const { emulatedServices } =
    await import('../../e2e/fixtures/add-money/emulated')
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
        services: emulatedServices,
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
