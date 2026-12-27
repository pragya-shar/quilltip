// @vitest-environment happy-dom
/**
 * Linking a wallet drops a reader's saved first tip
 * (components/stellar/SavedTipWarning.tsx): the settings say so above the
 * button that links it, and say nothing of it otherwise.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const link = vi.hoisted(() => ({ now: null as unknown }))
vi.mock('convex/react', () => ({
  useQuery: () => link.now,
  useQuery_experimental: () =>
    link.now === undefined
      ? { status: 'pending' }
      : { status: 'success', data: link.now },
}))
vi.mock('@/components/providers/WalletProvider', () => ({
  useWallet: () => ({
    isConnected: false,
    isLoading: false,
    publicKey: null,
    connect: async () => false,
  }),
}))
vi.mock('@/hooks/useWalletOwnership', () => ({
  intendWalletProof: () => {},
  useWalletOwnership: () => ({ status: 'idle', result: null, error: null }),
}))

import { ReceivingWalletVerification } from '@/components/stellar/ReceivingWalletVerification'
import { firstTipState } from '@/shell/firstTipState'

let root: Root
let el: HTMLElement
beforeEach(() => {
  link.now = { state: 'none', address: null }
  el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  firstTipState.write({ phase: 'idle' })
  document.body.innerHTML = ''
})

it('says what linking a wallet drops, above the button that links it', async () => {
  await act(async () => root.render(<ReceivingWalletVerification />))
  const button = el.querySelector('button')!
  expect(button).not.toBeNull()
  expect(el.textContent).not.toContain('saved, not sent')

  await act(async () =>
    firstTipState.write({
      phase: 'saved',
      id: 'press-1',
      reader: 'reader-1',
      articleId: 'a1',
      path: '/tomas/ledger',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      about: { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' },
      endsAt: Date.now() + 86_400_000,
    })
  )
  const said = el.querySelector('[data-saved-tip]')!
  expect(said.textContent).toBe(
    'Your $1 tip to Tomás Reyes is saved, not sent. Linking a wallet drops it.'
  )
  expect(
    said.compareDocumentPosition(el.querySelector('button')!) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
})
