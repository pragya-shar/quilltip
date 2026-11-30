// What a reader types in the amount tray's "Other" field, as cents. Apart
// from system/money/tip.ts: only the tray (loaded after a press) needs it.

/**
 * Cents from what a reader typed in "Other": "2", "2.5", "2.50", "$2.50",
 * and the decimal comma ("2,50"). Null for anything else, and for a
 * thousands separator ("1,000"), which would read as a decimal comma.
 * Limits are the money layer's to check.
 */
export function centsFromInput(text: string): number | null {
  const match = /^\$?\s*(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!match) return null
  const cents =
    Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || 0)
  return cents > 0 ? cents : null
}
