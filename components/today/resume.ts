import type { ReadingPlace } from './readingPlace'

/**
 * The article "Your place" opens: the newest one started, not finished, with
 * a title to show. Any stored entry counts as opened; the row offers
 * the newest unfinished one that is not in `notOffered`: the articles Today
 * leads nobody to (`today.opening`). They keep their place all the same.
 */
export function currentPlace(
  places: ReadingPlace[],
  notOffered: readonly string[] = []
): ReadingPlace | null {
  return (
    places.find(
      (place) =>
        !place.finished &&
        place.percent > 0 &&
        place.title.trim() &&
        !notOffered.includes(place.articleId)
    ) ?? null
  )
}
