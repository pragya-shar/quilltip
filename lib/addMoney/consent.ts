/**
 * The figures a reader consents to, read from the prepared request: the
 * last moment tips are accepted under the new approval (one day before its
 * end on the network), and its cap in XLM with the dollar estimate beside
 * it. Never "7 days" or "a week": the date and the time.
 */
import { estimateLedgerTime } from '@/lib/payments/format'
import { acceptsUntilLedger } from '@/lib/tab-ui/key-plan'
import type { LedgerClock } from './services'
import { capWords, formatUntil } from './words'

/**
 * A quick-tips limit in cents at today's price, or null with no price. An
 * estimate (it reads "≈"), rounded to the cent: the limit is set from
 * dollars and floored to the stroop, so flooring again would state $50 as
 * $49.99. Every line that states a limit in dollars reads it here, so one
 * limit is one figure in the consent line, the "replaces" line and the
 * list of devices.
 */
export function limitCents(
  spendLimit: string,
  priceUsd: number | null
): number | null {
  return priceUsd && priceUsd > 0 && Number.isFinite(priceUsd)
    ? Math.round((Number(spendLimit) * priceUsd * 100) / 10_000_000)
    : null
}

export function consentFigures(
  key: { validUntil: number; spendLimit: string },
  clock: LedgerClock,
  priceUsd: number | null,
  timeZone?: string
): { until: string; cap: string } {
  const until = formatUntil(
    estimateLedgerTime(acceptsUntilLedger(key.validUntil), clock),
    timeZone
  )
  return {
    until,
    cap: capWords(key.spendLimit, limitCents(key.spendLimit, priceUsd)),
  }
}

/** When an approval on the balance stops accepting tips. */
export function keyUntilDate(
  validUntilLedger: number,
  clock: LedgerClock | null
): Date | null {
  return clock
    ? estimateLedgerTime(acceptsUntilLedger(validUntilLedger), clock)
    : null
}

/** When an approval on the balance stops accepting tips, as a date. */
export function keyUntil(
  validUntilLedger: number,
  clock: LedgerClock | null,
  timeZone?: string
): string | null {
  if (!clock) return null
  return formatUntil(
    estimateLedgerTime(acceptsUntilLedger(validUntilLedger), clock),
    timeZone
  )
}
