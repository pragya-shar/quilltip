/**
 * Whether this browser has held the practice money's key for the
 * signed-in account. It tells a phone that never had the key (told once
 * when it arrives) from one whose key is renewed (told nothing). Cleared
 * on sign-out, so it never speaks for the next person.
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
  had(): boolean {
    try {
      return storage()?.getItem(KEY) === '1'
    } catch {
      return false
    }
  },
  set() {
    try {
      storage()?.setItem(KEY, '1')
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
