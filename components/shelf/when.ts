const DAY = 24 * 60 * 60 * 1000

const WEEKDAY = new Intl.DateTimeFormat('en', { weekday: 'short' })
const DATE = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' })

/**
 * A short day for a row: "Today", "Yesterday", a weekday within the week,
 * else "Nov 26". In the reader's own time zone: rows render in the browser.
 */
export function dayLabel(at: number, now: number): string {
  const start = (t: number) => {
    const d = new Date(t)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  const days = Math.round((start(now) - start(at)) / DAY)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return WEEKDAY.format(at)
  return DATE.format(at)
}
