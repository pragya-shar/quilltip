import type { Visit } from './visit'

/**
 * What a sign-out clears of a reader's places, apart from the code that keeps
 * them. Every page with a way to sign out loads this, at the press and with no
 * wait (`shell/signOut/clearAtPress.ts`), so it stays small and imports no code:
 * `readingPlace.ts`, `visit.ts` and `components/read/returnLine.ts` say what the
 * keys hold, and export these again.
 */
export const READING_PLACE_KEY = 'quilltip:reading-position:v2'
export const FINISHED_COOKIE = 'qt_finished'
export const OPENED_COOKIE = 'qt_opened'
/** The legacy store of `lib/articles/readingProgress.ts`, cleared with these. */
export const LEGACY_PROGRESS_KEY = 'quilltip:reading-progress:v1'
const COOKIE_ATTRIBUTES = 'Path=/; Max-Age=31536000; SameSite=Lax'

export function writeCookie(name: string, ids: string[]) {
  const value = ids.map(encodeURIComponent).join(',')
  // Secure wherever the page is served over https.
  const secure = location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = value
    ? `${name}=${value}; ${COOKIE_ATTRIBUTES}${secure}`
    : `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
}

// A counter shared by tabs. No titles, timestamps or article IDs. A
// suspended tab must reject a delayed write even before its storage event.
const RESET_KEY = 'quilltip:reading-reset:v1'
// Shelf lets a reader resume an open article after a clear. A sign-out
// also retires older tabs, even if Shelf is cleared again before they wake.
const SIGN_OUT_KEY = 'quilltip:reading-sign-out:v1'
function counter(key: string) {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isSafeInteger(n) && n >= 0 ? n : 0
  } catch {
    return 0
  }
}

export function readingGeneration() {
  return Math.max(counter(RESET_KEY), counter(SIGN_OUT_KEY))
}

// Each article keeps the turn it opened on. Ending that turn is final:
// a later cleanup or sign-in must not revive an old article. A change
// made here can continue in place, but only if another tab has not
// already ended this turn, even when its storage event is late.
let lastSignOut: number | undefined
let turn = 0
function noticeSignOut() {
  const stop = counter(SIGN_OUT_KEY)
  if (lastSignOut !== undefined && lastSignOut !== stop) turn++
  lastSignOut = stop
}

// What the account check of this page asks (`stopReadingWhen`).
let over: (() => boolean) | null = null
function isOver() {
  try {
    return over?.() === true
  } catch {
    // No answer: a reader keeps their place.
    return false
  }
}

/**
 * Ends the reading of every article that is open in this page, and forgets the
 * visits this page knew. Neither needs room, so a full store cannot stop it.
 * Nothing that another reader keeps in this browser changes, nor in this tab: a
 * page from the back/forward cache can find the visits of a later one there. An
 * article opened later is a new reading.
 */
export function stopReadingHere() {
  over = null
  turn++
  kept.visit = null
  try {
    keepVisits(
      readVisits().filter(
        (row) => kept.known.get(row.id) !== JSON.stringify(row)
      )
    )
    kept.known.clear()
  } catch {
    // The tab refused: another reader's visits may be there, so all stay.
  }
}

/**
 * Has each open article ask `check` before it keeps a place, until the first
 * yes, which ends the reading as above. A suspended page can wake with its
 * timer, or go, before it hears that its account has changed.
 */
export function stopReadingWhen(check: (() => boolean) | null) {
  over = check
}

export function readingStopped() {
  noticeSignOut()
  const opened = turn
  return () => {
    noticeSignOut()
    if (opened === turn && isOver()) stopReadingHere()
    return opened !== turn
  }
}

function advance(key: string, next: number) {
  try {
    localStorage.setItem(key, String(next))
    return counter(key) === next
  } catch {
    return false
  }
}

// A sign-out here found no room for its mark: other tabs do not know of it.
let untold = false

/** Once more, where there can be room since (shell/signOut/tellOtherTabs.ts).
 * True where the other tabs know of the sign-out. */
export function finishSignOutClear(): boolean {
  return !untold || clearReadingPlaces('sign-out')
}

/**
 * Forgets every reading place in this browser: the store, the legacy
 * scroll positions and both cookies. The shell calls it on sign-out.
 */
export function clearReadingPlaces(
  reason: 'history' | 'sign-out' | 'continue' | 'leaving' = 'history'
) {
  // The press (or account change) already ended the previous session.
  // Its delayed cleanup must not retire tabs opened since then.
  if (reason === 'sign-out' || reason === 'leaving') turn++
  const endOtherTabs = reason === 'sign-out' || reason === 'continue'
  if (reason === 'continue') noticeSignOut()
  const next = readingGeneration() + 1
  const invalidate = () => {
    // Always advance the original counter too, even if storage is full.
    let marked = !endOtherTabs || advance(SIGN_OUT_KEY, next)
    const counted = advance(RESET_KEY, next)
    // After many clears the count can be too long for the room that is left.
    // A sign-out only has to change its mark: the other counter is the count.
    if (!marked) marked = advance(SIGN_OUT_KEY, counter(SIGN_OUT_KEY) + 1)
    if (endOtherTabs && marked) lastSignOut = counter(SIGN_OUT_KEY)
    return counted && marked
  }
  const reset = invalidate()
  for (const key of [READING_PLACE_KEY, LEGACY_PROGRESS_KEY]) {
    try {
      localStorage.removeItem(key)
    } catch {
      /* Try the remaining keys. */
    }
  }
  for (const name of [FINISHED_COOKIE, OPENED_COOKIE]) {
    try {
      writeCookie(name, [])
    } catch {
      /* Cookies can be blocked separately. */
    }
  }
  // The first write can fail at quota. Removing the two lists frees space.
  const told = reset || invalidate()
  if (endOtherTabs) untold = !told
  return told
}

/** A position can still be queued in a second tab when history is cleared. */
export function readingWasCleared(event: StorageEvent) {
  return (
    event.key === RESET_KEY ||
    event.key === SIGN_OUT_KEY ||
    (event.newValue === null &&
      (event.key === null ||
        event.key === READING_PLACE_KEY ||
        event.key === LEGACY_PROGRESS_KEY))
  )
}

export const VISITS_KEY = 'quilltip:reading-visits:v1'

/** All the visits this tab keeps, also those from before a clear. For a page
 * that writes them back: where the browser refuses the read, this throws, so
 * that nobody takes the list for an empty one. */
export function readVisits(): Visit[] {
  const text = sessionStorage.getItem(VISITS_KEY) ?? '[]'
  try {
    const rows: unknown = JSON.parse(text)
    return Array.isArray(rows)
      ? rows.filter((row) => typeof row?.id === 'string')
      : []
  } catch {
    return []
  }
}

/** The same for a page that only looks. */
export function tabVisits(): Visit[] {
  try {
    return readVisits()
  } catch {
    return []
  }
}

/** Writes the visits of this tab. What is no longer among them leaves this
 * page's memory too. A visit that another page made does not enter it. */
export function keepVisits(rows: Visit[]) {
  if (rows.length) sessionStorage.setItem(VISITS_KEY, JSON.stringify(rows))
  else sessionStorage.removeItem(VISITS_KEY)
  for (const id of kept.known.keys())
    if (!rows.some((row) => row.id === id)) kept.known.delete(id)
}

/** The visit this page is on (`visit.ts`), held here so that a sign-out drops
 * it too, along with the document's once-only reload check and any article
 * whose returning load waits for a gesture. `known` is each visit as this page
 * found it in the tab when it loaded, or last noted it, while the tab keeps it.
 */
export const kept: {
  visit: Visit | null
  known: Map<string, string>
  loaded?: boolean
  back?: string | null
} = {
  visit: null,
  known: new Map(tabVisits().map((row) => [row.id, JSON.stringify(row)])),
}

/** Forgets every visit in this tab. */
export function clearVisits() {
  kept.visit = null
  kept.back = null
  try {
    keepVisits([])
  } catch {
    // Storage is blocked; there is nothing to clear then.
  }
}

export const RETURN_KEY = 'quilltip:return-line'

export function store(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function clearReturnTop() {
  try {
    store()?.removeItem(RETURN_KEY)
  } catch {
    // Storage blocked: nothing was kept.
  }
}
