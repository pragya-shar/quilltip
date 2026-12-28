// @vitest-environment happy-dom
// The bar's live code while the account's tips are stopped: its words, under
// the same first sentence as the balance's notice, and no practice money made
// ready for a press, since the server refuses new practice money too.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  tip: {} as Record<string, unknown>,
  /** Practice money spent, and the server offers more, with a new key. */
  balance: {
    status: 'ready',
    deviceReady: true,
    holds: 'practice',
    practiceLeft: { cents: 0, display: '$0.00' },
    practice: {
      started: true,
      keyHere: false,
      grantsOn: true,
      grantWaiting: false,
      refillNew: { refillFor: 'offer-1', signedInUntil: null },
    },
  },
  ask: Object.assign(async () => ({ ok: false as const, code: null }), {
    warm: vi.fn(() => () => {}),
  }),
}))
vi.mock('@/hooks/read/payments', () => ({
  formatMoney: (c: number) => `$${c / 100}`,
  tipTargetOf: () => ({ kind: 'article', articleId: 'a' }),
  useBalance: () => state.balance,
  useTip: () => state.tip,
}))
vi.mock('@/lib/payments/target', () => ({ targetKey: () => 'k' }))
vi.mock('@/hooks/payments/usePracticeAsk', () => ({
  usePracticeAsk: () => state.ask,
}))
vi.mock('@/hooks/profile/useProfile', () => {
  const saved = { username: 'reader', name: 'Reader', bio: '', avatar: null }
  const profile = {
    status: 'ready',
    saved,
    profile: saved,
    passkeyAccount: true,
  }
  return { useProfile: () => profile }
})

import { LiveTip, type LiveTipValue } from '@/components/read/LiveTip'
import { TIPPING_STOPPED } from '@/components/pocket/stoppedWords'

const ARTICLE = {
  id: 'a',
  title: 't',
  href: '/tomas/a',
  writer: { name: 'Tomás Reyes', firstName: 'Tomás' },
} as never

let root: Root
const seen: { last: LiveTipValue | null } = { last: null }
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  state.ask.warm.mockClear()
  seen.last = null
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))
const mount = (unavailable: string | null) => {
  state.tip = { state: { phase: 'idle' }, unavailable, blocked: 'balance' }
  return act(async () =>
    root.render(
      createElement(LiveTip, {
        article: ARTICLE,
        passage: null,
        onLive: (value) => void (seen.last = value),
      })
    )
  )
}

it('says it under the balance’s own first sentence, or of the balance alone where a wallet still tips; also after a press', async () => {
  await mount('passkey-change')
  const words = `${TIPPING_STOPPED}. See your balance.`
  const fromBalance = 'Tips from your balance are on hold. See your balance.'
  const { stop } = seen.last!
  expect({
    before: stop?.(false, false),
    atPress: stop?.(false, true),
    wallet: stop?.(true, false),
    walletAtPress: stop?.(true, true),
  }).toEqual({
    before: words,
    atPress: `Nothing was sent. ${words}`,
    wallet: fromBalance,
    walletAtPress: `Nothing was sent. ${fromBalance}`,
  })
  expect(seen.last?.words?.['passkey-change']).toBe(words)
})

it('makes no practice money ready; without a stop it does', async () => {
  await mount('passkey-change')
  expect(state.ask.warm).not.toHaveBeenCalled()
  await mount(null)
  expect(state.ask.warm).toHaveBeenCalled()
})
