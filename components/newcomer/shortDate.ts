/** A date as a passkey reader sees it: "Fri 11 Dec". No clock time. */
export function shortDate(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).formatToParts(new Date(ms))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('weekday')} ${get('day')} ${get('month')}`
}

/** Ledgers in one day: the server stops accepting a key's tips this many
 * ledgers before the key ends. */
export const DAY_OF_LEDGERS = 17_280

/** Seconds per ledger, as testnet closes them (about). */
export const LEDGER_SECONDS = 5

/**
 * The last day a key can tip, as a moment for `shortDate`: its last
 * usable ledger (`validUntil` less one day of ledgers), at about 5 s a
 * ledger from the current one, rounded down to the start of that day (in
 * the reader's own time zone, where the date is shown).
 */
export function lastUsableDay(input: {
  validUntil: number
  currentLedger: number
  now: number
}): number {
  const ledgers = input.validUntil - DAY_OF_LEDGERS - input.currentLedger
  const at = new Date(input.now + ledgers * LEDGER_SECONDS * 1000)
  at.setHours(0, 0, 0, 0)
  return at.getTime()
}
