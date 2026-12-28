/**
 * Practice money in the balance view (lib/payments/views.ts): the server
 * sends two pots (`balance.session` `tokens[0].pots`), the gift
 * counted in cents. A reader who holds practice money only sees the
 * cents left, exact, with no token amount; own money stays converted.
 */
import { describe, expect, it } from 'vitest'
import { centsToBaseUnits } from '../../lib/payments/money'
import type { OutboxEntry } from '../../lib/payments/outbox'
import { balanceViewOf, type SessionRead } from '../../lib/payments/views'
import base from './fixtures/own-money-view-base.json'
import {
  PRACTICE_PRICE,
  practiceAndOwnSession,
  practiceSession,
  practiceSpentSession,
  practiceView,
} from '../../e2e/fixtures/pocket/practiceSessions'

const NOW = Date.UTC(2026, 11, 2, 18, 30, 0)

function sending(cents: number): OutboxEntry {
  return {
    requestId: 'r-sending',
    userId: 'reader',
    articleId: 'a1',
    passage: { text: 'A line worth a dollar.', startOffset: 1, endOffset: 20 },
    amountCents: cents,
    estimate: centsToBaseUnits(cents, PRACTICE_PRICE).toString(),
    createdAt: NOW - 1000,
    meta: { articleTitle: 'On Writing', writerName: 'Ada', href: null },
  }
}

const viewWith = (s: SessionRead, outbox: OutboxEntry[] = []) =>
  balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: s,
    outbox,
    device: 'ready',
    online: true,
    now: NOW,
    practiceKeyHere: true,
  })

describe('a reader who holds practice money only', () => {
  it('sees the cents left, exact, not the token pot converted', () => {
    // A balance after a first $1 tip: the token pot is worth
    // about $5.00 (the grant's margin), the practice money left is $4.00.
    const view = practiceView(practiceSession(NOW), NOW)
    expect(view.holds).toBe('practice')
    expect(view.available).toMatchObject({ cents: 400, display: '$4.00' })
    expect(view.available?.converted).not.toBe(true)
    expect(view.practiceLeft).toMatchObject({ cents: 400, display: '$4.00' })
    // No token amount: tokens left over are never shown.
    expect(view.exact).toBeNull()
    expect(view.pending?.cents).toBe(100)
    expect(view.practice?.keyHere).toBe(true)
  })

  it('takes a tip still sending here out of the cents left', () => {
    const view = viewWith(practiceSession(NOW), [sending(100)])
    expect(view.available).toMatchObject({ cents: 300, display: '$3.00' })
    expect(view.practiceLeft).toMatchObject({ cents: 300, display: '$3.00' })
    expect(view.pending?.cents).toBe(200)
    // The tip amounts fit the cents left, not the token pot.
    expect(Math.max(...view.amounts.map((a) => a.cents))).toBeLessThanOrEqual(
      300
    )
  })

  it('keeps the exact figure with no price; nothing can be tipped then', () => {
    const view = viewWith({ ...practiceSession(NOW), prices: [] })
    expect(view.available).toMatchObject({ cents: 400, display: '$4.00' })
    expect(view.exact).toBeNull()
    expect(view.amounts).toEqual([])
    expect(view.noAmountReason).toBe('price')
  })

  it('reads an exact $0.00 once the gift is spent, with no leftover tokens', () => {
    const view = practiceView(practiceSpentSession(NOW), NOW)
    expect(view.holds).toBe('practice')
    expect(view.available).toMatchObject({ cents: 0, display: '$0.00' })
    expect(view.practiceLeft).toMatchObject({ cents: 0, display: '$0.00' })
    expect(view.exact).toBeNull()
  })

  it('is a practice reader before the balance exists, once practice money started', () => {
    const s = {
      ...practiceSession(NOW),
      status: 'none',
      tokens: [],
      practice: {
        started: true,
        keyHere: false,
        grantsOn: true,
        grantWaiting: true,
      },
    } as unknown as SessionRead
    const view = viewWith(s)
    expect(view.status).toBe('none')
    expect(view.holds).toBe('practice')
    expect(view.available).toMatchObject({ cents: 0, display: '$0.00' })
    expect(view.practice?.grantWaiting).toBe(true)
  })
})

describe('the only tip of a balance, for the first receipt', () => {
  const tipped = (ids: string[], more: object = {}) => {
    const s = practiceSession(NOW)
    return {
      ...s,
      recentRequestIds: ids,
      practice: { ...s.practice, giftCents: 500, ...more },
    } as SessionRead
  }

  it('is named with the gift, in the figures of the server', () => {
    const view = viewWith(tipped(['r-1']))
    expect(view.onlyTip).toMatchObject({
      requestId: 'r-1',
      gift: { cents: 500, display: '$5.00' },
    })
    expect(view.available).toMatchObject({ cents: 400, display: '$4.00' })
  })

  it('is one tip where this device lists its own a second time', () => {
    expect(viewWith(tipped(['r-1', 'r-1'])).onlyTip?.requestId).toBe('r-1')
  })

  it.each([
    ['no tip', tipped([]), []],
    ['two tips', tipped(['r-2', 'r-1']), []],
    ['another one still sending here', tipped(['r-1']), [sending(100)]],
    [
      'another one here that waits for its reader',
      tipped(['r-1']),
      [{ ...sending(100), waiting: true as const }],
    ],
    ['no gift named by the server', tipped(['r-1'], { giftCents: 0 }), []],
    [
      'money of their own beside it',
      {
        ...practiceAndOwnSession(NOW),
        recentRequestIds: ['r-1'],
        practice: tipped([])!.practice,
      } as SessionRead,
      [],
    ],
  ])('is not named with %s', (_, session, outbox) => {
    expect(viewWith(session, outbox)).not.toHaveProperty('onlyTip')
  })

  it('is not named while the gift is not counted in cents', () => {
    const s = tipped(['r-1'])!
    const token = s.tokens[0]!
    const converted = {
      ...s,
      tokens: [
        {
          ...token,
          pots: {
            ...token.pots,
            gift: { ...token.pots.gift, converted: true },
          },
        },
      ],
    } as SessionRead
    expect(viewWith(converted)).not.toHaveProperty('onlyTip')
  })
})

