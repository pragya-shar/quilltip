/**
 * Where a sign-in intent is kept (this tab's sessionStorage), and the two
 * acts the sign-in forms need without the intent rules (lib/auth/intent):
 * dropping a kept intent, and marking it as the one the sign-in that just
 * succeeded followed. Reading an intent back always validates it in full
 * (`takeIntent`), so a mark on a damaged record gives nothing back.
 */
export const INTENT_KEY = 'quilltip:sign-in-intent'
export const INTENT_TTL_MS = 30 * 60_000

export function intentStorage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function clearIntent() {
  try {
    intentStorage()?.removeItem(INTENT_KEY)
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/**
 * Marks the kept intent as followed by a sign-in that has just succeeded in
 * this tab: the only intent `takeIntent` gives back. An expired or
 * unreadable record is dropped instead.
 */
export function markIntentSignedIn(now = Date.now()) {
  const store = intentStorage()
  try {
    const text = store?.getItem(INTENT_KEY)
    if (!text) return
    const stored = JSON.parse(text) as unknown
    const fresh =
      typeof stored === 'object' &&
      stored !== null &&
      (stored as { v?: unknown }).v === 1 &&
      typeof (stored as { savedAt?: unknown }).savedAt === 'number' &&
      now - (stored as { savedAt: number }).savedAt >= 0 &&
      now - (stored as { savedAt: number }).savedAt <= INTENT_TTL_MS
    if (!fresh) {
      clearIntent()
      return
    }
    store?.setItem(
      INTENT_KEY,
      JSON.stringify({ ...(stored as object), signedIn: true })
    )
  } catch {
    clearIntent()
  }
}
