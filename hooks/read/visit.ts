import { VISIT_FIELD } from '@/system/modalHistory'
import { VISITS_KEY, kept, readingGeneration, tabVisits } from './clearReading'

/**
 * What this tab keeps of one visit to an article: where its address landed,
 * and where the reader went from there. Two visits to one article (two shared
 * lines of it) each have their place, where the one in `readingPlace.ts` is
 * the article's, for the next visit.
 *
 * The history entry holds only the visit's name. A sheet opened over the page
 * is an entry of its own with the same name, so whichever of them the browser
 * comes back to, it finds what the reader did last. A reload, Back, Forward
 * and a tab the browser opens again find it too. The same link opened again
 * is a new visit.
 *
 * In `sessionStorage`, the latest 20; sign-out clears them with the reading
 * places. They hold positions, and no words.
 */
export { VISITS_KEY, clearVisits } from './clearReading'
const VISIT_LIMIT = 20

/** Where the reader was, as the article's place says it
 * (`readingProgress.ts`, `readingPlace.ts`), but to the very end of the page:
 * a read article keeps no place for the next visit. */
export type VisitPlace = {
  ratio: number
  offset: number
  at?: number
  gap?: number
}

export type Visit = {
  id: string
  /** The browser restored a page that predates a clear or sign-out. */
  back?: true
  /** When the page landed on the line its address names. */
  landed?: number
  /** The scroll the page last put itself at, for that line. */
  put?: number
  /** Where the reader last took the page themselves, up to the title or into
   * the text. Not there while it is only where it landed. */
  reader?: 'top' | 'text'
  place?: VisitPlace
  /** The article had no place in the list when `place` was noted, and got
   * none by it: so nobody took one away since. It does not see that another
   * tab saved a place for this article later and the reader removed it there.
   * A reload here then still goes to this tab's own line, and nothing comes
   * back into the list. */
  alone?: true
}

const isVisit = (value: unknown): value is Visit =>
  typeof (value as Visit | null)?.id === 'string'

/** The visit's name on this entry, or, with no storage, the visit itself. */
const onEntry = (): string | Visit | null => {
  const value = (history.state as Record<string, unknown> | null)?.[VISIT_FIELD]
  return typeof value === 'string' || isVisit(value) ? value : null
}

const writeEntry = (value: string | Visit) =>
  history.replaceState({ ...history.state, [VISIT_FIELD]: value }, '')

// Visits written before the first clear have no prefix. A second tab
// may have missed the clear while suspended, including history fallbacks.
const prefix = () => {
  const generation = readingGeneration()
  return generation ? String(generation) + '.' : ''
}
const valid = (id: string, tag: string) =>
  tag ? id.startsWith(tag) : !id.includes('.')
function stored(): Visit[] {
  const tag = prefix()
  return tabVisits().filter(({ id }) => valid(id, tag))
}

/** The visit this entry belongs to; null before its first note, and where the
 * tab keeps nothing of it any more: one of the latest 20 took its room, or its
 * page ended with the account that read there (`stopReadingHere`). */
export function visit(): Readonly<Visit> | null {
  const on = onEntry()
  if (on === null) return null
  const last = typeof on === 'string' ? { id: on } : on
  if (!valid(last.id, prefix())) return null
  if (kept.visit?.id !== last.id)
    kept.visit =
      stored().find(({ id }) => id === last.id) ??
      (typeof on === 'string' ? null : on)
  return kept.visit
}

/** Another article can start a new visit before an old page returns from
 * the back/forward cache. Remove only the entries that have expired. */
export function pruneVisits() {
  if (kept.visit && !valid(kept.visit.id, prefix())) kept.visit = null
  try {
    const current = stored()
    if (current.length)
      sessionStorage.setItem(VISITS_KEY, JSON.stringify(current))
    else sessionStorage.removeItem(VISITS_KEY)
  } catch {
    // The generation check still applies without access to storage.
  }
}

/**
 * Adds to this entry's visit, which begins with its first note. The router's
 * own fields stay on the entry's state, so the router takes this for its own
 * write and draws nothing again. An entry with no state is a link followed
 * inside the page, which the router did not write: it stays so. With a name
 * alone on it, the router would load the page again on Back.
 */
export function noteVisit(fields: Omit<Visit, 'id'> = {}) {
  if (!history.state) return
  const previous = visit()
  const next: Visit = {
    ...(previous ?? {
      id:
        prefix() +
        Date.now().toString(36) +
        Math.random().toString(36).slice(2, 8),
      ...(onEntry() !== null ? { back: true as const } : {}),
    }),
    ...fields,
  }
  kept.visit = next
  try {
    sessionStorage.setItem(
      VISITS_KEY,
      JSON.stringify(
        [next, ...stored().filter(({ id }) => id !== next.id)].slice(
          0,
          VISIT_LIMIT
        )
      )
    )
    kept.known.set(next.id, JSON.stringify(next))
    if (onEntry() !== next.id) writeEntry(next.id)
  } catch {
    // Storage is blocked: the entry keeps the visit itself.
    writeEntry(next)
  }
}

/**
 * Whether this document's initial load is a reload or Back/Forward step on the
 * document's own path. Answered once per document (`kept.loaded`), so later
 * in-app navigations to another article—or back to the first one—count as new
 * openings even though the document's `navigation.type` stays `reload`.
 */
export function loadedAgain(): boolean {
  if (kept.loaded) return false
  kept.loaded = true
  const nav = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined
  if (nav?.type !== 'reload' && nav?.type !== 'back_forward') return false
  if (!nav.name) return false
  try {
    return new URL(nav.name, location.href).pathname === location.pathname
  } catch {
    return false
  }
}

/** Notes (or clears) an article whose returning load waits for a gesture. */
export function noteReturnedBack(articleId: string | null) {
  kept.back = articleId
}

/** Whether `articleId` returned without a valid visit and waits for a gesture. */
export const returnedBack = (articleId: string) => kept.back === articleId
