/**
 * Publish pressed while signed out: the draft waits on this device while
 * the writer signs in, and the Publish sheet opens again after (in this
 * tab, within ten minutes). Nothing publishes without the writer's tap on
 * the sheet. Pressing Publish is the writer's choice to add the draft to
 * their account.
 */
const KEY = 'quilltip:publish-intent:v1'
const MAX_AGE_MS = 10 * 60_000

export function rememberPublish(localId: string) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ localId, at: Date.now() }))
  } catch {
    // Blocked storage: after sign-in the writer presses Publish again.
  }
}

/** Whether Publish was pressed for this draft before signing in; clears it. */
export function takePublishIntent(localId: string, now = Date.now()): boolean {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return false
    const value = JSON.parse(raw) as { localId?: unknown; at?: unknown }
    if (value.localId !== localId) return false
    sessionStorage.removeItem(KEY)
    return typeof value.at === 'number' && now - value.at <= MAX_AGE_MS
  } catch {
    return false
  }
}
