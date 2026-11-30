/**
 * The words for tips paused on this device because the price moved too far
 * from the one it remembers (`BalanceView.pricePausedUntil`,
 * lib/payments/signBounds.ts): the tip control and Balance say the same.
 * The pause ends within a day, so it ends today or tomorrow, in the
 * reader's own time.
 */
export function pricePauseWords(until: number, now: number): string {
  const end = new Date(until)
  const time = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(end)
  const today = end.toDateString() === new Date(now).toDateString()
  return `Tips from your balance are paused on this device until ${time}${
    today ? '' : ' tomorrow'
  }, because the XLM price moved sharply.`
}

/** Said after a press that met the pause. */
export const PRICE_PAUSE_NOT_SENT = 'Nothing was sent. You were not charged.'
