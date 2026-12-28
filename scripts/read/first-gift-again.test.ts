// @vitest-environment happy-dom
// A reader whose first gift never came, with an open account or one that did
// not open: the server says in their balance that the first tip may start
// again, and the bar offers it. The real bar and its live code, as the reader island wires them; the
// balance is the test's.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push() {}, replace() {}, prefetch() {}, back() {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/dockReceipt.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/components/read/firstTipNote.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))
// As the server says it: a passkey account counts from its opening on.
const account = vi.hoisted(() => ({ open: true }))
vi.mock('@/hooks/profile/useProfile', () => {
  const profile = (passkeyAccount: boolean) => ({
    status: 'ready',
    saved: { username: 'reader' },
    passkeyAccount,
  })
  const [open, unopened] = [profile(true), profile(false)]
  return { useProfile: () => (account.open ? open : unopened) }
})
const backend = vi.hoisted(() => ({ balance: {} as object }))
vi.mock('convex/react', async () => {
  const { answeredBy } = await import('../write/query-answers')
  const useQuery = () => undefined
  return {
    useMutation: () => vi.fn(),
    useAction: () => vi.fn(),
    useConvex: () => ({}),
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
    useQuery,
    useQuery_experimental: answeredBy(useQuery),
  }
})
vi.mock('@/hooks/read/payments', async (original) => {
  const { useMemo } = await import('react')
  const money = (cents: number) => ({
    cents,
    display: `$${cents / 100}.00`,
    short: `$${cents / 100}`,
  })
  return {
    ...(await original<object>()),
    useBalance: () => backend.balance,
    useTip: (target: unknown) =>
      useMemo(
        () => ({
          state: { phase: 'idle' },
          amount: money(100),
          amounts: [100, 200, 500].map(money),
          blocked: null,
          setAmount: () => {},
          reset: () => {},
          ready: true,
          warming: false,
          queued: false,
          missed: false,
          unavailable: 'no-balance',
          signedOut: null,
          target,
          tip: async () => {},
        }),
        [target]
      ),
  }
})
vi.mock('@/hooks/payments/usePracticeAsk', () => ({
  usePracticeAsk: () => ({}),
}))
vi.mock('@/lib/pocket/usePracticeRefill', () => {
  const none = { view: null, press: () => {} }
  return { usePracticeRefill: () => none }
})
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => ({
    keep: async () => null,
    remove: async () => false,
  }),
}))

import { TipBar } from '@/components/read/TipBar'
import { LiveTip, type LiveTipValue } from '@/components/read/LiveTip'
import { firstTipKit } from '@/components/read/firstTipKit'
import type { ChosenLine } from '@/components/read/LineEngine'
import { paymentsStore } from '@/lib/payments/store'
import type { BalanceView } from '@/lib/payments/types'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import { hearSavedTip } from '@/shell/savedTip'
import { noKeep } from './lineActsFirst'

const READER = 'user-new'
const ARTICLE_ID = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345'
const ARTICLE = {
  id: ARTICLE_ID,
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
} as never
const LINE = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
const NO_GIFT = {
  started: false,
  keyHere: false,
  grantsOn: true,
  grantWaiting: false,
}
type Practice = Partial<NonNullable<BalanceView['practice']>>
const balance = (practice: Practice) => ({
  status: 'none',
  holds: practice.started ? 'practice' : null,
  available: { cents: 0, display: '$0.00' },
  limits: null,
  deviceReady: false,
  deviceKind: 'none',
  device: 'ready',
  practice,
})

let root: Root
let host: HTMLElement

function Island({ word }: { word: number }) {
  const [live, setLive] = useState<LiveTipValue | null>(null)
  return createElement(
    'div',
    { 'data-word': word },
    createElement(LiveTip, {
      article: ARTICLE,
      passage: LINE,
      onLive: setLive,
    }),
    createElement(TipBar, {
      article: ARTICLE,
      firstPaint: FIRST,
      live,
      passage: LINE,
      keep: noKeep,
      onLockChange: () => {},
      onHoldLine: () => {},
      onSent: () => {},
      newcomerKit: firstTipKit,
    } as never)
  )
}
let words = 0
/** The balance as the server gives it now. */
const says = (practice: Practice) =>
  act(async () => {
    backend.balance = balance(practice)
    root.render(createElement(Island, { word: ++words }))
    for (let i = 0; i < 4; i++) {
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(0)
    }
  })
const control = () =>
  (host.querySelector('[data-when="held"]')?.textContent ?? '').trim()
const passkey = () => firstTipWriter.unaskedCredential()

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession(`${READER}|s1`)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  act(() => root.unmount())
  await vi.dynamicImportSettled()
  host.remove()
  firstTipWriter.set({ phase: 'idle' })
  paymentsStore.setSession(null)
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('an account that did not open', () => {
  beforeEach(() => {
    account.open = false
  })
  afterEach(() => {
    account.open = true
  })

  it('the bar offers the tip, and its start asks for the account first', async () => {
    const did: Practice = {
      ...NO_GIFT,
      first: 'pass-1',
      unopened: true,
      opening: 'ended',
    }
    await says(did)
    expect(control()).toBe('Tip $1')
    expect(passkey()).toEqual({
      credentialId: 'pass-1',
      user: READER,
      afterSaved: true,
    })
    // Tried again: the word is off while it opens.
    await says({ ...NO_GIFT, opening: 'soon' })
    expect(control()).not.toMatch(/tip \$1/i)
    expect(passkey()).toBeNull()
    // Open, and its gift did not come: only the gift is asked for.
    account.open = true
    await says({ ...NO_GIFT, first: 'pass-1' })
    expect(control()).toBe('Tip $1')
    expect(passkey()).toEqual({ credentialId: 'pass-1', user: READER })
  })

  it('it opens while the word stays: the start no longer asks for it', async () => {
    await says({ ...NO_GIFT, first: 'pass-1', unopened: true })
    expect(passkey()).toHaveProperty('afterSaved', true)
    account.open = true
    await says({ ...NO_GIFT, first: 'pass-1' })
    expect(control()).toBe('Tip $1')
    expect(passkey()).toEqual({ credentialId: 'pass-1', user: READER })
  })
})

