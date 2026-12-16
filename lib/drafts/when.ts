const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * When a draft was last changed, in a few words: "just now", "5 min ago",
 * "2 h ago", "yesterday", "3 days ago", then the date ("12 Nov", or
 * "12 Nov 2025" in another year).
 */
export function editedAgo(at: number, now = Date.now()): string {
  const diff = Math.max(0, now - at)
  if (diff < MINUTE) return 'just now'
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`
  if (diff < 2 * DAY) return 'yesterday'
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} days ago`
  const date = new Date(at)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
}

/** "312 words", "1 word", "No words yet". */
export function wordsLabel(count: number): string {
  if (count === 0) return 'No words yet'
  return `${count.toLocaleString('en-GB')} ${count === 1 ? 'word' : 'words'}`
}
