/**
 * The reading from the server's balance session, and the operations the
 * sheets ask for. Pure, so a test pins where every figure comes from: the
 * price that converts dollars to XLM, and caps a device approval at $50,
 * is the server's cached price (`session.prices`), never another source,
 * and only while it is younger than the age a tip's price may have
 * (`priceMaxAgeMs`): an older price converts nothing.
 */
import { acceptsTabTipsAt, type TabStateTerms } from '@/lib/payments/tab-state'
import { depositStroops } from './amounts'
import type { DeviceKey, Operation, Reading } from './services'
import type { DeviceKind } from './plan'

/** The parts of `api.balance.session` the sheets read. */
export type SessionShape = {
  userId: string
  status: 'none' | 'open' | 'closing'
  tokens: { confirmed: string; available: string; gift?: string }[]
  prices: { token: string; usd: number; at: number }[]
  /** A price older than this is not used (the tip's rule). */
  priceMaxAgeMs?: number
  settlement: TabStateTerms
  ledger: { sequence: number; closedAt: number } | null
  /** Only while closing (convex/balance.ts). */
  withdrawUnlockLedger?: number | null
}

export function readingFromSession(
  session: SessionShape,
  input: {
    address: string | null
    keys: DeviceKey[]
    device: DeviceKind | null
    deviceKeyId: number | null
  },
  now: number
): Reading {
  const quote = session.prices.find((p) => p.token === 'xlm') ?? null
  const usable =
    quote !== null &&
    (session.priceMaxAgeMs === undefined ||
      now - quote.at <= session.priceMaxAgeMs)
  return {
    userId: session.userId,
    address: input.address,
    status: session.status,
    confirmed: session.tokens[0]?.confirmed ?? '0',
    available: session.tokens[0]?.available ?? '0',
    priceUsd: usable ? quote.usd : null,
    priceAt: quote?.at ?? null,
    // The server's rule by this clock: off, not ready, or a Tab state too
    // old (`acceptsTabTipsAt`) accepts no top-up.
    accepting: acceptsTabTipsAt(session.settlement, now),
    keys: input.keys,
    device: input.address ? input.device : null,
    deviceKeyId: input.deviceKeyId,
    ledger: session.ledger,
    // A withdrawal's unlock, only while closing. The unspent practice
    // money in the balance, whenever there is a balance: what a withdrawal
    // leaves, and how an open balance tells a paid withdrawal from a
    // deposit that cancelled it.
    ...(session.status === 'closing' && {
      withdrawUnlockLedger: session.withdrawUnlockLedger ?? null,
      gift: session.tokens[0]?.gift ?? '0',
    }),
    // An older answer without the gift leaves it out: not known.
    ...(session.status === 'open' &&
      session.tokens[0]?.gift !== undefined && {
        gift: session.tokens[0].gift,
      }),
  }
}

/**
 * Adding `cents`, with or without quick tips, at the reading's price. The
 * approval's cap counts from what the balance can tip with after the
 * deposit (`available`), the figure the review shows as the balance after.
 * The deposit is sized to read back as `cents` (`depositStroops`), within
 * `maxStroops`: the room the amounts were offered from. Null with no
 * price, and when no such deposit exists: nothing is then prepared.
 */
export function addOperation(
  reading: Pick<Reading, 'priceUsd' | 'available'>,
  cents: number,
  withQuickTips: boolean,
  maxStroops: string | null = null
): Extract<Operation, { kind: 'add' }> | null {
  if (!reading.priceUsd) return null
  const amount = depositStroops(cents, reading.priceUsd, maxStroops)
  if (amount === null) return null
  return {
    kind: 'add',
    amount,
    withQuickTips,
    balanceAfter: (BigInt(reading.available) + BigInt(amount)).toString(),
    priceUsd: reading.priceUsd,
  }
}

/** Setting up or renewing quick tips alone, at the reading's price. */
export function quickTipsOperation(
  reading: Pick<Reading, 'priceUsd' | 'available'>
): Extract<Operation, { kind: 'quick-tips' }> {
  return {
    kind: 'quick-tips',
    balance: reading.available,
    priceUsd: reading.priceUsd,
  }
}