describe('a reader who holds both pots', () => {
  it('sees one converted figure and the practice money in it', () => {
    const view = practiceView(practiceAndOwnSession(NOW), NOW)
    expect(view.holds).toBe('both')
    expect(view.available?.converted).toBe(true)
    expect(view.practiceLeft).toMatchObject({ cents: 200, display: '$2.00' })
    // The practice cents count as they are, the own money at its price.
    const own = Math.floor((500_000_000 * PRACTICE_PRICE * 100) / 1e7)
    expect(Math.floor(view.available!.cents)).toBe(own + 200)
    // No token amount for a figure that is part cents, part tokens.
    expect(view.exact).toBeNull()
  })
})

describe('a reader who holds own money only', () => {
  it('is unchanged: converted, with the exact token amount', () => {
    const s = practiceSession(NOW)
    const own = {
      ...s,
      practice: { ...s.practice!, started: false },
      tokens: [
        {
          ...s.tokens[0]!,
          gift: '0',
          pots: {
            gift: { available: '0', availableCents: 0, converted: true },
            own: {
              available: s.tokens[0]!.available,
              availableCents: 500,
              converted: true,
            },
          },
        },
      ],
    } as NonNullable<SessionRead>
    const view = viewWith(own)
    expect(view.holds).toBe('own')
    expect(view.practiceLeft ?? null).toBeNull()
    expect(view.available?.converted).toBe(true)
    expect(view.exact).toEqual({
      token: 'XLM',
      available: s.tokens[0]!.available,
    })
  })

  it('reads a session with no pots as own money', () => {
    const s = practiceSession(NOW)
    const { pots: _pots, ...token } = s.tokens[0]!
    const view = viewWith({
      ...s,
      practice: { ...s.practice!, started: false },
      tokens: [token],
    } as NonNullable<SessionRead>)
    expect(view.holds).toBe('own')
    expect(view.available?.converted).toBe(true)
  })
})

/** The session with `units` base units of the reader's own money. */
function withOwn(s: NonNullable<SessionRead>, units: string) {
  const token = s.tokens[0]!
  return {
    ...s,
    tokens: [
      {
        ...token,
        pots: {
          ...token.pots!,
          own: { available: units, availableCents: 0, converted: true },
        },
      },
    ],
  } as NonNullable<SessionRead>
}

describe('own money worth less than a cent', () => {
  it('leaves a reader of practice money with practice money', () => {
    const view = viewWith(withOwn(practiceSession(NOW), '1'))
    expect(view.holds).toBe('practice')
    expect(view.available).toMatchObject({ cents: 400, display: '$4.00' })
    expect(view.exact).toBeNull()
  })

  it('leaves a spent practice reader at an exact $0.00', () => {
    const view = viewWith(withOwn(practiceSpentSession(NOW), '1'))
    expect(view.holds).toBe('practice')
    expect(view.available).toMatchObject({ cents: 0, display: '$0.00' })
    expect(view.exact).toBeNull()
  })

  it('counts from one cent', () => {
    // One cent of tokens at the session's price, rounded up.
    const cent = centsToBaseUnits(1, PRACTICE_PRICE) + BigInt(1)
    const view = viewWith(withOwn(practiceSession(NOW), cent.toString()))
    expect(view.holds).toBe('both')
  })
})

describe('a reader with own money only, against the base', () => {
  /** A wallet reader: no practice money, the balance in the own pot. */
  function ownOnly(): NonNullable<SessionRead> {
    const s = practiceSession(NOW)
    return {
      ...s,
      practice: { ...s.practice!, started: false },
      tokens: [
        {
          ...s.tokens[0]!,
          gift: '0',
          pots: {
            gift: { available: '0', availableCents: 0, converted: true },
            own: {
              available: s.tokens[0]!.available,
              availableCents: 500,
              converted: true,
            },
          },
        },
      ],
    } as NonNullable<SessionRead>
  }
  const view = (s: SessionRead, outbox: OutboxEntry[] = [], extra = {}) =>
    balanceViewOf({
      authLoading: false,
      signedIn: true,
      session: s,
      outbox,
      device: 'ready',
      online: true,
      now: NOW,
      practiceKeyHere: false,
      ...extra,
    })
  // The base's own output for the same inputs (balanceViewOf at the base,
  // scripts/payments/fixtures/own-money-view-base.json): every field is
  // the same, and only the two new fields are added.
  const cases: [keyof typeof base.views, () => unknown][] = [
    ['plain', () => view(ownOnly())],
    ['sending', () => view(ownOnly(), [sending(100)])],
    ['noPrice', () => view({ ...ownOnly(), prices: [] })],
    [
      'paused',
      () =>
        view(ownOnly(), [], {
          pricePausedUntil: NOW + 60_000,
          pausedPriceUsd: 0.12,
        }),
    ],
  ]
  for (const [name, make] of cases)
    it(`${name}: equal to the base, field by field`, () => {
      const mine = JSON.parse(JSON.stringify(make())) as Record<string, unknown>
      expect(mine).toEqual({
        ...base.views[name],
        holds: 'own',
        practiceLeft: null,
      })
    })
})
