import { describe, expect, it } from 'vitest'
import { centsToBaseUnits } from '@/lib/payments/money'
import { signingBounds } from '@/lib/payments/signBounds'

/**
 * A handed first tip's entry carries the price the reader pressed at
 * (components/payments/PaymentsEngine.tsx, `pressPriceUsd`). The signer's
 * floor and ceiling (lib/payments/signBounds.ts) then judge the prepared
 * tip at that price: the lab's order, the price three times over while the
 * account opened, is refused before anything is signed; a small move is
 * signed.
 */

const TOKEN = 'C'.padEnd(56, 'T')
const PRESS_USD = 0.123271
const entry = (priceUsd: number) => ({
  amountCents: 100,
  priceUsd,
  priceToken: TOKEN,
  payTo: 'G'.padEnd(56, 'W'),
})
/** What the server prepares for $1 at its price now. */
const preparedAt = (usd: number) => centsToBaseUnits(100, usd)
const signs = (bounds: ReturnType<typeof signingBounds>, amount: bigint) =>
  'refused' in bounds
    ? false
    : amount >= bounds.minAmount && amount <= bounds.maxAmount

describe("the first tip's signature, at its press's price", () => {
  const atPress = signingBounds(
    entry(PRESS_USD),
    { tokenContractId: TOKEN },
    null,
    0
  )

  it('the price three times over while the account opened: refused, nothing signed', () => {
    expect(signs(atPress, preparedAt(PRESS_USD * 3))).toBe(false)
  })

  it('a small move inside the bounds: signed', () => {
    expect(signs(atPress, preparedAt(PRESS_USD * 1.05))).toBe(true)
    expect(signs(atPress, preparedAt(PRESS_USD))).toBe(true)
  })

  it('judged at the price at the send instead, the same move would be signed', () => {
    // Why the entry carries the press's price: the price at the send is the
    // moved one, and a prepare at it is inside its own bounds.
    const atSend = signingBounds(
      entry(PRESS_USD * 3),
      { tokenContractId: TOKEN },
      null,
      0
    )
    expect(signs(atSend, preparedAt(PRESS_USD * 3))).toBe(true)
  })
})
