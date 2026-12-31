import type { PressFacts } from '../../lib/payments/types'

/** A press that begins now, as a surface tells the engine of one
 * (`PressFacts`): on both clocks, where the page knew no number yet. */
export const pressNow = (over: Partial<PressFacts> = {}): PressFacts => ({
  ...{ at: Date.now(), steady: performance.now() },
  ...{ seenRevision: null, waited: false },
  ...over,
})
