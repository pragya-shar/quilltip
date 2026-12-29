import {
  READING_PLACE_KEY,
  parsePlaces,
  readPlaces,
  type ReadingPlace,
} from '@/hooks/read/readingPlace'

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
  return readingNow(readPlaces())
}

/**
 * Removes one article from the reading places in this browser, keeping
 * every other entry exactly as stored. Returns the removed entry (for
 * Undo), or null when it was not there or storage is blocked.
 */
export function removePlace(articleId: string): ReadingPlace | null {
  try {
    const all = parsePlaces(localStorage.getItem(READING_PLACE_KEY))
    const removed = all.find((place) => place.articleId === articleId) ?? null
    if (!removed) return null
    localStorage.setItem(
      READING_PLACE_KEY,
      JSON.stringify(all.filter((place) => place.articleId !== articleId))
    )
    return removed
  } catch {
    return null
  }
}

/** Puts a removed entry back where it was in the order (newest first). */
export function restorePlace(place: ReadingPlace) {
  try {
    const stored = localStorage.getItem(READING_PLACE_KEY)
    if (stored === null) return
    const all = parsePlaces(stored)
    if (all.some((entry) => entry.articleId === place.articleId)) return
    const at = all.findIndex((entry) => entry.updatedAt < place.updatedAt)
    all.splice(at === -1 ? all.length : at, 0, place)
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify(all.slice(0, 20)))
  } catch {
    // Storage blocked: nothing to restore into.
  }
}