describe('an account that did not open: money cannot be added to it', () => {
  beforeEach(() => {
    account.open = false
  })
  afterEach(() => {
    account.open = true
  })

  /** A gift was sent to it, and waits for it to open. */
  const GIFT = { started: true, grantWaiting: true }
  const TRYING = 'Your account is not open yet. Quilltip is trying again.'
  const ENDED = 'Your account did not open. Try again in your Pocket.'
  const WAITS = 'Your account opens when Quilltip sends your saved tip.'
  it.each<[string, Practice, string]>([
    ['tried again soon, no gift', { opening: 'soon' }, TRYING],
    [
      'tried again soon, a gift sent',
      { ...GIFT, opening: 'soon' },
      'Your practice money is on its way.',
    ],
    ['tried each hour', { ...GIFT, opening: 'trying' }, TRYING],
    ['a saved first tip waits, no gift', { opening: 'waits' }, WAITS],
    ['a saved first tip waits', { ...GIFT, opening: 'waits' }, WAITS],
    ['given up, a gift sent', { ...GIFT, opening: 'ended' }, ENDED],
    ['given up, and no gift now', { opening: 'ended' }, ENDED],
  ])('%s: the bar says what is so', async (_, practice, words) => {
    await says({ ...NO_GIFT, ...practice })
    expect(control()).toBe(words)
  })

  it('a reader with a wallet and no passkey account keeps the way to add money', async () => {
    await says(NO_GIFT)
    expect(control()).toBe('Add money to tip $1')
  })
})

describe('an open account whose first gift never came', () => {
  it('the bar offers the tip, for its passkey, for as long as the server says so', async () => {
    await says(NO_GIFT)
    expect(control()).not.toContain('Tip $1')
    expect(passkey()).toBeNull()
    await says({ ...NO_GIFT, first: 'pass-1' })
    expect(control()).toBe('Tip $1')
    // Its account is open: nothing is asked for before the gift.
    expect(passkey()).toEqual({ credentialId: 'pass-1', user: READER })
    // No end of its own, unlike the time after a press.
    await act(async () => void vi.advanceTimersByTime(24 * 3600_000))
    expect(control()).toBe('Tip $1')
    // The gift is on its way.
    await says({ ...NO_GIFT, grantWaiting: true })
    expect(control()).not.toContain('Tip $1')
    expect(passkey()).toBeNull()
  })

  it('nothing of a saved tip is shown with it, and no answer about one takes it off', async () => {
    await says({ ...NO_GIFT, first: 'pass-1' })
    act(() => hearSavedTip(null))
    expect(control()).toBe('Tip $1')
    expect(passkey()).toEqual({ credentialId: 'pass-1', user: READER })
    expect(firstTip.get()).toEqual({ phase: 'idle' })
    expect(document.documentElement.hasAttribute('data-tip-saved')).toBe(false)
    expect(host.textContent).not.toMatch(/saved/i)
  })

  it('an answer about a saved tip during a tip under way does not take the offer off', async () => {
    await says({ ...NO_GIFT, first: 'pass-1' })
    await act(async () =>
      firstTipWriter.set({
        phase: 'opening',
        id: 'first-tip-1',
        articleId: ARTICLE_ID,
        passage: { text: 'A line.', startOffset: 10, endOffset: 17 },
        amount: { cents: 100, display: '$1.00', short: '$1' },
        detail: 'Adding your practice money',
      } as never)
    )
    act(() => hearSavedTip(null))
    await act(async () => firstTipWriter.set({ phase: 'idle' }))
    expect(passkey()).toEqual({ credentialId: 'pass-1', user: READER })
    expect(control()).toBe('Tip $1')
  })

  it('after a saved tip that ended unsent: the word that is left counts, and its account is open', async () => {
    await says({ ...NO_GIFT, first: 'pass-1' })
    const again = { user: READER, credentialId: 'pass-1' }
    act(() => firstTipWriter.startAgain(null, 'gift'))
    act(() => firstTipWriter.startAgain(again))
    expect(passkey()).toEqual({ ...again, afterSaved: true })
    act(() => firstTipWriter.startAgain(again, 'gift'))
    act(() => firstTipWriter.startAgain(null))
    expect(passkey()).toEqual(again)
    expect(control()).toBe('Tip $1')
    act(() => firstTipWriter.startAgain(null, 'gift'))
    expect(passkey()).toBeNull()
  })

  it('goes with its reader, and with the page', async () => {
    await says({ ...NO_GIFT, first: 'pass-1' })
    act(() => paymentsStore.setSession('user-other|s2'))
    expect(passkey()).toBeNull()
    act(() => paymentsStore.setSession(`${READER}|s3`))
    await says({ ...NO_GIFT, first: 'pass-1' })
    expect(passkey()).toEqual({ credentialId: 'pass-1', user: READER })
    act(() => root.unmount())
    await vi.dynamicImportSettled()
    expect(passkey()).toBeNull()
    root = createRoot(host)
  })
})
