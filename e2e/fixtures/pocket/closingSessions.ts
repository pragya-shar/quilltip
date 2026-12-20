/**
 * A balance being withdrawn, as the server sends it (`balance.session`,
 * convex/balance.ts, `status: 'closing'` with `withdrawUnlockLedger`),
 * turned into the balance view by the money layer's own `balanceViewOf`,
 * so the day the fixture shows comes from the same ledger rule a reader's
 * does (`withdrawUnlock`, lib/payments/format.ts).
 *
 * - `closing`: the unlock ledger is two days of ledgers ahead of a fresh
 *   ledger read: a day, about two days from now.
 * - `closing-overdue`: the ledger read is two days old and still short of
 *   the unlock ledger, so its estimate is in the past: "soon".
 * - `closing-ready`: the latest ledger read is at the unlock ledger.
 * - `closing-no-day`: an older deployment's answer, with no
 *   `withdrawUnlockLedger` at all: no estimate, the 3-day wait.
 * - `closing-ready-practice`: unlocked, with none of the reader's own
 *   money and 3 XLM of practice money counted in cents ($0.38).
 * - `closing-ready-empty`: unlocked, with nothing left at all, for a
 *   reader who never had practice money (a wallet account can add money).
 * - `closing-ready-practice-spent`: unlocked, nothing left, for a practice
 *   reader: practice money started and is spent, so adding money comes
 *   later.
 *
 * Otherwise 20 XLM of the reader's own money at 0.127328 USD per XLM
 * (≈$2.54), no practice money.
 */
import { balanceViewOf, type SessionRead } from '../../../lib/payments/views'
import type { BalanceView } from '../../../lib/payments/types'

export type ClosingKind =
  | 'closing'
  | 'closing-overdue'
  | 'closing-ready'
  | 'closing-no-day'
  | 'closing-ready-practice'
  | 'closing-ready-empty'
  | 'closing-ready-practice-spent'

const PRICE = 0.127328
const UNITS = BigInt(200_000_000)
const GIFT_UNITS = BigInt(30_000_000)
/** Ledgers in a day at 5 seconds a ledger (lib/payments/format.ts). */
const DAY_LEDGERS = 17_280
const DAY_MS = 86_400_000
export const UNLOCK_LEDGER = 1_000_000

function clockFor(
  kind: ClosingKind,
  now: number
): { sequence: number; closedAt: number } {
  switch (kind) {
    case 'closing':
      return { sequence: UNLOCK_LEDGER - 2 * DAY_LEDGERS, closedAt: now }
    case 'closing-overdue':
      return { sequence: UNLOCK_LEDGER - 100, closedAt: now - 2 * DAY_MS }
    case 'closing-ready':
    case 'closing-ready-practice':
    case 'closing-ready-empty':
    case 'closing-ready-practice-spent':
      return { sequence: UNLOCK_LEDGER, closedAt: now }
    case 'closing-no-day':
      // A fresh read: the missing unlock ledger alone leaves no estimate.
      return { sequence: UNLOCK_LEDGER - 2 * DAY_LEDGERS, closedAt: now }
  }
}

export function closingSession(
  kind: ClosingKind,
  now: number
): NonNullable<SessionRead> {
  const practiceReader =
    kind === 'closing-ready-practice' || kind === 'closing-ready-practice-spent'
  const ownUnits =
    practiceReader || kind === 'closing-ready-empty' ? BigInt(0) : UNITS
  const giftUnits = kind === 'closing-ready-practice' ? GIFT_UNITS : BigInt(0)
  const own = {
    available: ownUnits.toString(),
    availableCents: Math.floor((Number(ownUnits) * PRICE * 100) / 1e7),
    converted: true,
  }
  // Practice money is counted in cents, never converted.
  const gift = practiceReader
    ? {
        available: giftUnits.toString(),
        availableCents: Math.floor((Number(giftUnits) * PRICE * 100) / 1e7),
        converted: false,
      }
    : { available: '0', availableCents: 0, converted: true }
  const total = ownUnits + giftUnits
  return {
    userId: 'reader' as never,
    sessionId: 'session' as never,
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: PRICE, at: now }],
    priceMaxAgeMs: 10 * 60_000,
    ledger: clockFor(kind, now),
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'closing',
    // An older deployment sends no such field.
    ...(kind !== 'closing-no-day' && { withdrawUnlockLedger: UNLOCK_LEDGER }),
    tokens: [
      {
        token: 'xlm',
        contractId: 'CTOKEN',
        confirmed: total.toString(),
        outstanding: '0',
        available: total.toString(),
        availableCents: own.availableCents + gift.availableCents,
        gift: giftUnits.toString(),
        pots: { gift, own },
      },
    ],
    availableCents: own.availableCents + gift.availableCents,
    pendingCents: 0,
    limits: null,
    devices: [],
    recentRequestIds: [],
    onChain: true,
    practice: {
      started: practiceReader,
      keyHere: false,
      grantsOn: true,
      grantWaiting: false,
    },
  } as unknown as NonNullable<SessionRead>
}

/** The money layer's view of a closing balance on this device. */
export function closingView(kind: ClosingKind, now: number): BalanceView {
  return balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: closingSession(kind, now),
    outbox: [],
    device: 'needs-setup',
    deviceKind: 'none',
    online: true,
    now,
    asOf: now,
  })
}
