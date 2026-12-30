import type { TipControlPhase } from './tip'

/** What the control needs once a tip was refused, found or not confirmed. */
export type LoadedOutcomes = {
  /** `phaseShown` with the failure-code table (./tipNote, ./tipOutcome). */
  shown: (state: TipControlPhase) => TipControlPhase
  /** `tipNote` (./tipNote): the words above the button. */
  note: (state: TipControlPhase) => string | null
}

/**
 * The failure-code table and the words for a refusal, once something on the
 * page has loaded them (system/money/tipOutcome.ts registers both as it
 * loads). The tip control reads them here so they stay out of a page's first
 * load: the money layer that reports such a phase has always loaded them by
 * then, and the control loads them itself otherwise.
 */
let outcomes: LoadedOutcomes | null = null

export function loadedOutcomes(): LoadedOutcomes | null {
  return outcomes
}

export function registerOutcomes(loaded: LoadedOutcomes) {
  outcomes = loaded
}
