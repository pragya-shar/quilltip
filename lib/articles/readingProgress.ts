import { LEGACY_PROGRESS_KEY } from '@/hooks/read/clearReading'

export { LEGACY_PROGRESS_KEY }
const key = LEGACY_PROGRESS_KEY
const limit = 20

export type ReadingPosition = { id: string; ratio: number; offset: number }

export function readReadingProgress(): ReadingPosition[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(value)) return []
    return value
      .filter(
        (entry): entry is ReadingPosition =>
          entry &&
          typeof entry.id === 'string' &&
          Number.isFinite(entry.ratio) &&
          entry.ratio > 0.03 &&
          entry.ratio < 0.95 &&
          Number.isFinite(entry.offset) &&
          entry.offset >= 0 &&
          entry.offset <= 1
      )
      .slice(0, limit)
  } catch {
    return []
  }
}

/** Trim scroll offsets to the same twenty articles as Shelf. A finished
 * article can displace an older one even though it needs no offset. */
export function retainProgress(
  places: readonly { articleId: string }[],
  restore?: ReadingPosition
) {
  try {
    const allowed = new Set(places.map((p) => p.articleId))
    const before = readReadingProgress()
    const entries = before.filter((p) => allowed.has(p.id))
    if (
      restore &&
      allowed.has(restore.id) &&
      !entries.some((p) => p.id === restore.id)
    )
      entries.unshift(restore)
    if (restore || entries.length !== before.length)
      localStorage.setItem(key, JSON.stringify(entries.slice(0, limit)))
  } catch {
    // A blocked store cannot prevent removal of the main entry.
  }
}

export function saveReadingProgress(entry: ReadingPosition) {
  try {
    const entries = readReadingProgress().filter(({ id }) => id !== entry.id)
    if (entry.ratio > 0.03 && entry.ratio < 0.95) entries.unshift(entry)
    localStorage.setItem(key, JSON.stringify(entries.slice(0, limit)))
  } catch {
    // Reading remains available when browser storage is blocked.
  }
}
