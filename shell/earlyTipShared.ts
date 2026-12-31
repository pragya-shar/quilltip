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

/** The window property that keeps the last beginning of a press on the tip
 * button (a finger or a key that went down) while the script is the one that
 * sees it: the button, the text of the tips with no answer as it went down,
 * whether a finger made it, and when it went down (the wall clock, then the
 * page's own). The bar takes it for a click that began before the bar's own
 * code. */
export const EARLY_TIP_DOWN_PROPERTY = '__qtEarlyDown'

/** Where this browser keeps the tips with no answer yet (the payments
 * code's own name for them, lib/payments/storedTips.ts OUTBOX_KEY, which no
 * first load may bring; held equal by a test). */
export const EARLY_TIP_STORE = 'quilltip-balance-tips'

/** Where this browser keeps its record of a reader's first tip
 * (shell/firstTip.ts STARTED_KEY, held equal by a test). It names a first tip
 * that is saved and not sent yet, and the reader it belongs to. */
export const FIRST_TIP_RECORD = 'qt:first-tip:started'

/** A tip pressed before the scripts ran: when (`at`, ms since the epoch,
 * for the limits and for what ended since: when its finger or its key went
 * down, or its click where the script saw no beginning; `made`, its click on
 * the page's own clock, for whether it came with the page), the amount the
 * button stated (cents) and the page it was pressed on. `made` is null when the record holds no time this page's
 * clock could have given: such a press is never sent. `stood` is the text
 * of the tips with no answer yet as it was then ('' for none; on a line of its
 * own the browser's record of a first tip, `FIRST_TIP_RECORD`), so a tip that
 * ends before the payments code is here is still known to have been on its
 * way at the press; null when the browser refused the read: such a press is
 * never sent either. `down` is the same text as the finger or the key of the
 * press went down, which can be long before its click: a tip that ended in
 * between is not known to the reader. Null when the browser refused that
 * read; the click's own text where the script saw no beginning. `steady` is
 * that beginning on the page's own clock, as `at` is on the wall clock; null
 * when the record holds no time this page's clock could have given. */
export type EarlyTip = {
  at: number
  made: number | null
  steady: number | null
  cents: number
  path: string
  stood: string | null
  down: string | null
}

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
