// @vitest-environment happy-dom
/**
 * The balance page while the reader's first tip is saved, not sent
 * (components/pocket/SavedTipSection.tsx): that, and the way to it, in
 * place of a zero and of "Add money"; and nothing of it once there is
 * other money to tip with.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/components/pocket/money/QuickTipsSection', () => ({
  QuickTipsSection: () => <p>The list of devices</p>,
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/pocket',
  useRouter: () => ({ push: () => {} }),
}))

import { SpendableSection } from '@/components/pocket/SpendableSection'
import { formatMoney, formatTokenAmount, money } from '@/lib/payments/money'
import type { BalanceView } from '@/lib/payments/types'
import {
  PocketSourceContext,
  unwiredSource,
  type PocketSource,
} from '@/lib/pocket/source'
import { firstTipWriter } from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
import { A, tokenNames } from '../payments/sessionToken'

const balance = (cents: number): BalanceView => ({
  status: cents ? 'ready' : 'none',
  available: money(cents),
  pending: money(0),
  deviceReady: true,
  device: 'ready',
  limits: null,
  amounts: [],
  noAmountReason: null,
  settlement: { enabled: true, expectedWithinMs: 1 },
  online: true,
  network: 'testnet',
})

let root: Root
let el: HTMLElement
beforeEach(() => {
  tokenNames(A)
  el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  firstTipWriter.set({ phase: 'idle' })
  tokenNames(null)
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function show(cents: number) {
  const view = balance(cents)
  const source: PocketSource = {
    ...unwiredSource,
    useWired: () => true,
    format: { money: formatMoney, token: formatTokenAmount },
    useBalance: () => view,
    usePasskeyAccount: () => true,
  }
  await act(async () =>
    root.render(
      <PocketSourceContext.Provider value={source}>
        <SpendableSection balance={view} compact quiet={!cents} />
      </PocketSourceContext.Provider>
    )
  )
}
const text = () => (el.textContent ?? '').replace(/\s+/g, ' ')
const save = () =>
  act(async () =>
    firstTipWriter.set({
      phase: 'saved',
      id: 'press-1',
      reader: A.split('|')[0]!,
      articleId: 'a1',
      path: '/tomas/ledger',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      about: { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' },
      endsAt: Date.now() + 86_400_000,
    })
  )

it('shows the saved tip in place of a zero and of a way to add money, and opens it', async () => {
  await show(0)
  expect(text()).not.toContain('Saved, not sent')
  await save()
  expect(text()).toBe(
    'Saved, not sentYour first tip: $1 to Tomás Reyes for “The ledger”. Your practice money comes with it.See your saved tip'
  )
  const open = vi.spyOn(sheetStack, 'open').mockImplementation(() => true)
  await act(async () => el.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith('saved-tip', { on: null })
  await act(async () => firstTipWriter.set({ phase: 'idle' }))
  expect(text()).not.toContain('Saved, not sent')
})

it('states real money as ever', async () => {
  await save()
  await show(254)
  expect(text()).toContain('2.54')
  expect(text()).not.toContain('Saved, not sent')
})
