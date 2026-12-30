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

// Only a page that began a new session here (or already reloaded for
// it) can continue in place. Other tabs have their own copy of this value.
let continuing = 0
// A page that signs out must stop even when storage refuses the write.
let endedHere = 0
export function readingStopped() {
  const here = endedHere
  const started = counter(SIGN_OUT_KEY)
  return () => {
    const stop = counter(SIGN_OUT_KEY)
    if (stop && stop === continuing) return false
    return here !== endedHere || started !== stop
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

/**
 * Forgets every reading place in this browser: the store, the legacy
 * scroll positions and both cookies. The shell calls it on sign-out.
 */
export function clearReadingPlaces(
  reason: 'history' | 'sign-out' | 'continue' = 'history'
) {
  if (reason === 'sign-out') endedHere++
  const next = readingGeneration() + 1
  const invalidate = () => {
    // Always advance the original counter too, even if storage is full.
    const marked = reason === 'history' || advance(SIGN_OUT_KEY, next)
    if (reason !== 'history')
      continuing = reason === 'continue' && marked ? next : 0
    return advance(RESET_KEY, next) && marked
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
  return reset || invalidate()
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

/** The visit this page is on (`visit.ts`), held here so that a sign-out drops
 * it too. */
export const kept: { visit: Visit | null } = { visit: null }

/** Forgets every visit in this tab. */
export function clearVisits() {
  kept.visit = null
  try {
    sessionStorage.removeItem(VISITS_KEY)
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
