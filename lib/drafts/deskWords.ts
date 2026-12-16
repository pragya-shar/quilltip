/**
 * The empty desk's first line, with the amount a reader's tip opens at
 * (`useOpeningTip`): "Write something worth a dollar." at $1. Where tips
 * are not offered, no amount is named.
 */
export function worthLine(cents: number | null): string {
  if (cents === null) return 'Write something worth reading.'
  if (cents === 100) return 'Write something worth a dollar.'
  if (cents < 100) return `Write something worth ${cents} cents.`
  const dollars = cents / 100
  const shown = Number.isInteger(dollars) ? String(dollars) : dollars.toFixed(2)
  return `Write something worth $${shown}.`
}
