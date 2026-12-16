import type { TipOutcome } from './tipOutcome'

/**
 * The failure-code table, once something on the page has loaded it
 * (system/money/tipOutcome.ts registers itself as it loads). The tip
 * control reads it here so the table stays out of a page's first load: the
 * money layer that reports a failure has always loaded it by then, and the
 * control loads it itself otherwise.
 */
let outcomes: ((code: string) => TipOutcome) | null = null

export function loadedOutcomes(): ((code: string) => TipOutcome) | null {
  return outcomes
}

export function registerOutcomes(outcomeOf: (code: string) => TipOutcome) {
  outcomes = outcomeOf
}
