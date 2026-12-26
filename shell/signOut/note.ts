/**
 * "Signed out on this device.": a sign-out the server did not answer in
 * time ended on this device only (shell/signOut/thisDevice.ts), and the
 * next page says so once. The note is kept for this tab, with the time it
 * was written, and read and removed by the page that shows it. Kept apart
 * from the sign-out itself so the sign-in page loads only this.
 */

const KEY = 'quilltip:signed-out-this-device'
/** The ids of the saved first tips that sign-out was to drop. */
const TIPS_KEY = 'quilltip:signed-out-saved-tips'

/** How long "Signed out on this device." stays to be shown: the page that
 * shows it is the next one, reached at once. */
export const NOTE_FRESH_MS = 60_000

/** The words the next page shows. */
export const SIGNED_OUT_THIS_DEVICE = 'Signed out on this device.'

function tabStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

/** Notes, for the next page in this tab, that sign-out ended here only,
 * with the time, so a later visit does not show it out of context. */
export function noteSignedOutThisDevice(now = Date.now()) {
  try {
    tabStorage()?.setItem(KEY, String(now))
  } catch {
    // Storage refused: the sign-out still ended; only the words are lost.
  }
}

/** Whether a sign-out ended here only within NOTE_FRESH_MS; removes the
 * note either way. */
export function takeSignedOutThisDevice(now = Date.now()): boolean {
  const storage = tabStorage()
  try {
    const at = Number(storage?.getItem(KEY) ?? NaN)
    storage?.removeItem(KEY)
    return Number.isFinite(at) && at <= now && now - at <= NOTE_FRESH_MS
  } catch {
    return false
  }
}

/** Notes, for that page, the saved tips this sign-out was to drop: it asks
 * for them and says how they ended (./savedTipDrop). For this tab only, so
 * the next reader is told nothing of them. */
export function noteTipsLeft(ids: readonly string[]) {
  try {
    if (ids.length > 0) tabStorage()?.setItem(TIPS_KEY, ids.join(' '))
  } catch {
    // Storage refused: the tips are dropped all the same, and not told of.
  }
}

/** Those tips, once: the note is removed. */
export function takeTipsLeft(): string[] {
  const storage = tabStorage()
  try {
    const ids = storage?.getItem(TIPS_KEY)
    storage?.removeItem(TIPS_KEY)
    return ids ? ids.split(' ') : []
  } catch {
    return []
  }
}
