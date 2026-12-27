import { atTop } from '@/hooks/read/atTop'
import { ownScroll } from '@/hooks/read/ownScroll'
import { readPlaces } from '@/hooks/read/readingPlace'
import { noteVisit, visit } from '@/hooks/read/visit'
import { LANDED_FIELD } from '@/lib/share/sharedLinePlace'

/**
 * Whether this visit has already landed on the line its address names: a
 * shared line, a sentence (`#s-{p}-{k}`) or a kept line (`?highlight=`).
 *
 * The visit keeps the mark, and so does its entry, for the script that places
 * a shared line before paint. After a reload, Back or Forward the reader has
 * read on since, and goes back to where they were, not to the line. The same
 * link opened again is a new visit with no mark, and lands on its line.
 */
export function landedAt(): number | null {
  const at = visit()?.landed ?? entryLandedAt()
  return typeof at === 'number' ? at : null
}

const entryLandedAt = (): unknown =>
  (history.state as Record<string, unknown> | null)?.[LANDED_FIELD]

/** Marks this visit and its entry, once each. */
export function markLanded(now = Date.now()) {
  if (!history.state) return
  if (landedAt() === null) noteVisit({ landed: now })
  if (entryLandedAt() === undefined)
    history.replaceState({ ...history.state, [LANDED_FIELD]: landedAt() }, '')
}

/** Whether the page has come to where it put itself. A smooth move is there
 * only later, and a busy page can rest on the way. */
let arrived = true

const awayFrom = (put: number): boolean => {
  const end = Math.max(
    0,
    document.documentElement.scrollHeight - window.innerHeight
  )
  return Math.abs(window.scrollY - Math.min(put, end)) > 2
}

/** Notes the scroll the page put itself at: on its line, or clear of the
 * bar for it. The browser leaves it there. Only on a visit that landed. */
export function markPut(y = window.scrollY) {
  if (landedAt() === null) return
  ownScroll()
  arrived = !awayFrom(y)
  if (visit()?.put !== y) noteVisit({ put: y })
}

/** Whether the page is at rest away from where it put itself, once it had
 * come there: a scroll no input told of (the drag of an overlay scrollbar,
 * find in page). */
export function movedFromPut(): boolean {
  const put = visit()?.put
  if (put === undefined) return false
  const away = awayFrom(put)
  if (!away) arrived = true
  return away && arrived
}

/** Notes where the reader took the page. */
export function markReader(where: 'top' | 'text') {
  if (visit()?.reader !== where) noteVisit({ reader: where })
}

/** Whether the reader, back on this visit, had gone up to the title: the top
 * is where they were, not the last place saved below it. */
export const leftAtTop = (): boolean => visit()?.reader === 'top'

/** The reader read on after this visit landed, and their place was saved: it
 * is from this visit, where an older one, or the landing's own, is not. */
export function placeSinceLanding(articleId: string): boolean {
  const at = landedAt()
  const place = readPlaces().find((p) => p.articleId === articleId)
  return (
    at !== null &&
    visit()?.reader === 'text' &&
    place !== undefined &&
    place.updatedAt > at
  )
}

/**
 * Whether the page stays where the reader left it, so nothing lands: they are
 * back on a visit that landed before, and their place or the browser puts
 * them there. At the top, with no place since and no word that they went up
 * there, neither did: the page lands. It lands too where nobody took the page
 * since it put itself on its line: the browser brings back that scroll, and
 * the line can stand elsewhere now (the reading font was there on one of the
 * two loads only).
 */
export function staysPut(articleId: string): boolean {
  if (landedAt() === null) return false
  if (placeSinceLanding(articleId) || leftAtTop()) return true
  const now = visit()
  const untaken = now?.put !== undefined && now.reader === undefined
  return !atTop() && !untaken
}
