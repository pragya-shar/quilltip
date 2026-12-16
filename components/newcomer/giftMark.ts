/**
 * Which account's practice money key this browser has held. It tells a
 * phone that never had the key for this account (told once when it
 * arrives) from one whose key is renewed (told nothing), and it lets the
 * quiet renewal act only for that account. Cleared on sign-out, so it never
 * speaks for the next person.
 */
const KEY = 'qt:practice-key-here'

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export const giftMark = {
  /** Whether this browser held the key for this account. */
  had(account: string | null): boolean {
    if (!account) return false
    try {
      return storage()?.getItem(KEY) === account
    } catch {
      return false
    }
  },
  set(account: string | null) {
    if (!account) return
    try {
      storage()?.setItem(KEY, account)
    } catch {
      // A private window may refuse: at worst the note is said again.
    }
  },
  clear() {
    try {
      storage()?.removeItem(KEY)
    } catch {
      // Nothing kept, nothing to clear.
    }
  },
}
