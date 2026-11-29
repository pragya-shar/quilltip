/**
 * A sign-out the server did not answer in time ends on this device only
 * (shell/signOut/session.ts). The next page says so once: the note is kept
 * for this tab, read and removed by the page that shows it.
 */

const KEY = 'quilltip:signed-out-this-device'

/** The words the next page shows. */
export const SIGNED_OUT_THIS_DEVICE = 'Signed out on this device.'

function tabStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

/** Notes, for the next page in this tab, that sign-out ended here only. */
export function noteSignedOutThisDevice() {
  try {
    tabStorage()?.setItem(KEY, '1')
  } catch {
    // Storage refused: the sign-out still ended; only the words are lost.
  }
}

/** Whether the last sign-out ended here only; removes the note. */
export function takeSignedOutThisDevice(): boolean {
  const storage = tabStorage()
  try {
    const noted = storage?.getItem(KEY) === '1'
    storage?.removeItem(KEY)
    return noted
  } catch {
    return false
  }
}
