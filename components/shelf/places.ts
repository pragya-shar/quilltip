import {
  READING_PLACE_KEY,
  parsePlaces,
  storePlaces,
  PLACE_LIMIT,
  resumePlaces,
  type ReadingPlace,
} from '@/hooks/read/readingPlace'
import {
  readReadingProgress,
  type ReadingPosition,
} from '@/lib/articles/readingProgress'

type Removed = ReadingPlace & { progress?: ReadingPosition; before?: string }

// Use the article's parser when writing the store back. The Today
// projection leaves out the exact sentence and image offsets.
export type { ReadingPlace }

// Same-window changes don't emit a StorageEvent. Keep the notification
// local to Shelf rather than waking unrelated sign-in and wallet listeners.
export const SHELF_CHANGED = 'quilltip:shelf-changed'

/** Articles being read: started, not finished, with a title to show. */
export function readingNow(places: ReadingPlace[]): ReadingPlace[] {
  return places.filter(
    (place) => !place.finished && place.percent > 0 && place.title.trim()
  )
}

export function readShelfPlaces(): ReadingPlace[] {
  return readingNow(resumePlaces())
}

/**
 * Removes one article from the reading places in this browser, keeping
 * every other entry exactly as stored. Returns the removed entry (for
 * Undo), or null when it was not there or storage is blocked.
 */
export function removePlace(articleId: string): Removed | null {
  try {
    const all = parsePlaces(localStorage.getItem(READING_PLACE_KEY))
    const removed = all.find((place) => place.articleId === articleId) ?? null
    if (!removed) return null
    const progress = readReadingProgress().find((p) => p.id === articleId)
    storePlaces(all.filter((place) => place.articleId !== articleId))
    // Two saves can have the same millisecond. Remember the tie only
    // in the short-lived Undo and leave newer positions ahead of both.
    const next = all[all.indexOf(removed) + 1]
    return {
      ...removed,
      progress,
      before:
        next?.updatedAt === removed.updatedAt ? next.articleId : undefined,
    }
  } catch {
    return null
  }
}

/** Puts a removed entry back where it was in the order (newest first). */
export function restorePlace({ progress, before, ...place }: Removed) {
  try {
    const stored = localStorage.getItem(READING_PLACE_KEY)
    if (stored === null) return
    const all = parsePlaces(stored)
    if (all.some((entry) => entry.articleId === place.articleId)) return
    const at = all.findIndex(
      (entry) =>
        entry.updatedAt < place.updatedAt ||
        (entry.updatedAt === place.updatedAt && entry.articleId === before)
    )
    all.splice(at === -1 ? all.length : at, 0, place)
    storePlaces(all.slice(0, PLACE_LIMIT), progress)
  } catch {
    // Storage blocked: nothing to restore into.
  }
}
