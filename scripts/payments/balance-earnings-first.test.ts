// @vitest-environment happy-dom
/**
 * A writer's Balance (components/pocket/Pocket.tsx) when the tip balance is
 * empty and there are earnings: the earnings lead, with no reader's
 * "$0.00 Ready to tip" above them, and adding money is one quiet line below,
 * true for the account (a passkey account cannot be funded from a wallet).
 * Quick tips stay reachable there. With money to tip, or nothing earned,
 * the balance keeps its own order. While either answer is loading, one
 * placeholder holds both sections, so the order never changes after the
 * first one drawn. The earnings say when a tip shows and that they stay
 * here. A first tip on its way, with nothing arrived or paid, is their one
 * figure, with the words it was given for.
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

import { ORDER_HOLD_MS, Pocket } from '@/components/pocket/Pocket'
import { writerMemory } from '@/components/pocket/writerMemory'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import { fakePayments } from '@/lib/payments/fake'
import { formatMoney, formatTokenAmount, money } from '@/lib/payments/money'
import type {
  ActivityView,
  BalanceView,
  EarningsView,
} from '@/lib/payments/types'
import { BalanceSourceContext } from '@/shell/balance'

const NOW = Date.UTC(2026, 11, 7, 21, 40, 0)
const ON_ITS_WAY =
  'Quilltip records a new tip first and shows it as on its way. Your share arrives in your earnings only after Stellar testnet confirms it.'
const LAGGING =
  'Some tips are taking longer than usual. Quilltip has recorded them, but they have not arrived in your earnings yet.'
const STAYS = 'Your earnings stay here.'

let root: Root | null = null
afterEach(async () => {
  vi.useRealTimers()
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

/** One $1 tip on its way and $13.65 arrived, as a new writer might have. */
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

type Answers = {
  balance: BalanceView
  earnings: EarningsView
  passkey?: boolean | null
  /** The tips to this writer; none unless a case says so. */
  received?: ActivityView
}

async function balanceOf(
  balance: BalanceView,
  earnings: EarningsView,
  passkey?: boolean | null,
  received?: ActivityView
): Promise<HTMLElement> {
  return (await mountAnswers({ balance, earnings, passkey, received })).el
}

/** Mounts the balance; `answer` renders it again with new answers. */
async function mountAnswers(first: Answers) {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  const none = fakePayments('empty', { now: NOW }).writerActivity
  const draw = ({ balance, earnings, passkey, received = none }: Answers) =>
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
              useActivity: (role) => (role === 'writer' ? received : none),
              ...(passkey === undefined
                ? {}
                : { usePasskeyAccount: () => passkey }),
            },
          },
          h(Pocket)
        )
      )
    )
  await act(async () => draw(first))
  return {
    el,
    answer: async (next: Answers) => {
      await act(async () => draw(next))
    },
  }
}

const text = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ')
const earningsOf = (el: HTMLElement) =>
  el.querySelector('[aria-labelledby="pocket-earnings"]')!
/** The tip balance's own section, with its figure. */
const spendOf = (el: HTMLElement) =>
  el.querySelector('section[aria-label="Ready to tip"]')!
/** The quiet line under the earnings. */
const quietOf = (el: HTMLElement) =>
  el.querySelector('section[aria-label="Add money"]')
