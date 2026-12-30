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
export function readingGeneration() {
  try {
    const n = Number(localStorage.getItem(RESET_KEY))
    return Number.isSafeInteger(n) && n >= 0 ? n : 0
  } catch {
    return 0
  }
}

/**
 * Forgets every reading place in this browser: the store, the legacy
 * scroll positions and both cookies. The shell calls it on sign-out.
 */
export function clearReadingPlaces() {
  const next = readingGeneration() + 1
  const invalidate = () => {
    try {
      localStorage.setItem(RESET_KEY, String(next))
      return readingGeneration() === next
    } catch {
      return false
    }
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
