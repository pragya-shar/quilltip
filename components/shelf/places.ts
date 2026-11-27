import {
  READING_PLACE_KEY,
  parsePlaces,
  readPlaces,
  type ReadingPlace,
} from '@/components/today/readingPlace'

/**
 * The Shelf's view of the reading places this browser keeps (written by
 * the article view). It reads them with the article view's own parser, so
 * the format is never forked. When the article view's module is on this
 * branch's base, `readPlaces` comes from `@/hooks/read/readingPlace` and
 * `removePlace` becomes that module's remover (asked of the article view).
 */
export type { ReadingPlace }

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
    const all = parsePlaces(localStorage.getItem(READING_PLACE_KEY)).filter(
      (entry) => entry.articleId !== place.articleId
    )
    const at = all.findIndex((entry) => entry.updatedAt < place.updatedAt)
    all.splice(at === -1 ? all.length : at, 0, place)
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify(all.slice(0, 20)))
  } catch {
    // Storage blocked: nothing to restore into.
  }
}
