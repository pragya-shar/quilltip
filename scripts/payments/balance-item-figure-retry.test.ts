// @vitest-environment happy-dom
/**
 * The balance item's amount code (shell/balanceFigure.ts) loads once the
 * reader is signed in. A failed load leaves "Balance" and is asked for
 * again when the reader points at or focuses the item, or when the
 * reading changes.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { convertedMoney, money } from '../../lib/payments/money'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { BalanceView } from '../../lib/payments/types'
import { BalanceSourceContext } from '../../shell/balance'
import { BalanceItem, balanceFigureCode } from '../../shell/BalanceItem'
import { useLiveBalance } from '../../shell/liveBalance'
import { A, tokenNames } from './sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
}))

const BALANCE: BalanceView = {
  status: 'ready',
  available: convertedMoney(254),
  pending: money(0),
  deviceReady: true,
  device: 'ready',
  limits: null,
  amounts: [],
  noAmountReason: null,
  settlement: { enabled: true, expectedWithinMs: 1 },
  online: true,
  network: 'testnet',
}

let root: Root | null = null
let detach: (() => void) | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  detach?.()
  window.localStorage.clear()
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  document.body.innerHTML = ''
})

const held = () =>
  document.querySelector<HTMLAnchorElement>('a[data-when="held"]')!

describe('the balance amount’s code', () => {
  it('asks again after a failed load when the reader focuses the item', async () => {
    const real = balanceFigureCode.load
    let calls = 0
    balanceFigureCode.load = () => {
      calls += 1
      return calls === 1 ? Promise.reject(new Error('offline')) : real()
    }
    try {
      detach = paymentsStore.attachShell()
      tokenNames(A)
      paymentsStore.setAuth('signed-in')
      paymentsActions.claim(A)
      paymentsStore.set({ balance: BALANCE })
      root = createRoot(
        document.body.appendChild(document.createElement('div'))
      )
      await act(async () =>
        root!.render(
          h(
            BalanceSourceContext.Provider,
            { value: useLiveBalance },
            h(BalanceItem, { className: 'qt-nav__item' })
          )
        )
      )
      await act(() => vi.dynamicImportSettled())
      expect(calls).toBe(1)
      expect(held().getAttribute('aria-label')).toBe('Balance. Open balance')
      expect(held().textContent).toBe('Balance')

      await act(async () => held().focus())
      await act(() => vi.dynamicImportSettled())
      expect(calls).toBe(2)
      expect(held().getAttribute('aria-label')).toBe(
        'Balance, about 2 dollars 54. Open balance'
      )
      expect(held().textContent).toContain('2.54')
    } finally {
      balanceFigureCode.load = real
    }
  })
})
