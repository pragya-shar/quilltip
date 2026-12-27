import { atTop } from '@/hooks/read/atTop'
import { ownScroll } from '@/hooks/read/ownScroll'
import { readPlaces } from '@/hooks/read/readingPlace'
import { LANDED_FIELD } from '@/lib/share/sharedLinePlace'

/** On the entry's state: where the reader last took the page themselves, up to
 * the title or into the text. Not there while it is only where it landed. */
const READER_FIELD = 'qtReader'

/** On the entry's state: the scroll the page last put itself at, for its
 * line. */
const PUT_FIELD = 'qtPut'

const field = (name: string): unknown =>
  (history.state as Record<string, unknown> | null)?.[name]

/**
 * Whether this visit has already landed on the line its address names: a
 * shared line, a sentence (`#s-{p}-{k}`) or a kept line (`?highlight=`).
 *
 * The mark is on the history entry. A reload, Back, Forward and a tab the
 * browser opens again find it there: the reader has read on since, and goes
 * back to where they were, not to the line. The same link opened again is a
 * new entry with no mark, and lands on its line.
 */
export function landedAt(): number | null {
  const at = field(LANDED_FIELD)
  return typeof at === 'number' ? at : null
}

/**
 * Marks this entry, once. The router's own fields stay on the state, so the
 * router takes this for its own write and draws nothing again. An entry with
 * no state is a link followed inside the page, which the router did not
 * write: it stays so. With a mark alone on it, the router would load the
 * page again on Back.
 */
export function markLanded(now = Date.now()) {
  if (!history.state || landedAt() !== null) return
  history.replaceState({ ...history.state, [LANDED_FIELD]: now }, '')
}

/** Whether the page has come to where it put itself. A smooth move is there
 * only later, and a busy page can rest on the way. */
let arrived = true

const awayFrom = (put: number): boolean => {
  const end = document.documentElement.scrollHeight - window.innerHeight
  return Math.abs(window.scrollY - Math.min(put, end)) > 2
}

/** Notes the scroll the page put itself at: on its line, or clear of the
 * bar for it. The browser leaves it there. Only on an entry that landed. */
export function markPut(y = window.scrollY) {
  if (landedAt() === null) return
  ownScroll()
  arrived = !awayFrom(y)
  if (field(PUT_FIELD) === y) return
  history.replaceState({ ...history.state, [PUT_FIELD]: y }, '')
}

/** Whether the page is at rest away from where it put itself, once it had
 * come there: a scroll no input told of (the drag of an overlay scrollbar,
 * find in page). */
export function movedFromPut(): boolean {
  const put = field(PUT_FIELD)
  if (typeof put !== 'number') return false
  const away = awayFrom(put)
  if (!away) arrived = true
  return away && arrived
}

/** Notes on this entry where the reader took the page. */
export function markReader(where: 'top' | 'text') {
  if (!history.state || field(READER_FIELD) === where) return
  history.replaceState({ ...history.state, [READER_FIELD]: where }, '')
}

/** Whether the reader, back on this entry, had gone up to the title: the top
 * is where they were, not the last place saved below it. */
export const leftAtTop = (): boolean => field(READER_FIELD) === 'top'

/** The reader read on after this entry landed, and their place was saved: it
 * is from this visit, where an older one, or the landing's own, is not. */
export function placeSinceLanding(articleId: string): boolean {
  const at = landedAt()
  const place = readPlaces().find((p) => p.articleId === articleId)
  return (
    at !== null &&
    field(READER_FIELD) === 'text' &&
    place !== undefined &&
    place.updatedAt > at
  )
}

/**
 * Whether the page stays where the reader left it, so nothing lands: they are
 * back on an entry that landed before, and their place or the browser puts
 * them there. At the top, with no place since and no word that they went up
 * there, neither did: the page lands. It lands too where nobody took the page
 * since it put itself on its line: the browser brings back that scroll, and
 * the line can stand elsewhere now (the reading font was there on one of the
 * two visits only).
 */
export function staysPut(articleId: string): boolean {
  if (landedAt() === null) return false
  if (placeSinceLanding(articleId) || leftAtTop()) return true
  const untaken =
    field(PUT_FIELD) !== undefined && field(READER_FIELD) === undefined
  return !atTop() && !untaken
}
