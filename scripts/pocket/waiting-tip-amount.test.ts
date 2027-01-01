/**
 * "Send" on a tip that waits in Balance, by the figure, the limits and the
 * price as the money layer gives them (`balanceViewOf`): it stands while the
 * balance covers the tip, the limits allow it and it can still be sent, and
 * nowhere else. A tip button asks the same of an amount, and then shows only
 * the four largest: for $5 both always agree, for a smaller tip not.
 */
import { describe, expect, it } from 'vitest'
import type { OutboxEntry } from '@/lib/payments/outbox'
import {
  balanceViewOf,
  readerItemsOf,
  type SessionRead,
} from '@/lib/payments/views'
import { waitingByBalance } from '@/lib/pocket/waitingTip'

const NOW = Date.UTC(2026, 10, 27, 18)
/** One XLM is 50 cents, so each whole cent is a whole number of base units. */
const PRICE = 0.5
const units = (cents: number) => String(cents * 200_000)

type Session = NonNullable<SessionRead>
/** What the server says of a balance of `cents`. */
const session = (cents: number, over: object = {}) =>
  ({
    userId: 'u1',
    accountAddress: 'GREADER',
    network: 'testnet',
    prices: [{ token: 'xlm', usd: PRICE, at: NOW }],
    ledger: { sequence: 100, closedAt: NOW },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'open',
    tokens: [{ token: 'xlm', contractId: 'C', available: units(cents) }],
    pendingCents: 0,
    limits: limits(),
    devices: [],
    recentRequestIds: [],
    onChain: true,
    ...over,
  }) as unknown as Session
/** With `today` cents of tips accepted so far. */
const limits = ({ today = 0, min = 4, most = 500 } = {}) => ({
  perTipCents: most,
  dailyCents: 2_000,
  acceptedDay: '2026-11-27',
  acceptedTodayCents: today,
  minTipCents: min,
  quickTipMaxCents: most,
  defaultTipCents: 100,
})

const tip = (over: Partial<OutboxEntry> = {}) =>
  ({
    requestId: 'waits',
    userId: 'u1',
    articleId: 'a1',
    passage: null,
    amountCents: 500,
    estimate: units(500),
    createdAt: NOW - 1_000,
    waiting: true,
    meta: { articleTitle: 'On Writing', writerName: 'Ada', href: null },
    ...over,
  }) as OutboxEntry
/** Another tip of this page, on its way. */
const other = tip({
  requestId: 'other',
  amountCents: 100,
  estimate: units(100),
  waiting: undefined,
})

/** What stands for the waiting tip, and whether the tip button shows its
 * amount. */
function stands(from: Session, outbox = [tip()]) {
  const balance = balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: from,
    outbox,
    device: 'ready',
    online: true,
    now: NOW,
  })
  const [item] = readerItemsOf({
    entries: [],
    outbox,
    session: from,
    now: NOW,
  }).filter(({ waiting }) => waiting)
  return {
    state: waitingByBalance(balance, item!),
    offered: balance.amounts.some(({ cents }) => cents === item!.amount.cents),
  }
}

it('$5, the largest amount there is: Send stands where the tip button shows it, and nowhere else', () => {
  const seen = new Set<string>()
  for (const cents of [0, 1, 499, 500, 501, 2_000])
    for (const today of [0, 1_500, 1_501, 2_000])
      for (const min of [4, 500, 501])
        for (const most of [499, 500]) {
          const of = session(cents, { limits: limits({ today, min, most }) })
          const { state, offered } = stands(of)
          const why = `${cents} cents, ${today} today, from ${min} to ${most}`
          expect(state === 'send', why).toBe(offered)
          if (cents < 500) expect(state, why).toBe(cents ? 'low' : 'none')
          else if (!offered) expect(state, why).toBe('over')
          seen.add(state)
        }
  expect([...seen].sort()).toEqual(['low', 'none', 'over', 'send'])
})

it.each([
  [49, { state: 'low', offered: false }],
  [50, { state: 'send', offered: true }],
  [499, { state: 'send', offered: true }],
  // From here on four larger ones fit, and the button shows those.
  [500, { state: 'send', offered: false }],
  [2_000, { state: 'send', offered: false }],
])(
  '50 cents, with %i there: Send stands while they cover it, also where the tip button shows only larger amounts',
  (cents, expected) => {
    const waits = tip({ amountCents: 50, estimate: units(50) })
    expect(stands(session(cents), [waits])).toEqual(expected)
  }
)

it('practice money and the reader’s own are one figure, and only what is above it is not covered', () => {
  const both = (own: number) =>
    session(0, {
      practice: { started: true },
      tokens: [
        {
          token: 'xlm',
          contractId: 'C',
          available: units(300 + own),
          pots: {
            gift: {
              converted: false,
              availableCents: 300,
              available: units(300),
            },
            own: { available: units(own) },
          },
        },
      ],
    })
  expect(stands(both(199)).state).toBe('low')
  expect(stands(both(200)).state).toBe('send')
})

describe('another tip on its way is taken off until it ends; the one that waits never is', () => {
  it.each([
    ['the figure', session(550), 'low'],
    [
      'today’s limit',
      session(2_000, { limits: limits({ today: 1_450 }) }),
      'over',
    ],
  ])('%s', (_what, from, meanwhile) => {
    expect(stands(from).state).toBe('send')
    expect(stands(from, [tip(), other]).state).toBe(meanwhile)
    expect(stands(from, [tip()]).state).toBe('send')
  })
})

describe('with no price for a tip it cannot go out, and only a figure the reader sees is said not to cover it', () => {
  it.each([
    ['a price too old for a tip', 2_000, { limits: null }, 'over'],
    ['the same, and too little', 499, { limits: null }, 'low'],
    ['no price, so no figure', 499, { limits: null, prices: [] }, 'over'],
    ['the same, and the limits are there', 499, { prices: [] }, 'over'],
  ])('%s', (_what, cents, over, state) => {
    const of = session(cents, over)
    expect(stands(of)).toEqual({ state, offered: false })
  })
})

// The queue sends nothing older than four and a half minutes, and the time
// these views are made with can be half a minute old.
it.each([
  [-1, 'send'],
  [0, 'send'],
  [1, 'over'],
])('four minutes old and %i ms: %s', (past, state) => {
  const createdAt = NOW - 4 * 60_000 - past
  expect(stands(session(2_000), [tip({ createdAt })]).state).toBe(state)
  // A tip on its way has no such end of its own.
  const [sent] = readerItemsOf({
    entries: [],
    outbox: [{ ...other, createdAt }],
    session: undefined,
    now: NOW,
  })
  expect(sent).not.toHaveProperty('late')
})
