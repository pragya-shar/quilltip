/**
 * When a tip that was accepted and is not yet settled counts as delayed.
 * One rule for every screen: Balance, a writer's earnings, and the tab
 * screens all call it, so the same person never reads "taking longer than
 * usual" in one place and nothing in another.
 *
 * - A tip settles about a minute after it is accepted. It is delayed once it
 *   has waited longer than `SETTLEMENT_DELAY_MIN_MS`, the age of the
 *   settler's first lag alert.
 * - When the server states that settlement takes longer than that on this
 *   deployment (`expectedWithinMs`), the tip is delayed only past the
 *   server's figure: a tip that is on time by the deployment's own setting
 *   is never called late.
 * - Settlement that is switched off is paused, not delayed. That is a state
 *   of its own with its own words, and this rule answers false for it.
 *
 * Pure: no clock, no imports. Callers pass the time.
 */

/** A tip unsettled for longer than this is delayed: the first lag alert. */
export const SETTLEMENT_DELAY_MIN_MS = 5 * 60 * 1000

/** What the server states about settlement on this deployment. */
export type SettlementTerms = {
  /** False while settlement is switched off: paused, never delayed. */
  enabled: boolean
  /** How long settlement normally takes here, in milliseconds. */
  expectedWithinMs: number
}

/**
 * The age past which an unsettled tip is delayed: the server's expectation
 * when it is slower than the minimum, else the minimum. A figure that is
 * not a number counts as not stated.
 */
export function settlementDelayAfterMs(
  terms?: Pick<SettlementTerms, 'expectedWithinMs'> | null
): number {
  const stated = terms?.expectedWithinMs
  return typeof stated === 'number' &&
    Number.isFinite(stated) &&
    stated > SETTLEMENT_DELAY_MIN_MS
    ? stated
    : SETTLEMENT_DELAY_MIN_MS
}

/**
 * True when a tip unsettled since `unsettledSince` is delayed at `now`.
 * False when nothing waits, and false while settlement is paused. Without
 * terms the minimum applies and settlement counts as on.
 */
export function isSettlementDelayed(
  unsettledSince: number | null | undefined,
  now: number,
  terms?: Partial<SettlementTerms> | null
): boolean {
  if (unsettledSince === null || unsettledSince === undefined) return false
  if (terms?.enabled === false) return false
  return (
    now - unsettledSince >
    settlementDelayAfterMs(
      terms?.expectedWithinMs === undefined
        ? null
        : { expectedWithinMs: terms.expectedWithinMs }
    )
  )
}
