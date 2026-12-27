import { readPlaces } from '@/hooks/read/readingPlace'
import { LANDED_FIELD } from '@/lib/share/sharedLinePlace'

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
  const at = (history.state as Record<string, unknown> | null)?.[LANDED_FIELD]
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

/** The reader's place in the article was saved after this entry landed: it is
 * from this visit, where an older one is not. */
export function placeSinceLanding(articleId: string): boolean {
  const at = landedAt()
  const place = readPlaces().find((p) => p.articleId === articleId)
  return at !== null && place !== undefined && place.updatedAt > at
}

/**
 * Whether the page stays where the reader left it, so nothing lands: they are
 * back on an entry that landed before, and their place or the browser puts
 * them there. At the top with no place since, neither did: the page lands.
 */
export function staysPut(articleId: string): boolean {
  return (
    landedAt() !== null && (placeSinceLanding(articleId) || window.scrollY > 0)
  )
}
