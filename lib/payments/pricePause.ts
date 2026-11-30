/**
 * The words for tips paused on this device because it would refuse to sign
 * at the session's price: too far from the one it remembers, or outside
 * the plausible range (`BalanceView.pricePausedUntil`,
 * lib/payments/signBounds.ts). They name no time and no cause, and no word
 * that reads as a loss or a gain.
 */

/** In the tip bar, before a press. */
export const PRICE_PAUSE_WORDS =
  'Tips from your balance are paused on this device for now. Nothing was sent.'

/** In Balance, under the figure, which is drawn at the last price this
 * device accepted while the pause holds. */
export const PRICE_PAUSE_BALANCE_WORDS =
  'Tips from your balance are paused on this device for now. This figure uses the last price this device accepted.'

/** Said after a press that met the pause, in place of PRICE_PAUSE_WORDS's
 * "Nothing was sent." */
export const PRICE_PAUSE_NOT_SENT = 'Nothing was sent. You were not charged.'

/** The bar's words after a press that met the pause. */
export const PRICE_PAUSE_AT_PRESS = `Tips from your balance are paused on this device for now. ${PRICE_PAUSE_NOT_SENT}`
