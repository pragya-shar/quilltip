import { readingGeneration } from './readingPlace'
import { VISIT_FIELD } from '@/system/modalHistory'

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
export const VISITS_KEY = 'quilltip:reading-visits:v1'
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
  try {
    const value: unknown = JSON.parse(
      sessionStorage.getItem(VISITS_KEY) ?? '[]'
    )
    const tag = prefix()
    return Array.isArray(value)
      ? value.filter(isVisit).filter((row) => valid(row.id, tag))
      : []
  } catch {
    return []
  }
}

let current: Visit | null = null

/** The visit this entry belongs to; null before its first note. */
export function visit(): Readonly<Visit> | null {
  const on = onEntry()
  if (on === null) return null
  const last = typeof on === 'string' ? { id: on } : on
  if (!valid(last.id, prefix())) return null
  if (current?.id !== last.id)
    current = stored().find(({ id }) => id === last.id) ?? last
  return current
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
  current = next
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
    if (onEntry() !== next.id) writeEntry(next.id)
  } catch {
    // Storage is blocked: the entry keeps the visit itself.
    writeEntry(next)
  }
}

/** Forgets every visit in this tab. */
export function clearVisits() {
  current = null
  try {
    sessionStorage.removeItem(VISITS_KEY)
  } catch {
    // Storage is blocked; there is nothing to clear then.
  }
}
