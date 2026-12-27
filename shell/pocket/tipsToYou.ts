/** The heading over the tips a writer received, in the balance: what
 * `sheetStack.open('pocket', { at: TIPS_TO_YOU })` and a link's `#` name. */
export const TIPS_TO_YOU = 'pocket-activity-writer'

/** The heading over the tips a reader sent, where a writer's thanks shows. */
export const YOUR_TIPS = 'pocket-activity-reader'

/** What the balance may be opened with: the heading to open at, and when the
 * person asked (`Date.now()`), so a slow open does not move them late. */
export type PocketProps = { at: string; since: number }
