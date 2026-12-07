// @vitest-environment happy-dom
/**
 * A writer's Balance (components/pocket/Pocket.tsx) when the tip balance is
 * empty and there are earnings: the earnings lead, with no reader's
 * "$0.00 Ready to tip" above them, and adding money is one quiet line below,
 * true for the account (a passkey account cannot be funded from a wallet).
 * With money to tip, or nothing earned, the balance keeps its own order.
 * The earnings say when a tip shows and that earnings stay here.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
vi.mock('@/components/pocket/money/QuickTipsSection', () => ({
  QuickTipsSection: () => h('p', { 'data-quick-tips': '' }, 'Quick tips'),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/pocket',
  useRouter: () => ({ push: () => {} }),
}))

import { Pocket } from '@/components/pocket/Pocket'
import { writerMemory } from '@/components/pocket/writerMemory'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import { fakePayments } from '@/lib/payments/fake'
import { formatMoney, formatTokenAmount, money } from '@/lib/payments/money'
import type { BalanceView, EarningsView } from '@/lib/payments/types'
import { BalanceSourceContext } from '@/shell/balance'

const NOW = Date.UTC(2026, 11, 7, 21, 40, 0)
const ON_ITS_WAY =
  'A tip shows here the moment a reader sends it, and usually arrives within a minute.'
const LAGGING =
  'Some tips are taking longer than usual. They stay On its way until they arrive.'
const STAYS =
  'Moving earnings out of Quilltip comes later. Until then, they stay yours here.'

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  writerMemory.forget()
})

/** The server's answer for a signed-in account with no balance yet. */
function noBalance(over: Partial<BalanceView> = {}): BalanceView {
  const base = fakePayments('empty', { now: NOW }).balance
  return {
    ...base,
    status: 'none',
    available: money(0),
    pending: money(0),
    exact: null,
    price: null,
    holds: null,
    ...over,
  }
}

/** One $1 tip on its way and $13.65 arrived, as the lab's writer had. */
function earned(over: Partial<EarningsView> = {}): EarningsView {
  return {
    status: 'ready',
    isWriter: true,
    pending: money(97.5),
    available: money(1365),
    collected: money(0),
    total: money(1462.5),
    onHold: money(0),
    notPaid: money(0),
    counts: { pending: 1, onHold: 0, notPaid: 0, settled: 14 },
    lagging: false,
    oldestPendingAt: NOW - 5_000,
    exact: null,
    asOf: NOW,
    ...over,
  }
}

async function balanceOf(
  balance: BalanceView,
  earnings: EarningsView,
  passkey?: boolean | null
): Promise<HTMLElement> {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  const activity = fakePayments('empty', { now: NOW }).writerActivity
  await act(async () =>
    root!.render(
      h(
        BalanceSourceContext.Provider,
        {
          value: () => ({
            auth: 'signed-in' as const,
            available: balance.available,
            status: 'ready' as const,
          }),
        },
        h(
          PocketSourceContext.Provider,
          {
            value: {
              ...unwiredSource,
              useWired: () => true,
              format: { money: formatMoney, token: formatTokenAmount },
              useBalance: () => balance,
              useEarnings: () => earnings,
              useActivity: () => activity,
              ...(passkey === undefined
                ? {}
                : { usePasskeyAccount: () => passkey }),
            },
          },
          h(Pocket)
        )
      )
    )
  )
  return el
}

const text = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ')
const earningsOf = (el: HTMLElement) =>
  el.querySelector('[aria-labelledby="pocket-earnings"]')!
const spendOf = (el: HTMLElement) =>
  el.querySelector('section[aria-label="Ready to tip"]')!