const follows = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('a writer with earnings and an empty tip balance', () => {
  it('leads with the earnings, then one quiet Add testnet money line, for a wallet account', async () => {
    const el = await balanceOf(noBalance(), earned())
    const t = text(el)
    expect(follows(earningsOf(el), quietOf(el)!)).toBe(true)
    expect(spendOf(el)).toBeNull()
    expect(t).not.toContain('Ready to tip')
    expect(t).not.toContain('Money comes from a Stellar testnet wallet.')
    const add = quietOf(el)!.querySelector('a')!
    expect(add.textContent).toBe('Add testnet money')
    expect(add.getAttribute('data-variant')).toBe('quiet')
    expect(quietOf(el)!.textContent).toBe('Add testnet money')
    // Quick tips stay below, where a device's quick tips are turned off.
    const quick = el.querySelector('[data-quick-tips]')!
    expect(follows(quietOf(el)!, quick)).toBe(true)
    // The earnings open the balance with no rule above them.
    expect(earningsOf(el).getAttribute('data-lead')).toBe('true')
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
    expect(follows(earningsOf(el), quietOf(el)!)).toBe(true)
    expect(quietOf(el)!.textContent).toBe('Adding your own money comes later.')
    expect(el.querySelector('[data-quick-tips]')).not.toBeNull()
    expect(t).not.toMatch(/wallet/i)
    expect(t).not.toContain('Add testnet money')
    expect(t).not.toContain('Ready to tip')
    expect(t).toContain('On its way, 1 tip')
    expect(t).toContain(ON_ITS_WAY)
    expect(t).toContain('Arrived')
    expect(t).toContain(
      'Withdrawing to a passkey account comes later. Your earnings stay yours here.'
    )
  })

  it('says nothing about adding money until it is known whether the account is a passkey account', async () => {
    const el = await balanceOf(noBalance(), earned(), null)
    // No empty labelled region: nothing at all until it is known.
    expect(quietOf(el)).toBeNull()
    expect(spendOf(el)).toBeNull()
    expect(el.querySelector('[data-quick-tips]')).not.toBeNull()
    expect(text(el)).not.toContain('Add testnet money')
    expect(text(el)).not.toContain('Adding your own money comes later.')
  })

  it('tells a practice reader who writes that their own money comes later, or that practice money is on its way', async () => {
    const spent = await balanceOf(
      noBalance({ status: 'ready', holds: 'practice' }),
      earned()
    )
    expect(quietOf(spent)!.textContent).toBe(
      'Adding your own money comes later.'
    )
    // Practice money has no quick tips of its own.
    expect(spent.querySelector('[data-quick-tips]')).toBeNull()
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
    expect(quietOf(waiting)!.textContent).toBe(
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

  it('while tipping is paused for the price', async () => {
    const el = await balanceOf(
      noBalance({ status: 'ready', pricePausedUntil: NOW + 60_000 }),
      earned()
    )
    expect(follows(spendOf(el), earningsOf(el))).toBe(true)
    expect(quietOf(el)).toBeNull()
  })

  it('while the balance is being withdrawn', async () => {
    const el = await balanceOf(
      noBalance({ status: 'closing', holds: 'own' }),
      earned()
    )
    // Named for what it is while closing: what comes back, not what tips.
    const closing = el.querySelector('section[aria-label="Comes back to you"]')!
    expect(follows(closing, earningsOf(el))).toBe(true)
    expect(text(el)).toContain('Your balance is being withdrawn.')
  })
})

/** Which section comes first, or the placeholder while neither shows. */
function orderOf(el: HTMLElement) {
  const earn = el.querySelector('[aria-labelledby="pocket-earnings"]')
  const spend = el.querySelector('section[aria-label="Ready to tip"]')
  if (!earn && !spend)
    return el.querySelector('.qt-pocket__earn-placeholder')
      ? 'placeholder'
      : 'spend-only'
  if (!earn) return 'spend-only'
  if (!spend) return 'earnings-first'
  return follows(spend, earn) ? 'spend-first' : 'earnings-first'
}

const LOADING_BALANCE = { status: 'loading', available: null } as const
const LOADING_EARNINGS: Partial<EarningsView> = {
  status: 'loading',
  isWriter: null,
  pending: null,
  available: null,
  collected: null,
  total: null,
  onHold: null,
  notPaid: null,
  counts: null,
}

describe('while the answers arrive, the order never changes once drawn', () => {
  const drawn = async (steps: Answers[]) => {
    const { el, answer } = await mountAnswers(steps[0]!)
    const orders = [orderOf(el)]
    for (const step of steps.slice(1)) {
      await answer(step)
      orders.push(orderOf(el))
    }
    const shown = orders.filter((o) => o !== 'placeholder')
    return { orders, el, settled: new Set(shown) }
  }

  it('a returning writer: one placeholder while the balance loads, then the earnings first', async () => {
    writerMemory.set(null, true)
    const { orders, settled, el } = await drawn([
      { balance: noBalance(LOADING_BALANCE), earnings: earned() },
      { balance: noBalance(), earnings: earned() },
    ])
    expect(orders).toEqual(['placeholder', 'earnings-first'])
    expect(settled.size).toBe(1)
    expect(text(el)).not.toContain('Ready to tip')
  })

  it('a writer not yet known: no "$0.00 Ready to tip" or wallet line before the earnings answer', async () => {
    const { el, answer } = await mountAnswers({
      balance: noBalance(),
      earnings: earned(LOADING_EARNINGS),
    })
    expect(orderOf(el)).toBe('placeholder')
    expect(text(el)).not.toMatch(/\$\s?\d/)
    expect(text(el)).not.toContain('Ready to tip')
    expect(text(el)).not.toContain('Money comes from a Stellar testnet wallet.')
    await answer({ balance: noBalance(), earnings: earned() })
    expect(orderOf(el)).toBe('earnings-first')
  })

  it('money to tip shows before the earnings answer: the balance first, the earnings space held below', async () => {
    const ready = fakePayments('ready', { now: NOW }).balance
    const { el, answer } = await mountAnswers({
      balance: noBalance(LOADING_BALANCE),
      earnings: earned(LOADING_EARNINGS),
    })
    expect(orderOf(el)).toBe('placeholder')
    // The balance answers with money: spending leads whatever the earnings
    // say, so it shows at once.
    await answer({ balance: ready, earnings: earned(LOADING_EARNINGS) })
    expect(orderOf(el)).toBe('spend-only')
    expect(text(el)).toContain('Ready to tip')
    expect(el.querySelector('[data-quick-tips]')).not.toBeNull()
    expect(el.querySelector('.qt-pocket__earn-placeholder')).not.toBeNull()
    await answer({ balance: ready, earnings: earned() })
    expect(orderOf(el)).toBe('spend-first')
  })

  it('earnings with nothing in them settle the order: the balance first while it loads', async () => {
    const nothing = earned({
      pending: money(0),
      available: money(0),
      total: money(0),
      counts: { pending: 0, onHold: 0, notPaid: 0, settled: 0 },
    })
    const { orders } = await drawn([
      { balance: noBalance(LOADING_BALANCE), earnings: nothing },
      { balance: noBalance(), earnings: nothing },
    ])
    expect(orders).toEqual(['spend-first', 'spend-first'])
  })

  it('a reader is not held back: the balance shows while earnings load once they are known not to write', async () => {
    writerMemory.set(null, false)
    const ready = fakePayments('ready', { now: NOW }).balance
    const { orders } = await drawn([
      { balance: ready, earnings: earned(LOADING_EARNINGS) },
      {
        balance: ready,
        earnings: earned({
          isWriter: false,
          pending: money(0),
          available: money(0),
          total: money(0),
          counts: { pending: 0, onHold: 0, notPaid: 0, settled: 0 },
        }),
      },
    ])
    expect(orders).toEqual(['spend-only', 'spend-only'])
  })
})

describe('earnings that do not answer never hide the balance', () => {
  it('releases the placeholder after the hold: the balance, quick tips and the earnings space show', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { el, answer } = await mountAnswers({
      balance: noBalance(),
      earnings: earned(LOADING_EARNINGS),
    })
    expect(orderOf(el)).toBe('placeholder')
    await act(async () => {
      vi.advanceTimersByTime(ORDER_HOLD_MS - 1)
    })
    expect(orderOf(el)).toBe('placeholder')
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(orderOf(el)).toBe('spend-only')
    expect(text(el)).toContain('Ready to tip')
    expect(el.querySelector('[data-quick-tips]')).not.toBeNull()
    expect(el.querySelector('.qt-pocket__earn-placeholder')).not.toBeNull()
    // A late answer that would lead moves nothing already drawn.
    await answer({ balance: noBalance(), earnings: earned() })
    expect(orderOf(el)).toBe('spend-first')
  })

  it('a known writer: after the hold, the balance first with the earnings loading below', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    writerMemory.set(null, true)
    const { el } = await mountAnswers({
      balance: noBalance(),
      earnings: earned({ ...LOADING_EARNINGS, isWriter: null }),
    })
    expect(orderOf(el)).toBe('placeholder')
    await act(async () => {
      vi.advanceTimersByTime(ORDER_HOLD_MS)
    })
    expect(orderOf(el)).toBe('spend-first')
    expect(earningsOf(el).getAttribute('aria-busy')).toBe('true')
  })

  it('releases at once while offline, and keeps that order once back online', async () => {
    const offline = noBalance({ online: false })
    const { el, answer } = await mountAnswers({
      balance: offline,
      earnings: earned(LOADING_EARNINGS),
    })
    expect(orderOf(el)).toBe('spend-only')
    expect(text(el)).toContain('Ready to tip')
    await answer({ balance: noBalance(), earnings: earned(LOADING_EARNINGS) })
    expect(orderOf(el)).toBe('spend-only')
    await answer({ balance: noBalance(), earnings: earned() })
    expect(orderOf(el)).toBe('spend-first')
  })
})

/** The earnings' figures in page order: label, size and digits. */
function earningsFigures(el: HTMLElement) {
  return [...earningsOf(el).querySelectorAll<HTMLElement>('.qt-money')].map(
    (figure) => [
      (figure.querySelector('.qt-money__label')?.textContent ?? '').trim(),
      figure.dataset.size,
      figure.querySelector('.qt-money__digits')?.textContent ?? '',
    ]
  )
}

/** A writer's first tip, on its way: nothing has arrived or been paid. */
const firstTip = (over: Partial<EarningsView> = {}) =>
  earned({
    available: money(0),
    total: money(97.5),
    counts: { pending: 1, onHold: 0, notPaid: 0, settled: 0 },
    ...over,
  })

/** The one tip to this writer, on its way, changed as a case needs. */
function firstReceived(
  over: Partial<ActivityView['items'][number]> = {}
): ActivityView {
  const sent = fakePayments('sent', { now: NOW }).writerActivity
  const tip = sent.items.find((item) => item.status === 'sent')!
  return { ...sent, items: [{ ...tip, ...over }] }
}

const FIRST = [['On its way, 1 tip', 'xl', '$0.975']]

describe('a first tip on its way', () => {
  for (const [kind, passkey] of [
    ['wallet', false],
    ['passkey', true],
  ] as const)
    it(`is the one figure, with the whole words it was given for (${kind} account)`, async () => {
      const el = await balanceOf(
        noBalance(),
        firstTip(),
        passkey,
        firstReceived({
          passage: 'Leave it …',
          passageWhole: 'Leave it overnight, and read it aloud.',
          article: { title: 'The Winter Shelf', url: null },
        } as never)
      )
      expect(earningsFigures(el)).toEqual(FIRST)
      expect(text(el)).not.toContain('Arrived')
      expect(earningsOf(el).querySelector('blockquote')!.textContent).toBe(
        'Leave it overnight, and read it aloud.'
      )
      expect(earningsOf(el).querySelector('figcaption')!.textContent).toBe(
        'From The Winter Shelf'
      )
      expect(text(el)).toContain(ON_ITS_WAY)
    })

  it('is the one figure beside a balance with money to tip', async () => {
    const el = await balanceOf(
      fakePayments('ready', { now: NOW }).balance,
      firstTip(),
      false,
      firstReceived()
    )
    expect(earningsFigures(el)).toEqual(FIRST)
  })

  it('says when it was for the whole article', async () => {
    const el = await balanceOf(
      noBalance(),
      firstTip(),
      false,
      firstReceived({ passage: null, passageWhole: undefined })
    )
    expect(earningsOf(el).querySelector('blockquote')).toBeNull()
    expect(earningsOf(el).querySelector('figcaption')!.textContent).toMatch(
      /^For the whole of ./
    )
  })

  it('shows no words when the list does not say which tip it is', async () => {
    const one = firstReceived()
    const lists: ActivityView[] = [
      { ...one, items: [] },
      { ...one, status: 'unavailable', items: [] },
      { ...one, items: [{ ...one.items[0]!, status: 'on-chain' }] },
      { ...one, items: [one.items[0]!, { ...one.items[0]!, id: 'other' }] },
    ]
    for (const received of lists) {
      const el = await balanceOf(noBalance(), firstTip(), false, received)
      expect(earningsFigures(el)).toEqual(FIRST)
      expect(earningsOf(el).querySelector('figure, blockquote')).toBeNull()
      await act(async () => root?.unmount())
    }
  })

  it('shows no one tip\u2019s words when two are on their way', async () => {
    const el = await balanceOf(
      noBalance(),
      firstTip({
        pending: money(195),
        counts: { pending: 2, onHold: 0, notPaid: 0, settled: 0 },
      }),
      false,
      firstReceived()
    )
    expect(earningsFigures(el)).toEqual([['On its way, 2 tips', 'xl', '$1.95']])
    expect(earningsOf(el).querySelector('figure, blockquote')).toBeNull()
  })

  it('leaves the first place to Arrived once money has arrived, was paid out, or is on hold', async () => {
    const arrived = await balanceOf(
      noBalance(),
      earned(),
      false,
      firstReceived()
    )
    expect(earningsFigures(arrived).slice(0, 2)).toEqual([
      ['Arrived', 'xl', '$13.65'],
      ['On its way, 1 tip', 'pending', '$0.975'],
    ])
    expect(earningsOf(arrived).querySelector('figure')).toBeNull()
    await act(async () => root?.unmount())
    const paid = await balanceOf(
      noBalance(),
      firstTip({ collected: money(97.5), total: money(195) }),
      false,
      firstReceived()
    )
    expect(earningsFigures(paid)[0]).toEqual(['Arrived', 'xl', '$0.00'])
    await act(async () => root?.unmount())
    const held = await balanceOf(
      noBalance(),
      firstTip({
        pending: money(0),
        onHold: money(97.5),
        counts: { pending: 0, onHold: 1, notPaid: 0, settled: 0 },
      }),
      false
    )
    expect(earningsFigures(held)[0]).toEqual(['Arrived', 'xl', '$0.00'])
  })
})
