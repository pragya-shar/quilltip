// @vitest-environment happy-dom
/**
 * The bar's balance item on the live source (shell/liveBalance.ts), under
 * the binding rule: its held link states a figure only while the session
 * token names the pair the figures were claimed for, and its sign-in link
 * is the one the session marker shows once the token is gone (Convex Auth
 * then reads signed out: it follows a storage event for its token key).
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { convertedMoney, money } from '../../lib/payments/money'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { BalanceView } from '../../lib/payments/types'
import { BalanceSourceContext } from '../../shell/balance'
import { firstTip, firstTipWriter } from '../../shell/firstTip'
import { BalanceItem } from '../../shell/BalanceItem'
import { useLiveBalance } from '../../shell/liveBalance'
import { SESSION_ATTR } from '../../shell/prePaint'
import { A, B, tokenNames } from './sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const auth = vi.hoisted(() => ({ isAuthenticated: true, isLoading: false }))
vi.mock('convex/react', () => ({ useConvexAuth: () => ({ ...auth }) }))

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
  root = null
  detach?.()
  detach = null
  auth.isAuthenticated = true
  window.localStorage.clear()
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  document.documentElement.removeAttribute(SESSION_ATTR)
  document.body.innerHTML = ''
})

const held = () =>
  document.querySelector<HTMLAnchorElement>('a[data-when="held"]')!
const marker = () => document.documentElement.getAttribute(SESSION_ATTR)

async function itemFor(pair: string, balance: BalanceView = BALANCE) {
  detach = paymentsStore.attachShell()
  tokenNames(pair)
  paymentsStore.setAuth('signed-in')
  paymentsActions.claim(pair)
  paymentsStore.set({ balance })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () =>
    root!.render(
      h(
        BalanceSourceContext.Provider,
        { value: useLiveBalance },
        h(BalanceItem, { className: 'qt-nav__item' })
      )
    )
  )
  // Signed in, the amount's code loads (shell/balanceFigure.ts).
  await act(() => vi.dynamicImportSettled())
}

describe('the bar’s balance item under the session binding', () => {
  it('states the figure for the pair in the token', async () => {
    await itemFor(A)
    expect(held().getAttribute('aria-label')).toBe(
      'Balance, about 2 dollars 54. Open balance'
    )
    expect(held().textContent).toContain('2.54')
    expect(marker()).toBe('held')
  })

  it('reads a known zero as $0.00, whether no balance is held yet or it is spent', async () => {
    const zero = { ...BALANCE, available: money(0) }
    const reads = () => {
      expect(held().textContent).toMatch(/^\$0\.00/)
      expect(held().getAttribute('aria-label')).toBe(
        'Balance, 0 cents. Open balance'
      )
    }
    await itemFor(A, { ...zero, status: 'none' })
    reads()
    await act(async () => paymentsStore.set({ balance: { ...zero } }))
    reads()
  })

  it('says "Balance", not a zero, while a first tip is saved, and states real money', async () => {
    const zero = { ...BALANCE, status: 'none' as const, available: money(0) }
    await itemFor(A, zero)
    const saved = (on: boolean) =>
      act(async () =>
        firstTipWriter.set(
          on
            ? {
                phase: 'saved',
                id: 'press-1',
                reader: A.split('|')[0]!,
                articleId: 'a1',
                path: '/tomas/ledger',
                passage: null,
                amount: { cents: 100, display: '$1.00', short: '$1' },
                about: { amount: '$1', writer: 'Tomás Reyes', title: null },
                endsAt: Date.now() + 86_400_000,
              }
            : { phase: 'idle' }
        )
      )
    expect(held().textContent).toMatch(/^\$0\.00/)
    await saved(true)
    expect(held().textContent).toBe('Balance')
    expect(held().getAttribute('aria-label')).toBe('Balance. Open balance')
    await act(async () => paymentsStore.set({ balance: BALANCE }))
    expect(held().textContent).toContain('2.54')
    await act(async () => paymentsStore.set({ balance: zero }))
    await saved(false)
    expect(held().textContent).toMatch(/^\$0\.00/)
  })

  it('hides the held link’s figure when the token names someone else', async () => {
    await itemFor(A)
    await act(async () => {
      tokenNames(B)
      paymentsActions.claim(A)
      paymentsStore.set({ balance: BALANCE })
    })
    expect(held().getAttribute('aria-label')).toBe('Balance. Open balance')
    expect(held().textContent).toBe('Balance')
    // Still signed in: the held link stays the one shown, never a zero.
    expect(marker()).toBe('held')
  })

  it('shows the sign-in link once the token is gone', async () => {
    await itemFor(A)
    await act(async () => {
      tokenNames(null)
      // Convex Auth follows the storage event for its key: signed out.
      auth.isAuthenticated = false
      paymentsStore.setAuth('signed-out')
      root!.render(
        h(
          BalanceSourceContext.Provider,
          { value: useLiveBalance },
          h(BalanceItem, { className: 'qt-nav__item' })
        )
      )
    })
    expect(marker()).toBeNull()
    expect(held().textContent).toBe('Balance')
    expect(
      document.querySelector('a[data-when="signed-out"]')?.textContent
    ).toBe('Sign in')
  })
})

describe('the bar’s balance item during a newcomer’s first tip', () => {
  const opening = {
    phase: 'opening' as const,
    id: 'first-tip-1',
    articleId: 'a1',
    passage: null,
    amount: { cents: 100, display: '$1.00', short: '$1' },
    detail: 'Opening your account',
  }
  const figure = () => held().textContent ?? ''
  afterEach(() => firstTipWriter.set({ phase: 'idle' }))

  // The slot's hold is one attribute on the root (shell/figureHold.ts);
  // shell/shell.css hides the slot's links while it is there.
  const heldHere = () =>
    document.documentElement.hasAttribute('data-figure-held')

  it('holds the slot through opening, ready and the bar’s own sending', async () => {
    await itemFor(A)
    expect(heldHere()).toBe(false)
    await act(async () => firstTipWriter.set(opening))
    expect(heldHere()).toBe(true)
    await act(async () =>
      firstTipWriter.set({ ...opening, phase: 'ready', pressedAt: Date.now() })
    )
    expect(heldHere()).toBe(true)
    await act(async () => firstTip.handed(opening.id))
    expect(heldHere()).toBe(true)
    // Accepted (or refused): the figure shows.
    await act(async () => firstTip.settled(opening.id))
    expect(heldHere()).toBe(false)
    expect(figure()).toContain('$2.54')
  })

  it('lets the slot go after a refusal or a drop', async () => {
    await itemFor(A)
    await act(async () => firstTipWriter.set(opening))
    await act(async () =>
      firstTipWriter.set({ phase: 'refused', id: opening.id, articleId: 'a1' })
    )
    expect(heldHere()).toBe(false)
    await act(async () =>
      firstTipWriter.set({ ...opening, phase: 'ready', pressedAt: Date.now() })
    )
    await act(async () => firstTip.dropped(opening.id))
    expect(heldHere()).toBe(false)
    expect(figure()).toContain('$2.54')
  })
})
