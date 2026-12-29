/**
 * The names this browser's tips are stored under, on their own: the payments
 * shell looks whether there are any before it loads the rest.
 */

/** Unanswered tips (lib/payments/outbox.ts). */
export const OUTBOX_KEY = 'quilltip-balance-tips'
/**
 * The name earlier versions wrote. A tab of one that is still open sends
 * every entry it finds here by itself, so this version writes no tip here:
 * it only takes over what it finds, in its place.
 */
export const EARLIER_OUTBOX_KEY = 'quilltip-balance-outbox'
/** First tips asked for and never signed (lib/payments/leftTips.ts). */
export const LEFT_TIPS_KEY = 'qt:first-tip:left'

/** Whether any tip is stored here, whoever's it is. */
export function tipsStored(): boolean {
  try {
    return [OUTBOX_KEY, EARLIER_OUTBOX_KEY, LEFT_TIPS_KEY].some((key) => {
      const raw = window.localStorage.getItem(key)
      return !!raw && raw !== '[]'
    })
  } catch {
    // No storage: none.
    return false
  }
}
