/**
 * Balance sessions as the server sends them (`balance.session`,
 * convex/balance.ts) for the kinds of money a reader can hold,
 * turned into the balance view by the money layer's own
 * `balanceViewOf`, so the fixture shows exactly what a reader would.
 *
 * - `practice`: a passkey reader after a first $1 tip from a $5 gift. The
 *   gift's tokens were granted with a margin (489,624,050 base units at
 *   0.122543 USD per XLM), so the token pot is worth about $5.00 while the
 *   practice money left is exactly $4.00.
 * - `practice-spent`: the same reader once the gift is spent. Tokens are
 *   left over from the margin; they are never shown.
 * - `practiceAgainSession`: one of those readers after practice money
 *   again (a refill): a whole gift added to what was left, so $5.00 after
 *   the spent gift and $9.00 after the $4.00.
 * - `practice-and-own`: practice money and money of the reader's own, both
 *   in one balance (the two pots; not offered in the first release).
 */
import { balanceViewOf, type SessionRead } from '../../../lib/payments/views'
import type { BalanceView } from '../../../lib/payments/types'

export const PRACTICE_PRICE = 0.122543
/** A $5.00 gift of practice money, granted with its margin. */
const GIFT_UNITS = BigInt(489_624_050)
/** The first $1 tip, at the gift's price. */
const TIP_UNITS = BigInt(81_604_008)

type Pot = { available: string; availableCents: number; converted: boolean }

function session(
  now: number,
  o: {
    confirmed: bigint
    outstanding: bigint
    gift: Pot
    own: Pot
    pendingCents: number
    practiceStarted?: boolean
  }
): NonNullable<SessionRead> {
  const available = o.confirmed - o.outstanding
  return {
    userId: 'reader' as never,
    sessionId: 'session' as never,
    accountAddress: 'CREADER',
    network: 'testnet',
    wallet: { address: 'CREADER', verifiedAt: 0 },
    prices: [{ token: 'xlm', usd: PRACTICE_PRICE, at: now }],
    priceMaxAgeMs: 10 * 60_000,
    ledger: { sequence: 1_000, closedAt: now },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'open',
    tokens: [
      {
        token: 'xlm',
        contractId: 'CTOKEN',
        confirmed: o.confirmed.toString(),
        outstanding: o.outstanding.toString(),
        available: available.toString(),
        availableCents: Math.floor(
          (Number(available) * PRACTICE_PRICE * 100) / 1e7
        ),
        gift: o.gift.available,
        pots: { gift: o.gift, own: o.own },
      },
    ],
    availableCents: 0,
    pendingCents: o.pendingCents,
    limits: {
      perTipCents: 500,
      dailyCents: 2000,
      acceptedDay: new Date(now).toISOString().slice(0, 10),
      acceptedTodayCents: o.pendingCents,
      minTipCents: 1,
      quickTipMaxCents: 500,
      defaultTipCents: 100,
    },
    devices: [
      {
        keyId: 1,
        publicKey: 'a'.repeat(64),
        validUntilLedger: 120_000,
        revoked: false,
        granted: true,
      },
    ],
    recentRequestIds: [],
    onChain: true,
    practice: {
      started: o.practiceStarted ?? true,
      keyHere: false,
      grantsOn: true,
      grantWaiting: false,
    },
  } as unknown as NonNullable<SessionRead>
}

const NO_OWN: Pot = { available: '0', availableCents: 0, converted: true }

export function practiceSession(now: number): NonNullable<SessionRead> {
  const left = GIFT_UNITS - TIP_UNITS
  return session(now, {
    confirmed: GIFT_UNITS,
    outstanding: TIP_UNITS,
    gift: { available: left.toString(), availableCents: 400, converted: false },
    own: NO_OWN,
    pendingCents: 100,
  })
}

export function practiceSpentSession(now: number): NonNullable<SessionRead> {
  // Five $1 tips paid; the margin's tokens stay in the pot, never shown.
  const left = GIFT_UNITS - TIP_UNITS * BigInt(5)
  return session(now, {
    confirmed: left,
    outstanding: BigInt(0),
    gift: { available: left.toString(), availableCents: 0, converted: false },
    own: NO_OWN,
    pendingCents: 0,
  })
}

/** One of the two readers above after practice money again. The grant adds
 * a whole gift, tokens and cents, to what was left; it does not top up to
 * one gift. The tip that was not yet settled stays as it was. */
export function practiceAgainSession(
  now: number,
  spent: boolean
): NonNullable<SessionRead> {
  const settled = spent ? TIP_UNITS * BigInt(5) : BigInt(0)
  const outstanding = spent ? BigInt(0) : TIP_UNITS
  const confirmed = GIFT_UNITS * BigInt(2) - settled
  return session(now, {
    confirmed,
    outstanding,
    gift: {
      available: (confirmed - outstanding).toString(),
      availableCents: (spent ? 0 : 400) + 500,
      converted: false,
    },
    own: NO_OWN,
    pendingCents: spent ? 0 : 100,
  })
}

export function practiceAndOwnSession(now: number): NonNullable<SessionRead> {
  const gift = BigInt(195_849_620)
  const own = BigInt(500_000_000)
  return session(now, {
    confirmed: gift + own,
    outstanding: BigInt(0),
    gift: { available: gift.toString(), availableCents: 200, converted: false },
    own: {
      available: own.toString(),
      availableCents: Math.floor((Number(own) * PRACTICE_PRICE * 100) / 1e7),
      converted: true,
    },
    pendingCents: 0,
  })
}

/** One of the first two readers on a phone with no practice key of its own:
 * what the server offers it (`refillNew`) comes with a new key. */
export function newPhoneView(
  now: number,
  spent: boolean,
  refillNew: { refillFor: string; signedInUntil: number | null } | null
): BalanceView {
  const s = spent ? practiceSpentSession(now) : practiceSession(now)
  return balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: {
      ...s,
      practice: { ...s.practice, ...(refillNew ? { refillNew } : {}) },
    },
    outbox: [],
    device: 'needs-setup',
    deviceKind: 'none',
    online: true,
    now,
    asOf: now,
    practiceKeyMissing: true,
  })
}

/** The money layer's view of one of these sessions, on this phone. */
export function practiceView(
  s: NonNullable<SessionRead>,
  now: number,
  practiceKeyHere = true
): BalanceView {
  return balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: s,
    outbox: [],
    device: 'ready',
    deviceKind: 'ready',
    online: true,
    now,
    asOf: now,
    practiceKeyHere,
  })
}
