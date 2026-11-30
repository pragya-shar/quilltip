// What the early-tip script (shell/earlyTipScript.ts) and the code that
// takes its record (shell/earlyTip.ts takeEarlyTip) must agree on: names
// and limits only, no script and no code, so both import the same values.

/** On the tip button while a press made before the scripts can be held:
 * the amount the button states, in cents. */
export const EARLY_TIP_ATTRIBUTE = 'data-early-tip'

/** On the tip button while such a press is held. */
export const EARLY_TIP_TAKEN_ATTRIBUTE = 'data-early-taken'

/** The window property that keeps the record until the bar takes it. */
export const EARLY_TIP_PROPERTY = '__qtEarlyTip'

/** A tip pressed before the scripts ran: when (ms since the epoch), the
 * amount the button stated (cents) and the page it was pressed on. */
export type EarlyTip = { at: number; cents: number; path: string }

/**
 * How long the button stays pressed for a held press: the tip bar's own
 * limit for an early press (hooks/read/useEarlyPress EARLY_PRESS_LIMIT_MS,
 * held equal by a test). Past it the script gives the button back as it
 * was: no pressed look and no busy state, as nothing is on its way. The
 * record stays, so a bar that mounts later still says nothing was sent; a
 * new press then replaces it.
 */
export const EARLY_TIP_LIMIT_MS = 3000

/**
 * The largest amount a held press can state, in cents: the server's own
 * ceiling for one tip (convex/lib/chain/tabLedger MAX_TIP_CENTS). The bar's
 * amount check, against what it would send, still decides.
 */
export const EARLY_TIP_MAX_CENTS = 1_000_000