const follows = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('a writer with earnings and an empty tip balance', () => {
  it('leads with the earnings, then one quiet Add testnet money line, for a wallet account', async () => {
    const el = await balanceOf(noBalance(), earned())
    const t = text(el)
    expect(follows(earningsOf(el), spendOf(el))).toBe(true)
    expect(t).not.toContain('Ready to tip')
    expect(t).not.toContain('Money comes from a Stellar testnet wallet.')
    expect(t).not.toContain('Quick tips')
    const add = spendOf(el).querySelector('a')!
    expect(add.textContent).toBe('Add testnet money')
    expect(add.getAttribute('data-variant')).toBe('quiet')
    expect(spendOf(el).textContent).toBe('Add testnet money')
    expect(t).toContain('$0.975')
    expect(t).toContain(ON_ITS_WAY)
    expect(t).toContain(STAYS)
    expect(t).not.toMatch(/withdraw/i)
    expect(el.querySelector('button')?.textContent ?? '').not.toMatch(
      /Withdraw/
    )
  })

  it('offers no wallet to a passkey account: its line says adding money comes later, and no wallet figure shows', async () => {
    const el = await balanceOf(noBalance(), earned(), true)
    const t = text(el)
    expect(follows(earningsOf(el), spendOf(el))).toBe(true)
    expect(spendOf(el).textContent).toBe('Adding your own money comes later.')
    expect(t).not.toMatch(/wallet/i)
    expect(t).not.toContain('Add testnet money')
    expect(t).not.toContain('Ready to tip')
    expect(t).toContain('On its way, 1 tip')
    expect(t).toContain(ON_ITS_WAY)
    expect(t).toContain('Arrived')
    expect(t).toContain(STAYS)
  })

  it('says nothing about adding money until it is known whether the account is a passkey account', async () => {
    const el = await balanceOf(noBalance(), earned(), null)
    expect(spendOf(el).textContent).toBe('')
    expect(text(el)).not.toContain('Add testnet money')
    expect(text(el)).not.toContain('Adding your own money comes later.')
  })

  it('tells a practice reader who writes that their own money comes later, or that practice money is on its way', async () => {
    const spent = await balanceOf(
      noBalance({ status: 'ready', holds: 'practice' }),
      earned()
    )
    expect(spendOf(spent).textContent).toBe(
      'Adding your own money comes later.'
    )
    await act(async () => root?.unmount())
    const waiting = await balanceOf(
      noBalance({
        status: 'ready',
        holds: 'practice',
        practice: {
          started: true,
          keyHere: false,
          grantsOn: true,
          grantWaiting: true,
        },
      }),
      earned()
    )
    expect(spendOf(waiting).textContent).toBe(
      'Your practice money is on its way.'
    )
  })

  it('replaces the on-its-way sentence with the lag notice when tips are slow', async () => {
    const t = text(await balanceOf(noBalance(), earned({ lagging: true })))
    expect(t).toContain(LAGGING)
    expect(t).not.toContain(ON_ITS_WAY)
  })
})

describe('the balance keeps its own order', () => {
  it('when the writer has money to tip', async () => {
    const ready = fakePayments('ready', { now: NOW }).balance
    const el = await balanceOf(ready, earned())
    expect(follows(spendOf(el), earningsOf(el))).toBe(true)
    expect(text(el)).toContain('Ready to tip')
  })

  it('when a tip is still on its way out of an empty balance', async () => {
    const el = await balanceOf(noBalance({ pending: money(100) }), earned())
    expect(follows(spendOf(el), earningsOf(el))).toBe(true)
  })

  it('when nothing is earned yet', async () => {
    const el = await balanceOf(
      noBalance(),
      earned({
        pending: money(0),
        available: money(0),
        total: money(0),
        counts: { pending: 0, onHold: 0, notPaid: 0, settled: 0 },
      })
    )
    expect(follows(spendOf(el), earningsOf(el))).toBe(true)
    expect(text(el)).toContain('Money comes from a Stellar testnet wallet.')
  })

  it('when the balance has not answered', async () => {
    const el = await balanceOf(
      noBalance({ status: 'loading', available: null }),
      earned()
    )
    expect(follows(spendOf(el), earningsOf(el))).toBe(true)
  })
})
